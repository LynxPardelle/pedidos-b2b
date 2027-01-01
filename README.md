# SurtiRonda

Portal de pedidos recurrentes para distribuidores y mayoristas. Cada comprador ve el catálogo de su cuenta, confirma un pedido con precios del servidor, consulta el surtido y puede repetirlo a precios vigentes.

El portal de la beta por invitación está en **[surtironda.lynxpardelle.com/pedidos](https://surtironda.lynxpardelle.com/pedidos)**. Consulta la [guía para entrar, invitar y usar las cuentas de demostración](docs/BETA.md). El identificador del repositorio GitHub sigue siendo `LynxPardelle/pedidos-b2b` para conservar el historial y los controles de promoción.

## Aplicación

Angular standalone y NgRx SignalStore sirven la portada y el portal en `/pedidos`. CloudFront entrega el HTML renderizado por una Lambda SSR y envía `/api/*` a API Gateway. Cognito autentica al usuario. Identidad, catálogo, pedidos y surtido tienen funciones y tablas separadas. Los precios y el ámbito de la operación se resuelven en el servidor.

## Trabajar en local

Se requiere Node.js 24.15 o superior dentro de la serie 24. Desde la raíz:

```sh
npm ci
npm --prefix web ci
npm run check:config
npm test
npm run test:web
npm run build:web
npm run package:web
npm run smoke:ssr
npx --no-install playwright-core install chromium
npm run test:browser
```

Con DynamoDB Local en ejecución, `npm run test:dynamo` comprueba las escrituras concurrentes en tablas desechables. Usa el puerto 8000 o la variable `DYNAMODB_LOCAL_PORT`. Para ejecutar los servidores de desarrollo y el recorrido de prueba, consulta [base local](docs/BASE-LOCAL.md) y [piloto sintético](docs/PILOTO.md).

[Producto](docs/PRODUCTO.md) · [Arquitectura](docs/architecture/ARCHITECTURE.md) · [Plan y pendientes](plan/architecture-foundation-1.md) · [Promoción](docs/promocion.md) · [Operación](docs/operacion.md) · [Verificación](docs/VERIFICACION.md).
