# Beta de SurtiRonda por invitación

## Para la persona invitada

1. Abre el enlace de SurtiRonda que aparece en el correo de invitación y pulsa **Iniciar sesión**. El enlace del ambiente de pruebas es https://surtironda-testing.lynxpardelle.com/pedidos y el de producción es https://surtironda.lynxpardelle.com/pedidos. Cada ambiente tiene sus propias cuentas.
2. En la pantalla de Cognito, escribe el correo invitado y la contraseña temporal del mensaje más reciente. Elige tu contraseña personal y completa las indicaciones de la pantalla. Cognito te devuelve a **Mis pedidos** o **Pedidos de la cuenta**, según tu rol.
3. Como comprador, selecciona cantidades, revisa el total y confirma. Si aparece **Reintentar confirmación**, usa ese botón para recuperar el resultado del mismo envío. Puedes repetir un pedido del historial con los precios actuales. Como vendedor, abre el detalle, acepta el pedido y registra las unidades acumuladas que has surtido.
4. Pulsa **Cerrar sesión** al terminar. Si el correo no llega, revisa spam y solicita el reenvío a quien te invitó. Si la contraseña venció, pide otra temporal. Si ya elegiste una contraseña, usa la recuperación de Cognito cuando tu correo esté verificado o comunícate con el operador. Para reportar problemas, comparte la hora, el ambiente, tu rol y el mensaje en pantalla. Mantén privadas tus contraseñas y las direcciones de redirección del login.

## Para el operador

En el ambiente desplegado, abre el host desde el navegador, consulta `/api/health` y comprueba que el botón de acceso abre el pool esperado. La página `/pedidos` se renderiza como invitado en Lambda. El navegador inicia el flujo OAuth de código con PKCE, canjea el código y consulta la membresía activa mediante `/api/session`. El pool admite altas administrativas y envía instrucciones en español con el enlace del ambiente. Consulta también el [piloto por ambiente](PILOTO.md).

Ejecuta los comandos desde la raíz del repositorio con Node 24, AWS CLI v2 y una sesión del rol operador. Usa el perfil, región e ID AWS del ambiente autorizado. Los nombres de stack se resuelven en `infra/environments.json` y los nombres físicos de pool y tablas se leen de los outputs del stack. La utilidad comprueba ambiente, cuenta AWS y región antes de escribir. En estos ejemplos, sustituye los identificadores de muestra por los aprobados para tu beta. Los compradores de la beta tienen un identificador individual basado en su `sub`; el vendedor puede ver los pedidos de todos los compradores de la misma cuenta comercial.

```powershell
$ambito = @('--stage','testing','--region','us-east-1','--profile','perfil-operador','--aws-account','123456789012','--org','distribuidora-demo','--account','cuenta-demo')
$correoInvitado = Read-Host 'Correo de la persona invitada'
$persona = @('--email',$correoInvitado,'--role','buyer')

# Dos artículos de prueba en MXN. La segunda orden sólo crea un catálogo si está vacío el espacio de la cuenta.
node tools/beta/invite.mjs catalog @ambito
node tools/beta/invite.mjs catalog @ambito --apply

# Consultar primero la operación prevista. La segunda orden solicita el envío real.
node tools/beta/invite.mjs invite @ambito @persona
node tools/beta/invite.mjs invite @ambito @persona --apply
```

Para un vendedor utiliza su propio correo y `--role seller`. El catálogo de muestra sólo corresponde a cuentas de demostración. Un catálogo comercial debe contener los precios acordados por el distribuidor. Usa números enteros en unidades menores, una moneda y una versión por publicación. El comando `catalog` preserva cualquier publicación existente, incluso si otro operador la crea simultáneamente.

El rol operador requiere `cloudformation:DescribeStacks` sobre el stack del ambiente, `cognito-idp:AdminGetUser` y `cognito-idp:AdminCreateUser` sobre su pool, y `dynamodb:Query` y `dynamodb:PutItem` sobre su tabla de membresías. Para instalar el catálogo de muestra requiere además `dynamodb:GetItem` y `dynamodb:PutItem` sobre la tabla de catálogo. Las dos inserciones de alta usan una transacción condicional. Concede estos permisos a la identidad operadora del ambiente. El frontend y la Lambda de identidad conservan sus propios permisos.

## Entrega, reintentos y baja

El alta crea el usuario con el envío suprimido, obtiene el `sub` de Cognito, escribe la membresía y su marca de invitación en una transacción condicional y solicita el primer correo. La asociación incluye `organizationId`, `accountId`, `role` y, para un comprador, `buyerId`. La marca `BETA#INVITATION` vive en la partición del sujeto y carece de `status=active`. El servicio de identidad sólo utiliza la membresía. La herramienta rechaza cambios de cuenta, roles diferentes, membresías suspendidas o identidades deshabilitadas.

- **Solicitud aceptada.** El resultado de Cognito acredita la solicitud de envío. Confirma que el destinatario recibió el correo y pudo entrar. Comprueba límites de entrega de Cognito/SES y el filtro de spam si el buzón sigue vacío.
- **Ya existe la membresía.** Volver a ejecutar `invite` conserva el alta. Si se perdió el correo o falló la solicitud de envío y el usuario todavía necesita establecer contraseña, usa la misma cuenta y rol con `node tools/beta/invite.mjs resend @ambito @persona --apply`. El nuevo mensaje reemplaza la contraseña temporal anterior.
- **Alta interrumpida antes de la membresía.** Verifica en el pool del ambiente que fue la identidad recién creada para esa persona, comprueba el correo y el estado `FORCE_CHANGE_PASSWORD`. Obtén allí su atributo `sub` y completa la misma invitación con `node tools/beta/invite.mjs invite @ambito @persona --resume-sub SUB_VERIFICADO --apply`. Las altas previas con otra membresía requieren revisión individual.
- **Baja.** En la tabla indicada por `MembershipsTableName`, actualiza únicamente la membresía activa de `PK=SUB#<sub>` y `SK=ORG#<organización>#ACCOUNT#<cuenta>` a `status=inactive`. Deshabilita ese usuario en el pool del ambiente. Comprueba que la siguiente consulta autenticada a `/api/session` recibe 403 por membresía inactiva o 401 por token inválido. Las consultas de identidad leen la tabla con consistencia fuerte. El historial de pedidos conserva sus claves.
- **Recuperación después del primer acceso.** El reenvío de invitaciones está limitado al estado `FORCE_CHANGE_PASSWORD`. Para una cuenta confirmada, aplica la recuperación de contraseña de Cognito. El autoservicio requiere un correo verificado. La herramienta de alta conserva el estado de verificación establecido por Cognito.

[Creación y reenvío de invitaciones en Cognito](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_AdminCreateUser.html) · [Recuperación de contraseña](https://docs.aws.amazon.com/cognito/latest/developerguide/managing-users-passwords.html).

## Demo privada del propietario en producción

La demo utiliza una organización y cuenta comercial de muestra, con identidades independientes de comprador y vendedor y dos artículos en MXN. El operador usa Python 3 con boto3, una sesión AWS del ambiente y el ID verificado de la cuenta. El siguiente procedimiento prepara la demo de producción cuando el responsable solicite su alta.

```powershell
$regionDemo = 'us-east-1'
$cuentaAwsDemo = Read-Host 'ID de la cuenta AWS de producción'
python -B tools/beta/owner_demo.py --region $regionDemo --aws-account $cuentaAwsDemo
python -B tools/beta/owner_demo.py --region $regionDemo --aws-account $cuentaAwsDemo --apply
node tools/beta/demo-smoke.mjs $regionDemo $cuentaAwsDemo
```

El smoke requiere Chromium instalado para la versión de Playwright de este repositorio. Abre dos sesiones nuevas, comprueba el rol y el acceso al catálogo o a la vista de vendedor. Los pedidos del propietario se conservan entre sesiones. Las cuentas tienen direcciones reservadas en `example.invalid`, se crean en Cognito con envío suprimido y usan contraseñas aleatorias permanentes. El almacén persistente de las credenciales es Parameter Store, en parámetros estándar `SecureString` cifrados con la clave de SSM del ambiente. Una ejecución posterior conserva las claves y comprueba que usuarios, membresías y catálogo pertenecen a esta demo. Si encuentra datos divergentes, pide revisión.

Para obtener el correo y contraseña del rol deseado, el propietario ejecuta una de estas consultas en una terminal privada con el perfil autorizado. La salida descifrada es confidencial. El rol de provisión requiere además `ssm:GetParameter` y `ssm:PutParameter` para esos dos nombres y `cognito-idp:AdminSetUserPassword` para el pool. Limita la lectura de los parámetros a los responsables de la demo.

```powershell
aws ssm get-parameter --region us-east-1 --name /surtironda/production/beta-demo/buyer --with-decryption --query Parameter.Value --output text --no-cli-pager
aws ssm get-parameter --region us-east-1 --name /surtironda/production/beta-demo/seller --with-decryption --query Parameter.Value --output text --no-cli-pager
```

### Demo privada de testing

Para preparar o revisar las cuentas persistentes del ambiente testing, usa el mismo rol operador del ambiente con los siguientes comandos desde la raíz. El script conserva los parámetros existentes al repetir la operación. Producción sigue siendo el valor predeterminado cuando se omite el ambiente.

```powershell
$cuentaAwsTesting = Read-Host 'ID de la cuenta AWS de testing'
python -B tools/beta/owner_demo.py --stage testing --region us-east-1 --aws-account $cuentaAwsTesting --apply
node --use-system-ca tools/beta/demo-smoke.mjs us-east-1 $cuentaAwsTesting testing
```

Abre https://surtironda-testing.lynxpardelle.com/pedidos y pulsa **Iniciar sesión**. El propietario puede consultar en una terminal privada las credenciales del comprador o del vendedor. Cada rol cuenta con una identidad distinta y ambos comparten el catálogo de demostración de testing.

```powershell
aws ssm get-parameter --region us-east-1 --name /surtironda/testing/beta-demo/buyer --with-decryption --query Parameter.Value --output text --no-cli-pager
aws ssm get-parameter --region us-east-1 --name /surtironda/testing/beta-demo/seller --with-decryption --query Parameter.Value --output text --no-cli-pager
```
