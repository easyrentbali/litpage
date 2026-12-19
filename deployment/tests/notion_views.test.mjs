import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildImport} from '../notion_import.mjs';
import {exportViews,planViews,verifyViews,captureViewStates,SOURCE_PROPERTY} from '../notion_views.mjs';
import {getPropertyValue,valueToText} from '/app/packages/shared/src/database/values.ts';

const root='11111111-1111-4111-8111-111111111111',a='22222222-2222-4222-8222-222222222222',b='33333333-3333-4333-8333-333333333333';
const table=(ids,block='linked')=>`<div id="${block}" class="collection-content"><h4 class="collection-title">Items</h4><table class="collection-content"><tr><th>Name</th></tr>${ids.map(id=>`<tr id="${id}"><td><a href="${id}.html" data-notion-page-id="${id}">Same title</a></td></tr>`).join('')}</table></div>`;
function fixture(){
  const manifest={sourceFormat:'notion_html_csv',sourceHash:'a'.repeat(64),rootId:'import',filesIndexId:'files',entries:[],counts:{},
    documents:[{id:a,path:a+'.html',title:'Same title',text:'',html:`<h1 class="page-title">Same title</h1><div class="page-body">${table([b])}</div>`},{id:b,path:b+'.html',title:'Same title',text:'',html:'<div class="page-body"><p>Keep this body</p></div>'}],
    databases:[{id:root,path:'Items.csv',alias:'Items.csv',folder:'Items',title:'Items',headers:['Name','Type'],rows:[['Same title','Folder'],['Same title','Item']],rowPageIds:[a,b],csv:'Name,Type\nSame title,Folder\nSame title,Item\n',htmlPage:{id:root,path:'Items.html',html:`<img class="page-cover-image" src="https://app.notion.com/images/page-cover/example.jpg" style="object-position:center 35%"><div class="page-body">${table([a],'root')}</div>`}}]};
  const checkpoint={spaceId:'space',userId:'owner',origin:'https://example.com',files:{}};
  const importPlan=buildImport(manifest,{},'space','owner','https://example.com');
  const records=new Map(importPlan.operations.filter(o=>!o.path.length).map(o=>[o.pointer.table+':'+o.pointer.id,structuredClone(o.args)]));
  const get=(t,id)=>structuredClone(records.get(t+':'+id));
  const apply=plan=>{for(const op of plan.operations){if(!op.path.length){records.set(op.pointer.table+':'+op.pointer.id,structuredClone(op.args));continue;}let o=records.get(op.pointer.table+':'+op.pointer.id);for(const k of op.path.slice(0,-1))o=o[k]??=( {} );o[op.path.at(-1)]=structuredClone(op.args);}captureViewStates(plan,get);};
  const args={manifest,importPlan,checkpoint,get};
  const verify=plan=>verifyViews({plan,get,rowsFor:cid=>[...records.entries()].filter(([key,v])=>key.startsWith('block:')&&v.parent_id===cid&&v.parent_table==='collection'&&v.alive!==false).map(([,v])=>v)});
  return {args,records,get,apply,verify};
}
test('exported snapshots resolve the shared source and preserve exact columns, order and cover',()=>{
  const f=fixture(),s=exportViews(f.args.manifest);assert.equal(s.views.length,2);assert.equal(s.gaps.length,0);
  assert.equal(s.headers[0].position,.65);assert.equal(s.views[0].databaseId,root);assert.deepEqual(s.views[0].rowIds,[b]);
});
test('native shared views filter duplicate titles by source identity, preserve bodies and replay without new records',()=>{
  const f=fixture(),before=f.get('block',b);const p=planViews(f.args);assert.equal(p.summary.repairable,2);f.apply(p);
  assert.deepEqual(f.verify(p),{views:2,rows:2});assert.equal(f.get('block',b).content[0],before.content[0]);
  assert.deepEqual(f.get('block',b).properties.title,before.properties.title);
  assert.deepEqual(f.get('block',b).properties[SOURCE_PROPERTY],[[b]]);
  assert.equal(f.get('block',root).format.page_cover_position,.65);
  const cid=f.args.importPlan.databaseMap[0].collectionId;
  assert.ok(f.get('collection',cid).format.property_visibility.some(p=>p.property===SOURCE_PROPERTY&&p.visibility==='hide'));
  const next=planViews({...f.args,previous:p});assert.equal(next.operations.length,0);assert.equal(next.summary.unchanged,2);
});
test('a user-edited cell and a commented table are preserved without protecting unrelated page text',()=>{
  for(const mode of ['edit','comment']){
    const f=fixture(),t=[...f.records.entries()].find(([k,r])=>k.startsWith('block:')&&r.type==='table')[1],cell=t.content.at(-1);
    const protectedReferences=new Set(mode==='comment'?[cell]:[]);
    if(mode==='edit')f.records.get('block:'+cell).properties={custom:[['User content']]};
    const p=planViews({...f.args,protectedReferences});assert.equal(p.summary.preservedUserViews,1);assert.equal(p.summary.repairable,1);
    assert.ok(!p.operations.some(o=>o.pointer.id===t.id));
  }
});
test('a user-modified restored view and custom cover are preserved on later repair',()=>{
  const f=fixture();f.records.get('block:'+root).format={page_cover:'https://example.com/my-cover.jpg'};
  const p=planViews(f.args);f.apply(p);assert.equal(f.get('block',root).format.page_cover,'https://example.com/my-cover.jpg');
  const key=Object.values(p.viewStates).find(s=>s.blockId!==root).viewId;f.records.get('collection_view:'+key).name='My view';
  const next=planViews({...f.args,previous:p});assert.equal(next.operations.length,0);assert.equal(next.summary.preservedUserViews,1);
});
test('empty linked exports with ambiguous names are explicit gaps rather than unfiltered views',()=>{
  const f=fixture();f.args.manifest.documents[0].html=table([]);f.args.manifest.databases.push({...f.args.manifest.databases[0],id:'other'});
  const s=exportViews(f.args.manifest);assert.equal(s.gaps.length,1);assert.match(s.gaps[0].reason,/one shared/);
});
test('reserved source identity collisions abort before any writes',()=>{
  const f=fixture(),cid=f.args.importPlan.databaseMap[0].collectionId;
  f.records.get('collection:'+cid).schema[SOURCE_PROPERTY]={name:'My data',type:'text'};
  assert.throws(()=>planViews(f.args),/another operation/);
});
test('source blank statuses stay blank rather than displaying an invented default',()=>{
  const f=fixture(),db=f.args.importPlan.databaseMap[0],pid=Object.keys(db.schema).find(p=>db.schema[p].name==='Type');
  const original=f.args.importPlan.operations.find(o=>o.pointer.table==='collection'&&o.pointer.id===db.collectionId).args;
  original.schema[pid]={name:'Type',type:'status',defaultOption:'In progress',options:[{id:'progress',value:'In progress',color:'blue'}]};
  f.records.get('collection:'+db.collectionId).schema[pid]=structuredClone(original.schema[pid]);
  f.args.manifest.databases[0].rows[1][1]='';delete f.records.get('block:'+b).properties[pid];
  assert.equal(valueToText(getPropertyValue(f.get('block',b),pid,f.get('collection',db.collectionId).schema)),'In progress');
  const p=planViews(f.args);f.apply(p);
  assert.equal(p.summary.blankStatusDefaults,1);
  assert.equal(valueToText(getPropertyValue(f.get('block',b),pid,f.get('collection',db.collectionId).schema)),'');
  assert.equal(planViews({...f.args,previous:p}).operations.length,0);
});
test('the next HTML import also leaves an empty source status empty before any repair',()=>{
  const f=fixture(),m=f.args.manifest;
  m.documents[0].htmlProperties={Type:{type:'status',options:[{name:'Folder',color:'blue'}]}};
  m.documents[1].htmlProperties={Type:{type:'status',options:[]}};
  m.databases[0].rows[1][1]='';m.databases[0].csv='Name,Type\nSame title,Folder\nSame title,\n';
  const built=buildImport(m,{},'space','owner','https://example.com');
  const c=built.operations.find(o=>o.pointer.table==='collection'&&o.args.parent_id===root).args;
  const pid=Object.keys(c.schema).find(p=>c.schema[p].name==='Type');
  const row=built.operations.find(o=>o.pointer.table==='block'&&o.pointer.id===b).args;
  assert.equal(c.schema[pid].type,'status');assert.equal(c.schema[pid].defaultOption,'');
  assert.equal(valueToText(getPropertyValue(row,pid,c.schema)),'');
});
