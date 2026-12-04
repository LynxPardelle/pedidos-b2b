# Ambientes y promoción

| Ambiente GitHub | Rama exacta | Stack de backend |
| --- | --- | --- |
| development | development | surtironda-development |
| testing | testing | surtironda-testing |
| production | main | surtironda-production |

El cambio entra en development. Se promueve por PR development → testing → main usando merge commits. Testing y main requieren zoo/ci y zoo/promotion/testing o zoo/promotion/production. Los tres carriles bloquean borrado y force push; no hay bypass configurado.

El control de origen usa pull_request_target de metadatos exclusivamente, sin checkout ni ejecución del código del PR. Comprueba la rama de origen y el ID del mismo repositorio. CI usa pull_request con permisos de lectura y no obtiene credenciales AWS.

Se conserva el modelo de cero aprobaciones obligatorias de la primera ronda para que un propietario individual pueda promover. Estas reglas exigen PR, origen y pruebas; no acreditan revisión humana independiente. El administrador puede modificar las reglas. development admite integración directa y PR desde feature.

## Conexión AWS pendiente

El deploy está desactivado por defecto: sólo se habilita con ENABLE_AWS_DEPLOY=true como variable de repositorio después de configurar y probar los ambientes. AWS_DEPLOY_ROLE_ARN y AWS_REGION son variables de cada GitHub Environment; no se almacenan claves AWS de larga duración. El rol debe aceptar OIDC aud=sts.amazonaws.com y sub=repo:LynxPardelle/pedidos-b2b:environment:<ambiente>, limitado a su stack y recursos.

La entrega depende de CI y comprueba la rama. Despliega primero el backend, recupera el artefacto SSR verificado de la misma revisión y entrega el stack web. Comprueba el HTML por el dominio del ambiente, health y el cliente de Cognito. Consultar `docs/operacion.md` e `infra/environments.json` para los dos stacks, alias y variables de certificado y zona. Los resultados históricos siguientes corresponden al repositorio en la fecha registrada.

## Verificación y reversión

Revisar Settings → Rules → Rulesets y Settings → Environments antes de promover. La evidencia de esta preparación se guarda en docs/VERIFICACION.md. Para revertir: commit de revert en development y promoción por testing y main, sin borrar ni reescribir los carriles. Tablas y buckets tienen retención; revertir código no revierte datos.

[Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) · [OIDC en AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)

## Estado de la preparación

Las reglas remotas y los ambientes están activos. CI automático por push pasó y el gate negativo de procedencia se verificó con un evento pull_request_target. Ver [verificación](VERIFICACION.md) y [eventos de Actions](ACTIONS-EVENTOS.md). La cadena válida se comprueba mediante PR y checks obligatorios, conservando los resultados en el historial de GitHub.

## Checks que habilitan un PR

Las promociones requieren resultados de eventos genuinos push/pull_request/pull_request_target del commit correspondiente. Una ejecución workflow_dispatch permite revisar CI, pero no sustituye un check obligatorio de PR. Ante un evento pendiente, conservar las reglas y verificar la asociación del check con la revisión actual antes de fusionar.

[Evaluación de checks obligatorios](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#checks-from-some-workflow-jobs-are-not-evaluated).
