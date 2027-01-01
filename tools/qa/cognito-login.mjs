import assert from 'node:assert/strict';

// Never enable traces or save a storageState for real sessions.
export async function signIntoCognito(browser, {origin, issuer, email, password}) {
  const context = await browser.newContext({ locale: 'es-MX', serviceWorkers: 'block' });
  let step = 'OPEN';
  let apiStatus;
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(45_000);
    page.on('response', response => {
      if (response.url() === origin + '/api/session') apiStatus = response.status();
    });
    await context.route('**/*', route => {
      const req = route.request();
      const trusted = [origin, issuer].includes(new URL(req.url()).origin);
      return req.method() === 'POST' && !trusted ? route.abort() : route.continue();
    });
    await page.goto(origin + '/pedidos');
    step = 'START';
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await page.waitForURL(url => url.origin === issuer);
    step = 'USERNAME';
    const form = page.locator('form:visible').filter({has: page.locator('input[name="username"]:visible')}).first();
    await form.locator('input[name="username"]:visible').fill(email);
    const submit = 'button[type="submit"]:visible,input[type="submit"]:visible';
    const pass = page.locator('input[type="password"]:visible').first();
    if (!await pass.isVisible()) await form.locator(submit).first().click();
    step = 'PASSWORD';
    await pass.waitFor();
    assert.equal(new URL(page.url()).origin, issuer);
    await pass.fill(password);
    step = 'CALLBACK';
    const [session] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + '/api/session' && r.status() === 200),
      pass.locator('xpath=ancestor::form').locator(submit).first().click(),
    ]);
    step = 'SESSION_HEADER';
    const header = await session.request().headerValue('authorization');
    assert.ok(header?.startsWith('Bearer '));
    step = 'SESSION_IDENTITY';
    // Chromium can release a response body during the OAuth navigation. Verify
    // the session directly over the same origin with the observed access token.
    const verified = await fetch(origin + '/api/session', {
      headers: { authorization: header }, cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(verified.status, 200);
    const identity = await verified.json();
    step = 'WORKSPACE';
    await page.getByRole('heading', { name: 'Historial de pedidos' }).waitFor();
    return { context, page, identity, token: header.slice(7) };
  } catch (error) {
    await context.close();
    // A Playwright error may include secrets in its URL or locator action log.
    const patterns = [['DETACHED', /detached|not attached/i], ['NAVIGATION', /navigation|navigating/i],
      ['PROTOCOL', /protocol error|resource identifier/i], ['CONTEXT', /context was destroyed|target page/i],
      ['ASSERT', /assertion|falsy value/i], ['TIMEOUT', /timeout/i], ['LIFECYCLE', /document changed|frame was detached/i]];
    const reason = /net::(ERR_[A-Z_]+)/.exec(error.message)?.[1] ||
      patterns.find(([, pattern]) => pattern.test(error.message))?.[0] || 'BROWSER_ERROR';
    throw new Error('QA_LOGIN_' + step + '_' + reason + (apiStatus ? '_HTTP_' + apiStatus : ''));
  }
}
