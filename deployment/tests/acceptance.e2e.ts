import {test} from '@e2e-dev/web';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('imported synthetic hierarchy, image, database and AI persist after restart', async () => {
  const output = execFileSync('python3', [fileURLToPath(new URL('./hosted_acceptance.py', import.meta.url))],
    {encoding: 'utf8', timeout: 240000});
  const receipt = JSON.parse(output.trim().split('\n').at(-1)!);
  assert.equal(receipt.passed, true);
  assert.equal(receipt.synthetic, true);
  assert.equal(receipt.whole_user_export_imported, false);
  assert.equal(receipt.cases.length, 5);
});
