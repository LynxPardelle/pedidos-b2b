import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { validIdentityId } from '../../services/shared/identity.mjs';
import { accountPartition } from '../../services/shared/business-http.mjs';

const environments = JSON.parse(readFileSync(new URL('../../infra/environments.json', import.meta.url)));
const strings = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { S: value }]));
const help = `SurtiRonda · beta por invitación
node tools/beta/invite.mjs invite|resend|catalog --stage testing --region us-east-1 --aws-account 123456789012 --org ID --account ID
Para invite/resend añade --email CORREO --role buyer|seller.
Sin --apply sólo consulta y muestra el resultado previsto. --profile PERFIL es opcional.
Si invite se interrumpió antes de asignar la membresía, usa --resume-sub SUB tras verificar el sub en Cognito.
catalog crea dos artículos de muestra únicamente si la cuenta aún no tiene un catálogo.`;

function awsCaller({region, profile}) {
  return (service, operation, body) => {
    const args = [service, operation, '--region', region, '--no-cli-pager', '--output', 'json', '--cli-input-json', JSON.stringify(body)];
    if (profile) args.push('--profile', profile);
    const result = spawnSync('aws', args, {
      encoding: 'utf8', windowsHide: true, timeout: 60_000,
      env: {...process.env, AWS_CLI_AUTO_PROMPT: 'off', AWS_PAGER: '', AWS_MAX_ATTEMPTS: '1'},
    });
    if (result.status !== 0) {
      const code = result.stderr?.match(/An error occurred \(([\w.]+)\)/)?.[1] ?? result.error?.code ?? 'AWS_CLI_ERROR';
      // AWS may include usernames or email addresses in raw diagnostics.
      const error = new Error(service + ' ' + operation + ' · ' + code);
      error.code = code;
      throw error;
    }
    return result.stdout.trim() ? JSON.parse(result.stdout) : {};
  };
}

export function validate(action, options) {
  if (!['invite', 'resend', 'catalog'].includes(action)) throw new Error(help);
  if (!Object.hasOwn(environments, options.stage) || !/^[a-z]{2}(-[a-z0-9]+)+-\d+$/.test(options.region)
      || !/^\d{12}$/.test(options['aws-account'])) throw new Error('Indica el ambiente, la región y los 12 dígitos de la cuenta AWS.');
  if (![options.org, options.account].every(validIdentityId)) throw new Error('Organización o cuenta comercial no válida.');
  if (action === 'catalog') {
    if (options.email || options.role || options['resume-sub']) throw new Error('El catálogo sólo recibe ámbito de organización y cuenta.');
  } else {
    if (!['buyer', 'seller'].includes(options.role) || typeof options.email !== 'string'
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(options.email) || options.email.length > 128) {
      throw new Error('Indica un correo válido y un rol buyer o seller.');
    }
    if (options['resume-sub'] && (action !== 'invite' || !validIdentityId(options['resume-sub']))) {
      throw new Error('--resume-sub requiere invite y un sub válido.');
    }
  }
}

export function operate(action, opts, aws = awsCaller(opts)) {
  validate(action, opts);
  const lane = environments[opts.stage];
  const stack = aws('cloudformation', 'describe-stacks', {StackName: lane.stackName}).Stacks?.[0];
  const outputs = Object.fromEntries((stack?.Outputs ?? []).map(({OutputKey, OutputValue}) => [OutputKey, OutputValue]));
  const arn = stack?.StackId?.split(':') ?? [];
  if (arn[4] !== opts['aws-account'] || arn[3] !== opts.region || outputs.Stage !== opts.stage ||
      stack.StackName !== lane.stackName || !['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(stack.StackStatus)) {
    throw new Error('El stack no corresponde al ambiente, región y cuenta AWS indicados o sigue cambiando.');
  }
  const {MembershipsTableName: table, UserPoolId: pool, CatalogTableName: catalogs} = outputs;
  if (!table || !pool || !catalogs) throw new Error('Faltan outputs de identidad o catálogo en el stack.');
  const organizationId = opts.org, accountId = opts.account;
  if (action === 'catalog') {
    const key = strings({PK: accountPartition({organizationId, accountId}), SK: 'CATALOG'});
    const current = aws('dynamodb', 'get-item', {TableName: catalogs, Key: key, ConsistentRead: true});
    if (current.Item) return 'La cuenta ya tiene un catálogo. Se conserva íntegro.';
    if (!opts.apply) return 'Se crearían dos artículos de muestra en MXN.';
    const data = {version: 'beta-demo-1', currency: 'MXN', items: [
      {sku: 'MUESTRA-A', name: 'Caja de muestra', unitPriceMinor: 1250, available: true},
      {sku: 'MUESTRA-B', name: 'Kit de muestra', unitPriceMinor: 7300, available: true},
    ]};
    aws('dynamodb', 'put-item', {TableName: catalogs, Item: {...key, data: {S: JSON.stringify(data)}},
      ConditionExpression: 'attribute_not_exists(PK)'});
    return 'Se creó el catálogo de muestra.';
  }
  const userRef = {UserPoolId: pool, Username: opts.email};
  let user;
  let createdHere = false;
  try { user = aws('cognito-idp', 'admin-get-user', userRef); }
  catch (error) { if (error.code !== 'UserNotFoundException') throw error; }

  if (!user) {
    if (action === 'resend' || opts['resume-sub']) throw new Error('No existe un usuario para ese correo en este pool.');
    if (!opts.apply) return 'Se crearía el usuario, se asociaría su membresía y Cognito enviaría la invitación.';
    // No email or temporary password leaves Cognito until the identity is associated.
    const created = aws('cognito-idp', 'admin-create-user', {...userRef, MessageAction: 'SUPPRESS',
      UserAttributes: [{Name: 'email', Value: opts.email}], DesiredDeliveryMediums: ['EMAIL']}).User;
    user = {...created, UserAttributes: created.Attributes};
    createdHere = true;
  } else if (!user.Enabled) {
    throw new Error('La identidad está deshabilitada. No se cambiará.');
  }
  const subject = user.UserAttributes?.find(row => row.Name === 'sub')?.Value;
  const email = user.UserAttributes?.find(row => row.Name === 'email')?.Value;
  if (!validIdentityId(subject) || email?.toLowerCase() !== opts.email.toLowerCase()) throw new Error('Cognito devolvió una identidad inesperada.');
  const partition = 'SUB#' + subject;
  const scope = {PK: partition, SK: 'ORG#' + organizationId + '#ACCOUNT#' + accountId, organizationId, accountId, role: opts.role};
  const membership = {...scope, status: 'active', ...(opts.role === 'buyer' ? {buyerId: subject} : {})};
  const marker = {...scope, SK: 'BETA#INVITATION'};
  const listing = aws('dynamodb', 'query', {
    TableName: table, ConsistentRead: true, KeyConditionExpression: 'PK = :key', ExpressionAttributeValues: {':key': {S: partition}}, Limit: 3,
  });
  const rows = listing.Items ?? [];
  const matches = (row, expected) => Object.entries(expected).every(([key, value]) => row[key]?.S === value);
  const bound = !listing.LastEvaluatedKey && rows.length === 2 &&
    rows.some(row => matches(row, membership)) && rows.some(row => matches(row, marker) && !row.status);
  if (!bound && (rows.length || listing.LastEvaluatedKey)) throw new Error('El ámbito, rol o estado existente difiere. Revisa la membresía sin sobrescribirla.');
  if (bound && action === 'invite') return 'Esta invitación ya tiene la membresía indicada. Para emitir otro correo temporal usa resend.';
  if (user.UserStatus !== 'FORCE_CHANGE_PASSWORD') throw new Error('El usuario ya confirmó su contraseña o no admite una invitación temporal.');
  if (action === 'resend' && !bound) throw new Error('No hay una membresía de beta activa y coincidente para reenviar.');
  if (!bound) {
    // Only the create winner, or an explicit recovery bound to the Cognito sub, may claim an unassociated user.
    if (!createdHere && opts['resume-sub'] !== subject) {
      throw new Error('El correo ya existe sin una membresía de beta. Verifica el sub en Cognito y usa --resume-sub si es un alta interrumpida.');
    }
    if (!opts.apply) return 'Se completaría la membresía del usuario pendiente y se solicitaría el correo.';
    const writes = [marker, membership].map(values => ({Put: {TableName: table, Item: strings(values), ConditionExpression: 'attribute_not_exists(PK)'}}));
    aws('dynamodb', 'transact-write-items', {TransactItems: writes});
  }
  if (!opts.apply) return 'Se solicitaría una nueva contraseña temporal para la misma membresía.';
  aws('cognito-idp', 'admin-create-user', {...userRef, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'],
    UserAttributes: [{Name: 'email', Value: email}]});
  return 'Cognito aceptó la solicitud de envío. Verifica la recepción con el invitado.';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const {values, positionals} = parseArgs({allowPositionals: true, options: {
      ...Object.fromEntries(['stage','region','aws-account','org','account','profile','email','role','resume-sub'].map(name => [name, {type: 'string'}])),
      apply: {type: 'boolean'}, help: {type: 'boolean'},
    }});
    if (values.help) console.log(help);
    else {
      if (positionals.length !== 1) throw new Error(help);
      console.log(operate(positionals[0], values));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
