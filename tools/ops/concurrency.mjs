import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';

const environments = JSON.parse(await readFile(new URL('../../infra/environments.json', import.meta.url)));

async function readJson(get) {
  for (let retry = 0; retry <= 2; retry++) {
    const result = await get();
    if (result.status === 200) return result.json();
    await result.arrayBuffer();
    if (result.status !== 429 || retry === 2) throw new Error('Lectura del ensayo: HTTP ' + result.status);
    await sleep(1200 * (retry + 1));
  }
}

export function assertCanary(identity) {
  assert.match(identity.organizationId, /^qa-[a-f0-9]{12}$/);
  assert.equal(identity.accountId, 'centro');
  assert.equal(identity.buyerId, identity.organizationId + '-buyer');
}

export async function verifyConcurrentFulfillment({ baseUrl, token, identity, orderId }) {
  assert.ok(['development', 'testing'].some((stage) => baseUrl === 'https://' + environments[stage].webHost));
  assert.match(identity.organizationId, /^qa-[a-f0-9]{12}$/);
  assert.equal(identity.role, 'seller');
  assert.equal(identity.accountId, 'centro');
  const auth = { authorization: 'Bearer ' + token };
  const read = (path) =>
    readJson(() =>
      fetch(baseUrl + path, { headers: auth, redirect: 'error', signal: AbortSignal.timeout(30000) }),
    );
  assert.deepEqual(await read('/api/session'), identity);
  const route = '/api/fulfillment/' + encodeURIComponent(orderId);
  const { fulfillment: before } = await read(route);
  assert.equal(before.status, 'submitted');
  assert.equal(before.version, 1);
  const submit = () =>
    fetch(baseUrl + route, {
      method: 'PATCH',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'accepted', expectedVersion: 1 }),
    });
  const responses = await Promise.all([submit(), submit()]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const failure = await responses.find((r) => r.status === 409).json();
  assert.equal(failure.error, 'VERSION_CONFLICT');
  await responses.find((r) => r.status === 200).arrayBuffer();
  const { fulfillment: after } = await read(route);
  assert.equal(after.status, 'accepted');
  assert.equal(after.version, 2);
  return { orderId, requests: 2, status: [200, 409], version: after.version };
}

// Called by the synthetic PKCE browser exercise while the access token is still in memory.
export async function verifyConcurrentOrders({ baseUrl, token, identity, sku = 'CAJA-1' }) {
  const stage = ['development', 'testing'].find(
    (name) => baseUrl === 'https://' + environments[name].webHost,
  );
  assert.ok(stage, 'Se requiere el origen HTTPS del ambiente de prueba.');
  assertCanary(identity);
  async function http(path, options = {}) {
    return fetch(baseUrl + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: { ...options.headers, authorization: 'Bearer ' + token },
    });
  }
  const read = (path) => readJson(() => http(path));
  const session = await read('/api/session');
  assert.deepEqual(session, identity);
  assert.equal(session.role, 'buyer');
  const catalog = await read('/api/catalog');
  const product = catalog.items.find((item) => item.sku === sku);
  assert.ok(product, 'Falta el SKU sintético.');
  const before = await read('/api/orders');
  assert.equal(before.nextCursor, null, 'La cuenta sintética debe tener menos de una página de historial.');
  const key = 'qa-' + randomUUID();
  const request = {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ catalogVersion: catalog.version, lines: [{ sku, quantity: 1 }] }),
  };
  const initial = [];
  let attempts = 0;
  const settled = await Promise.allSettled(
    Array.from({ length: 20 }, async () => {
      attempts++;
      let result = await http('/api/orders', request);
      initial.push(result.status);
      // API Gateway throttles the entire environment. Bound retries and preserve the command/key.
      for (let retry = 1; retry <= 2 && result.status === 429; retry++) {
        await result.arrayBuffer();
        await sleep(1500 * retry + Math.random() * 500);
        attempts++;
        result = await http('/api/orders', request);
      }
      assert.ok([200, 201].includes(result.status), 'Estado de confirmación: ' + result.status);
      return { status: result.status, order: (await result.json()).order };
    }),
  );
  const rejected = settled.find((value) => value.status === 'rejected');
  if (rejected) throw rejected.reason;
  const results = settled.map((value) => value.value);
  assert.equal(results.filter((value) => value.status === 201).length, 1);
  const { order } = results[0];
  assert.equal(order.totalMinor, product.unitPriceMinor);
  for (const result of results) assert.deepEqual(result.order, order);
  const after = await read('/api/orders');
  const prior = new Set(before.orders.map((value) => value.id));
  assert.deepEqual(
    after.orders.filter((value) => !prior.has(value.id)).map((value) => value.id),
    [order.id],
  );
  return {
    stage,
    organizationId: identity.organizationId,
    accountId: identity.accountId,
    buyerId: identity.buyerId,
    orderId: order.id,
    idempotencyKey: key,
    confirmedAt: order.createdAt,
    totalMinor: order.totalMinor,
    requests: 20,
    attempts,
    firstPassStatus: initial.sort((a, b) => a - b),
  };
}
