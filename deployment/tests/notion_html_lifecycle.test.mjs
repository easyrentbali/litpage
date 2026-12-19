// Run with an isolated recovered app snapshot; never mount the live volume here.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';

test('HTML source import excludes large payloads, verifies native types and leaves existing records intact on replay',()=>{
  const source=process.env.LITPAGE_HTML_SOURCE;
  const manifest=JSON.parse(readFileSync(join(source,'manifest.private.json')));
  const database=new DatabaseSync(join(process.env.NC_DATA_DIR,'litpage.db'));
  const command=['/importer/notion_import.mjs','--apply','--source-dir',source,'--base-url','https://litpage-trial.easyrentbali.com'];
  const run=()=>spawnSync(process.execPath,command,{encoding:'utf8',env:process.env,timeout:300000});
  const initial=run();assert.equal(initial.status,0,initial.stderr);
  const checkpoint=JSON.parse(readFileSync(join(process.env.NC_DATA_DIR,'import-operations',manifest.sourceHash,'checkpoint.private.json')));
  assert.equal(checkpoint.phase,'committed');
  for(const omitted of manifest.excludedEntries)assert.ok(!checkpoint.files[omitted.path],'Excluded original must never receive a stored-file identity');
  assert.equal(Object.keys(checkpoint.files).length,manifest.entries.length);
  const before=database.prepare('SELECT tbl,id,data FROM records').all();
  const replay=run();assert.equal(replay.status,0,replay.stderr);assert.equal(JSON.parse(replay.stdout).alreadyImported,true);
  assert.equal(database.prepare('SELECT count(*) AS n FROM records').get().n,before.length);
  for(const row of before)assert.ok(database.prepare('SELECT data FROM records WHERE tbl=? AND id=?').get(row.tbl,row.id)?.data===row.data,'An existing record changed on replay');
  const plan=JSON.parse(readFileSync(join(process.env.NC_DATA_DIR,'import-operations',manifest.sourceHash,'plan.private.json')));
  const schema=plan.databaseMap.flatMap(d=>Object.values(d.schema));
  assert.ok(schema.some(p=>p.type==='select'&&p.options.some(o=>o.color!=='default')));
  assert.ok(schema.some(p=>p.type==='status'));assert.ok(schema.some(p=>p.type==='checkbox'));
  assert.ok(schema.some(p=>p.type==='multi_select'));
});
