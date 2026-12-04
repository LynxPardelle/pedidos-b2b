# Operación de SurtiRonda

El archivo `infra/environments.json` relaciona cada rama con su ambiente, stacks y dominio. La cadena de entrega usa dos stacks por ambiente. El primero administra Cognito, la API, los servicios y sus tablas. El segundo publica la Lambda SSR detrás de CloudFront y declara el alias del ambiente.

Antes de habilitar el workflow de entrega, preparar el rol OIDC limitado a su GitHub Environment y stacks, la región, la zona y un certificado ACM en us-east-1 que cubra el host. Revisar costos, retención y permisos de cada ambiente. Las variables de ambiente son `AWS_REGION`, `AWS_DEPLOY_ROLE_ARN`, `WEB_CERTIFICATE_ARN` y `WEB_ZONE_ID`. El interruptor del repositorio es `ENABLE_AWS_DEPLOY`. Ningún secreto forma parte del bundle Angular.

La entrega consume los outputs `ApiDomain`, `CognitoDomain` y `CognitoClientId` y el artefacto de CI de la misma revisión. Verifica health directamente, HTML de la ruta de pedidos, health por el dominio público y la configuración del login. Completar el piloto con usuarios sintéticos independientes, probar la revocación y ejecutar la verificación de concurrencia en DynamoDB del ambiente.

Ante un fallo, identificar cuál de los dos stacks cambió y qué revisión atiende cada origen. Revertir el código mediante un PR y promover por las mismas ramas. Las tablas retenidas y sus datos tienen un ciclo de vida independiente. Restaurar a una tabla separada y verificarla antes de plantear un cambio de tráfico. Validar la recuperación y activar alertas de costos, errores, latencia y throttling antes de un piloto con clientes.
