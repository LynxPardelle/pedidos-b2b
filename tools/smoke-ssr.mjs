import assert from 'node:assert/strict';
import { handler } from '../web/dist/lambda/index.mjs';

process.env.PUBLIC_ORIGIN = 'https://surtironda-dev.lynxpardelle.com';
process.env.COGNITO_DOMAIN = 'https://test.example.invalid';
process.env.COGNITO_CLIENT_ID = 'synthetic-local';
const request = (path, method = 'GET') => handler({
  rawPath: path, rawQueryString: 'code=oauth-synthetic', requestContext: { http: { method } },
});
for (const path of ['/', '/pedidos']) {
  const response = await request(path);
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /<app-root[^>]*>[\s\S]+<\/app-root>/);
  assert.match(response.body, /SurtiRonda/i);
  assert.doesNotMatch(response.body, /oauth-synthetic/);
  assert.equal(response.headers['cache-control'], 'no-store');
  const script = response.body.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(script);
  const asset = await request('/' + script.replace(/^\//, ''));
  assert.equal(asset.statusCode, 200);
  assert.match(asset.headers['content-type'], /javascript/);
  assert.ok(Buffer.from(asset.body, 'base64').length > 0);
}
assert.deepEqual(JSON.parse((await request('/auth-config.json')).body), {
  issuerOrigin: process.env.COGNITO_DOMAIN, clientId: process.env.COGNITO_CLIENT_ID,
});
assert.equal((await request('/', 'HEAD')).body, '');
assert.equal((await request('/', 'POST')).statusCode, 405);
assert.equal((await request('/api/orders')).statusCode, 404);
assert.equal((await request('/missing.js')).statusCode, 404);
console.log('HTML SSR, callback, bundle público, config y separación de API verificados.');
