import {test} from '@e2e-dev/web';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('native Notion labels, user List grouping, rich blocks and private media render',async()=>{
  const output=execFileSync('python3',[fileURLToPath(new URL('./fidelity_hosted_acceptance.py',import.meta.url))],{encoding:'utf8',timeout:240000});
  const result=JSON.parse(output.trim().split('\n').at(-1)!);
  assert.equal(result.passed,true);assert.equal(result.read_only,true);assert.equal(result.cases.length,12);
});
