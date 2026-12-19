// Export-backed native linked views. No server, source API writes or root reimport.
import {readFileSync,writeFileSync,existsSync,renameSync} from 'node:fs';
import {join,resolve,posix} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {parseHtmlTree} from '/app/apps/server/src/content/html.ts';
import {runQuery} from '/app/packages/shared/src/database/query.ts';

const all=n=>typeof n==='string'?[]:[n,...n.children.flatMap(all)];
const cls=(n,c)=>(n.attrs?.class??'').split(/\s+/).includes(c);
const text=n=>typeof n==='string'?n:n.children.map(text).join('');
const same=(a,b)=>isDeepStrictEqual(a,b);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const uuid=(hash,name)=>{const h=digest([hash,'export-view-v1',name]);return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;};
export const SOURCE_PROPERTY='ni_source_page_id';
const fields=b=>Object.fromEntries(['type','properties','format','content','parent_id','parent_table','alive','collection_id','view_ids'].map(k=>[k,b?.[k]??null]));
const viewFields=v=>Object.fromEntries(['id','type','name','format','query2','page_sort','parent_id','parent_table','alive','space_id'].map(k=>[k,v?.[k]??null]));
const leaf=(property,operator,value)=>({property,filter:{operator,value:{type:'exact',value}}});

export function exportViews(manifest){
  const byRow=new Map(manifest.databases.flatMap(d=>d.rowPageIds.map(id=>[id,d.id])));
  const pages=[...manifest.documents,...manifest.databases.map(d=>d.htmlPage).filter(Boolean)];
  const views=[],headers=[],gaps=[];
  for(const page of pages){
    if(!page.html)continue;
    const tree=parseHtmlTree(page.html),elements=all(tree);
    const cover=elements.find(n=>cls(n,'page-cover-image'));
    const icon=elements.find(n=>cls(n,'page-icon'));
    const position=/object-position:\s*center\s+([\d.]+)%/.exec(cover?.attrs.style??'');
    if(cover||icon)headers.push({pageId:page.id,path:page.path,cover:cover?.attrs.src,position:position?1-Number(position[1])/100:0.5,icon:icon&&!all(icon).some(n=>n.tag==='img')?text(icon).trim():undefined});
    const root=manifest.databases.find(d=>d.id===page.id);
    const containers=root?elements.filter(n=>n.tag==='table'&&cls(n,'collection-content')):elements.filter(n=>n.tag==='div'&&cls(n,'collection-content'));
    for(const [index,node]of containers.entries()){
      const table=node.tag==='table'?node:all(node).find(n=>n.tag==='table'&&cls(n,'collection-content'));
      if(!table)continue;
      const rows=all(table).filter(n=>n.tag==='tr');
      const columns=rows.flatMap(r=>r.children.filter(c=>typeof c!=='string'&&c.tag==='th').map(c=>text(c).trim()));
      const rowIds=rows.map(r=>r.attrs.id).filter(Boolean);
      const title=all(node).find(n=>cls(n,'collection-title'));
      let targets=[...new Set(rowIds.map(id=>byRow.get(id)))];
      if(root)targets=[root.id];
      if(!rowIds.length)targets=manifest.databases.filter(d=>d.title===text(title??{children:[]})).map(d=>d.id);
      const sourceBlockId=node.attrs.id??page.id+':table:'+index;
      if(targets.length!==1||!targets[0]){gaps.push({pageId:page.id,sourceBlockId,reason:'Export does not identify one shared data source'});continue;}
      views.push({pageId:page.id,sourceBlockId,databaseId:targets[0],columns,rowIds,root:!!root,index,title:title?text(title):root?.title});
    }
  }
  return {views,headers,gaps};
}

export function planViews({manifest,importPlan,checkpoint,get,previous,protectedReferences=new Set()}){
  const baseline=new Map(importPlan.operations.filter(o=>o.pointer.table==='block'&&!o.path.length&&o.command==='set').map(o=>[o.pointer.id,o.args]));
  const source=exportViews(manifest),operations=[],expectedVersions={},results=[],viewStates={},headerStates={},statusDefaults={};
  const collectionPatches=new Map(),rowPatches=new Map(),affectedTables=new Set();
  const ptr=(table,id)=>({table,id,spaceId:checkpoint.spaceId});
  const expect=(table,id)=>{const r=get(table,id);if(!r)throw new Error('Required native record missing');expectedVersions[table+':'+id]=r.version;return r;};
  function set(table,id,path,args){expect(table,id);operations.push({pointer:ptr(table,id),path,command:'set',args});}
  const dataFor=id=>{const db=importPlan.databaseMap.find(d=>d.pageId===id);if(!db)throw new Error('Source collection mapping missing');return db;};
  function schemaFor(db){
    const current=get('collection',db.collectionId),schema=structuredClone(current.schema);
    if(schema[SOURCE_PROPERTY]&&!previous?.collections?.includes(db.collectionId))throw new Error('Reserved import identity property belongs to another operation');
    schema[SOURCE_PROPERTY]={name:'Notion source page ID',type:'text'};return schema;
  }
  function properties(schema,columns){
    const ids=columns.map(name=>Object.entries(schema).find(([,p])=>p.name===name)?.[0]);
    if(ids.some(id=>!id))throw new Error('Exported view column lacks native property mapping: '+JSON.stringify({columns,native:Object.values(schema).map(p=>p.name)}));
    return [...ids,...Object.keys(schema).filter(id=>!ids.includes(id))].map(id=>({property:id,visible:ids.includes(id),width:id==='title'?420:180}));
  }
  function viewRecord(snapshot,parent,db,name){
    const id=uuid(manifest.sourceHash,parent+':'+snapshot.sourceBlockId),schema=schemaFor(db);
    // Membership comes from exported source IDs, not titles or guessed filters.
    const filter={operator:'or',filters:(snapshot.rowIds.length?snapshot.rowIds:['__empty_exported_view__']).map(id=>leaf(SOURCE_PROPERTY,'string_is',id))};
    return {id,type:'table',name,format:{collection_pointer:{id:db.collectionId,table:'collection',spaceId:checkpoint.spaceId},table_properties:properties(schema,snapshot.columns),table_wrap:true,hide_linked_collection_name:!snapshot.root,notion_export_view:{sourceHash:manifest.sourceHash,sourceBlockId:snapshot.sourceBlockId,semantics:'exported membership snapshot; original filter rules unavailable'}},query2:{filter},page_sort:snapshot.rowIds,parent_id:parent,parent_table:'block',alive:true,space_id:checkpoint.spaceId};
  }
  function arrangeCollection(db){
    if(collectionPatches.has(db.collectionId))return;
    const c=expect('collection',db.collectionId);
    if(c.schema[SOURCE_PROPERTY]){
      if(!previous?.collections?.includes(db.collectionId))throw new Error('Import identity collision');
      return;
    }
    collectionPatches.set(db.collectionId,true);
    set('collection',c.id,['schema',SOURCE_PROPERTY],{name:'Notion source page ID',type:'text'});
    set('collection',c.id,['format','collection_page_properties'],[...(c.format?.collection_page_properties??[]),{property:SOURCE_PROPERTY,visible:false}]);
    for(const id of db.rowPageIds){
      const row=expect('block',id);if(row.properties?.[SOURCE_PROPERTY])throw new Error('Row import identity collision');
      rowPatches.set(id,[[id]]);set('block',id,['properties',SOURCE_PROPERTY],[[id]]);
    }
  }
  function nativeTables(pageId){
    const tables=[],seen=new Set();
    function walk(id){if(seen.has(id))throw new Error('Source baseline cycle');seen.add(id);const b=baseline.get(id);if(!b)return;if(['table','alias'].includes(b.type))tables.push(b);else if(b.type!=='page'&&b.type!=='collection_view_page')for(const c of b.content??[])walk(c);}
    for(const child of baseline.get(pageId)?.content??[])walk(child);
    return tables;
  }
  function tableMatches(table,snapshot){
    if(table.type==='alias')return table.format?.alias_pointer?.id===snapshot.sourceBlockId&&snapshot.sourceBlockId===snapshot.databaseId;
    const cols=table.format?.table_block_column_order??[],rows=(table.content??[]).map(id=>baseline.get(id));
    const plain=rt=>(rt??[]).map(x=>x[0]).join('');
    if(!same(rows[0]&&cols.map(c=>plain(rows[0].properties?.[c]).trim()),snapshot.columns))return false;
    const links=rows.slice(1).map(r=>(r.properties?.[cols[0]]??[]).flatMap(x=>x[1]??[]).find(a=>a[0]==='a')?.[1]?.split('#')[0]);
    return same(links,snapshot.rowIds.map(id=>'/'+id.replaceAll('-','')));
  }
  for(const snapshot of source.views){
    const key=snapshot.pageId+':'+snapshot.sourceBlockId,old=previous?.viewStates?.[key],db=dataFor(snapshot.databaseId);
    let block,view;
    if(old){
      block=get('block',old.blockId);view=get('collection_view',old.viewId);
      const expectedBlock=structuredClone(old.block);
      // Recover older receipts captured through the transaction's stale cache.
      for(const [field,value]of Object.entries(previous?.headerStates?.[block?.id]??{}))if(same(block?.format?.[field],value)){
        expectedBlock.format??={};expectedBlock.format[field]=value;
      }
      if(!same(fields(block),expectedBlock)||!same(viewFields(view),viewFields(old.view))||old.retired.some(b=>!same(fields(get('block',b.id)),b.fields))){results.push({...snapshot,status:'user_edit_preserved',blockId:old.blockId,viewId:old.viewId});viewStates[key]=old;continue;}
      viewStates[key]=old;results.push({...snapshot,status:'unchanged',blockId:block.id,viewId:view.id});continue;
    }
    if(snapshot.root){
      block=get('block',snapshot.pageId);
      if(!same(block?.view_ids,baseline.get(snapshot.pageId)?.view_ids)){results.push({...snapshot,status:'user_edit_preserved'});continue;}
      view=viewRecord(snapshot,block.id,db,snapshot.columns.join('|')==='Detail|Staff'?'Folders':'Exported view');
      if(get('collection_view',view.id))throw new Error('View identity collision');
      arrangeCollection(db);operations.push({pointer:ptr('collection_view',view.id),path:[],command:'set',args:view});
      set('block',block.id,['view_ids'],[view.id,...block.view_ids]);
      // Keep the original native all-records view and every user-created view.
      const first=block.view_ids?.[0],original=importPlan.operations.find(o=>o.pointer.table==='collection_view'&&o.pointer.id===first)?.args;
      if(original&&['type','name','format','query2','page_sort','parent_id','parent_table','alive'].every(k=>same(get('collection_view',first)?.[k],original[k]))&&get('collection_view',first)?.name==='Table')set('collection_view',first,['name'],'All records');
      block={...block,view_ids:[view.id,...block.view_ids]};
      viewStates[key]={blockId:block.id,viewId:view.id,block:fields(block),view,retired:[]};
    }else{
      const candidates=nativeTables(snapshot.pageId).filter(t=>!affectedTables.has(t.id)&&tableMatches(t,snapshot));
      if(candidates.length!==1){results.push({...snapshot,status:'source_gap',reason:'Export table cannot be matched uniquely to original import'});continue;}
      const before=candidates[0];block=get('block',before.id);
      const children=(before.content??[]).map(id=>baseline.get(id));
      if(!same(fields(block),fields(before))||[block,...children].some(b=>protectedReferences.has(b.id))||children.some(b=>!same(fields(get('block',b.id)),fields(b)))){results.push({...snapshot,status:'user_edit_preserved'});continue;}
      view=viewRecord(snapshot,block.id,db,'Exported view');
      if(get('collection_view',view.id))throw new Error('Linked view identity collision');
      arrangeCollection(db);operations.push({pointer:ptr('collection_view',view.id),path:[],command:'set',args:view});
      block={...block,type:'collection_view',collection_id:db.collectionId,view_ids:[view.id],format:{collection_pointer:{id:db.collectionId,table:'collection',spaceId:checkpoint.spaceId}},content:[]};
      for(const field of ['type','collection_id','view_ids','format','content'])set('block',block.id,[field],block[field]);
      for(const child of children)set('block',child.id,['alive'],false);
      affectedTables.add(block.id);
      viewStates[key]={blockId:block.id,viewId:view.id,block:fields(block),view,retired:children.map(b=>({id:b.id,fields:fields({...b,alive:false})}))};
    }
    results.push({...snapshot,status:'repairable',blockId:block.id,viewId:view.id});
  }
  for(const header of source.headers){
    const b=get('block',header.pageId);if(!b)continue;
    const previousHeader=previous?.headerStates?.[b.id]??{};const state={...previousHeader};
    let cover=header.cover;
    if(cover&&!/^https?:\/\//.test(cover)){
      const local=posix.normalize(posix.join(posix.dirname(header.path),decodeURIComponent(cover)));
      cover=checkpoint.files[local]?checkpoint.origin+checkpoint.files[local].url:undefined;
    }
    for(const [field,value]of Object.entries({page_cover:cover,page_cover_position:cover?header.position:undefined,page_icon:header.icon})){
      if(value===undefined||value==='')continue;
      const current=b.format?.[field],base=baseline.get(b.id)?.format?.[field];
      if(previousHeader[field]!==undefined){if(same(current,previousHeader[field]))state[field]=current;continue;}
      if(!same(current,base))continue;
      if(!same(current,value))set('block',b.id,['format',field],value);
      state[field]=value;
    }
    if(Object.keys(state).length)headerStates[b.id]=state;
  }
  const collections=[...new Set([...(previous?.collections??[]),...collectionPatches.keys()])];
  const identityHidden=[...(previous?.identityHidden??[])];
  for(const id of collections){
    if(identityHidden.includes(id))continue;
    const c=get('collection',id),visibility=c.format?.property_visibility??[];
    if(!visibility.some(p=>p.property===SOURCE_PROPERTY)){
      set('collection',id,['format','property_visibility'],[...visibility,{property:SOURCE_PROPERTY,visibility:'hide'}]);
      identityHidden.push(id);
    }
  }
  // The native builder invents a default Status option. Its decoder then paints
  // source blanks as that option. Remove only untouched invented defaults.
  for(const sourceDb of manifest.databases){
    const db=dataFor(sourceDb.id),current=get('collection',db.collectionId);
    const original=importPlan.operations.find(o=>o.pointer.table==='collection'&&o.pointer.id===db.collectionId)?.args;
    for(const [pid,prop]of Object.entries(current.schema)){
      const column=sourceDb.headers.findIndex(h=>h.trim()===prop.name);
      if(prop.type!=='status'||column<0||!sourceDb.rows.some(r=>!r[column]?.trim()))continue;
      const key=current.id+':'+pid;
      if(previous?.statusDefaults?.[key]!==undefined){statusDefaults[key]=previous.statusDefaults[key];continue;}
      if(prop.defaultOption&&same(prop.defaultOption,original?.schema?.[pid]?.defaultOption)){
        set('collection',current.id,['schema',pid,'defaultOption'],'');statusDefaults[key]='';
      }
    }
  }
  return {operations,expectedVersions,viewStates,headerStates,statusDefaults,collections,identityHidden,results,gaps:source.gaps,
    summary:{exportedViews:source.views.length,repairable:results.filter(r=>r.status==='repairable').length,unchanged:results.filter(r=>r.status==='unchanged').length,preservedUserViews:results.filter(r=>r.status==='user_edit_preserved').length,sourceGaps:source.gaps.length+results.filter(r=>r.status==='source_gap').length,headers:Object.keys(headerStates).length,blankStatusDefaults:Object.keys(statusDefaults).length,operations:operations.length,originalSavedFilters:'unavailable; native filters preserve exported row identities'}};
}

export function verifyViews({plan,get,rowsFor}){
  let views=0,rows=0;
  for(const r of plan.results.filter(r=>['repairable','unchanged'].includes(r.status))){
    const view=get('collection_view',r.viewId),block=get('block',r.blockId),collection=get('collection',block.collection_id);
    const actual=runQuery(rowsFor(collection.id),collection,view).rows.map(r=>r.id);
    if(!same(actual,r.rowIds))throw new Error('Exported view membership/order differs: '+r.sourceBlockId);
    const columns=view.format.table_properties.filter(p=>p.visible).map(p=>collection.schema[p.property].name);
    if(!same(columns,r.columns))throw new Error('Exported view column order differs');
    views++;rows+=actual.length;
  }
  return {views,rows};
}

export function captureViewStates(plan,get){
  const preserved=new Set(plan.results.filter(r=>r.status==='user_edit_preserved').map(r=>r.pageId+':'+r.sourceBlockId));
  for(const [key,state]of Object.entries(plan.viewStates)){if(preserved.has(key))continue;state.block=fields(get('block',state.blockId));state.view=viewFields(get('collection_view',state.viewId));}
}

async function main(){
  const {values}=parseArgs({options:{'source-dir':{type:'string'},'base-url':{type:'string'},apply:{type:'boolean',default:false}}});
  const manifest=JSON.parse(readFileSync(join(values['source-dir'],'manifest.private.json')));
  if(manifest.sourceFormat!=='notion_html_csv')throw new Error('HTML export required');
  const {db,DATA_DIR,getRecord,findUserIdByEmail}=await import('/app/apps/server/src/db.ts');
  const {applyTransactions,onBeforePersist}=await import('/app/apps/server/src/records.ts');
  const folder=join(DATA_DIR,'import-operations',manifest.sourceHash),statePath=join(folder,'native-views.private.json'),planPath=join(folder,'native-views-plan.private.json');
  const checkpoint=JSON.parse(readFileSync(join(folder,'checkpoint.private.json')));
  checkpoint.origin=new URL(values['base-url']).origin;
  if(checkpoint.phase!=='committed'||findUserIdByEmail(process.env.NC_BOOTSTRAP_EMAIL??'')!==checkpoint.userId)throw new Error('Committed owner checkpoint required');
  const importPlan=JSON.parse(readFileSync(join(folder,'plan.private.json')));
  const freshGet=(table,id)=>{const row=db.prepare('SELECT data FROM records WHERE tbl=? AND id=?').get(table,id);return row?JSON.parse(row.data):undefined;};
  let previous=existsSync(statePath)?JSON.parse(readFileSync(statePath)):undefined;
  if(existsSync(planPath)){const saved=JSON.parse(readFileSync(planPath));if(saved.transactionId&&db.prepare('SELECT 1 FROM applied_tx WHERE id=?').get(saved.transactionId))previous=saved;}
  const protectedReferences=new Set(db.prepare("SELECT data FROM records WHERE alive=1 AND tbl IN ('discussion','comment')").all().flatMap(r=>{const d=JSON.parse(r.data);return[d.parent_id,d.block_id,d.context?.block_id].filter(Boolean);}));
  const plan=planViews({manifest,importPlan,checkpoint,get:freshGet,previous,protectedReferences});
  plan.transactionId='ni:'+manifest.sourceHash.slice(0,24)+':views:'+digest(plan.operations).slice(0,20);
  writeFileSync(planPath,JSON.stringify(plan),{mode:0o600});
  if(values.apply&&plan.operations.length){
    const check=()=>{for(const [key,version]of Object.entries(plan.expectedVersions)){const [table,id]=key.split(':');if(freshGet(table,id)?.version!==version)throw new Error('Concurrent edit; rebuild view plan before applying');}for(const op of plan.operations.filter(o=>o.path.length===0))if(freshGet(op.pointer.table,op.pointer.id))throw new Error('Concurrent view identity collision');};
    check();onBeforePersist(check);
    applyTransactions(checkpoint.userId,[{id:plan.transactionId,spaceId:checkpoint.spaceId,operations:plan.operations}],undefined,{source:'notion-export-views',userInitiated:true});
  }
  if(values.apply){
    // Read through the committed native store, and evaluate its real query engine.
    plan.verification=verifyViews({plan,get:freshGet,rowsFor:id=>db.prepare("SELECT data FROM records WHERE tbl='block' AND parent_table='collection' AND parent_id=? AND alive=1").all(id).map(r=>JSON.parse(r.data))});
    // Persist committed versions for idempotent replay and conflict detection.
    captureViewStates(plan,freshGet);
    writeFileSync(statePath+'.tmp',JSON.stringify(plan),{mode:0o600});renameSync(statePath+'.tmp',statePath);
  }
  console.log(JSON.stringify({...plan.summary,verification:plan.verification,applied:values.apply}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
