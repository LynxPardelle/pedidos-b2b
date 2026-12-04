# Concurrencia y restauración de SurtiRonda

Ejecutar una vez en development y repetir en testing sobre los stacks desplegados y con acceso exclusivo a los datos sintéticos del piloto. Usar el perfil AWS autorizado para la cuenta y la región del stack, Node 24, AWS CLI v2 y las dependencias instaladas con `npm ci`. En PowerShell:

```powershell
$stage = 'development'
$region = 'us-east-1'
$run = [guid]::NewGuid().ToString('n')
$qa = Join-Path $env:TEMP "surtironda-$stage-qa-$run.json"
$restore = Join-Path $env:TEMP "surtironda-$stage-restore-$run.json"
node tools/qa/cloud-beta.mjs $stage $region $qa
if ($LASTEXITCODE -ne 0) { throw 'Falló la prueba del ambiente.' }
node tools/ops/restore.mjs $stage $region $qa $restore
```

El recorrido del navegador usa la sesión Cognito del comprador sintético para enviar veinte confirmaciones en paralelo con una misma clave. Comprueba una creación, diecinueve respuestas repetidas, el precio y un único pedido nuevo en el historial. La ráfaga inicial y el número total de intentos quedan en `concurrency`. Sólo las respuestas 429 admiten hasta dos reintentos por confirmación. La sesión del vendedor envía dos actualizaciones de surtido con la misma versión del pedido. Una debe devolver 200 y la otra 409, dejando el estado aceptado en versión 2. El resultado queda en `concurrentFulfillment`.

El ensayo de restauración consulta el stack exacto y el recurso físico `OrdersTable`. Comprueba que hay únicamente particiones sintéticas del recorrido. Durante el ensayo se debe mantener el ambiente reservado para estas cuentas. La copia bajo demanda abarca la tabla completa. El programa espera que el canario haya quedado confirmado al menos 75 segundos antes de solicitarla. AWS describe una ventana de un minuto alrededor de la solicitud en la que pueden variar los cambios incluidos. [CreateBackup](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_CreateBackup.html)

El ensayo crea una tabla temporal con un nombre único y compara el contenido del pedido y su registro de reintento mediante SHA-256. Antes de eliminar la tabla temporal comprueba su ARN, identificador físico y backup de origen. Espera la desaparición de la tabla y guarda fechas, hash y ARN de la copia en el archivo de ensayo. La tabla fuente y el backup se conservan. La retención y el costo de ese backup quedan a cargo del responsable del ambiente. Esta prueba mide la recuperación de los datos de pedidos. Una recuperación de servicio también requiere restablecer configuración operativa, permisos y alarmas. [RestoreTableFromBackup](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_RestoreTableFromBackup.html)

Si se interrumpe el proceso, volver a ejecutar el comando de restauración con los mismos dos archivos, ambiente y región. El recibo guarda el nombre exacto del destino y los identificadores de AWS. Conservarlo incluso si falla la verificación de contenido. Los permisos necesarios incluyen las consultas del stack y su recurso, lectura de datos y metadatos de pedidos, creación y consulta de backup, restauración y lectura de la tabla temporal. Acotar `dynamodb:DeleteTable` al prefijo `surtironda-restore-<ambiente>-` del ensayo.

DynamoDB puede omitir `RestoreSummary` cuando termina de restaurar. La herramienta conserva el identificador físico de la tabla y el de la solicitud aceptada al crear el destino. Si la respuesta se perdió durante una interrupción, recupera esa evidencia con `cloudtrail:LookupEvents` y exige un único evento exitoso que coincida en región, cuenta, backup, nombre y momento de creación. En Windows, cuando la conexión usa una CA de confianza del sistema, ejecutar Node con `--use-system-ca`.
