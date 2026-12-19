import {test} from '@e2e-dev/web';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('exported shared views, cover, native filters and desktop split-pane layout',async()=>{
 const output=execFileSync('python3',[fileURLToPath(new URL('./views_hosted.py',import.meta.url))],{encoding:'utf8',timeout:240000});
 const result=JSON.parse(output.trim().split('\n').at(-1)!);assert.equal(result.passed,true);assert.equal(result.measurements.length,3);
});
