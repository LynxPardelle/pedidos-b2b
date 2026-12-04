import { afterNextRender, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HealthStore } from './health.store';

@Component({
  selector: 'app-workspace',
  imports: [RouterLink],
  template: `
    <main>
      <header class="masthead">SurtiRonda <span>Pedidos mayoristas</span></header>
      <div class="intro">
        <h1>Pedidos a tu distribuidora</h1>
        <p class="lead">Consulta los precios de tu cuenta, confirma tus pedidos y sigue el surtido de cada entrega.</p>
        <a class="action" routerLink="/pedidos">Entrar a mi cuenta</a>
      </div>
      <section aria-labelledby="connection">
        <h2 id="connection">Conexión al servicio</h2>
        <p aria-live="polite">{{ store.loading() ? 'Comprobando conexión…' :
          store.error() ?? (store.health() ? 'Servicio disponible' : 'Pendiente de comprobar') }}</p>
        <button class="secondary" (click)="store.refresh()" [disabled]="store.loading()">Comprobar conexión</button>
      </section>
    </main>`,
})
export class Workspace {
  readonly store = inject(HealthStore);
  constructor() { afterNextRender(() => void this.store.refresh()); }
}
