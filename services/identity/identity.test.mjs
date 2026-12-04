import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from './handler.mjs';
import { resolveMembership } from './memberships.mjs';
import { authorizeRequest } from '../shared/identity.mjs';

const subject = 'synthetic-user';
const row = {
  PK: 'SUB#' + subject, SK: 'ORG#one#ACCOUNT#east',
  organizationId: 'one', accountId: 'east', buyerId: 'buyer-1', role: 'buyer', status: 'active',
};
const jwt = { claims: { sub: subject, token_use: 'access' }, scopes: ['openid'] };
const event = { requestContext: { authorizer: { jwt } } };
const read = (...rows) => requestedSubject => {
  assert.equal(requestedSubject, subject);
  return rows;
};
const resolve = requestedSubject => resolveMembership(requestedSubject, read(row));

test('only gateway access-token claims can initiate a membership lookup', async () => {
  const handler = createHandler(() => assert.fail('unauthenticated lookup'));
  for (const request of [
    {}, { headers: { authorization: 'Bearer synthetic' }, body: JSON.stringify(event) },
    { requestContext: { authorizer: { jwt: { ...jwt, claims: { sub: subject, token_use: 'id' } } } } },
    { requestContext: { authorizer: { jwt: { ...jwt, scopes: [] } } } },
    { requestContext: {}, body: JSON.stringify({ operation: 'resolveMembership', subject }) },
  ]) assert.equal((await handler(request)).statusCode, 401);
});

test('session returns only active server-bound scope, ignoring browser organization, account and role', async () => {
  const response = await createHandler(resolve)({
    ...event, headers: { 'x-organization-id': 'two' }, queryStringParameters: { accountId: 'west' },
    body: JSON.stringify({ organizationId: 'two', buyerId: 'other', role: 'seller' }),
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    subject, organizationId: 'one', accountId: 'east', buyerId: 'buyer-1', role: 'buyer',
  });
  assert.equal(response.headers['cache-control'], 'no-store');
  await assert.rejects(authorizeRequest(event, { roles: ['seller'], resolve }), { code: 'FORBIDDEN' });
});

test('membership key binds organization, account and principal, and ambiguous scopes are denied', async () => {
  for (const rows of [
    [], [{ ...row, PK: 'SUB#other' }], [{ ...row, organizationId: 'two' }],
    [{ ...row, accountId: 'west' }], [{ ...row, buyerId: 'wrong#scope' }],
    [{ ...row, role: 'admin' }], [row, { ...row, SK: 'ORG#two#ACCOUNT#east', organizationId: 'two' }],
  ]) {
    await assert.rejects(resolveMembership(subject, read(...rows)), { code: 'FORBIDDEN' });
  }
});

test('revocation is checked on the next operation even with the same unexpired token', async () => {
  const membership = { ...row };
  const handler = createHandler(id => resolveMembership(id, read(membership)));
  assert.equal((await handler(event)).statusCode, 200);
  membership.status = 'revoked';
  assert.equal((await handler(event)).statusCode, 403);
});

test('seller session belongs to its account and never inherits a buyer ID from input', async () => {
  const seller = { ...row, role: 'seller' };
  const resolveSeller = id => resolveMembership(id, read(seller));
  const identity = await authorizeRequest(event, { roles: ['seller'], resolve: resolveSeller });
  assert.equal(identity.buyerId, null);
  assert.equal(identity.accountId, seller.accountId);
  await assert.rejects(authorizeRequest(event, { roles: ['buyer'], resolve: resolveSeller }), { code: 'FORBIDDEN' });
});

test('internal contract returns only the authorized identity and handles missing membership', async () => {
  const internal = { operation: 'resolveMembership', subject };
  const handler = createHandler(resolve);
  assert.deepEqual(await handler(internal), { statusCode: 200, identity: await resolve(subject) });
  const empty = createHandler(id => resolveMembership(id, read()));
  assert.deepEqual(await empty(internal), { statusCode: 403 });
});

test('database failure never grants access or exposes internal details', async () => {
  const result = await createHandler(async () => { throw new Error('DB details'); })(event);
  assert.equal(result.statusCode, 503);
  assert.deepEqual(JSON.parse(result.body), { error: 'IDENTITY_UNAVAILABLE' });
});
