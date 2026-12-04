import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrderService } from './service.mjs';
import { createOrderRepository, orderKey, orderPrefix } from './repository.mjs';
import { createOrdersHandler } from './handler.mjs';
import { BusinessError } from '../shared/business-http.mjs';

const buyer = { organizationId: 'org-a', accountId: 'account-a', buyerId: 'buyer-1', role: 'buyer' };
const catalog = { version: 'v1', currency: 'MXN', items: [{ sku: 'K1', name: 'Pack', unitPriceMinor: 175 }] };
const command = { catalogVersion: 'v1', lines: [{ sku: 'K1', quantity: 2 }] };

function setup() {
  const rows = new Map();
  class GetItemCommand {
    constructor(input) {
      this.input = input;
    }
  }
  class TransactWriteItemsCommand {
    constructor(input) {
      this.input = input;
    }
  }
  const key = (item) => JSON.stringify([item.PK.S, item.SK.S]);
  const client = {
    async send(instruction) {
      if (instruction instanceof GetItemCommand) {
        assert.equal(instruction.input.ConsistentRead, true);
        return { Item: rows.get(key(instruction.input.Key)) };
      }
      const writes = instruction.input.TransactItems;
      assert.equal(writes.length, 2);
      for (const { Put } of writes) {
        assert.equal(Put.ConditionExpression, 'attribute_not_exists(PK)');
        if (rows.has(key(Put.Item)))
          throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
      }
      for (const { Put } of writes) rows.set(key(Put.Item), Put.Item);
      return {};
    },
  };
  const repository = createOrderRepository(client, 'test', { GetItemCommand, TransactWriteItemsCommand });
  let priceList = catalog;
  return {
    rows,
    service: createOrderService({ repository, loadCatalog: async () => priceList }),
    setCatalog: (data) => {
      priceList = data;
    },
  };
}

test('20 confirmaciones simultáneas reciben el mismo pedido; el histórico sobrevive a un cambio de catálogo', async () => {
  const { service, rows, setCatalog } = setup();
  const submitted = {
    ...command,
    organizationId: 'fake',
    accountId: 'fake',
    lines: [{ ...command.lines[0], unitPriceMinor: 1 }],
  };
  const results = await Promise.all(
    Array.from({ length: 20 }, () => service.confirm(buyer, submitted, 'key')),
  );
  assert.equal(results.filter((result) => !result.replayed).length, 1);
  assert.equal(new Set(results.map((result) => result.order.id)).size, 1);
  assert.equal(rows.size, 2);
  const original = results[0].order;
  assert.equal(original.organizationId, buyer.organizationId);
  assert.equal(original.accountId, buyer.accountId);
  assert.equal(original.totalMinor, 350);
  setCatalog({ ...catalog, version: 'v2', items: [{ ...catalog.items[0], unitPriceMinor: 200 }] });
  assert.deepEqual((await service.confirm(buyer, command, 'key')).order, original);
  await assert.rejects(service.confirm(buyer, command, 'fresh'), { code: 'CATALOG_CHANGED' });
  await assert.rejects(service.confirm(buyer, { ...command, catalogVersion: 'v2' }, 'key'), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  const repeat = (await service.confirm(buyer, { ...command, catalogVersion: 'v2' }, 'fresh')).order;
  assert.notEqual(repeat.id, original.id);
  assert.equal(repeat.totalMinor, 400);
  assert.deepEqual(await service.get(buyer, original.id), original);
});
test('la misma clave sirve a compradores diferentes y la lectura impide cruces de cuenta, comprador u organización', async () => {
  const { service } = setup();
  const other = { ...buyer, buyerId: 'buyer-2' };
  const order = (await service.confirm(buyer, command, 'duplicate')).order;
  const order2 = (await service.confirm(other, command, 'duplicate')).order;
  assert.notEqual(order.id, order2.id);
  await assert.rejects(service.get(other, order.id), { statusCode: 404 });
  await assert.rejects(service.get({ ...buyer, accountId: 'account-b' }, order.id), { statusCode: 404 });
  await assert.rejects(service.get({ ...buyer, organizationId: 'org-b' }, order.id), { statusCode: 404 });
  const seller = { ...buyer, buyerId: null, role: 'seller' };
  assert.deepEqual(await service.get(seller, order.id), order);
  assert.throws(() => orderKey(other, order.id), { statusCode: 404 });
  assert.ok(!orderKey(buyer, order.id).SK.S.startsWith(orderPrefix(other)));
  await assert.rejects(service.confirm(seller, command, 'other'), { statusCode: 403 });
});
test('rechaza referencias desconocidas, SKUs repetidos y cantidades inválidas', async () => {
  const { service, rows } = setup();
  for (const [lines, code] of [
    [[{ sku: 'other', quantity: 1 }], 'PRODUCT_UNAVAILABLE'],
    [
      [
        { sku: 'K1', quantity: 1 },
        { sku: 'K1', quantity: 1 },
      ],
      'INVALID_SKU',
    ],
    [[{ sku: 'K1', quantity: 1.1 }], 'INVALID_QUANTITY'],
  ]) {
    await assert.rejects(service.confirm(buyer, { ...command, lines }, 'x'), { code });
  }
  assert.equal(rows.size, 0);
});
test('autorización antecede al parsing y a las operaciones de negocio por HTTP', async () => {
  let reads = 0;
  const handler = createOrdersHandler({
    authorize: async () => {
      throw new BusinessError(403, 'FORBIDDEN');
    },
    service: {
      get: async () => {
        reads++;
      },
    },
  });
  const denied = await handler({
    routeKey: 'POST /api/orders',
    requestContext: {},
    body: 'invalid',
    operation: 'readAuthorizedOrder',
    access: buyer,
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(reads, 0);
});

test('la página siguiente conserva el alcance del comprador y rechaza cursores malformados o ajenos', async () => {
  const other = { ...buyer, buyerId: 'buyer-2' };
  const id = 'YnV5ZXItMQ.1796343011486-419ccba7-8bda-4cd5-b331-1db2cb04b542';
  class QueryCommand {
    constructor(input) {
      this.input = input;
    }
  }
  const key = orderKey(buyer, id);
  const queries = [];
  const repository = createOrderRepository(
    {
      send: async ({ input }) => {
        queries.push(input);
        return queries.length === 1 ? { LastEvaluatedKey: key } : {};
      },
    },
    'test',
    { QueryCommand },
  );
  const page = await repository.list(buyer);
  assert.equal(page.nextCursor, id);
  assert.equal((await repository.list(buyer, page.nextCursor)).nextCursor, null);
  assert.deepEqual(queries[1].ExclusiveStartKey, key);
  assert.equal(queries[1].ScanIndexForward, false);
  assert.equal(queries[1].ExpressionAttributeValues[':pk'].S, key.PK.S);
  for (const [who, cursor] of [
    [other, id],
    [buyer, ''],
    [buyer, 'YnV5ZXItMQ.invalid'],
    [{ ...buyer, role: 'seller' }, 'invalid'],
  ]) {
    await assert.rejects(repository.list(who, cursor), { statusCode: 400, code: 'INVALID_CURSOR' });
  }
  assert.equal(queries.length, 2);
});
