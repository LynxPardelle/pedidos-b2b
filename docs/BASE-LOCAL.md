# SurtiRonda en local

El proyecto usa Node.js 24, Angular 22.3 y NgRx Signals 22.0.1. Ejecutar los comandos de instalación y validación del [README](../README.md).

Para trabajar en la interfaz, abrir dos terminales con `npm run dev:api` y `npm run dev:web`. Angular escucha en localhost:4200 y el adaptador local de health en 127.0.0.1:4201. El acceso de desarrollo a un Cognito real requiere configuración de su cliente y un callback permitido. Para probar en local como comprador y vendedor, usar `npm run test:browser` sobre el bundle compilado y el [piloto sintético](PILOTO.md). Los dobles de OAuth viven en las pruebas.

`npm run build:web` genera los bundles browser/server. `npm run package:web` prepara el directorio `web/dist/lambda`. `npm run smoke:ssr` invoca directamente el handler de Lambda con eventos HTTP v2. El despliegue usa ese mismo directorio con `index.handler`.

Validar ambas plantillas con `cfn-lint -t infra/template.yaml infra/web.yaml`. No hacen falta cuenta, datos ni credenciales de AWS para las pruebas locales.
