import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { signIntoCognito } from './cognito-login.mjs';
import { verifyConcurrentFulfillment, verifyConcurrentOrders } from '../ops/concurrency.mjs';

const [stage, region, receiptPath] = process.argv.slice(2);
if (!['development', 'testing', 'production'].includes(stage) || !region || !receiptPath || process.argv.length !== 5) {
  throw new Error('Uso: node tools/qa/cloud-beta.mjs development|testing|production REGION RECIBO_NUEVO.json');
}
const run = randomBytes(6).toString('hex');
const expectedHost = { development: 'surtironda-dev', testing: 'surtironda-testing', production: 'surtironda' }[stage]
  + '.lynxpardelle.com';
const origin = 'https://' + expectedHost;
const receipt = { stage, region, run, host: expectedHost, startedAt: new Date().toISOString(), checks: [] };
// Reserve a fresh receipt before writes. Never include credentials, full responses or browser state.
await writeFile(receiptPath, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
const saveReceipt = () => writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
let phase = 'preflight';
let preparationStarted = false;
let browser;
const phases = async (name, action) => {
  phase = name;
  const result = await action();
  receipt.checks.push(name);
  await saveReceipt();
  console.log('%s: %s', stage, name);
  return result;
};

function fixtures(action, data = {}) {
  const helper = fileURLToPath(new URL('./cloud-fixtures.py', import.meta.url));
  const child = spawn(process.env.QA_PYTHON || (process.platform === 'win32' ? 'py' : 'python3'), [helper],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.once('error', () => reject(new Error('FIXTURE_PYTHON')));
    child.once('close', code => {
      try {
        const value = JSON.parse(output);
        if (code === 0) return resolve(value);
        reject(new Error('FIXTURE_' + String(value.error).replace(/[^A-Za-z0-9_]/g, '').slice(0, 70)));
      } catch { reject(new Error('FIXTURE_PROCESS')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ stage, region, run, action, ...data }));
  });
}

async function publicJson(path) {
  const response = await fetch(origin + path, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  assert.equal(response.status, 200);
  return response.json();
}

async function login(actor, password, issuer) {
  const result = await signIntoCognito(browser, {
    origin, issuer, email: 'qa.' + run + '.' + actor + '@example.invalid', password,
  });
  const { identity } = result;
  const suffix = actor === 'external' ? '-external' : '';
  assert.equal(identity.organizationId, 'qa-' + run + suffix);
  assert.equal(identity.accountId, actor === 'external' ? 'externa' : 'centro');
  assert.equal(identity.role, actor === 'seller' ? 'seller' : 'buyer');
  return result;
}

async function api(session, path) {
  return fetch(origin + path, { headers: { authorization: 'Bearer ' + session.token },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000) });
}

try {
  const cfg = await phases('ambiente y configuración pública', async () => {
    const [stack, health, config] = await Promise.all([
      fixtures('inspect'), publicJson('/api/health'), publicJson('/auth-config.json'),
    ]);
    assert.equal(stack.host, expectedHost);
    assert.equal(health.stage, stage);
    assert.equal(health.service, 'surtironda');
    assert.equal(stack.issuer, config.issuerOrigin);
    assert.equal(stack.clientId, config.clientId);
    const issuer = new URL(stack.issuer);
    assert.equal(issuer.origin, stack.issuer);
    assert.equal(issuer.protocol, 'https:');
    assert.ok(issuer.hostname.endsWith('.auth.' + region + '.amazoncognito.com'));
    const guest = await fetch(origin + '/api/session', { redirect: 'error' });
    assert.equal(guest.status, 401);
    return stack;
  });
  browser = await chromium.launch();
  const passwords = Object.fromEntries(['buyer', 'seller', 'external'].map(actor =>
    [actor, 'Sr1!' + randomBytes(28).toString('base64url')]));
  preparationStarted = true;
  await phases('cuentas y catálogo sintéticos', () => fixtures('prepare', { passwords }));
  const buyer = await phases('login Cognito comprador', () => login('buyer', passwords.buyer, cfg.issuer));
  const seller = await phases('login Cognito vendedor', () => login('seller', passwords.seller, cfg.issuer));
  const external = await phases('login Cognito comprador externo', () => login('external', passwords.external, cfg.issuer));
  await phases('catálogos separados e historial inicial', async () => {
    for (const [who, price] of [[buyer, 1200], [external, 4800]]) {
      const catalog = await api(who, '/api/catalog');
      assert.equal(catalog.status, 200);
      assert.equal((await catalog.json()).items[0].unitPriceMinor, price);
      const history = await api(who, '/api/orders');
      assert.equal(history.status, 200);
      assert.equal((await history.json()).orders.length, 0);
    }
  });
  if (stage !== 'production') {
    const detail = buyer.page.getByRole('region', { name: 'Detalle del pedido' });
    const confirm = buyer.page.getByRole('button', { name: 'Confirmar pedido' });
    const first = await phases('confirmación y reintento del pedido', async () => {
      await buyer.page.getByRole('spinbutton', { name: 'Cantidad de Caja de prueba' }).fill('2');
      let firstResponseStatus;
      await buyer.page.route(origin + '/api/orders', async route => {
        if (route.request().method() !== 'POST' || firstResponseStatus) return route.continue();
        const response = await route.fetch();
        firstResponseStatus = response.status();
        await route.abort('failed');
      });
      await confirm.click();
      await buyer.page.getByRole('button', { name: 'Reintentar confirmación' }).click();
      await detail.getByText(/Total confirmado.*24[.,]00/).waitFor();
      assert.equal(firstResponseStatus, 201);
      const history = await (await api(buyer, '/api/orders')).json();
      assert.equal(history.orders.length, 1);
      return history.orders[0];
    });
    await phases('recompra con precio nuevo e histórico conservado', async () => {
      await fixtures('reprice');
      await buyer.page.getByRole('button', { name: 'Repetir pedido' }).click();
      await buyer.page.getByRole('region', { name: 'Preparar pedido' }).getByText(/Total.*31[.,]00/).waitFor();
      await confirm.click();
      await detail.getByText(/Total confirmado.*31[.,]00/).waitFor();
      const history = await (await api(buyer, '/api/orders')).json();
      assert.deepEqual(history.orders.map(o => o.totalMinor).sort((a, b) => a - b), [2400, 3100]);
      assert.equal(history.orders.find(o => o.id === first.id)?.totalMinor, 2400);
    });
    await phases('aislamiento del pedido de prueba', async () => {
      const key = encodeURIComponent(first.id);
      for (const path of ['/api/orders/', '/api/fulfillment/']) assert.equal((await api(external, path + key)).status, 404);
    });
    await phases('surtido parcial y completo desde sesiones independientes', async () => {
      await seller.page.getByRole('button', { name: 'Actualizar datos' }).click();
      await seller.page.locator('.order').filter({ hasText: first.id }).getByRole('button', { name: 'Ver detalle' }).click();
      await seller.page.getByRole('button', { name: 'Aceptar pedido' }).click();
      const qty = seller.page.getByRole('spinbutton', { name: 'Total surtido de CAJA-1' });
      for (const [value, status] of [['1', /Surtido parcial/], ['2', /Surtido completo/]]) {
        await qty.fill(value);
        await seller.page.getByRole('button', { name: 'Guardar cantidades surtidas' }).click();
        await seller.page.getByRole('heading', { name: status }).waitFor();
        await buyer.page.locator('.order').filter({ hasText: first.id }).getByRole('button', { name: 'Ver detalle' }).click();
        await buyer.page.getByText(value + ' de 2 unidades surtidas').waitFor();
      }
    });
    await phases('confirmaciones concurrentes de un pedido sintético', async () => {
      receipt.concurrency = await verifyConcurrentOrders({
        baseUrl: origin, token: buyer.token, identity: buyer.identity, sku: 'CAJA-1',
      });
    });
    await phases('surtido concurrente contra la misma versión', async () => {
      receipt.concurrentFulfillment = await verifyConcurrentFulfillment({
        baseUrl: origin, token: seller.token, identity: seller.identity, orderId: receipt.concurrency.orderId,
      });
    });
    await phases('revocación con el mismo token', async () => {
      await fixtures('revoke');
      assert.equal((await api(buyer, '/api/session')).status, 403);
      assert.equal((await api(buyer, '/api/orders')).status, 403);
      assert.equal((await api(seller, '/api/session')).status, 200);
    });
  }
  receipt.result = 'passed';
} catch (error) {
  // Playwright call logs can include typed values and OAuth callback parameters.
  // Report only our phase and standardized error codes.
  receipt.result = 'failed';
  receipt.failedPhase = phase;
  receipt.error = /^(FIXTURE|QA_LOGIN)_[a-zA-Z0-9_]+$/.test(error?.message) ? error.message : error?.name || 'Error';
  console.error('%s: %s (%s)', stage, phase, receipt.error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (preparationStarted) {
    try { await fixtures('cleanup'); receipt.cleaned = true; }
    catch { receipt.cleaned = false; console.error('Revisar limpieza de QA para el run %s', run); process.exitCode = 1; }
  }
  receipt.finishedAt = new Date().toISOString();
  await saveReceipt();
}
