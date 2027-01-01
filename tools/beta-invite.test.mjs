import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operate } from './beta/invite.mjs';
import { resolveMembership } from '../services/identity/memberships.mjs';

const args = {stage: 'testing', region: 'us-east-1', 'aws-account': '111111111111', org: 'demo-org',
  account: 'demo-account', role: 'buyer', email: 'test@example.invalid', apply: true};
const subject = 'synthetic-sub';

function awsFixture() {
  const calls = [];
  let user = null, rows = [], catalog;
  const fail = code => { throw Object.assign(new Error(code), {code}); };
  const context = { calls, get rows() { return rows; }, get user() { return user; }, set rows(value) {rows = value;}, failOn: '',
    call(service, operation, input) {
      calls.push({ operation, input });
      if (operation === context.failOn || input.MessageAction === context.failOn) fail('SimulatedFailure');
      switch (operation) {
        case 'describe-stacks': return {Stacks:[{StackName: 'surtironda-testing', StackStatus:'CREATE_COMPLETE',
          StackId:'arn:aws:cloudformation:us-east-1:111111111111:stack/surtironda-testing/synthetic',
          Outputs: Object.entries({Stage:'testing', MembershipsTableName:'members', UserPoolId:'pool', CatalogTableName:'catalog'})
            .map(([OutputKey,OutputValue]) => ({OutputKey,OutputValue}))}]};
        case 'admin-get-user': if (!user) fail('UserNotFoundException'); return { ...user, UserAttributes: user.Attributes };
        case 'admin-create-user':
          if (input.MessageAction === 'SUPPRESS') {
            assert(!user);
            user = {UserStatus: 'FORCE_CHANGE_PASSWORD', Enabled: true, Attributes: [{Name:'sub',Value:subject},{Name:'email',Value:args.email}]};
          } else {
            assert.equal(input.MessageAction,'RESEND');
            assert.equal(rows.filter(row => row.status?.S === 'active').length, 1);
          }
          return {User:user};
        case 'query': return {Items:rows};
        case 'transact-write-items':
          assert.equal(rows.length,0);
          rows = input.TransactItems.map(({Put}) => { assert.equal(Put.ConditionExpression,'attribute_not_exists(PK)');return Put.Item; });
          return {};
        case 'get-item': return {Item:catalog};
        case 'put-item': assert(!catalog);assert.equal(input.ConditionExpression,'attribute_not_exists(PK)');catalog = input.Item;return {};
        default: throw new Error(service + operation);
      }
    },
  };
  return context;
}

test('beta preview has no writes and a mismatched AWS account stops before user lookup', () => {
  const fx = awsFixture();
  operate('invite', {...args,apply:false}, fx.call);
  assert.deepEqual(fx.calls.map(c=>c.operation), ['describe-stacks', 'admin-get-user']);
  assert.throws(()=>operate('invite',{...args,'aws-account':'222222222222'},fx.call),/stack/);
  assert.equal(fx.calls.at(-1).operation,'describe-stacks');
});

test('invitation creates a single resolvable membership before delivery and refuses cross-account resends', async () => {
  const fx = awsFixture();
  operate('invite',args,fx.call);
  assert.deepEqual(fx.calls.filter(c=>c.operation==='admin-create-user').map(c=>c.input.MessageAction),['SUPPRESS','RESEND']);
  const rows = fx.rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v.S])));
  const identity = await resolveMembership(subject, () => rows);
  assert.equal(identity.buyerId,subject);
  assert.equal(identity.accountId,args.account);
  operate('invite',args,fx.call);
  assert.throws(()=>operate('resend',{...args,account:'other-account'},fx.call),/difiere/);
  assert.throws(()=>operate('resend',{...args,role:'seller'},fx.call),/difiere/);
  assert.equal(fx.calls.filter(c=>c.input.MessageAction === 'RESEND').length,1);
  fx.user.UserStatus='CONFIRMED';
  assert.throws(()=>operate('resend',args,fx.call),/confirmó/);
});

test('interrupted enrollment requires the correct existing sub; failed delivery retries only the matching invitation', () => {
  const fx = awsFixture();
  fx.failOn = 'transact-write-items';
  assert.throws(()=>operate('invite',args,fx.call), /SimulatedFailure/);
  assert(!fx.calls.some(c=>c.input.MessageAction==='RESEND'));
  fx.failOn = 'RESEND';
  assert.throws(()=>operate('invite',args,fx.call),/sub/);
  assert.throws(()=>operate('invite',{...args,'resume-sub':'another-sub'},fx.call),/sub/);
  assert.throws(()=>operate('invite',{...args,'resume-sub':subject},fx.call),/SimulatedFailure/);
  fx.failOn = '';
  operate('resend',args,fx.call);
  assert.equal(fx.rows.length,2);
  const member = fx.rows.find(row=>row.status);
  member.status.S='inactive';
  assert.throws(()=>operate('resend',args,fx.call),/difiere/);
});

test('account-scoped example catalogue preserves an existing publication',()=> {
  const fx=awsFixture();
  const {email,role,...catalogArgs}=args;
  operate('catalog',catalogArgs,fx.call);
  operate('catalog',catalogArgs,fx.call);
  const puts=fx.calls.filter(c=>c.operation==='put-item');
  assert.equal(puts.length,1);
  assert.equal(puts[0].input.Item.PK.S,'ORG#demo-org#ACCOUNT#demo-account');
});
