import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyConcurrentOrders, verifyConcurrentFulfillment } from './ops/concurrency.mjs';
import { validateRestoredTarget } from './ops/restore-guard.mjs';

test('limpieza de ensayo exige tabla restaurada de este backup, ID, región y cuenta', () => {
  const prefix = 'arn:aws:dynamodb:us-east-1:000000000000:table/';
  const source = { TableArn: prefix + 'source', TableId: 'original' };
  const proof = {
    stage: 'testing',
    target: 'surtironda-restore-testing-demo',
    targetId: 'new',
    backupArn: source.TableArn + '/backup/22',
  };
  const ours = {
    TableArn: prefix + proof.target,
    TableId: 'new',
    RestoreSummary: { SourceBackupArn: proof.backupArn },
  };
  validateRestoredTarget(ours, proof, source, prefix);
  const accepted = {
    ...proof,
    restoreAcceptance: {
      requestId: 'request',
      tableId: ours.TableId,
      tableArn: ours.TableArn,
      sourceBackupArn: proof.backupArn,
    },
  };
  validateRestoredTarget({ ...ours, RestoreSummary: undefined }, accepted, source, prefix);
  assert.throws(() =>
    validateRestoredTarget(
      { ...ours, TableId: 'replacement', RestoreSummary: undefined },
      accepted,
      source,
      prefix,
    ),
  );
  for (const other of [
    source,
    { ...ours, TableId: 'recreated' },
    { ...ours, TableArn: ours.TableArn + '-other' },
    { ...ours, RestoreSummary: { SourceBackupArn: proof.backupArn + '3' } },
    { ...ours, RestoreSummary: undefined },
  ]) {
    assert.throws(() => validateRestoredTarget(other, proof, source, prefix));
  }
});
test('el ejercicio de concurrencia usa un único comando y comprueba la actualización condicional', async (t) => {
  const baseUrl = 'https://surtironda-dev.lynxpardelle.com';
  const buyer = {
    role: 'buyer',
    subject: 'subject',
    organizationId: 'qa-123456abcdef',
    accountId: 'centro',
    buyerId: 'qa-123456abcdef-buyer',
  };
  const seller = { ...buyer, role: 'seller', subject: 'user2', buyerId: null };
  const order = { id: 'sample-order', createdAt: new Date().toISOString(), totalMinor: 750 };
  const keys = new Set();
  let writes = 0,
    version = 1;
  const reply = (value, status = 200) => Response.json(value, { status });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const role = options.headers.authorization.endsWith('seller') ? 'seller' : 'buyer';
    if (url.endsWith('/session')) return reply(role === 'seller' ? seller : buyer);
    if (url.endsWith('/catalog'))
      return reply({ version: 'v1', items: [{ sku: 'CAJA-1', unitPriceMinor: 750 }] });
    if (options.method === 'POST') {
      keys.add(options.headers['idempotency-key']);
      writes++;
      return reply({ order }, writes === 1 ? 201 : 200);
    }
    if (options.method === 'PATCH') {
      if (version === 2) return reply({ error: 'VERSION_CONFLICT' }, 409);
      version = 2;
      return reply({ fulfillment: { version, status: 'accepted' } });
    }
    if (url.includes('/fulfillment/'))
      return reply({ fulfillment: { version, status: version === 1 ? 'submitted' : 'accepted' } });
    return reply({ orders: writes ? [order] : [], nextCursor: null });
  });
  const receipt = await verifyConcurrentOrders({ baseUrl, token: 'fake-buyer', identity: buyer });
  assert.equal(receipt.attempts, 20);
  assert.deepEqual([...keys], [receipt.idempotencyKey]);
  assert.equal(JSON.stringify(receipt).includes('fake-buyer'), false);
  const tracking = await verifyConcurrentFulfillment({
    baseUrl,
    token: 'fake-seller',
    identity: seller,
    orderId: order.id,
  });
  assert.deepEqual(tracking, { orderId: order.id, requests: 2, status: [200, 409], version: 2 });
});
