import { IdentityError, validIdentityId } from '../shared/identity.mjs';

let database;
async function* readMemberships(subject) {
  const tableName = process.env.MEMBERSHIPS_TABLE;
  if (!tableName) throw new Error('Missing membership table configuration');
  const { DynamoDBClient, QueryCommand } = await import('@aws-sdk/client-dynamodb');
  database ??= new DynamoDBClient({});
  yield* createMembershipReader(database, tableName, { QueryCommand })(subject);
}

export function createMembershipReader(client, tableName, { QueryCommand }) {
  return subject => queryMemberships(client, tableName, QueryCommand, subject);
}

async function* queryMemberships(client, tableName, QueryCommand, subject) {
  let cursor;
  do {
    const page = await client.send(new QueryCommand({
      TableName: tableName,
      ConsistentRead: true,
      KeyConditionExpression: 'PK = :principal',
      ExpressionAttributeValues: { ':principal': { S: 'SUB#' + subject } },
      ExclusiveStartKey: cursor,
    }));
    for (const item of page.Items ?? []) {
      yield {
        PK: item.PK?.S, SK: item.SK?.S, role: item.role?.S, status: item.status?.S,
        organizationId: item.organizationId?.S, accountId: item.accountId?.S, buyerId: item.buyerId?.S,
      };
    }
    cursor = page.LastEvaluatedKey;
  } while (cursor);
}

export async function resolveMembership(subject, list = readMemberships) {
  if (!validIdentityId(subject)) throw new IdentityError(403);
  let identity;
  for await (const row of list(subject)) {
    if (row.status !== 'active') continue;
    const { organizationId, accountId, buyerId, role } = row;
    // A user with multiple active memberships requires explicit account selection
    // in a future contract. Never silently select the first row.
    if (identity || row.PK !== 'SUB#' + subject || !validIdentityId(organizationId)
        || !validIdentityId(accountId) || row.SK !== 'ORG#' + organizationId + '#ACCOUNT#' + accountId
        || !['buyer', 'seller'].includes(role) || (role === 'buyer' && !validIdentityId(buyerId))) {
      throw new IdentityError(403);
    }
    identity = { subject, organizationId, accountId, buyerId: role === 'buyer' ? buyerId : null, role };
  }
  if (!identity) throw new IdentityError(403);
  return identity;
}
