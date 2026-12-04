# Operación de SurtiRonda

El archivo `infra/environments.json` relaciona cada rama con su ambiente, stacks y dominio. La cadena de entrega usa dos stacks por ambiente. El primero administra Cognito, la API, los servicios y sus tablas. El segundo publica la Lambda SSR detrás de CloudFront y declara el alias del ambiente.

El bootstrap usa `infra/artifacts.yaml` para un bucket privado y `infra/delivery.yaml` para un rol OIDC distinto por ambiente. Las variables de cada GitHub Environment son `AWS_REGION`, `AWS_DEPLOY_ROLE_ARN`, `AWS_ARTIFACT_BUCKET`, `WEB_CERTIFICATE_ARN` y `WEB_ZONE_ID`. El interruptor del repositorio es `ENABLE_AWS_DEPLOY`. El rol sólo admite la identidad de ese repositorio y ambiente. Las credenciales de usuario se mantienen fuera del bundle y de los logs.

Para el primer despliegue o cambios de infraestructura, un operador con AWS CLI, boto3 y acceso al repositorio ejecuta desde la raíz `python tools/ops/release-beta.py <ambiente> --run-id <ejecución-push> --region us-east-1 --zone <zona> --certificate <arn>`. Se verifica la rama remota y su check `zoo/ci`, se empaqueta el código de ese commit y se descarga el artefacto Angular de esa ejecución. Se comprueban cuenta, certificado y zona. El script examina los cambios antes de ejecutarlos y detiene eliminaciones o reemplazos de recursos persistentes. En las entregas ordinarias, GitHub sólo puede actualizar el código de las funciones existentes. Los cambios de topología requieren el operador.

La entrega consume los outputs `ApiDomain`, `CognitoDomain` y `CognitoClientId` y el artefacto de CI de la misma revisión. Verifica health directamente, HTML de la ruta de pedidos, health por el dominio público y la configuración del login. Completar el piloto con usuarios sintéticos independientes, probar la revocación y ejecutar la verificación de concurrencia en DynamoDB del ambiente.

Ante un fallo, identificar cuál de los dos stacks cambió y qué revisión atiende cada origen. Revertir el código mediante un PR y promover por las mismas ramas. Las tablas retenidas y sus datos tienen un ciclo de vida independiente. Restaurar a una tabla separada y verificarla antes de plantear un cambio de tráfico. Validar la recuperación y activar alertas de costos, errores, latencia y throttling antes de un piloto con clientes.

En CloudWatch cada ambiente cuenta con alarmas de errores de ejecución de Lambda, respuestas 5xx de API Gateway y errores del frontend SSR. Consultar los estados en CloudWatch y los eventos de los dos stacks ante un fallo. Las alarmas se muestran en la consola. La activación de notificaciones a personas requiere un destinatario confirmado. El presupuesto de la cuenta cubre también estos recursos; revisar el gasto antes de ampliar el cupo de la beta.

[Operación de las invitaciones](BETA.md) · [Ensayo de concurrencia y restauración](ENSAYO-NUBE.md).
