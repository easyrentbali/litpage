import {test} from '@e2e-dev/web';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('full Notion import renders and original attachments deny anonymous access', async () => {
  const output = execFileSync('python3', [fileURLToPath(new URL('./notion_hosted_acceptance.py', import.meta.url))],
    {encoding: 'utf8', timeout: 240000});
  const receipt = JSON.parse(output.trim().split('\n').at(-1)!);
  assert.equal(receipt.passed, true);
  assert.equal(receipt.full_source_import, true);
  assert.equal(receipt.read_only, true);
  assert.equal(receipt.cases.length, 7);
});
