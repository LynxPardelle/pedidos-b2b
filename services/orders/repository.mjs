import { accountPartition, BusinessError } from '../shared/business-http.mjs';

const buyerTag = (buyerId) => Buffer.from(buyerId).toString('base64url');
export const newOrderId = (buyerId, timestamp, uuid) =>
  buyerTag(buyerId) + '.' + String(timestamp).padStart(13, '0') + '-' + uuid;
export const orderPrefix = (access) =>
  access.role === 'seller' ? 'ORDER#' : 'ORDER#' + buyerTag(access.buyerId) + '.';

// Keys always come from verified membership. The order ID can select only within that scope.
function validOrderId(access, id) {
  return (
    typeof id === 'string' &&
    id.length <= 768 &&
    /^[A-Za-z0-9_-]+\.\d{13}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) &&
    ('ORDER#' + id).startsWith(orderPrefix(access))
  );
}

export function orderKey(access, id) {
  if (!validOrderId(access, id)) throw new BusinessError(404, 'ORDER_NOT_FOUND');
  return { PK: { S: accountPartition(access) }, SK: { S: 'ORDER#' + id } };
}

export function createOrderRepository(client, tableName, sdk) {
  const replayKey = (access, key) => ({
    PK: { S: accountPartition(access) },
    SK: { S: 'RETRY#' + buyerTag(access.buyerId) + '#' + key },
  });
  async function read(key) {
    const { Item } = await client.send(
      new sdk.GetItemCommand({ TableName: tableName, Key: key, ConsistentRead: true }),
    );
    return Item ? JSON.parse(Item.data.S) : null;
  }
  return {
    findReplay: (access, key) => read(replayKey(access, key)),
    get: (access, id) => read(orderKey(access, id)),
    async list(access, cursor) {
      if (cursor !== undefined && cursor !== null && !validOrderId(access, cursor)) {
        throw new BusinessError(400, 'INVALID_CURSOR');
      }
      const query = {
        TableName: tableName,
        ConsistentRead: true,
        Limit: 25,
        ScanIndexForward: false,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: {
          ':pk': { S: accountPartition(access) },
          ':prefix': { S: orderPrefix(access) },
        },
      };
      if (cursor) query.ExclusiveStartKey = orderKey(access, cursor);
      const { Items, LastEvaluatedKey } = await client.send(new sdk.QueryCommand(query));
      return {
        orders: (Items ?? []).map((item) => JSON.parse(item.data.S)),
        nextCursor: LastEvaluatedKey?.SK.S.slice(6) ?? null,
      };
    },
    async insert(access, key, requestHash, order) {
      const put = (itemKey, value) => ({
        Put: {
          TableName: tableName,
          Item: { ...itemKey, data: { S: JSON.stringify(value) } },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      });
      const command = new sdk.TransactWriteItemsCommand({
        TransactItems: [
          put(orderKey(access, order.id), order),
          put(replayKey(access, key), { requestHash, order }),
        ],
      });
      await client.send(command);
    },
  };
}
