import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareOrder } from '../domain/order.mjs';
import { BusinessError } from '../shared/business-http.mjs';
import { newOrderId } from './repository.mjs';

function normalized(command, key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(key))
    throw new BusinessError(400, 'INVALID_IDEMPOTENCY_KEY');
  if (
    typeof command?.catalogVersion !== 'string' ||
    !command.catalogVersion.trim() ||
    command.catalogVersion.length > 128
  ) {
    throw new BusinessError(400, 'INVALID_CATALOG_VERSION');
  }
  if (!Array.isArray(command.lines) || !command.lines.length || command.lines.length > 100)
    throw new BusinessError(400, 'INVALID_LINES');
  const seen = new Set();
  const lines = command.lines
    .map((line) => {
      if (typeof line?.sku !== 'string' || !line.sku.trim() || line.sku.length > 128 || seen.has(line.sku))
        throw new BusinessError(400, 'INVALID_SKU');
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1)
        throw new BusinessError(400, 'INVALID_QUANTITY');
      seen.add(line.sku);
      return { sku: line.sku, quantity: line.quantity };
    })
    .sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
  return { catalogVersion: command.catalogVersion, lines };
}

function replay(record, hash) {
  if (record.requestHash !== hash) throw new BusinessError(409, 'IDEMPOTENCY_CONFLICT');
  return { order: record.order, replayed: true };
}

export function createOrderService({ repository, loadCatalog, now = Date.now, uuid = randomUUID }) {
  return {
    async get(access, id) {
      const order = await repository.get(access, id);
      if (!order) throw new BusinessError(404, 'ORDER_NOT_FOUND');
      return order;
    },
    list: (access, cursor) => repository.list(access, cursor),
    async confirm(access, command, key) {
      if (access.role !== 'buyer') throw new BusinessError(403, 'FORBIDDEN');
      const request = normalized(command, key);
      const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const previous = await repository.findReplay(access, key);
      if (previous) return replay(previous, hash);
      const catalog = await loadCatalog(access);
      if (catalog.version !== request.catalogVersion) throw new BusinessError(409, 'CATALOG_CHANGED');
      const bySku = new Map(catalog.items.map((item) => [item.sku, item]));
      const lines = request.lines.map(({ sku, quantity }) => {
        const product = bySku.get(sku);
        if (!product) throw new BusinessError(409, 'PRODUCT_UNAVAILABLE');
        return { sku, quantity, unitPriceMinor: product.unitPriceMinor };
      });
      let priced;
      try {
        priced = prepareOrder({ ...access, currency: catalog.currency, lines });
      } catch (error) {
        if (error.message === 'AMOUNT_OVERFLOW') throw new BusinessError(400, error.message);
        throw error;
      }
      const timestamp = now();
      const order = {
        ...priced,
        id: newOrderId(access.buyerId, timestamp, uuid()),
        accountId: access.accountId,
        catalogVersion: catalog.version,
        createdAt: new Date(timestamp).toISOString(),
        status: 'submitted',
        version: 1,
      };
      for (let attempt = 0; attempt < 7; attempt++) {
        try {
          await repository.insert(access, key, hash, order);
          return { order, replayed: false };
        } catch (error) {
          if (!['TransactionCanceledException', 'TransactionConflictException'].includes(error.name))
            throw error;
          const existing = await repository.findReplay(access, key);
          if (existing) return replay(existing, hash);
          if (attempt < 6) await delay(20 * 2 ** attempt + Math.random() * 20);
        }
      }
      throw new BusinessError(503, 'RETRY_ORDER');
    },
  };
}
