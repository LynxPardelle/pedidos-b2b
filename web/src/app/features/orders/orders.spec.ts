import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from './auth';
import { Orders } from './orders';
import { OrdersStore } from './orders.store';
import type { Order } from './models';

const member = { subject: 'demo-subject', role: 'buyer', organizationId: 'org-demo', accountId: 'account-demo', buyerId: 'buyer-demo' };
const original = {version: '1', currency: 'MXN', items: [{sku: 'CAJA', name: 'Caja de muestra', unitPriceMinor: 1550}]};
const changed = { ...original, version: '2', items: [{ ...original.items[0], unitPriceMinor: 1890 }] };
const historical: Order = {id: 'pedido-demo', createdAt: '2026-12-01T12:30:00Z', currency: 'MXN', totalMinor: 3100,
  lines: [{sku: 'CAJA', quantity: 2, unitPriceMinor: 1550, subtotalMinor: 3100}]};

describe('Flujo de pedidos por cuenta', () => {
  let http: HttpTestingController;
  let store: InstanceType<typeof OrdersStore>;
  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({providers: [
      provideRouter([]), provideHttpClient(), provideHttpClientTesting(), OrdersStore,
      { provide: Auth, useValue: { resume: async () => true, headers: () => ({Authorization: 'Bearer SYNTHETIC'}), forget: vi.fn() } },
    ]});
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(OrdersStore);
  });
  afterEach(() => http.verify());

  async function open(role = 'buyer', orders: Order[] = [], available = original) {
    const operation = store.initialize();
    await Promise.resolve();
    http.expectOne('/api/session').flush({ ...member, role });
    await Promise.resolve();
    http.expectOne('/api/orders').flush({orders, nextCursor: null});
    await Promise.resolve();
    if (role === 'buyer') http.expectOne('/api/catalog').flush(available);
    await operation;
  }

  async function refreshWith(available: typeof original) {
    const operation = store.refresh();
    http.expectOne('/api/orders').flush({orders: [], nextCursor: null});
    await Promise.resolve();
    http.expectOne('/api/catalog').flush(available);
    await operation;
  }

  it('al actualizar, retira los artículos que ya no están y permite confirmar el resto a precios vigentes', async () => {
    await open('buyer', [], { ...original, items: [
      ...original.items,
      {sku: 'KIT', name: 'Kit', unitPriceMinor: 200},
      {sku: 'BOLSA', name: 'Bolsa', unitPriceMinor: 100},
    ] });
    store.quantity('CAJA', '2');
    store.quantity('KIT', '3');
    store.quantity('BOLSA', '-1');
    await refreshWith(changed);
    expect(store.notice()).toContain('KIT');
    expect(store.notice()).toContain('BOLSA');
    expect(store.invalidSkus()).toEqual([]);
    expect(store.total()).toBe(3780);
    const confirmation = store.confirm();
    const request = http.expectOne({method: 'POST', url: '/api/orders'});
    expect(request.request.body).toEqual({catalogVersion: '2', lines: [{sku: 'CAJA', quantity: 2}]});
    request.flush({order: historical});
    await confirmation;
  });

  it('conserva la clave y el comando después de perder la respuesta, y la recompra usa precios actuales', async () => {
    await open();
    store.quantity('CAJA', '2');
    const first = store.confirm();
    const initial = http.expectOne('/api/orders');
    expect(initial.request.body).toEqual({catalogVersion: '1', lines: [{sku: 'CAJA', quantity: 2}]});
    const key = initial.request.headers.get('Idempotency-Key');
    expect(key).toBeTruthy();
    initial.flush(null, {status: 503, statusText: 'Unavailable'});
    await first;
    expect(store.pending()?.key).toBe(key);
    await refreshWith({ ...changed, items: [] });
    expect(store.draft()).toEqual(initial.request.body.lines);
    store.quantity('CAJA', '9');
    const again = store.confirm();
    const retry = http.expectOne('/api/orders');
    expect(retry.request.body).toEqual(initial.request.body);
    expect(retry.request.headers.get('Idempotency-Key')).toBe(key);
    retry.flush({ order: historical });
    await again;
    expect(store.orders()).toEqual([historical]);
    expect(store.pending()).toBeNull();
    const repeat = store.repeat(historical);
    http.expectOne('/api/catalog').flush(changed);
    await repeat;
    expect(store.total()).toBe(3780);
    expect(store.orders()[0].totalMinor).toBe(3100);
    const next = store.confirm();
    const request = http.expectOne('/api/orders');
    expect(request.request.body.catalogVersion).toBe('2');
    expect(request.request.headers.get('Idempotency-Key')).not.toBe(key);
    request.flush({order: {...historical, id: 'recompra', totalMinor: 3780}});
    await next;
    expect(store.orders().length).toBe(2);
  });

  it('pide una segunda confirmación cuando cambia la versión mientras el comprador revisa', async () => {
    await open();
    store.quantity('CAJA', '3');
    const attempt = store.confirm();
    http.expectOne('/api/orders').flush({error: 'CATALOG_CHANGED'}, {status: 409, statusText: 'Conflict'});
    await Promise.resolve();
    http.expectOne('/api/catalog').flush(changed);
    await attempt;
    expect(store.error()).toContain('Cambió el catálogo');
    expect(store.total()).toBe(5670);
    expect(store.pending()).toBeNull();
    http.expectNone(req => req.method === 'POST');
  });

  it('recupera el avance después de un surtido concurrente y no sobrescribe la otra entrega', async () => {
    await open('seller', [historical]);
    const selection = store.open(historical);
    const progress = {orderId: historical.id, status: 'accepted', version: 2,
      lines: [{sku: 'CAJA', orderedQuantity: 2, fulfilledQuantity: 0}]};
    const url = '/api/fulfillment/pedido-demo';
    http.expectOne(url).flush({fulfillment: progress});
    await selection;
    const edit = store.fulfill('partially_fulfilled', [{sku: 'CAJA', fulfilledQuantity: 1}]);
    const patch = http.expectOne({method: 'PATCH', url});
    expect(patch.request.body.expectedVersion).toBe(2);
    patch.flush({error: 'VERSION_CONFLICT'}, {status: 409, statusText: 'Conflict'});
    await Promise.resolve();
    http.expectOne(url).flush({fulfillment: {...progress, status: 'fulfilled', version: 3}});
    await edit;
    expect(store.fulfillment()?.status).toBe('fulfilled');
    expect(store.error()).toContain('Cambió el surtido');
  });

  it('permite preparar y confirmar desde los controles de Angular', async () => {
    const fixture = TestBed.createComponent(Orders);
    fixture.detectChanges();
    await Promise.resolve();
    http.expectOne('/api/session').flush(member);
    await Promise.resolve();
    http.expectOne('/api/orders').flush({orders: [], nextCursor: null});
    await Promise.resolve();
    http.expectOne('/api/catalog').flush(original);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    const qty = el.querySelector<HTMLInputElement>('input[aria-label="Cantidad de Caja de muestra"]')!;
    qty.value = '2';
    qty.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const button = [...el.querySelectorAll('button')].find(b => b.textContent.includes('Confirmar pedido'))!;
    expect(button.disabled).toBe(false);
    button.click();
    http.expectOne(req => req.url === '/api/orders' && req.method === 'POST').flush({order: historical});
    await fixture.whenStable();
    expect(el.textContent).toContain('Pedido pedido-demo confirmado');
    expect(el.textContent).toContain('Repetir pedido');
  });
});
