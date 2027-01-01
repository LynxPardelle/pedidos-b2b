import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { Auth } from './auth';
import type { Catalog, Fulfillment, Line, Membership, Order, PendingOrder, Status } from './models';

interface State {
  busy: boolean;
  signedIn: boolean;
  membership: Membership | null;
  catalog: Catalog | null;
  draft: Line[];
  invalidSkus: string[];
  pending: PendingOrder | null;
  orders: Order[];
  nextCursor: string | null;
  selected: Order | null;
  fulfillment: Fulfillment | null;
  error: string;
  notice: string;
}

function initialState(): State {
  return {
    busy: false, signedIn: false, membership: null, catalog: null, draft: [], invalidSkus: [], pending: null,
    orders: [], nextCursor: null, selected: null, fulfillment: null, error: '', notice: '',
  };
}

function pendingKey(member: Membership) {
  return 'surtironda.confirm.' + JSON.stringify([member.subject, member.organizationId, member.accountId, member.buyerId]);
}

function readPending(member: Membership): PendingOrder | null {
  const value = sessionStorage.getItem(pendingKey(member));
  return value ? JSON.parse(value) : null;
}

const options = (auth: Auth) => ({ headers: auth.headers(), timeout: 15000, cache: 'no-store' as const });

export const OrdersStore = signalStore(
  withState(initialState),
  withComputed(store => ({
    total: computed(() => {
      const catalog = store.catalog();
      if (!catalog) return null;
      let total = 0;
      for (const line of store.draft()) {
        const product = catalog.items.find(item => item.sku === line.sku);
        if (!product) return null;
        total += line.quantity * product.unitPriceMinor;
        if (!Number.isSafeInteger(total)) return null;
      }
      return total;
    }),
  })),
  withMethods((store, http = inject(HttpClient), auth = inject(Auth)) => {
    const update = (state: Partial<State>) => patchState(store, state);
    const catalog = () => firstValueFrom(http.get<Catalog>('/api/catalog', options(auth)));
    const page = (cursor?: string) => firstValueFrom(http.get<{orders: Order[]; nextCursor: string | null}>(
      '/api/orders', { ...options(auth), params: cursor ? { cursor } : {} },
    ));
    const tracking = async (id: string) => {
      const result = await firstValueFrom(http.get<{fulfillment: Fulfillment}>(
        '/api/fulfillment/' + encodeURIComponent(id), options(auth),
      ));
      update({ fulfillment: result.fulfillment });
    };

    function applyCatalog(current: Catalog) {
      if (store.pending()) {
        update({ catalog: current });
        return;
      }
      const available = new Set(current.items.map(item => item.sku));
      const draft = store.draft();
      const invalid = store.invalidSkus();
      const removed = [...new Set([...draft.map(line => line.sku), ...invalid])].filter(sku => !available.has(sku));
      update({
        catalog: current,
        draft: draft.filter(line => available.has(line.sku)),
        invalidSkus: invalid.filter(sku => available.has(sku)),
        notice: removed.length ? 'Estos artículos dejaron de estar disponibles: ' + removed.join(', ') + '.' : '',
      });
    }

    async function run(task: () => Promise<void>, fallback: string) {
      if (store.busy()) return;
      update({ busy: true, error: '', notice: '' });
      try {
        await task();
      } catch (err) {
        if (err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403)) {
          auth.forget();
          update({ ...initialState(), error: err.status === 401
            ? 'Tu sesión caducó. Vuelve a iniciar sesión.'
            : 'Tu cuenta no tiene acceso a esta operación. Consulta a tu distribuidora.' });
        } else {
          update({ error: fallback });
        }
      } finally {
        update({ busy: false });
      }
    }

    async function loadWorkspace() {
      const member = await firstValueFrom(http.get<Membership>('/api/session', options(auth)));
      if (!['buyer', 'seller'].includes(member.role)) throw new Error('Unsupported membership');
      const pending = member.role === 'buyer' ? readPending(member) : null;
      update({ membership: member, pending, draft: pending?.command.lines ?? [] });
      update(await page());
      if (member.role === 'buyer') {
        try { update({ catalog: await catalog() }); }
        catch (error) {
          if (!(error instanceof HttpErrorResponse) || error.status !== 404) throw error;
          update({ error: 'Tu cuenta aún no tiene catálogo. Puedes consultar los pedidos anteriores.' });
        }
      }
    }

    return {
      initialize: () => run(async () => {
        if (!await auth.resume()) return;
        update({ signedIn: true });
        await loadWorkspace();
      }, 'No pudimos abrir tu cuenta. Vuelve a intentarlo.'),

      signIn: () => run(() => auth.signIn(), 'El acceso aún no está disponible. Inténtalo más tarde.'),
      signOut: () => run(async () => {
        update(initialState());
        await auth.signOut();
      }, 'La sesión local se cerró. No se pudo finalizar la sesión del proveedor.'),
      refresh: () => run(async () => {
        if (!store.membership()) { await loadWorkspace(); return; }
        const history = await page();
        update(history);
        if (store.membership()?.role === 'buyer') applyCatalog(await catalog());
        const selected = store.selected();
        if (selected) await tracking(selected.id);
      }, 'No pudimos actualizar los datos de tu cuenta.'),
      next: () => run(async () => {
        const cursor = store.nextCursor();
        if (!cursor) return;
        const result = await page(cursor);
        const ids = new Set(store.orders().map(order => order.id));
        update({ orders: [...store.orders(), ...result.orders.filter(order => !ids.has(order.id))], nextCursor: result.nextCursor });
      }, 'No pudimos cargar más pedidos.'),

      quantity(sku: string, raw: string) {
        if (store.busy() || store.pending()) return;
        const quantity = Number(raw);
        const draft = store.draft().filter(line => line.sku !== sku);
        const validSkus = store.invalidSkus().filter(invalid => invalid !== sku);
        if (!Number.isSafeInteger(quantity) || quantity < 0) {
          update({ invalidSkus: [...validSkus, sku], error: 'Introduce una cantidad entera de cero o más unidades.', notice: '' });
          return;
        }
        update({ draft: quantity ? [...draft, { sku, quantity }] : draft, invalidSkus: validSkus,
          error: validSkus.length ? 'Corrige las cantidades indicadas antes de confirmar.' : '', notice: '' });
      },

      repeat: (order: Order) => run(async () => {
        if (store.pending()) return;
        const current = await catalog();
        const available = new Set(current.items.map(item => item.sku));
        const lines = order.lines.filter(line => available.has(line.sku)).map(({sku, quantity}) => ({ sku, quantity }));
        const missing = order.lines.filter(line => !available.has(line.sku)).map(line => line.sku);
        update({ catalog: current, draft: lines, invalidSkus: [], notice: missing.length
          ? 'Borrador con precios vigentes. Artículos fuera del catálogo: ' + missing.join(', ') + '.'
          : 'Nuevo borrador con precios vigentes. Revisa las cantidades antes de confirmar.' });
      }, 'No pudimos consultar los precios vigentes para repetir el pedido.'),

      confirm: () => run(async () => {
        const member = store.membership();
        if (member?.role !== 'buyer') return;
        let pending = store.pending();
        if (!pending) {
          const current = store.catalog();
          if (!current || !store.draft().length || store.invalidSkus().length || store.total() === null) return;
          pending = { key: crypto.randomUUID(), command: {
            catalogVersion: current.version, lines: store.draft().map(({sku, quantity}) => ({sku, quantity})),
          }};
          // Record the exact command before transmitting, including across tab reloads and reauthentication.
          sessionStorage.setItem(pendingKey(member), JSON.stringify(pending));
          update({ pending });
        }
        const clearPending = () => {
          sessionStorage.removeItem(pendingKey(member));
          update({ pending: null });
        };
        try {
          const { order } = await firstValueFrom(http.post<{order: Order}>('/api/orders', pending.command, {
            ...options(auth), headers: { ...auth.headers(), 'Idempotency-Key': pending.key },
          }));
          clearPending();
          update({ draft: [], selected: order, fulfillment: null, orders: [order, ...store.orders().filter(o => o.id !== order.id)],
            notice: 'Pedido ' + order.id + ' confirmado.' });
        } catch (err) {
          if (err instanceof HttpErrorResponse && err.status === 409 && err.error?.error === 'CATALOG_CHANGED') {
            clearPending();
            update({ catalog: null });
            applyCatalog(await catalog());
            update({ error: 'Cambió el catálogo. Revisa los artículos disponibles y sus precios antes de confirmar otra vez.' });
          } else if (err instanceof HttpErrorResponse && [400, 409, 422].includes(err.status)) {
            clearPending();
            update({ error: 'El servicio rechazó el pedido. Revisa las cantidades y el historial antes de volver a confirmar.' });
          } else {
            throw err;
          }
        }
      }, 'No pudimos verificar la confirmación. Pulsa «Reintentar confirmación» para consultar el mismo pedido.'),

      open: (order: Order) => run(async () => {
        update({ selected: order, fulfillment: null });
        await tracking(order.id);
      }, 'No pudimos consultar el avance de este pedido.'),
      close() { if (!store.busy()) update({ selected: null, fulfillment: null }); },

      fulfill: (status: Status, lines: {sku: string; fulfilledQuantity: number}[]) => run(async () => {
        const current = store.fulfillment();
        if (!current || store.membership()?.role !== 'seller') return;
        const url = '/api/fulfillment/' + encodeURIComponent(current.orderId);
        try {
          const response = await firstValueFrom(http.patch<{fulfillment: Fulfillment}>(url, {
            expectedVersion: current.version, status, lines,
          }, options(auth)));
          update({ fulfillment: response.fulfillment, notice: 'Surtido actualizado.' });
        } catch (err) {
          if (err instanceof HttpErrorResponse && err.status === 409) {
            await tracking(current.orderId);
            update({ error: 'Cambió el surtido. Revisa las cantidades actualizadas antes de guardar.' });
          } else { throw err; }
        }
      }, 'No pudimos actualizar el surtido. Consulta el avance antes de reintentar.'),
    };
  }),
);
