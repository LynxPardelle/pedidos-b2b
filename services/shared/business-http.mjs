export class BusinessError extends Error {
  constructor(statusCode, code) {
    super(code);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function parseBody(event) {
  const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;
  if (typeof body !== 'string' || Buffer.byteLength(body) > 32_768)
    throw new BusinessError(400, 'INVALID_BODY');
  try {
    const value = JSON.parse(body);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    /* Send the same response for malformed and unsupported JSON. */
  }
  throw new BusinessError(400, 'INVALID_BODY');
}

export function response(statusCode, value) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(value),
  };
}

export function errorResponse(error) {
  if (error instanceof BusinessError || ['UNAUTHENTICATED', 'FORBIDDEN'].includes(error.code)) {
    return response(error.statusCode, { error: error.code });
  }
  console.error('Service operation failed', error.name);
  return response(500, { error: 'INTERNAL_ERROR' });
}

export function accountPartition({ organizationId, accountId }) {
  return 'ORG#' + encodeURIComponent(organizationId) + '#ACCOUNT#' + encodeURIComponent(accountId);
}

export async function invokeService(functionName, payload) {
  const { LambdaClient, InvokeCommand } = await import('@aws-sdk/client-lambda');
  lambdaClient ??= new LambdaClient({});
  const result = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: functionName,
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
  );
  if (result.FunctionError || !result.Payload) throw new BusinessError(503, 'SERVICE_UNAVAILABLE');
  const remote = JSON.parse(Buffer.from(result.Payload).toString('utf8'));
  const value = JSON.parse(remote.body);
  if (remote.statusCode !== 200) throw new BusinessError(remote.statusCode, value.error);
  return value;
}
let lambdaClient;
