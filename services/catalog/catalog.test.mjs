import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCatalogHandler } from './handler.mjs';
import { accountPartition } from '../shared/business-http.mjs';
import { authorizeRequest } from '../shared/identity.mjs';

const identity = {
  organizationId: 'sample-org',
  accountId: 'a',
  role: 'buyer',
  subject: 'sample-user',
  buyerId: 'b',
};
const snapshot = {
  version: 'v1',
  currency: 'MXN',
  items: [
    { sku: 'demo', name: 'Demo', unitPriceMinor: 125, available: true },
    { sku: 'retired', name: 'Retired', unitPriceMinor: 300, available: false },
  ],
};
test('catálogo usa la membresía activa, aunque el navegador envíe otra cuenta y organización', async () => {
  const service = createCatalogHandler({
    authorize: (event, opts) => authorizeRequest(event, { ...opts, resolve: async () => identity }),
    readCatalog: async (access) => {
      assert.equal(accountPartition(access), 'ORG#sample-org#ACCOUNT#a');
      return snapshot;
    },
  });
  const response = await service({
    requestContext: {
      authorizer: { jwt: { claims: { sub: identity.subject, token_use: 'access' }, scopes: ['openid'] } },
    },
    queryStringParameters: { organizationId: 'other' },
    body: '{"accountId":"other"}',
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    version: 'v1',
    currency: 'MXN',
    items: [{ sku: 'demo', name: 'Demo', unitPriceMinor: 125 }],
  });
});
test('HTTP sin access token no entra en el contrato privado entre servicios', async () => {
  let called = false;
  const service = createCatalogHandler({
    readCatalog: async () => {
      called = true;
    },
  });
  const response = await service({ requestContext: {}, operation: 'readAccountCatalog', access: identity });
  assert.equal(response.statusCode, 401);
  assert.equal(called, false);
});
