# Arquitectura de SurtiRonda

El navegador entra por el subdominio del ambiente. CloudFront selecciona dos orígenes. La Lambda web renderiza Angular y sirve sus archivos compilados. API Gateway enruta las consultas y comandos de negocio a Lambdas de dominio con JWT de Cognito. La portada y la pantalla de acceso se renderizan como visitante. La hidratación recupera el estado privado desde el navegador una vez autenticado.

| Microservicio | Contrato principal | Datos que controla |
| --- | --- | --- |
| Identidad | `GET /api/session` e invocación interna para resolver membresía | Membresías activas por sujeto, organización y cuenta |
| Catálogo | `GET /api/catalog` y lectura interna del catálogo por cuenta | Instantánea versionada de precios, moneda y disponibilidad |
| Pedidos | `POST /api/orders`, listado y detalle | Pedido inmutable y registro de idempotencia en una transacción |
| Surtido | Consulta y actualización en `/api/fulfillment/{orderId}` | Estado, cantidades entregadas y versión condicional |
| Salud | `GET /api/health` | Sin acceso a datos de negocio |

El access token de un cliente público Cognito llega a la API mediante OAuth con PKCE. Un JWT válido identifica al sujeto. Identidad revalida su membresía para cada operación. El comprador opera sobre sus pedidos y el vendedor sobre los de su cuenta. Una membresía inactiva, ambigua o de otra cuenta deniega acceso. Las invocaciones entre dominios usan IAM. Cada dominio escribe sólo en su propia tabla.

Pedidos consulta el contrato interno de Catálogo para fijar precios. Si cambió la versión propuesta por el comprador, se requiere una nueva confirmación. La clave de reintento está acotada a la organización, cuenta y comprador. El histórico conserva los importes de la aceptación original. Surtido consulta la visibilidad del pedido en el servicio propietario y persiste cambios con la versión esperada.

Los handlers escalan como funciones separadas. SAM agrupa los dominios en un stack de backend por ambiente para coordinar los contratos de esta primera entrega. Otro stack administra el alojamiento web. Las interacciones de este flujo son síncronas. Se evaluarán SQS y una DLQ al implementar notificaciones con un consumidor real.

Los tres ambientes tienen subdominios, stacks, tablas, roles y pools propios. El stack web consume outputs del backend y requiere un certificado ACM en us-east-1 y la zona de Route 53 correspondiente. La Function URL de SSR exige IAM y CloudFront firma sus solicitudes mediante OAC. La política de caché evita compartir HTML, configuración y respuestas de la API entre usuarios. El navegador puede conservar los bundles con hash. El callback OAuth no pasa parámetros a Angular durante SSR.

[Diagrama](diagram.mmd) · [Decisión de alojamiento](adr/001-web-lambda.md) · [Mapa de ambientes](../../infra/environments.json) · [Operación](../operacion.md).
