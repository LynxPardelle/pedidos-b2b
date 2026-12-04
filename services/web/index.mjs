import { readFile } from 'node:fs/promises';
import { reqHandler } from './server/server.mjs';

// Only assets emitted by the Angular browser build may be served by this origin.
const assets = new Set(JSON.parse(await readFile(new URL('./public-assets.json', import.meta.url), 'utf8')));
const types = { js: 'text/javascript', css: 'text/css', ico: 'image/x-icon', svg: 'image/svg+xml',
  png: 'image/png', webp: 'image/webp', woff2: 'font/woff2', txt: 'text/plain' };
const defaults = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff' };

export async function handler(event) {
  const method = event.requestContext?.http?.method;
  const reply = (statusCode, body, headers = {}, isBase64Encoded = false) => ({
    statusCode, headers: { ...defaults, ...headers }, body: method === 'HEAD' ? '' : body, isBase64Encoded,
  });
  if (method !== 'GET' && method !== 'HEAD') return reply(405, '', { allow: 'GET, HEAD' });
  const path = event.rawPath;
  if (path === '/auth-config.json') {
    const { COGNITO_DOMAIN: issuerOrigin, COGNITO_CLIENT_ID: clientId } = process.env;
    return issuerOrigin && clientId
      ? reply(200, JSON.stringify({ issuerOrigin, clientId }), { 'content-type': 'application/json' })
      : reply(503, '', {});
  }
  if (assets.has(path)) {
    const bytes = await readFile(new URL('./browser' + path, import.meta.url));
    const hashed = /[-.][a-z0-9]{8}\.(js|css)$/i.test(path);
    return reply(200, bytes.toString('base64'), {
      'content-type': types[path.split('.').pop()] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    }, true);
  }
  if (!['/', '/pedidos', '/pedidos/'].includes(path)) return reply(404, '');
  // OAuth parameters stay in the user's browser. HTML is always rendered as a guest.
  const request = new Request(new URL(path, process.env.PUBLIC_ORIGIN));
  const response = await reqHandler(request);
  if (!response) return reply(404, '');
  return reply(response.status, await response.text(), { 'content-type': 'text/html; charset=utf-8' });
}
