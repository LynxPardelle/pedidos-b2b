---
goal: Completar el primer flujo de pedidos recurrentes de SurtiRonda en AWS
version: 2
date_created: 2026-11-19
last_updated: 2026-12-03
owner: ZooBeriah Systems
status: In progress
---

# Plan de SurtiRonda

El producto atiende la compra repetida entre un distribuidor y compradores de cuentas empresariales. La topología objetivo es CloudFront → Lambda SSR de Angular para HTML y assets, y CloudFront → API Gateway HTTP API → Lambdas de identidad, catálogo, pedidos y surtido para negocio. El mapa de recursos y responsabilidades está en la [arquitectura](../docs/architecture/ARCHITECTURE.md).

| Ambiente | Rama | Host previsto | Stacks SAM |
| --- | --- | --- | --- |
| Development | development | surtironda-dev.lynxpardelle.com | surtironda-development y surtironda-web-development |
| Testing | testing | surtironda-testing.lynxpardelle.com | surtironda-testing y surtironda-web-testing |
| Production | main | surtironda.lynxpardelle.com | surtironda-production y surtironda-web-production |

## Tareas y aceptación

| Tarea | Entregable | Estado |
| --- | --- | --- |
| TASK-001 · Base | Dominio puro, health, SAM, tres ambientes y promoción con PR y checks | Completada el 19 de noviembre |
| TASK-002 · Identidad | Cognito JWT, cliente PKCE y membresía activa del sujeto. Denegar token ausente, cuenta ajena y acceso cruzado. Health público | Implementada y probada localmente. JWT y revocación verificados en AWS en development y testing |
| TASK-003 · Catálogo por cuenta | Tabla propia, SKU disponible, precio de servidor, moneda y versión. Un cambio de versión exige reconfirmar | Implementada y probada con datos sintéticos |
| TASK-004 · Pedidos | Transacción condicional de pedido e idempotencia. Aislar clave por organización, cuenta y comprador. Misma clave con contenido distinto devuelve 409 | Implementada. Prueba de 20 confirmaciones sobre DynamoDB Local completada. Confirmado también contra las tablas administradas de development y testing |
| TASK-005 · Angular | Catálogo, borrador, confirmación, reintento, histórico, recompra y seguimiento con SignalStore | Implementada. Recorrido en Chromium con dos sesiones sintéticas |
| TASK-006 · Surtido y piloto | Vendedor registra aceptación, cancelación y entregas parciales o completas. Una actualización atrasada o excesiva se rechaza | Piloto técnico completado en development y testing, con comprador, vendedor y comprador de otra organización |
| TASK-007 · Entrada web en la nube | Build Angular SSR, Lambda ARM64, OAC, CloudFront, DNS por ambiente y certificado ACM. La web y la API comparten origen | HTTPS, SSR, API y callback verificados en development y testing. Comprobar el host de producción en la publicación |
| TASK-008 · Aceptación en la nube | Aprovisionar bajo autorización, ejecutar el recorrido con Cognito, medir concurrencia y probar restauración | Piloto y restauración verificados en los dos ambientes inferiores. La aceptación de producción se registra con la entrega de la beta |

## Secuencia de entrega y operación

1. Preparar roles OIDC de los ambientes, región, zona y certificado. Revisar las dos plantillas y los cambios de recursos. Mantener el despliegue AWS desactivado durante la preparación.
2. En development, comprobar HTTPS del host, HTML SSR inicial y config de cliente, acceso sin token, revocación y denegación entre organizaciones. Repetir las veinte confirmaciones concurrentes y dos escrituras de surtido contra DynamoDB administrado. Conservar evidencia de una sola orden y una sola actualización aceptada.
3. Promover por PR de development a testing y ejecutar el mismo recorrido con usuarios sintéticos independientes. Restaurar un respaldo en una tabla separada y comprobar el pedido histórico. Revisar costos, alertas y política de retención.
4. Tras validar el piloto, promover por PR de testing a main con los checks de procedencia y CI. Medir tiempo de captura, errores evitados y repetición antes de incorporar clientes reales.

Los dominios tienen almacenamiento propio. La autoridad se deriva de Cognito y de la membresía activa. La UI sólo propone SKU y cantidades y comunica su versión del catálogo. El backend conserva pedidos históricos en unidades monetarias enteras. Notificaciones, SQS, DLQ o una orquestación con Step Functions requieren un consumidor o proceso concreto.

[Operación](../docs/operacion.md) · [Piloto](../docs/PILOTO.md) · [Evidencia](../docs/VERIFICACION.md).
