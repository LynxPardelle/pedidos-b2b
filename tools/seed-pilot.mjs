import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as sdk from '@aws-sdk/client-dynamodb';
import { createMembershipReader, resolveMembership } from '../services/identity/memberships.mjs';
import { createHandler as createIdentityHandler } from '../services/identity/handler.mjs';
import { authorizeRequest } from '../services/shared/identity.mjs';
import { accountPartition, BusinessError } from '../services/shared/business-http.mjs';
import { createCatalogHandler, createCatalogReader } from '../services/catalog/handler.mjs';
import { createOrderRepository } from '../services/orders/repository.mjs';
import { createOrderService } from '../services/orders/service.mjs';
import { createOrdersHandler } from '../services/orders/handler.mjs';
import { createFulfillmentHandler, createFulfillmentRepository } from '../services/fulfillment/handler.mjs';

// Accept a local port, never a hostname, profile, URL, or credentials.
const port = Number(process.env.DYNAMODB_LOCAL_PORT ?? 8000);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('DYNAMODB_LOCAL_PORT debe ser un puerto válido.');
if (process.argv.slice(2).some((arg) => arg !== '--exercise'))
  throw new Error('Única opción disponible: --exercise');
const client = new sdk.DynamoDBClient({
  endpoint: 'http://127.0.0.1:' + port,
  region: 'us-east-1',
  maxAttempts: 1,
  credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' },
});
const tables = Object.fromEntries(
  ['memberships', 'catalog', 'orders', 'fulfillment'].map((name) => [name, 'SurtiRonda-local-' + name]),
);
const buyer = {
  subject: 'demo-buyer',
  organizationId: 'demo-norte',
  accountId: 'demo-mayoreo',
  buyerId: 'demo-uno',
  role: 'buyer',
};
const seller = { ...buyer, subject: 'demo-seller', role: 'seller', buyerId: null };
const external = { ...buyer, subject: 'demo-external', organizationId: 'demo-sur' };
const products = {
  version: 'demo-1',
  currency: 'MXN',
  items: [
    { sku: 'KIT-A', name: 'Kit de muestra', unitPriceMinor: 1250, available: true },
    { sku: 'CAJA-B', name: 'Caja de muestra', unitPriceMinor: 7300, available: true },
  ],
};

async function ensureTable(TableName) {
  try {
    await client.send(
      new sdk.CreateTableCommand({
        TableName,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'PK', AttributeType: 'S' },
          { AttributeName: 'SK', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'PK', KeyType: 'HASH' },
          { AttributeName: 'SK', KeyType: 'RANGE' },
        ],
      }),
    );
  } catch (error) {
    if (error.name !== 'ResourceInUseException') throw error;
  }
  await sdk.waitUntilTableExists({ client, maxWaitTime: 30, minDelay: 1, maxDelay: 2 }, { TableName });
}

async function seedRow(table, attributes) {
  const Item = Object.fromEntries(Object.entries(attributes).map(([k, value]) => [k, { S: value }]));
  try {
    await client.send(
      new sdk.PutItemCommand({ TableName: table, Item, ConditionExpression: 'attribute_not_exists(PK)' }),
    );
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
  }
}

async function prepare() {
  for (const table of Object.values(tables)) await ensureTable(table);
  for (const person of [buyer, seller, external]) {
    await seedRow(tables.memberships, {
      PK: 'SUB#' + person.subject,
      SK: accountPartition(person),
      role: person.role,
      status: 'active',
      organizationId: person.organizationId,
      accountId: person.accountId,
      ...(person.buyerId ? { buyerId: person.buyerId } : {}),
    });
  }
  await seedRow(tables.catalog, {
    PK: accountPartition(buyer),
    SK: 'CATALOG',
    data: JSON.stringify(products),
  });
  console.log('Datos del piloto disponibles en 127.0.0.1:%d (%s).', port, Object.values(tables).join(', '));
}

// These Gateway events exist only inside this local process. The deployed handlers
// receive verified JWT claims from API Gateway and invoke adjacent services by IAM.
function event(method, route, person, extra = {}) {
  const context = { http: { method } };
  if (person)
    context.authorizer = {
      jwt: { scopes: ['openid'], claims: { sub: person.subject, token_use: 'access' } },
    };
  return { requestContext: context, routeKey: method + ' ' + route, ...extra };
}
async function decode(promise, expected) {
  const result = await promise;
  const value = JSON.parse(result.body);
  assert.equal(result.statusCode, expected, JSON.stringify(value));
  return value;
}
async function internal(promise) {
  const result = await promise;
  const value = JSON.parse(result.body);
  if (result.statusCode !== 200) throw new BusinessError(result.statusCode, value.error);
  return value;
}

async function exercise() {
  const reader = createMembershipReader(client, tables.memberships, sdk);
  const resolve = (sub) => resolveMembership(sub, reader);
  const authorize = (evt, options) => authorizeRequest(evt, { ...options, resolve });
  const session = createIdentityHandler(resolve);
  const catalog = createCatalogHandler({
    authorize,
    readCatalog: createCatalogReader(client, tables.catalog, sdk),
  });
  const orders = createOrdersHandler({
    authorize,
    service: createOrderService({
      repository: createOrderRepository(client, tables.orders, sdk),
      loadCatalog: (access) => internal(catalog({ operation: 'readAccountCatalog', access })),
    }),
  });
  const fulfillment = createFulfillmentHandler({
    authorize,
    repository: createFulfillmentRepository(client, tables.fulfillment, sdk),
    loadOrder: async (access, orderId) =>
      (await internal(orders({ operation: 'readAuthorizedOrder', access, orderId }))).order,
  });
  await decode(session(event('GET', '/api/session')), 401);
  assert.equal((await decode(session(event('GET', '/api/session', buyer)), 200)).buyerId, buyer.buyerId);
  const available = await decode(catalog(event('GET', '/api/catalog', buyer)), 200);
  await decode(catalog(event('GET', '/api/catalog', external)), 404);
  const sku = 'KIT-A';
  const product = available.items.find((item) => item.sku === sku);
  assert.ok(product, 'El catálogo del piloto requiere KIT-A disponible');
  const command = { catalogVersion: available.version, lines: [{ sku, quantity: 2 }] };
  const key = randomUUID();
  const confirmation = event('POST', '/api/orders', buyer, {
    body: JSON.stringify(command),
    headers: { 'idempotency-key': key },
  });
  const { order } = await decode(orders(confirmation), 201);
  assert.equal(order.totalMinor, 2 * product.unitPriceMinor);
  assert.deepEqual((await decode(orders(confirmation), 200)).order, order);
  const route = '/api/fulfillment/{orderId}';
  const params = { pathParameters: { orderId: order.id } };
  await decode(orders(event('GET', '/api/orders/{orderId}', external, params)), 404);
  await decode(fulfillment(event('GET', route, external, params)), 404);
  assert.ok(
    (await decode(orders(event('GET', '/api/orders', buyer)), 200)).orders.some(
      (value) => value.id === order.id,
    ),
  );
  const patch = (person, body) =>
    fulfillment(event('PATCH', route, person, { ...params, body: JSON.stringify(body) }));
  const accept = { expectedVersion: 1, status: 'accepted' };
  await decode(patch(buyer, accept), 403);
  await decode(patch(seller, accept), 200);
  await decode(patch(seller, accept), 409);
  await decode(
    patch(seller, {
      expectedVersion: 2,
      status: 'partially_fulfilled',
      lines: [{ sku, fulfilledQuantity: 1 }],
    }),
    200,
  );
  assert.equal(
    (await decode(fulfillment(event('GET', route, buyer, params)), 200)).fulfillment.status,
    'partially_fulfilled',
  );
  await decode(
    patch(seller, { expectedVersion: 3, status: 'fulfilled', lines: [{ sku, fulfilledQuantity: 2 }] }),
    200,
  );
  assert.equal(
    (await decode(fulfillment(event('GET', route, buyer, params)), 200)).fulfillment.status,
    'fulfilled',
  );
  console.log(
    'Pedido sintético %s confirmado y surtido; reintento, roles y aislamiento verificados.',
    order.id,
  );
}

try {
  await prepare();
  if (process.argv.includes('--exercise')) await exercise();
} finally {
  client.destroy();
}
