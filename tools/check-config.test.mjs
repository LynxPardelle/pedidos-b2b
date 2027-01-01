import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stageForBranch,validateEnvironments} from './check-config.mjs';
const baseline=JSON.parse(await readFile(new URL('../infra/environments.json',import.meta.url),'utf8'));
test('only environment branches map to deployment stages',()=>{
 assert.equal(stageForBranch('main'),'production');assert.equal(stageForBranch('testing'),'testing');assert.equal(stageForBranch('development'),'development');
 for(const ref of ['feature/example','production','refs/tags/testing',''])assert.throws(()=>stageForBranch(ref));
 assert.equal(validateEnvironments(baseline),baseline);
});
test('testing cannot claim the production DNS alias or web stack', () => {
  for (const field of ['webHost', 'webStack']) {
    const config = structuredClone(baseline);
    config.testing[field] = config.production[field];
    assert.throws(() => validateEnvironments(config), /deployment target/);
  }
});
test('a wrong lane or a shared stack is rejected',()=>{
 const wrong=structuredClone(baseline);wrong.production.branch='development';assert.throws(()=>validateEnvironments(wrong));
 const shared=structuredClone(baseline);shared.testing.stackName=shared.development.stackName;assert.throws(()=>validateEnvironments(shared));
});

test('SAM templates exclude optional paid monitoring and WAF resources', async () => {
  for (const file of ['template.yaml', 'web.yaml', 'artifacts.yaml', 'delivery.yaml']) {
    const source = await readFile(new URL('../infra/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /AWS::(?:CloudWatch::(?:Alarm|CompositeAlarm|Dashboard)|Logs::MetricFilter|WAFv2::WebACL)\b/, file);
  }
});
