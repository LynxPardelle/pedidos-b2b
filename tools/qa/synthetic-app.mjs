// Browser QA only: a loopback gateway, two synthetic memberships and in-memory repositories.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { handler as render } from '../../web/dist/lambda/index.mjs';
import { handler as health } from '../../services/health/index.mjs';
import { createHandler as createSession } from '../../services/identity/handler.mjs';
import { resolveMembership } from '../../services/identity/memberships.mjs';
import { authorizeRequest } from '../../services/shared/identity.mjs';
import { createCatalogHandler, publicCatalog } from '../../services/catalog/handler.mjs';
import { createOrdersHandler } from '../../services/orders/handler.mjs';
import { createOrderService } from '../../services/orders/service.mjs';
import { createFulfillmentHandler } from '../../services/fulfillment/handler.mjs';

export async function startSyntheticApp() {
  const issuer = 'https://cognito-synthetic.invalid';
  Object.assign(process.env, {
    PUBLIC_ORIGIN: 'https://surtironda-dev.lynxpardelle.com', COGNITO_DOMAIN: issuer,
    COGNITO_CLIENT_ID: 'synthetic-client', PRODUCT_SLUG: 'surtironda', STAGE: 'development',
  });
  const tokens = new Map();
  const orders = new Map();
  const replays = new Map();
  const progress = new Map();
  const catalog = { version: '1', currency: 'MXN', items: [
    { sku: 'CAJA-1', name: 'Caja de prueba', unitPriceMinor: 1200, available: true },
  ] };
  const resolve = subject => resolveMembership(subject, () =>
    ['buyer', 'seller'].includes(subject) ? [{
      PK: 'SUB#' + subject, SK: 'ORG#demo#ACCOUNT#centro', status: 'active', role: subject,
      organizationId: 'demo', accountId: 'centro', buyerId: subject === 'buyer' ? 'qa-buyer' : null,
    }] : []);
  const authorize = (event, options) => authorizeRequest(event, { ...options, resolve });
  const session = createSession(resolve);
  const listCatalog = createCatalogHandler({ authorize, readCatalog: async () => catalog });
  const service = createOrderService({
    repository: {
      findReplay: async (_, key) => replays.get(key),
      get: async (_, id) => orders.get(id),
      list: async () => ({ orders: [...orders.values()].reverse(), nextCursor: null }),
      insert: async (_, key, requestHash, order) => {
        replays.set(key, { requestHash, order });
        orders.set(order.id, order);
      },
    },
    loadCatalog: async () => publicCatalog(catalog),
  });
  const handleOrders = createOrdersHandler({ authorize, service });
  const handleFulfillment = createFulfillmentHandler({
    authorize, loadOrder: service.get,
    repository: {
      get: async (_, id) => progress.get(id),
      save: async (_, expectedVersion, state) => {
        if ((progress.get(state.orderId)?.version ?? 1) !== expectedVersion) throw new Error('QA version conflict');
        progress.set(state.orderId, state);
      },
    },
  });
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const subject = tokens.get(req.headers.authorization);
      const route = path.replace(/^(\/api\/(?:orders|fulfillment))\/[^/]+$/, '$1/{orderId}');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = {
        rawPath: path, rawQueryString: url.search.slice(1), headers: req.headers,
        routeKey: req.method + ' ' + route, pathParameters: { orderId: path.split('/').at(-1) },
        queryStringParameters: Object.fromEntries(url.searchParams), body: Buffer.concat(chunks).toString(),
        requestContext: { http: { method: req.method },
          authorizer: subject ? { jwt: { scopes: ['openid'], claims: { sub: subject, token_use: 'access' } } } : undefined },
      };
      const handler = {
        '/api/health': health, '/api/session': session, '/api/catalog': listCatalog,
        '/api/orders': handleOrders, '/api/orders/{orderId}': handleOrders,
        '/api/fulfillment/{orderId}': handleFulfillment,
      }[route] ?? render;
      const result = await handler(event);
      res.writeHead(result.statusCode, result.headers);
      res.end(result.isBase64Encoded ? Buffer.from(result.body, 'base64') : result.body);
    } catch (error) {
      res.writeHead(500);
      res.end('QA gateway failed');
      console.error(error);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port, issuer, orders, catalog,
    issue(role) { const token = randomUUID(); tokens.set('Bearer ' + token, role); return token; },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
