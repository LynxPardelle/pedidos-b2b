import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as sdk from '@aws-sdk/client-dynamodb';
import { createOrderRepository } from '../../services/orders/repository.mjs';
import { createOrderService } from '../../services/orders/service.mjs';
import { createFulfillmentRepository, initialState, advance } from '../../services/fulfillment/handler.mjs';

// Disposable tables and credentials. Never connect this suite to an AWS endpoint.
const port = Number(process.env.DYNAMODB_LOCAL_PORT ?? 8000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local port');
const client = new sdk.DynamoDBClient({ endpoint: 'http://127.0.0.1:' + port, region: 'us-east-1',
  credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });

test('20 confirmations persist one snapshot; two fulfillment writes accept one version', async t => {
  const namespace = 'SurtiRonda-' + randomUUID();
  const makeTable = async suffix => {
    const TableName = namespace + '-' + suffix;
    await client.send(new sdk.CreateTableCommand({ TableName, BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'PK', AttributeType: 'S' }, { AttributeName: 'SK', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' }, { AttributeName: 'SK', KeyType: 'RANGE' }] }));
    t.after(() => client.send(new sdk.DeleteTableCommand({ TableName })));
    await sdk.waitUntilTableExists({ client, maxWaitTime: 30, minDelay: 1, maxDelay: 2 }, { TableName });
    return TableName;
  };
  const orders = await makeTable('orders');
  const fulfillment = await makeTable('fulfillment');
  let catalog = { version: 'v1', currency: 'MXN', items: [{sku:'CAJA', unitPriceMinor: 500}] };
  const repository = createOrderRepository(client, orders, sdk);
  const service = createOrderService({ repository, loadCatalog: async () => catalog });
  const access = { role: 'buyer', organizationId: 'org-demo', accountId: 'account-demo', buyerId: 'buyer-demo' };
  const request = { catalogVersion:'v1', lines:[{sku:'CAJA', quantity:3}] };
  const results = await Promise.all(Array.from({length:20}, () => service.confirm(access, request, 'one')));
  const first = results[0].order;
  assert.equal(new Set(results.map(result => result.order.id)).size, 1);
  assert.equal(results.filter(result => !result.replayed).length, 1);
  assert.equal((await client.send(new sdk.ScanCommand({TableName:orders, Select:'COUNT'}))).Count, 2);
  catalog = { ...catalog, version: 'v2', items:[{sku:'CAJA',unitPriceMinor:600}] };
  assert.equal((await service.confirm(access, request, 'one')).order.totalMinor, 1500);
  await assert.rejects(service.confirm(access, request, 'two'), e => e.code === 'CATALOG_CHANGED');
  const second = await service.confirm(access, {...request, catalogVersion:'v2'}, 'two');
  assert.equal(second.order.totalMinor, 1800);
  assert.equal((await service.get(access, first.id)).totalMinor, 1500);
  await assert.rejects(service.get({...access, organizationId:'another'}, first.id), e => e.statusCode === 404);
  const store = createFulfillmentRepository(client, fulfillment, sdk);
  const accepted = advance(initialState(first), {status:'accepted', expectedVersion:1});
  const writes = await Promise.allSettled([store.save(access,1,accepted), store.save(access,1,accepted)]);
  assert.equal(writes.filter(w => w.status === 'fulfilled').length, 1);
  assert.equal((await store.get(access, first.id)).version, 2);
});
