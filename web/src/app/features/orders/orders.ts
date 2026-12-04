import { DatePipe } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { money, statusNames } from './models';
import { OrdersStore } from './orders.store';

@Component({
  selector: 'app-orders',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink],
  providers: [OrdersStore],
  styleUrl: './orders.scss',
  templateUrl: './orders.html',
})
export class Orders {
  readonly store = inject(OrdersStore);
  readonly money = money;
  readonly statusNames = statusNames;
  readonly quantities = computed(() => new Map(this.store.draft().map(line => [line.sku, line.quantity])));
  readonly delivered = linkedSignal(() => new Map(
    this.store.fulfillment()?.lines.map(line => [line.sku, line.fulfilledQuantity]) ?? [],
  ));
  readonly canRecord = computed(() => {
    const lines = this.store.fulfillment()?.lines ?? [];
    return lines.some(line => this.delivered().get(line.sku) !== line.fulfilledQuantity) &&
      lines.every(line => {
        const quantity = this.delivered().get(line.sku) ?? NaN;
        return Number.isSafeInteger(quantity) && quantity >= line.fulfilledQuantity && quantity <= line.orderedQuantity;
      });
  });

  constructor() { afterNextRender(() => void this.store.initialize()); }

  setDelivered(sku: string, quantity: number) {
    this.delivered.update(values => new Map(values).set(sku, quantity));
  }
  record() {
    const current = this.store.fulfillment();
    if (!current || !this.canRecord()) return;
    const lines = current.lines.map(line => ({sku: line.sku, fulfilledQuantity: this.delivered().get(line.sku)!}));
    const complete = lines.every((line, i) => line.fulfilledQuantity === current.lines[i].orderedQuantity);
    void this.store.fulfill(complete ? 'fulfilled' : 'partially_fulfilled', lines);
  }
  cancel() {
    if (window.confirm('¿Cancelar este pedido? Esta acción es definitiva.')) void this.store.fulfill('cancelled', []);
  }
}
