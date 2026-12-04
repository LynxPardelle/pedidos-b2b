import { authorizeRequest, IdentityError } from '../shared/identity.mjs';
import { resolveMembership } from './memberships.mjs';

export function createHandler(resolve = resolveMembership) {
  return async function handle(event) {
    // Only IAM-authorized service Lambdas can send a direct invocation. HTTP API
    // puts user data inside its envelope and always supplies requestContext.
    if (event?.operation === 'resolveMembership' && !event.requestContext) {
      try {
        return { statusCode: 200, identity: await resolve(event.subject) };
      } catch (error) {
        if (error instanceof IdentityError) return { statusCode: error.statusCode };
        throw error;
      }
    }
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    try {
      const identity = await authorizeRequest(event, { resolve });
      return { statusCode: 200, headers, body: JSON.stringify(identity) };
    } catch (error) {
      if (error instanceof IdentityError) {
        return { statusCode: error.statusCode, headers, body: JSON.stringify({ error: error.code }) };
      }
      return { statusCode: 503, headers, body: JSON.stringify({ error: 'IDENTITY_UNAVAILABLE' }) };
    }
  };
}

export const handler = createHandler();
