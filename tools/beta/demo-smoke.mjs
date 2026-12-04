import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { signIntoCognito } from '../qa/cognito-login.mjs';

const [region, awsAccount, stage = 'production'] = process.argv.slice(2);
const hosts = { production: 'surtironda.lynxpardelle.com', testing: 'surtironda-testing.lynxpardelle.com' };
if (process.argv.length > 5 || !Object.hasOwn(hosts, stage) || !/^[a-z]{2}(-[a-z0-9]+)+-\d+$/.test(region) || !/^\d{12}$/.test(awsAccount)) {
  throw new Error('Uso: node tools/beta/demo-smoke.mjs REGION CUENTA_AWS [testing|production]');
}
const origin = 'https://' + hosts[stage];
function query(service, op, options) {
  const args = [service, op, ...options, '--region', region, '--no-cli-pager', '--output', 'json'];
  return JSON.parse(execFileSync('aws', args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore','pipe','pipe'] }));
}
let phase = 'configuración';
let browser;
try {
  const stack = query('cloudformation','describe-stacks',['--stack-name','surtironda-' + stage]).Stacks[0];
  const ids = stack.StackId.split(':');
  const out = Object.fromEntries(stack.Outputs.map(o => [o.OutputKey,o.OutputValue]));
  if (ids[3] !== region || ids[4] !== awsAccount || out.Stage !== stage) throw new Error();
  const cfg = await fetch(origin + '/auth-config.json', {redirect:'error',signal:AbortSignal.timeout(20000)}).then(r => r.json());
  if (cfg.issuerOrigin !== out.CognitoDomain || cfg.clientId !== out.CognitoClientId || !cfg.issuerOrigin.startsWith('https://')) throw new Error();
  const org = 'demo-' + createHash('sha256').update(stack.StackId).digest('hex').slice(0,20);
  if (process.env.DEBUG || process.env.PWDEBUG) throw new Error('Desactiva el registro de Playwright');
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch();
  for (const role of ['buyer','seller']) {
    phase = 'acceso de ' + role;
    const path = '/surtironda/' + stage + '/beta-demo/' + role;
    const parameter = query('ssm','get-parameter',['--name',path,'--with-decryption']).Parameter;
    const actor = JSON.parse(parameter.Value);
    if (parameter.Type !== 'SecureString' || actor.owner !== 'surtironda-owner-demo-v1' || actor.role !== role ||
      actor.stack !== stack.StackId || actor.pool !== out.UserPoolId || actor.url !== origin + '/pedidos' ||
      !/^[0-9a-f]{32}$/.test(actor.nonce) || actor.email !== 'demo.' + role + '.' + actor.nonce + '@example.invalid') throw new Error();
    const user = await signIntoCognito(browser, {origin,issuer:cfg.issuerOrigin,email:actor.email,password:actor.password});
    if (user.identity.role !== role || user.identity.organizationId !== org || user.identity.accountId !== 'demostracion') throw new Error();
    if (role === 'buyer') await user.page.getByRole('spinbutton', {name:'Cantidad de Caja de muestra'}).waitFor();
    else await user.page.getByRole('heading',{name:'Pedidos de la cuenta'}).waitFor();
    await user.context.close();
    console.log('Acceso verificado mediante la interfaz:', role);
  }
} catch {
  // Do not expose Playwright diagnostics or SDK data containing credentials.
  console.error('No se completó el acceso de demostración en la fase de ' + phase + '.');
  process.exitCode = 1;
} finally { await browser?.close(); }
