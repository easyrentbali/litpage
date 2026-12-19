import {test} from '@e2e-dev/web';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('clean HTML source import retains native labels, row bodies and private attachments',async()=>{
 const output=execFileSync('python3',[fileURLToPath(new URL('./html_import_hosted.py',import.meta.url))],{encoding:'utf8',timeout:180000});
 const result=JSON.parse(output.trim().split('\n').at(-1)!);assert.equal(result.passed,true);assert.equal(result.cases.length,6);
});
