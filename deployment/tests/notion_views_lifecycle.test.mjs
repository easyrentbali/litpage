// Run only on the independently recovered rehearsal snapshot after first repair.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {db,getRecord} from '/app/apps/server/src/db.ts';
import {applyTransactions} from '/app/apps/server/src/records.ts';
import {verifyViews} from '../notion_views.mjs';

test('every exported shared view queries exactly; replay and user title/view/cover edits preserve all records',()=>{
  assert.equal(process.env.LITPAGE_ISOLATED_VIEW_TEST,'1','Explicit isolated mount required');
  const manifest=JSON.parse(readFileSync('/import/manifest.private.json'));
  const folder=join(process.env.NC_DATA_DIR,'import-operations',manifest.sourceHash);
  const state=JSON.parse(readFileSync(join(folder,'native-views.private.json')));
  const checkpoint=JSON.parse(readFileSync(join(folder,'checkpoint.private.json')));
  const rowsFor=id=>db.prepare("SELECT data FROM records WHERE tbl='block' AND parent_table='collection' AND parent_id=? AND alive=1").all(id).map(r=>JSON.parse(r.data));
  const result=verifyViews({plan:state,get:getRecord,rowsFor});assert.equal(result.views,state.summary.exportedViews);
  const run=()=>spawnSync(process.execPath,['/importer/notion_views.mjs','--apply','--source-dir','/import','--base-url','https://litpage-trial.easyrentbali.com'],{encoding:'utf8',timeout:60000});
  const before=db.prepare('SELECT tbl,id,data FROM records').all();
  const replay=run();assert.equal(replay.status,0,replay.stderr);assert.equal(JSON.parse(replay.stdout).operations,0);
  for(const r of before)assert.equal(db.prepare('SELECT data FROM records WHERE tbl=? AND id=?').get(r.tbl,r.id).data,r.data);
  const linked=state.results.find(r=>!r.root&&r.rowIds.length>1),root=state.results.find(r=>r.root);
  const edits=[['collection_view',linked.viewId,['name'],'My chosen view name'],['block',linked.rowIds[0],['properties','title'],[['User renamed the source row']]],['block',root.pageId,['format','page_cover'],'https://example.com/my-cover.jpg']];
  applyTransactions(checkpoint.userId,[{id:'isolated-view-edit-'+randomUUID(),spaceId:checkpoint.spaceId,operations:edits.map(([table,id,path,args])=>({pointer:{table,id,spaceId:checkpoint.spaceId},path,command:'set',args}))}],undefined,{userInitiated:true});
  const changed=run();assert.equal(changed.status,0,changed.stderr);assert.equal(JSON.parse(changed.stdout).operations,0);assert.ok(JSON.parse(changed.stdout).preservedUserViews>=1);
  assert.equal(getRecord('collection_view',linked.viewId).name,'My chosen view name');
  assert.deepEqual(getRecord('block',linked.rowIds[0]).properties.title,[['User renamed the source row']]);
  assert.equal(getRecord('block',root.pageId).format.page_cover,'https://example.com/my-cover.jpg');
  assert.deepEqual(verifyViews({plan:state,get:getRecord,rowsFor}),result);
  assert.equal(db.prepare('SELECT count(*) AS n FROM records').get().n,before.length);
});
