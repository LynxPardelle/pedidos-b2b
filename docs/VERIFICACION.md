# Verificación de SurtiRonda

## Beta en AWS · 3 de diciembre de 2026

En development se probó el origen público detrás de CloudFront con tres sesiones reales de Cognito y datos inventados. La prueba completó compra, reenvío tras respuesta perdida, recompra con precio nuevo e histórico intacto, surtido parcial y completo, separación entre organizaciones y revocación de membresía con un token aún vigente. Veinte confirmaciones concurrentes devolvieron el mismo pedido. Dos cambios de surtido que presentaron la misma versión produjeron una aceptación. Las identidades y catálogos del ensayo se limpiaron al finalizar.

Testing repitió el mismo recorrido en su dominio con otras tres identidades; ninguna cuenta de desarrollo intervino. Se restauró un respaldo de pedidos en cada ambiente a una tabla temporal y se verificó el pedido junto con su registro de reintento por SHA-256. La huella del par fue `ac177b2bc3278138ee0b2eaba53f6f593704dc308b77880935deb0248185920b` en development y `949a31fbad65c9e7731f635901158dacfae2dd021414dd5f0e6afa1a39085f0b` en testing. Se comprobó la eliminación de ambos destinos temporales. Los backups de prueba se conservaron. Los recibos operativos con identificadores físicos se mantienen fuera del repositorio público.

La [beta de testing](https://surtironda-testing.lynxpardelle.com/pedidos) tiene dos cuentas sintéticas persistentes para el propietario. Se comprobó el acceso en dos sesiones de Chromium con Cognito y se verificaron la cuenta, el rol y el catálogo o la vista de pedidos correspondiente. Las instrucciones para recuperar cada credencial están en la [guía de la beta](BETA.md).

## Implementación local del 3 de diciembre de 2026

- Build Angular de producción con bundle de navegador y servidor. El smoke invoca el handler empaquetado para portada, ruta profunda, assets y configuración. El HTML de callback omite los parámetros de OAuth.
- Chromium con OAuth sintético y los handlers de negocio verifica comprador y vendedor, respuesta perdida, recompra con precio actualizado e histórico intacto y avance parcial y total del surtido.
- DynamoDB Local en memoria con tablas desechables: 20 confirmaciones paralelas devolvieron un único pedido y quedó un registro de idempotencia. Dos escrituras de surtido sobre la misma versión produjeron una sola aceptación.
- Piloto de cuatro tablas locales con semilla ficticia: se comprobó el precio de catálogo, la denegación entre organizaciones y el control de rol y versión. Las plantillas de backend y web se validaron con cfn-lint 1.60.1.
- La aceptación en la nube incluye iniciar sesión en Cognito por el subdominio, invocar las funciones con sus roles reales y comprobar concurrencia y restauración en el ambiente. Véanse el [plan](../plan/architecture-foundation-1.md) y el [piloto](PILOTO.md).

## Evidencia histórica de la base anterior

Fecha: 2026-11-19.

- 10 pruebas Node de dominio, health, mapeo de ambientes y recorrido HTTP local aprobadas.
- 3 pruebas Angular de carga, fallo/reintento y respuesta inválida aprobadas.
- Build Angular production aprobado. Development y testing definidos por separado.
- Plantilla SAM validada con cfn-lint 1.60.1 sin hallazgos.
- Mapeo development/development, testing/testing y production/main comprobado; stacks separados.
- Dependencias web de producción: auditoría sin hallazgos; los cinco lockfiles resuelven el mismo conjunto de dependencias.
- Código nuevo; sin copiar datos, contenido ni marcas de los repositorios de origen.

GitHub tiene tres rulesets activos sin bypass; testing y main requieren PR, zoo/ci y su check de origen de GitHub Actions (app 15368). Los tres GitHub Environments están restringidos a sus ramas exactas. El despliegue AWS está desactivado. Identidad, persistencia de negocio, alojamiento web y el primer piloto siguen en el plan. Las pruebas puras no acreditan autorización ni transacciones distribuidas.

## Configuración remota confirmada

- integrity: https://github.com/LynxPardelle/pedidos-b2b/rules/27667665
- testing: https://github.com/LynxPardelle/pedidos-b2b/rules/27667669
- production: https://github.com/LynxPardelle/pedidos-b2b/rules/27667672

ENABLE_AWS_DEPLOY=false comprobado como variable del repositorio. Las promociones se registran en el historial de pull requests y sus checks; los merge commits conservan el origen development → testing → main.

## CI ejecutado en GitHub

La ejecución manual https://github.com/LynxPardelle/pedidos-b2b/actions/runs/44595287611 terminó success sobre b7c6c30345e1517386ff26120fae0ad65dcee80e. Incluye pruebas Node y Angular, lint SAM y build de producción. No desplegó AWS. Los cambios posteriores son documentación y referencia de configuración.

## Comprobación inicial de bloqueo

Se intentó actualizar development directamente a testing y main mediante la API Git refs. GitHub rechazó ambos intentos con HTTP 422 y Repository rule violations; no cambiaron los carriles protegidos.

El PR de diagnóstico https://github.com/LynxPardelle/pedidos-b2b/pull/1 fue creado para observar el rechazo development → main. En la preparación inicial no apareció la ejecución; la comprobación posterior sí obtuvo el failure nativo registrado abajo. Se cerró sin fusionar. El estado inicial de disparos pendientes se reemplaza con la recuperación registrada más abajo. Las reglas permanecen activas.

Se configuraron dos políticas explícitas de Actions: promocion.yml sólo permite pull_request_target; ci.yml sólo push, pull_request y workflow_dispatch. Esas políticas y los IDs de rulesets están en .github/settings-reference.json. No se redujeron los checks ni se habilitó bypass.

Ver [diagnóstico de eventos](ACTIONS-EVENTOS.md) para reproducir y presentar evidencia a soporte. La cuenta API está autenticada. La verificación posterior utiliza eventos automáticos genuinos de GitHub, con evidencia por ejecución.

## Recuperación automática verificada

CI por push: https://github.com/LynxPardelle/pedidos-b2b/actions/runs/44615661927 — success. Gate negativo de procedencia: https://github.com/LynxPardelle/pedidos-b2b/actions/runs/44615865474 — failure esperado, PR BLOCKED y cerrado sin merge. Se eliminó la sonda temporal; permanecen los workflows de producto, las reglas, la app15368 y cero bypass. Ver [prueba estructurada](actions-proof.json) y [procedimiento de promoción](promocion.md). Las promociones válidas y sus merge SHA se conservan en el historial de PR de GitHub.
