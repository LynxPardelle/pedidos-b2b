import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
import { startSyntheticApp } from './synthetic-app.mjs';

const app = await startSyntheticApp();
let browser;
const browserErrors = [];

async function signIn(role) {
  const context = await browser.newContext({ locale: 'es-MX' });
  const page = await context.newPage();
  page.on('pageerror', error => browserErrors.push(error.message));
  let challenge;
  let issued = false;
  // The test impersonates the external OAuth provider at a reserved domain.
  // The actual Angular client still performs the code flow and PKCE exchange.
  await context.route(app.issuer + '/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/oauth2/authorize') {
      assert.equal(url.searchParams.get('redirect_uri'), app.origin + '/pedidos');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      challenge = url.searchParams.get('code_challenge');
      assert.ok(challenge);
      const callback = new URL('/pedidos', app.origin);
      callback.searchParams.set('code', role + '-synthetic-code');
      callback.searchParams.set('state', url.searchParams.get('state'));
      await route.fulfill({ status: 302, headers: { location: callback.href } });
      return;
    }
    assert.equal(url.pathname, '/oauth2/token');
    const headers = { 'access-control-allow-origin': app.origin, 'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type,cache-control,pragma' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const form = new URLSearchParams(request.postData());
    assert.equal(issued, false);
    assert.equal(form.get('code'), role + '-synthetic-code');
    assert.equal(form.get('client_id'), 'synthetic-client');
    assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), challenge);
    issued = true;
    await route.fulfill({ headers, json: { access_token: app.issue(role), token_type: 'Bearer' } });
  });
  await page.goto(app.origin + '/pedidos');
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.getByRole('heading', { name: 'Historial de pedidos' }).waitFor();
  assert.equal(issued, true);
  return page;
}

try {
  browser = await chromium.launch();
  const buyer = await signIn('buyer');
  const product = buyer.getByRole('spinbutton', { name: 'Cantidad de Caja de prueba' });
  await product.fill('2');
  const confirm = buyer.getByRole('button', { name: 'Confirmar pedido' });
  // The backend accepts the order but the buyer loses the first response.
  let lost = false;
  await buyer.route('**/api/orders', async route => {
    if (route.request().method() !== 'POST' || lost) return route.continue();
    lost = true;
    const result = await route.fetch();
    assert.equal(result.status(), 201);
    await route.abort('failed');
  });
  await confirm.click();
  await buyer.getByRole('button', { name: 'Reintentar confirmación' }).click();
  const detail = buyer.getByRole('region', { name: 'Detalle del pedido' });
  await detail.getByText(/Total confirmado.*24[.,]00/).waitFor();
  assert.equal(app.orders.size, 1);
  const first = [...app.orders.values()][0];
  assert.equal(first.totalMinor, 2400);

  app.catalog.version = '2';
  app.catalog.items[0].unitPriceMinor = 1550;
  await buyer.getByRole('button', { name: 'Repetir pedido' }).click();
  await buyer.getByRole('region', { name: 'Preparar pedido' }).getByText(/Total.*31[.,]00/).waitFor();
  await confirm.click();
  await detail.getByText(/Total confirmado.*31[.,]00/).waitFor();
  assert.deepEqual([...app.orders.values()].map(order => order.totalMinor), [2400, 3100]);

  const seller = await signIn('seller');
  const sellerRow = seller.locator('.order').filter({ hasText: first.id });
  await sellerRow.getByRole('button', { name: 'Ver detalle' }).click();
  await seller.getByRole('button', { name: 'Aceptar pedido' }).click();
  const delivered = seller.getByRole('spinbutton', { name: 'Total surtido de CAJA-1' });
  await delivered.fill('1');
  await seller.getByRole('button', { name: 'Guardar cantidades surtidas' }).click();
  await seller.getByRole('heading', { name: /Surtido parcial/ }).waitFor();
  const firstRow = buyer.locator('.order').filter({ hasText: first.id });
  await firstRow.getByRole('button', { name: 'Ver detalle' }).click();
  await buyer.getByText('1 de 2 unidades surtidas').waitFor();
  await delivered.fill('2');
  await seller.getByRole('button', { name: 'Guardar cantidades surtidas' }).click();
  await seller.getByRole('heading', { name: /Surtido completo/ }).waitFor();
  await buyer.getByRole('button', { name: 'Actualizar datos' }).click();
  await buyer.getByText('2 de 2 unidades surtidas').waitFor();
  assert.deepEqual(browserErrors, []);
  console.log('Angular SSR en Chromium: acceso PKCE sintético, confirmación con respuesta perdida, recompra con precio actualizado e historial intacto, surtido parcial y completo verificados entre dos sesiones.');
} finally {
  await browser?.close();
  await app.close();
}
