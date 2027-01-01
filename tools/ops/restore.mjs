import assert from 'node:assert/strict';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import * as sdk from '@aws-sdk/client-dynamodb';
import { assertCanary } from './concurrency.mjs';
import { orderKey } from '../../services/orders/repository.mjs';
import { validateRestoredTarget } from './restore-guard.mjs';

const [stage, region, canaryPath, proofPath, extra] = process.argv.slice(2);
if (
  !['development', 'testing'].includes(stage) ||
  !/^[a-z]{2}-[a-z0-9-]+-\d+$/.test(region ?? '') ||
  !canaryPath ||
  !proofPath ||
  canaryPath === proofPath ||
  extra
) {
  throw new Error(
    'Uso: node tools/ops/restore.mjs <development|testing> <región> <recibo QA> <archivo ensayo>',
  );
}
const { concurrency: canary } = JSON.parse(await readFile(canaryPath, 'utf8'));
assertCanary(canary);
assert.equal(canary.stage, stage);
assert.equal(canary.requests, 20);
assert.match(canary.idempotencyKey, /^qa-[0-9a-f-]{36}$/);
const key = orderKey({ ...canary, role: 'buyer' }, canary.orderId);
const retryKey = {
  ...key,
  SK: { S: 'RETRY#' + Buffer.from(canary.buyerId).toString('base64url') + '#' + canary.idempotencyKey },
};
const names = JSON.parse(await readFile(new URL('../../infra/environments.json', import.meta.url)));
const stackName = names[stage].stackName;
function cfn(subcommand, args) {
  return JSON.parse(
    execFileSync(
      'aws',
      [
        'cloudformation',
        subcommand,
        '--stack-name',
        stackName,
        '--region',
        region,
        '--output',
        'json',
        '--no-cli-pager',
        ...args,
      ],
      { encoding: 'utf8' },
    ),
  );
}
const {
  Stacks: [stack],
} = cfn('describe-stacks', []);
assert.equal(stack.StackName, stackName);
const outputs = Object.fromEntries(stack.Outputs.map((row) => [row.OutputKey, row.OutputValue]));
assert.equal(outputs.Stage, stage);
const sourceName = outputs.OrdersTableName;
assert.equal(
  cfn('describe-stack-resource', ['--logical-resource-id', 'OrdersTable']).StackResourceDetail
    .PhysicalResourceId,
  sourceName,
);
const client = new sdk.DynamoDBClient({ region });
const describe = async (name) => (await client.send(new sdk.DescribeTableCommand({ TableName: name }))).Table;
async function tableOrNull(name) {
  try {
    return await describe(name);
  } catch (error) {
    if (error.name === 'ResourceNotFoundException') return null;
    throw error;
  }
}
const source = await describe(sourceName);
const account = stack.StackId.split(':')[4];
const partition = stack.StackId.split(':')[1];
const arnPrefix = 'arn:' + partition + ':dynamodb:' + region + ':' + account + ':table/';
assert.equal(source.TableArn, arnPrefix + sourceName);

async function readPair(name) {
  const read = async (Key) =>
    (await client.send(new sdk.GetItemCommand({ TableName: name, Key, ConsistentRead: true }))).Item?.data?.S;
  const [orderData, replayData] = await Promise.all([read(key), read(retryKey)]);
  assert.ok(orderData && replayData, 'Deben existir el pedido y el registro de reintento del canario.');
  const order = JSON.parse(orderData);
  assert.equal(order.id, canary.orderId);
  assert.equal(order.totalMinor, canary.totalMinor);
  assert.equal(order.createdAt, canary.confirmedAt);
  assert.deepEqual(JSON.parse(replayData).order, order);
  return createHash('sha256')
    .update(JSON.stringify([orderData, replayData]))
    .digest('hex');
}
async function checkSyntheticKeys() {
  let cursor;
  do {
    const page = await client.send(
      new sdk.ScanCommand({
        TableName: sourceName,
        ProjectionExpression: 'PK',
        ConsistentRead: true,
        ExclusiveStartKey: cursor,
      }),
    );
    for (const row of page.Items ?? []) {
      assert.match(
        row.PK?.S ?? '',
        /^ORG#qa-[0-9a-f]{12}(?:-external)?#ACCOUNT#(?:centro|externa)$/,
        'La tabla origen contiene una partición ajena al ensayo sintético.',
      );
    }
    cursor = page.LastEvaluatedKey;
  } while (cursor);
}
let proof;
const targetPrefix = 'surtironda-restore-' + stage + '-';
try {
  proof = JSON.parse(await readFile(proofPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  proof = {
    stage,
    region,
    sourceArn: source.TableArn,
    sourceId: source.TableId,
    canaryId: canary.orderId,
    target: targetPrefix + randomUUID(),
    startedAt: new Date().toISOString(),
  };
  await writeFile(proofPath, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
}
assert.equal(proof.stage, stage);
assert.equal(proof.region, region);
assert.equal(proof.sourceArn, source.TableArn);
assert.equal(proof.sourceId, source.TableId);
assert.equal(proof.canaryId, canary.orderId);
assert.ok(proof.target.startsWith(targetPrefix));
assert.match(proof.target.slice(targetPrefix.length), /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
assert.notEqual(proof.target, sourceName);
const save = async () => {
  const temp = proofPath + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
  await rename(temp, proofPath);
};
async function poll(label, check, timeoutMinutes) {
  const deadline = Date.now() + timeoutMinutes * 60000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(15000);
  }
  throw new Error('Tiempo agotado en ' + label + '. Reanuda este mismo recibo.');
}
async function validateBackup() {
  assert.ok(proof.backupArn.startsWith(source.TableArn + '/backup/'));
  const { BackupDescription: backup } = await client.send(
    new sdk.DescribeBackupCommand({ BackupArn: proof.backupArn }),
  );
  assert.equal(backup.SourceTableDetails.TableId, source.TableId);
  assert.equal(backup.BackupDetails.BackupName, proof.target);
  return backup.BackupDetails.BackupStatus === 'AVAILABLE';
}
async function rememberAcceptance(table, requestId, eventId) {
  assert.equal(table.TableArn, arnPrefix + proof.target);
  assert.ok(table.TableId && requestId);
  proof.restoreAcceptance = {
    requestId,
    eventId,
    tableId: table.TableId,
    tableArn: table.TableArn,
    sourceBackupArn: proof.backupArn,
  };
  validateRestoredTarget(table, proof, source, arnPrefix);
  await save();
}

// Recover an interruption between acceptance by DynamoDB and persistence of its response.
// A successful CloudTrail event must match this account, table, backup and creation instant.
async function recoverAcceptance(table) {
  const created = table.CreationDateTime.getTime();
  const when = (ms) => new Date(ms).toISOString();
  const { Events } = JSON.parse(
    execFileSync(
      'aws',
      [
        'cloudtrail',
        'lookup-events',
        '--region',
        region,
        '--lookup-attributes',
        'AttributeKey=EventName,AttributeValue=RestoreTableFromBackup',
        '--start-time',
        when(created - 5000),
        '--end-time',
        when(created + 5000),
        '--output',
        'json',
        '--no-cli-pager',
      ],
      { encoding: 'utf8' },
    ),
  );
  const matches = Events.map((row) => JSON.parse(row.CloudTrailEvent)).filter(
    (event) =>
      event.eventSource === 'dynamodb.amazonaws.com' &&
      event.eventName === 'RestoreTableFromBackup' &&
      !event.errorCode &&
      event.recipientAccountId === account &&
      event.awsRegion === region &&
      event.requestParameters?.backupArn === proof.backupArn &&
      event.requestParameters?.targetTableName === proof.target &&
      Math.abs(Date.parse(event.eventTime) - created) <= 5000,
  );
  assert.equal(matches.length, 1, 'Reanuda cuando esté disponible el evento exacto en CloudTrail.');
  await rememberAcceptance(table, matches[0].requestID, matches[0].eventID);
}
async function cleanup() {
  const target = await tableOrNull(proof.target);
  if (target && target.TableStatus !== 'DELETING') {
    validateRestoredTarget(target, proof, source, arnPrefix);
    proof.deleteIssuedAt = new Date().toISOString();
    await save();
    await client.send(new sdk.DeleteTableCommand({ TableName: proof.target }));
  }
  assert.ok(proof.deleteIssuedAt, 'Falta la comprobación de limpieza.');
  await poll('limpieza', async () => (await tableOrNull(proof.target)) === null, 15);
}
async function run() {
  if (proof.verificationFailedAt) {
    await cleanup();
    throw new Error('La prueba de contenido falló. La tabla restaurada se retiró. Revisa la evidencia.');
  }
  if (proof.completedAt) {
    assert.equal(await tableOrNull(proof.target), null);
    return;
  }
  const digest = await readPair(sourceName);
  if (!proof.backupArn) {
    await checkSyntheticKeys();
    assert.equal(await tableOrNull(proof.target), null);
    // On-demand backups have a one-minute uncertainty window around the backup request.
    const age = Date.now() - Date.parse(canary.confirmedAt);
    assert.ok(Number.isFinite(age) && age >= -30000, 'Fecha de canario inválida.');
    if (age < 75000) await sleep(75000 - age);
    const { BackupDetails } = await client.send(
      new sdk.CreateBackupCommand({ TableName: sourceName, BackupName: proof.target }),
    );
    proof.backupArn = BackupDetails.BackupArn;
    proof.sourceDigest = digest;
    await save();
  }
  assert.equal(digest, proof.sourceDigest);
  await poll('backup', validateBackup, 20);
  let target = await tableOrNull(proof.target);
  if (!target && !proof.deleteIssuedAt && !proof.verifiedAt) {
    const result = await client.send(
      new sdk.RestoreTableFromBackupCommand({
        BackupArn: proof.backupArn,
        TargetTableName: proof.target,
        BillingModeOverride: 'PAY_PER_REQUEST',
      }),
    );
    if (result.TableDescription?.TableId)
      await rememberAcceptance(result.TableDescription, result.$metadata.requestId);
  }
  if (!proof.verifiedAt) {
    await poll(
      'restauración',
      async () => {
        target = await tableOrNull(proof.target);
        if (!target || target.TableStatus !== 'ACTIVE') return false;
        if (!proof.restoreAcceptance && !target.RestoreSummary?.SourceBackupArn)
          await recoverAcceptance(target);
        validateRestoredTarget(target, proof, source, arnPrefix);
        return true;
      },
      30,
    );
    proof.targetId = target.TableId;
    await save();
    try {
      proof.restoredDigest = await readPair(proof.target);
      assert.equal(proof.restoredDigest, proof.sourceDigest);
      proof.verifiedAt = new Date().toISOString();
      await save();
    } catch (error) {
      proof.verificationFailedAt = new Date().toISOString();
      await save();
      await cleanup();
      throw error;
    }
  }
  assert.equal(proof.restoredDigest, proof.sourceDigest);
  await cleanup();
  proof.completedAt = new Date().toISOString();
  await save();
}
try {
  await run();
  console.log(
    JSON.stringify(
      {
        stage,
        sourceDigest: proof.sourceDigest,
        restoredDigest: proof.restoredDigest,
        backupArn: proof.backupArn,
        deletedRestoreTable: proof.target,
        completedAt: proof.completedAt,
      },
      null,
      2,
    ),
  );
} finally {
  client.destroy();
}
