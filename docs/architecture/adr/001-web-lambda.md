# Angular SSR en Lambda detrás de CloudFront

**Aceptada para la implementación del 3 de diciembre de 2026.** La referencia interna son los proyectos CotiTrama (`cotizador-de-catalogo`) y SaldoEvento (`abonos-por-evento`), que empaquetan el build Angular para Lambda y separan el origen de la API.

La distribución pública de cada ambiente entrega `/` y `/pedidos` desde una Lambda regional Node.js 24 ARM64. Las rutas de API se envían a API Gateway. El mismo artefacto incluye el bundle de servidor y una lista de los assets públicos permitidos. La web recibe únicamente la configuración pública del cliente de Cognito. Su rol escribe en su grupo de logs.

Este modelo entrega HTML inicial en accesos directos y permite promover un único artefacto web comprobado. Invocar Lambda para los assets en el primer acceso añade costo y latencia. El navegador reutiliza archivos con hash y una evolución futura podrá moverlos a un origen S3 privado si el volumen lo justifica.

La distribución, alias A/AAAA y certificado se preparan en infraestructura como código. Su activación sigue la promoción y el acceso AWS de cada ambiente.
