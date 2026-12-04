import { authorizeRequest } from '../shared/identity.mjs';
import { accountPartition, BusinessError, errorResponse, response } from '../shared/business-http.mjs';

export function publicCatalog(data) {
  if (!data) throw new BusinessError(404, 'CATALOG_NOT_FOUND');
  if (
    typeof data.version !== 'string' ||
    !data.version.length ||
    data.version.length > 128 ||
    !/^[A-Z]{3}$/.test(data.currency) ||
    !Array.isArray(data.items)
  )
    throw new Error('Invalid catalog snapshot');
  const seen = new Set();
  const items = data.items
    .filter((item) => item.available === true)
    .map(({ sku, name, unitPriceMinor }) => {
      if (
        typeof sku !== 'string' ||
        !sku.trim() ||
        sku.length > 128 ||
        seen.has(sku) ||
        typeof name !== 'string' ||
        !name.trim() ||
        !Number.isSafeInteger(unitPriceMinor) ||
        unitPriceMinor < 0
      ) {
        throw new Error('Invalid available product');
      }
      seen.add(sku);
      return { sku, name, unitPriceMinor };
    });
  return { version: data.version, currency: data.currency, items };
}

export function createCatalogHandler({ authorize = authorizeRequest, readCatalog }) {
  return async (event) => {
    try {
      // API Gateway supplies the complete event. Direct Lambda invocations are IAM-only.
      const access = event.requestContext
        ? await authorize(event, { roles: ['buyer', 'seller'] })
        : event.operation === 'readAccountCatalog'
          ? event.access
          : null;
      if (!access?.organizationId || !access.accountId) throw new BusinessError(403, 'FORBIDDEN');
      return response(200, publicCatalog(await readCatalog(access)));
    } catch (error) {
      return errorResponse(error);
    }
  };
}

export function createCatalogReader(client, tableName, sdk) {
  return async (access) => {
    const { Item } = await client.send(
      new sdk.GetItemCommand({
        TableName: tableName,
        Key: { PK: { S: accountPartition(access) }, SK: { S: 'CATALOG' } },
        ConsistentRead: true,
      }),
    );
    return Item ? JSON.parse(Item.data.S) : null;
  };
}

let read;
export const handler = createCatalogHandler({
  readCatalog: async (access) => {
    if (!read) {
      const sdk = await import('@aws-sdk/client-dynamodb');
      read = createCatalogReader(new sdk.DynamoDBClient({}), process.env.CATALOG_TABLE, sdk);
    }
    return read(access);
  },
});
