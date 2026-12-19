// Native lifecycle against an isolated recovered data directory only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {getRecord} from '/app/apps/server/src/db.ts';
import {applyTransactions} from '/app/apps/server/src/records.ts';

test('recovered native rich bodies replay without duplicates and subsequent user text stays intact',()=>{
  if(!process.env.NC_DATA_DIR?.includes('rehearsal') && process.env.NC_DATA_DIR!=='/data')throw new Error('Use the documented isolated rehearsal mount');
  const source=process.env.LITPAGE_FIDELITY_SOURCE,reference=process.env.LITPAGE_FIDELITY_REFERENCE;
  const manifest=JSON.parse(readFileSync(join(source,'manifest.private.json')));
  const state=JSON.parse(readFileSync(join(process.env.NC_DATA_DIR,'import-operations',manifest.sourceHash,'native-bodies.private.json')));
  const checkpoint=JSON.parse(readFileSync(join(process.env.NC_DATA_DIR,'import-operations',manifest.sourceHash,'checkpoint.private.json')));
  const run=()=>spawnSync(process.execPath,['/importer/notion_bodies.mjs','--apply','--source-dir',source,'--reference-dir',reference,'--base-url','https://litpage-trial.easyrentbali.com'],{encoding:'utf8',timeout:60000});
  const replay=run();assert.equal(replay.status,0,replay.stderr);assert.equal(JSON.parse(replay.stdout).operations,0);
  const original=Object.values(state.pageStates).flatMap(p=>Object.entries(p.records)).find(([,b])=>b.type==='text'&&b.properties?.title?.length);
  const [id]=original,value=[['Synthetic user edit must survive']];
  applyTransactions(checkpoint.userId,[{id:'synthetic-body-edit-'+randomUUID(),spaceId:checkpoint.spaceId,operations:[
    {pointer:{table:'block',id,spaceId:checkpoint.spaceId},path:['properties','title'],command:'set',args:value}]}],undefined,{userInitiated:true});
  const edited=run();assert.equal(edited.status,0,edited.stderr);assert.equal(JSON.parse(edited.stdout).operations,0);
  assert.ok(JSON.parse(edited.stdout).preservedUserBodies>=1);assert.deepEqual(getRecord('block',id).properties.title,value);
});
