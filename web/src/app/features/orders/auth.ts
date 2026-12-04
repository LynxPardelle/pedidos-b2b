import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

interface AuthConfig { issuerOrigin: string; clientId: string }
interface Attempt { state: string; verifier: string; started: number; config: AuthConfig }

const attemptKey = 'surtironda.pkce';

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

@Injectable({ providedIn: 'root' })
export class Auth {
  private readonly http = inject(HttpClient);
  private token = '';
  private config?: AuthConfig;

  private async configuration() {
    if (this.config) return this.config;
    const config = await firstValueFrom(this.http.get<AuthConfig>('/auth-config.json', { cache: 'no-store' }));
    const origin = new URL(config.issuerOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== config.issuerOrigin || !config.clientId) {
      throw new Error('Invalid authentication configuration');
    }
    this.config = config;
    return config;
  }

  async signIn() {
    const config = await this.configuration();
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
    sessionStorage.setItem(attemptKey, JSON.stringify({ state, verifier, config, started: Date.now() }));
    const destination = new URL('/oauth2/authorize', config.issuerOrigin);
    destination.search = new URLSearchParams({
      client_id: config.clientId, scope: 'openid', response_type: 'code', state,
      redirect_uri: location.origin + '/pedidos', code_challenge: base64url(new Uint8Array(challenge)),
      code_challenge_method: 'S256',
    }).toString();
    location.assign(destination);
  }

  async resume() {
    const query = new URL(location.href).searchParams;
    if (!query.has('code') && !query.has('error')) return Boolean(this.token);
    history.replaceState(history.state, '', '/pedidos');
    const saved = sessionStorage.getItem(attemptKey);
    sessionStorage.removeItem(attemptKey);
    const attempt: Attempt | null = saved && JSON.parse(saved);
    const code = query.get('code');
    if (!attempt || !code || query.has('error') || attempt.state !== query.get('state') ||
        Date.now() - attempt.started > 600_000) {
      throw new Error('Invalid authorization callback');
    }
    const config = await this.configuration();
    if (attempt.config.clientId !== config.clientId || attempt.config.issuerOrigin !== config.issuerOrigin) {
      throw new Error('Authentication configuration changed');
    }
    const form = new HttpParams({ fromObject: {
      grant_type: 'authorization_code', code, client_id: config.clientId, code_verifier: attempt.verifier,
      redirect_uri: location.origin + '/pedidos',
    }});
    const result = await firstValueFrom(this.http.post<{access_token: string; token_type: string}>(
      config.issuerOrigin + '/oauth2/token', form, { timeout: 15000, cache: 'no-store' },
    ));
    if (!result.access_token || result.token_type?.toLowerCase() !== 'bearer') throw new Error('Invalid access token');
    this.token = result.access_token;
    return true;
  }

  headers() {
    if (!this.token) throw new Error('Missing access token');
    return { Authorization: 'Bearer ' + this.token };
  }

  forget() { this.token = ''; }

  async signOut() {
    this.forget();
    const config = await this.configuration();
    const url = new URL('/logout', config.issuerOrigin);
    url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: location.origin + '/' }).toString();
    location.replace(url);
  }
}
