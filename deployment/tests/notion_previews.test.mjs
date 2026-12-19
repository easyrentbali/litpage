// Run against the isolated full-export rehearsal, never against the live volume.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';

test('HEIC previews preserve original files and repeated repair creates no duplicate files', () => {
  const source = process.env.LITPAGE_PREVIEW_SOURCE;
  const prepared = JSON.parse(readFileSync(join(source, 'previews.private.json')));
  const checkpointPath = join(process.env.NC_DATA_DIR, 'import-operations', prepared.sourceHash, 'checkpoint.private.json');
  const before = JSON.parse(readFileSync(checkpointPath));
  const database = new DatabaseSync(join(process.env.NC_DATA_DIR, 'litpage.db'));
  const count = () => database.prepare('SELECT count(*) AS n FROM files').get().n;
  const fileCountBefore = count();
  const command = ['/importer/notion_previews.mjs', '--source-dir', source, '--base-url', 'https://litpage-trial.easyrentbali.com'];
  const run = () => spawnSync(process.execPath, command, {encoding: 'utf8', env: process.env, timeout: 60000});
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).privateJPEGPreviews, prepared.previews.length);
  assert.equal(count(), fileCountBefore + prepared.previews.length);
  const after = JSON.parse(readFileSync(checkpointPath));
  for (const source of prepared.previews) {
    const original = after.files[source.sourcePath];
    assert.equal(original.id, before.files[source.sourcePath].id);
    assert.equal(original.sha256, source.sourceSHA256);
    const preview = database.prepare('SELECT mime,private FROM files WHERE id=?').get(original.preview.id);
    assert.equal(preview.mime, 'image/jpeg');
    assert.equal(preview.private, 1);
  }
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(count(), fileCountBefore + prepared.previews.length);
  assert.equal(JSON.parse(second.stdout).imageBlocksPatched, prepared.previews.length);
});
