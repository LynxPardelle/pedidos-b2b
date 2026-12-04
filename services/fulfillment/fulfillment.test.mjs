import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, advance, createFulfillmentRepository, createFulfillmentHandler } from './handler.mjs';
import { authorizeRequest } from '../shared/identity.mjs';

const order = { id: 'order-synthetic', lines: [{ sku: 'K1', quantity: 3 }] };
const base = initialState(order);
const accept = advance(base, { status: 'accepted', expectedVersion: 1 });
const partialCommand = {
  status: 'partially_fulfilled',
  expectedVersion: 2,
  lines: [{ sku: 'K1', fulfilledQuantity: 1 }],
};
test('controla parcialidades, progresión terminal, sobre-surtido y reintento de la misma versión', () => {
  const partial = advance(accept, partialCommand);
  assert.equal(partial.lines[0].fulfilledQuantity, 1);
  assert.throws(() => advance(partial, partialCommand), { code: 'VERSION_CONFLICT' });
  for (const [qty, status, code] of [
    [0, 'partially_fulfilled', 'INVALID_FULFILLED_QUANTITY'],
    [4, 'fulfilled', 'INVALID_FULFILLED_QUANTITY'],
    [3, 'partially_fulfilled', 'STATUS_QUANTITY_MISMATCH'],
    [1, 'partially_fulfilled', 'STATUS_QUANTITY_MISMATCH'],
    [1, 'cancelled', 'INVALID_TRANSITION'],
  ]) {
    assert.throws(
      () => advance(partial, { expectedVersion: 3, status, lines: [{ sku: 'K1', fulfilledQuantity: qty }] }),
      { code },
    );
  }
  const completed = advance(partial, {
    expectedVersion: 3,
    status: 'fulfilled',
    lines: [{ sku: 'K1', fulfilledQuantity: 3 }],
  });
  assert.equal(completed.version, 4);
  assert.throws(() => advance(completed, { status: 'cancelled', expectedVersion: 4 }), {
    code: 'INVALID_TRANSITION',
  });
});
test('PUT condicional de surtido compara la versión persistida o exige que no haya registro', async () => {
  class PutItemCommand {
    constructor(input) {
      this.input = input;
    }
  }
  const writes = [];
  const repository = createFulfillmentRepository(
    {
      async send(cmd) {
        writes.push(cmd.input);
        if (writes.length > 2) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      },
    },
    'test',
    { PutItemCommand },
  );
  const seller = { organizationId: 'org-a', accountId: 'acct' };
  await repository.save(seller, 1, accept);
  await repository.save(seller, 2, advance(accept, partialCommand));
  assert.equal(writes[0].ConditionExpression, 'attribute_not_exists(PK)');
  assert.equal(writes[1].ConditionExpression, '#v = :expected');
  assert.equal(writes[1].ExpressionAttributeValues[':expected'].N, '2');
  assert.equal(writes[0].Item.PK.S, 'ORG#org-a#ACCOUNT#acct');
  await assert.rejects(repository.save(seller, 2, advance(accept, partialCommand)), {
    code: 'VERSION_CONFLICT',
  });
});
test('PATCH comprueba el rol de vendedor antes de leer el pedido', async () => {
  let calls = 0;
  const service = createFulfillmentHandler({
    authorize: (event, opts) =>
      authorizeRequest(event, { ...opts, resolve: async (subject) => ({ subject, role: 'buyer' }) }),
    loadOrder: async () => {
      calls++;
      return order;
    },
    repository: {},
  });
  const denied = await service({
    requestContext: {
      http: { method: 'PATCH' },
      authorizer: { jwt: { claims: { token_use: 'access', sub: 'buyer' }, scopes: ['openid'] } },
    },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(calls, 0);
});
