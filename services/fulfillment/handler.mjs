import { authorizeRequest } from '../shared/identity.mjs';
import {
  accountPartition,
  BusinessError,
  errorResponse,
  invokeService,
  parseBody,
  response,
} from '../shared/business-http.mjs';

const transitions = {
  submitted: ['accepted', 'cancelled'],
  accepted: ['partially_fulfilled', 'fulfilled', 'cancelled'],
  partially_fulfilled: ['partially_fulfilled', 'fulfilled'],
  fulfilled: [],
  cancelled: [],
};

export function initialState(order) {
  return {
    orderId: order.id,
    status: 'submitted',
    version: 1,
    lines: order.lines.map(({ sku, quantity }) => ({ sku, orderedQuantity: quantity, fulfilledQuantity: 0 })),
  };
}

export function advance(current, command) {
  if (!Number.isSafeInteger(command?.expectedVersion) || typeof command?.status !== 'string')
    throw new BusinessError(400, 'INVALID_COMMAND');
  if (current.version !== command.expectedVersion) throw new BusinessError(409, 'VERSION_CONFLICT');
  if (!transitions[current.status].includes(command.status))
    throw new BusinessError(409, 'INVALID_TRANSITION');
  const changes = new Map();
  const submitted = command.lines ?? [];
  if (!Array.isArray(submitted) || submitted.length > current.lines.length)
    throw new BusinessError(400, 'INVALID_LINES');
  for (const line of submitted) {
    if (
      typeof line?.sku !== 'string' ||
      changes.has(line.sku) ||
      !Number.isSafeInteger(line.fulfilledQuantity)
    )
      throw new BusinessError(400, 'INVALID_LINES');
    changes.set(line.sku, line.fulfilledQuantity);
  }
  let increased = false;
  const lines = current.lines.map((line) => {
    if (!changes.has(line.sku)) return line;
    const quantity = changes.get(line.sku);
    changes.delete(line.sku);
    if (quantity < line.fulfilledQuantity || quantity > line.orderedQuantity)
      throw new BusinessError(400, 'INVALID_FULFILLED_QUANTITY');
    if (quantity > line.fulfilledQuantity) increased = true;
    return { ...line, fulfilledQuantity: quantity };
  });
  if (changes.size) throw new BusinessError(400, 'UNKNOWN_SKU');
  const any = lines.some((line) => line.fulfilledQuantity > 0);
  const all = lines.every((line) => line.fulfilledQuantity === line.orderedQuantity);
  if (
    (['cancelled', 'accepted'].includes(command.status) && any) ||
    (command.status === 'partially_fulfilled' && (!increased || all)) ||
    (command.status === 'fulfilled' && !all)
  )
    throw new BusinessError(409, 'STATUS_QUANTITY_MISMATCH');
  return { ...current, status: command.status, version: current.version + 1, lines };
}

export function createFulfillmentHandler({ authorize = authorizeRequest, loadOrder, repository }) {
  return async (event) => {
    try {
      const method = event.requestContext?.http?.method;
      if (!['PATCH', 'GET'].includes(method)) throw new BusinessError(404, 'NOT_FOUND');
      const access = await authorize(event, { roles: method === 'PATCH' ? ['seller'] : ['buyer', 'seller'] });
      const order = await loadOrder(access, event.pathParameters.orderId);
      const current = (await repository.get(access, order.id)) ?? initialState(order);
      if (method === 'GET') return response(200, { fulfillment: current });
      const next = advance(current, parseBody(event));
      await repository.save(access, current.version, next);
      return response(200, { fulfillment: next });
    } catch (error) {
      return errorResponse(error);
    }
  };
}

export function createFulfillmentRepository(client, tableName, sdk) {
  const key = (access, id) => ({ PK: { S: accountPartition(access) }, SK: { S: 'FULFILLMENT#' + id } });
  return {
    async get(access, id) {
      const { Item } = await client.send(
        new sdk.GetItemCommand({ TableName: tableName, Key: key(access, id), ConsistentRead: true }),
      );
      return Item ? JSON.parse(Item.data.S) : null;
    },
    async save(access, expectedVersion, next) {
      try {
        await client.send(
          new sdk.PutItemCommand({
            TableName: tableName,
            Item: {
              ...key(access, next.orderId),
              data: { S: JSON.stringify(next) },
              version: { N: String(next.version) },
            },
            ConditionExpression: expectedVersion === 1 ? 'attribute_not_exists(PK)' : '#v = :expected',
            ...(expectedVersion === 1
              ? {}
              : {
                  ExpressionAttributeNames: { '#v': 'version' },
                  ExpressionAttributeValues: { ':expected': { N: String(expectedVersion) } },
                }),
          }),
        );
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException')
          throw new BusinessError(409, 'VERSION_CONFLICT');
        throw error;
      }
    },
  };
}

let app;
export async function handler(event) {
  if (!app) {
    const sdk = await import('@aws-sdk/client-dynamodb');
    app = createFulfillmentHandler({
      repository: createFulfillmentRepository(new sdk.DynamoDBClient({}), process.env.FULFILLMENT_TABLE, sdk),
      loadOrder: async (access, orderId) =>
        (
          await invokeService(process.env.ORDERS_FUNCTION, {
            operation: 'readAuthorizedOrder',
            access,
            orderId,
          })
        ).order,
    });
  }
  return app(event);
}
