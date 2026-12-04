# Piloto sintético de SurtiRonda

El recorrido local usa los handlers de identidad, catálogo, pedidos y surtido con cuatro tablas en DynamoDB Local. Simula los eventos de API Gateway y las invocaciones entre Lambdas dentro de un proceso Node. El inicio de sesión real, el paso por CloudFront y los permisos IAM se comprueban por separado en el piloto de nube.

## Preparación y recorrido local

Con Node 24 y las dependencias de la raíz instaladas, iniciar DynamoDB Local en loopback. Por ejemplo, con Docker en una primera terminal:

```powershell
docker run --rm -p 127.0.0.1:8000:8000 amazon/dynamodb-local
```

Desde la raíz en otra terminal:

```powershell
$env:DYNAMODB_LOCAL_PORT = '8000'
node tools/seed-pilot.mjs --exercise
npm run test:dynamo
```

La herramienta apunta a `127.0.0.1`, usa credenciales sintéticas e inserta únicamente las filas iniciales que faltan. Sin `--exercise` prepara las tablas sin generar pedidos. Cada recorrido completo crea un pedido nuevo de dos unidades de `KIT-A`, reenvía la confirmación con la misma clave, acepta el pedido como vendedor y registra dos entregas. Comprueba el estado final como comprador, el rechazo de una versión repetida y la denegación a otro tenant. Las tablas locales se llaman `SurtiRonda-local-memberships`, `SurtiRonda-local-catalog`, `SurtiRonda-local-orders` y `SurtiRonda-local-fulfillment`.

## Contrato de datos de muestra

La identidad se resuelve con el `sub` verificado de un token de acceso. La tabla de membresías tiene `PK = SUB#<sub>` y `SK = ORG#<organización>#ACCOUNT#<cuenta>`. Una fila activa almacena `status=active`, `role=buyer|seller`, `organizationId` y `accountId`. El comprador también necesita `buyerId`. Una identidad con más de una membresía activa se deniega. El ejemplo tiene un comprador y un vendedor de `demo-norte/demo-mayoreo`, y otro comprador en `demo-sur`.

En la tabla de catálogo, `PK = ORG#demo-norte#ACCOUNT#demo-mayoreo`, `SK = CATALOG` y el atributo de texto `data` contiene la instantánea JSON. Por ejemplo:

```json
{"version":"demo-1","currency":"MXN","items":[{"sku":"KIT-A","name":"Kit de muestra","unitPriceMinor":1250,"available":true}]}
```

Cada modificación del catálogo debe publicar una versión nueva en la misma escritura que los precios y productos. El pedido guarda el precio vigente y la versión utilizada. Los importes están en unidades menores de moneda. El navegador confirma con `catalogVersion`, SKU, cantidad y el encabezado `Idempotency-Key`.

## Recorrido futuro en development y testing

Usar stacks separados con Cognito, roles OIDC de despliegue, tablas, certificado y DNS del ambiente, y el frontend Angular servido por Lambda. Crear usuarios de prueba en el pool de cada ambiente y asociar sus `sub` reales a membresías sintéticas. Cargar sólo catálogos de muestra mediante un administrador autorizado. La herramienta local se limita al emulador.

Abrir la aplicación como comprador en un navegador, confirmar un pedido y recuperar su historial. Actualizar el catálogo, repetir la compra y comprobar que exige confirmar el precio nuevo y conserva el importe histórico. En otra sesión, un vendedor de la cuenta acepta y registra el surtido parcial y total. Un comprador ajeno debe recibir una denegación al consultar ese pedido. Registrar commit, stack, evidencias por rol, prueba de concurrencia sobre DynamoDB del ambiente, presupuesto, retención y restauración antes del piloto con clientes.
