export class IdentityError extends Error {
  constructor(statusCode) {
    super(statusCode === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
    this.statusCode = statusCode;
    this.code = this.message;
  }
}

export function validIdentityId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
}

// The API Gateway JWT authorizer verifies the signature, issuer, client and lifetime.
// Only its integration context is authoritative. The body and headers are user input.
export function verifiedSubject(event) {
  const jwt = event?.requestContext?.authorizer?.jwt;
  const claims = jwt?.claims;
  if (claims?.token_use !== 'access' || !validIdentityId(claims.sub)
      || !Array.isArray(jwt.scopes) || !jwt.scopes.includes('openid')) {
    throw new IdentityError(401);
  }
  return claims.sub;
}

let lambdaClient;
async function lookupByIdentityService(subject) {
  const functionName = process.env.IDENTITY_FUNCTION;
  if (!functionName) throw new Error('Missing identity service configuration');
  const { LambdaClient, InvokeCommand } = await import('@aws-sdk/client-lambda');
  lambdaClient ??= new LambdaClient({});
  const result = await lambdaClient.send(new InvokeCommand({
    FunctionName: functionName,
    Payload: Buffer.from(JSON.stringify({ operation: 'resolveMembership', subject })),
  }));
  if (result.FunctionError || !result.Payload) throw new Error('Identity service unavailable');
  const response = JSON.parse(Buffer.from(result.Payload).toString());
  if (response.statusCode === 403) throw new IdentityError(403);
  if (response.statusCode !== 200 || response.identity?.subject !== subject) {
    throw new Error('Invalid identity service response');
  }
  return response.identity;
}

export async function authorizeRequest(event, { roles = ['buyer', 'seller'], resolve = lookupByIdentityService } = {}) {
  const subject = verifiedSubject(event);
  const identity = await resolve(subject);
  if (identity?.subject !== subject || !roles.includes(identity.role)) throw new IdentityError(403);
  return identity;
}
