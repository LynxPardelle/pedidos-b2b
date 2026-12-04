import assert from 'node:assert/strict';

// Never enable traces or save a storageState for real sessions.
export async function signIntoCognito(browser, {origin, issuer, email, password}) {
  const context = await browser.newContext({ locale: 'es-MX', serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(45_000);
    await context.route('**/*', route => {
      const req = route.request();
      const trusted = [origin, issuer].includes(new URL(req.url()).origin);
      return req.method() === 'POST' && !trusted ? route.abort() : route.continue();
    });
    await page.goto(origin + '/pedidos');
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await page.waitForURL(url => url.origin === issuer);
    const form = page.locator('form:visible').filter({has: page.locator('input[name="username"]:visible')}).first();
    await form.locator('input[name="username"]:visible').fill(email);
    const submit = 'button[type="submit"]:visible,input[type="submit"]:visible';
    const pass = page.locator('input[type="password"]:visible').first();
    if (!await pass.isVisible()) await form.locator(submit).first().click();
    await pass.waitFor();
    assert.equal(new URL(page.url()).origin, issuer);
    await pass.fill(password);
    const [session] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + '/api/session' && r.status() === 200),
      pass.locator('xpath=ancestor::form').locator(submit).first().click(),
    ]);
    const header = await session.request().headerValue('authorization');
    assert.ok(header?.startsWith('Bearer '));
    const identity = await session.json();
    await page.getByRole('heading', { name: 'Historial de pedidos' }).waitFor();
    return { context, page, identity, token: header.slice(7) };
  } catch (error) { await context.close(); throw error; }
}
