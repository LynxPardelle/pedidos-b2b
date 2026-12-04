import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Auth } from './auth';

const config = { issuerOrigin: 'https://cognito.example.test', clientId: 'demo-public-client' };
let auth: Auth;
let http: HttpTestingController;
beforeEach(() => {
  TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
  auth = TestBed.inject(Auth);
  http = TestBed.inject(HttpTestingController);
  sessionStorage.setItem('surtironda.pkce', JSON.stringify({ config, state: 'demo-state', verifier: 'demo-verifier', started: Date.now() }));
});
afterEach(() => { http.verify(); history.replaceState(null, '', '/'); sessionStorage.clear(); });

it('elimina el código de la URL y rechaza un callback ajeno antes del canje', async () => {
  history.replaceState(null, '', '/pedidos?code=synthetic&state=other');
  await expect(auth.resume()).rejects.toThrow();
  expect(location.search).toBe('');
  expect(sessionStorage.getItem('surtironda.pkce')).toBeNull();
  expect(() => auth.headers()).toThrow();
});

it('canjea el código una vez y utiliza sólo el token de acceso para la API', async () => {
  history.replaceState(null, '', '/pedidos?code=synthetic&state=demo-state');
  const result = auth.resume();
  http.expectOne('/auth-config.json').flush(config);
  await Promise.resolve();
  await Promise.resolve();
  const exchange = http.expectOne(config.issuerOrigin + '/oauth2/token');
  expect(exchange.request.body.get('code_verifier')).toBe('demo-verifier');
  expect(exchange.request.body.get('redirect_uri')).toBe(location.origin + '/pedidos');
  exchange.flush({token_type: 'Bearer', access_token: 'synthetic-access', id_token: 'synthetic-id'});
  expect(await result).toBe(true);
  expect(auth.headers().Authorization).toBe('Bearer synthetic-access');
  expect(sessionStorage.length).toBe(0);
});
