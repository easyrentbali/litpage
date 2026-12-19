import {test} from '@e2e-dev/web';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('source screenshot neutral surfaces and blue controls preserve dark/light contrast and status editing',async()=>{
 const output=execFileSync('python3',[fileURLToPath(new URL('./colors_hosted.py',import.meta.url))],{encoding:'utf8',timeout:180000});
 const result=JSON.parse(output.trim().split('\n').at(-1)!);assert.equal(result.passed,true);assert.equal(result.observations.length,2);
});
