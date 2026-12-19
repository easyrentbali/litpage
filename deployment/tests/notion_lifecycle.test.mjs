// Full native transaction/recovery test in an isolated synthetic /data mount.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {bootstrapOwner} from '/app/apps/server/src/bootstrap.ts';

test('interrupted file stage recovers by checkpoint and hash; committed operation replays without duplicates', () => {
  bootstrapOwner();
  const source = process.env.LITPAGE_MINI_SOURCE;
  const manifestPath = join(source, 'manifest.private.json');
  const originalManifest = readFileSync(manifestPath);
  const manifest = JSON.parse(originalManifest);
  const last = manifest.entries.at(-1), blob = join(source, last.blob), original = readFileSync(blob);
  const command = ['/importer/notion_import.mjs', '--apply', '--source-dir', source, '--base-url', 'https://litpage-trial.easyrentbali.com'];
  const invoke = () => spawnSync(process.execPath, command, {encoding: 'utf8', env: process.env, timeout: 60000});
  const database = new DatabaseSync(join(process.env.NC_DATA_DIR, 'litpage.db'));
  const count = () => database.prepare('SELECT count(*) AS n FROM files').get().n;
  writeFileSync(blob, 'corrupt synthetic file');
  const interrupted = invoke();
  assert.notEqual(interrupted.status, 0);
  assert.match(interrupted.stderr, /Prepared source bytes differ/);
  assert.equal(database.prepare("SELECT count(*) AS n FROM records WHERE tbl='block' AND id=?").get(manifest.rootId).n, 0);
  assert.equal(count(), manifest.entries.length - 1);
  const checkpointPath = join(process.env.NC_DATA_DIR, 'import-operations', manifest.sourceHash, 'checkpoint.private.json');
  const checkpoint = JSON.parse(readFileSync(checkpointPath));
  // Simulate a successful store whose checkpoint receipt was lost.
  delete checkpoint.files[manifest.entries[0].path];
  writeFileSync(checkpointPath, JSON.stringify(checkpoint));
  writeFileSync(blob, original);
  const completed = invoke();
  assert.equal(completed.status, 0, completed.stderr);
  assert.equal(JSON.parse(completed.stdout.trim().split('\n').at(-1)).committed, true);
  assert.equal(count(), manifest.entries.length);
  const beforeReplay = database.prepare('SELECT count(*) AS n FROM records').get().n;
  const replayed = invoke();
  assert.equal(replayed.status, 0, replayed.stderr);
  assert.equal(JSON.parse(replayed.stdout.trim().split('\n').at(-1)).alreadyImported, true);
  assert.equal(count(), manifest.entries.length);
  assert.equal(database.prepare('SELECT count(*) AS n FROM records').get().n, beforeReplay);
  writeFileSync(manifestPath, JSON.stringify({...manifest, sourceHash: 'f'.repeat(64)}));
  const conflict = invoke();
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Preexisting root conflicts/);
  writeFileSync(manifestPath, originalManifest);
  assert.equal(count(), manifest.entries.length);
});
