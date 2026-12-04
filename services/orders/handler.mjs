import { authorizeRequest } from '../shared/identity.mjs';
import {
  BusinessError,
  errorResponse,
  invokeService,
  parseBody,
  response,
} from '../shared/business-http.mjs';
import { createOrderRepository } from './repository.mjs';
import { createOrderService } from './service.mjs';

export function createOrdersHandler({ authorize = authorizeRequest, service }) {
  return async (event) => {
    try {
      // Only the fulfillment Lambda has IAM permission for this direct invocation.
      if (!event.requestContext && event.operation === 'readAuthorizedOrder') {
        const { access } = event;
        if (
          !access?.organizationId ||
          !access.accountId ||
          !['seller', 'buyer'].includes(access.role) ||
          (access.role === 'buyer' && !access.buyerId)
        )
          throw new BusinessError(403, 'FORBIDDEN');
        return response(200, { order: await service.get(access, event.orderId) });
      }
      const write = event.routeKey === 'POST /api/orders';
      const access = await authorize(event, { roles: write ? ['buyer'] : ['buyer', 'seller'] });
      if (write) {
        const key = event.headers?.['idempotency-key'];
        const { order, replayed } = await service.confirm(access, parseBody(event), key);
        return response(replayed ? 200 : 201, { order });
      }
      if (event.routeKey === 'GET /api/orders/{orderId}')
        return response(200, { order: await service.get(access, event.pathParameters.orderId) });
      if (event.routeKey === 'GET /api/orders')
        return response(200, await service.list(access, event.queryStringParameters?.cursor));
      throw new BusinessError(404, 'NOT_FOUND');
    } catch (error) {
      return errorResponse(error);
    }
  };
}

let app;
export async function handler(event) {
  if (!app) {
    const sdk = await import('@aws-sdk/client-dynamodb');
    app = createOrdersHandler({
      service: createOrderService({
        repository: createOrderRepository(new sdk.DynamoDBClient({}), process.env.ORDERS_TABLE, sdk),
        loadCatalog: (access) =>
          invokeService(process.env.CATALOG_FUNCTION, { operation: 'readAccountCatalog', access }),
      }),
    });
  }
  return app(event);
}
