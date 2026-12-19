// Offline Notion blocks -> native blocks. Original bytes remain in the file index.
// Only unchanged source-owned bodies are eligible; user changes are never replaced.
import {readFileSync, writeFileSync, renameSync, existsSync, readdirSync} from 'node:fs';
import {join, basename, posix, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {stableId} from './notion_import.mjs';
import {notionDate} from './notion_fidelity.mjs';
import {OpsBuilder} from '/app/apps/server/src/content/spec.ts';
import {normalize} from '/app/packages/shared/src/richtext.ts';

const copy = value => JSON.parse(JSON.stringify(value));
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const compact = id => id.replaceAll('-', '');
const sourceFields = block => copy(Object.fromEntries(['type','properties','format','content','parent_id','parent_table','alive'].map(k => [k, block?.[k] ?? null])));
const safeURL = url => typeof url === 'string' && /^(https?:|mailto:|tel:|\/[^/])/i.test(url);

export function notionRichText(items, localLink = x => x) {
  return normalize((items ?? []).map(item => {
    let text = item.text?.content ?? item.plain_text ?? '', annotations = [];
    for (const [key, code] of [['bold','b'],['italic','i'],['underline','_'],['strikethrough','s'],['code','c']]) if (item.annotations?.[key]) annotations.push([code]);
    const color = item.annotations?.color;
    if (color && color !== 'default') annotations.push(['h',color]);
    if (item.type === 'equation') {text='⁍';annotations.push(['e',item.equation.expression]);}
    if (item.type === 'mention') {
      const mention=item.mention, id=mention?.page?.id ?? mention?.database?.id;
      if (id && localLink('https://www.notion.so/'+compact(id)).startsWith('/')) {text='‣';annotations.push(['p',id]);}
      else if (mention?.date) {text='‣';annotations.push(['d',notionDate(mention.date)]);}
      // Users retain their readable name; do not invent cross-service identities.
    }
    const href = localLink(item.text?.link?.url ?? item.href);
    if (safeURL(href) && !annotations.some(a => a[0] === 'p')) annotations.push(['a',href]);
    return annotations.length ? [text,annotations] : [text];
  }));
}

export function bodySpecs({page, containers, sourceHash, knownPages, mediaURL, spaceId, availableBlocks}) {
  const counts={}, links=[];
  const nativeId = id => stableId(sourceHash,'notion-block:'+id);
  const localLink = url => {
    if (!url) return url;
    const id=/^https?:\/\/(?:www\.)?notion\.(?:so|com)\/.*?([a-f0-9]{32})(?:[?#]|$)/i.exec(url)?.[1];
    return id && knownPages.has(id) ? '/'+id : url;
  };
  const rt = values => notionRichText(values,localLink);
  const children = id => {
    if (!containers[id]) throw new Error('Source body container unavailable; original Markdown retained');
    return containers[id].results.map(convert);
  };
  function convert(block) {
    const type=block.type, value=block[type] ?? {}, id=nativeId(block.id);
    counts[type]=(counts[type]??0)+1;
    if (type==='child_page' || type==='child_database') {
      if (!knownPages.has(compact(block.id))) return {type:'bookmark',id,text:value.title??'Source page outside export',url:'https://www.notion.so/'+compact(block.id)};
      links.push(block.id);
      return {type:'alias',id,text:value.title??'',format:{alias_pointer:{id:block.id,table:'block',spaceId}}};
    }
    if (type==='link_to_page') {
      const target=value.page_id??value.database_id;
      if (!target) throw new Error('Source page link target is unavailable');
      if (!knownPages.has(compact(target))) return {type:'bookmark',id,text:'Source page outside export',url:'https://www.notion.so/'+compact(target)};
      return {type:'alias',id,format:{alias_pointer:{id:target,table:'block',spaceId}}};
    }
    const native={paragraph:'text',heading_1:'header',heading_2:'sub_header',heading_3:'sub_sub_header',heading_4:'header_4',
      bulleted_list_item:'bulleted_list',numbered_list_item:'numbered_list',synced_block:value.synced_from?'transclusion_reference':'transclusion_container',link_preview:'bookmark'}[type]??type;
    if (!['text','header','sub_header','sub_sub_header','header_4','bulleted_list','numbered_list','to_do','toggle','quote','callout','divider','code','column_list','column','table','table_row','image','file','video','audio','pdf','bookmark','embed','equation','table_of_contents','breadcrumb','transclusion_container','transclusion_reference'].includes(native)) throw new Error('Unsupported source block type: '+type);
    const spec={type:native,id,format:{}};
    if (value.rich_text) spec.text=rt(value.rich_text);
    if (value.color && value.color!=='default') spec.format.block_color=value.color;
    if (value.is_toggleable) spec.format.toggleable=true;
    if (type==='to_do') spec.checked=!!value.checked;
    if (type==='code') spec.language=value.language??'Plain Text';
    if (type==='equation') spec.text=value.expression??'';
    if (type==='callout') spec.icon=value.icon?.type==='emoji'?value.icon.emoji:'';
    if (type==='column') spec.format.column_ratio=value.width_ratio??0.5;
    if (native==='transclusion_reference') {
      const target=value.synced_from.block_id;
      if (!availableBlocks.has(target)) throw new Error('Synced source unavailable; original Markdown retained');
      spec.format.transclusion_reference_pointer={id:nativeId(target),table:'block',spaceId};
    } else if (type==='table') {
      const columns=Array.from({length:value.table_width},(_,i)=>'col'+i);
      spec.format.table_block_column_order=columns;
      spec.format.table_block_column_header=!!value.has_column_header;
      spec.format.table_block_row_header=!!value.has_row_header;
      spec.children=children(block.id).map((row,i)=>{
        const source=containers[block.id].results[i].table_row;
        return {...row,props:Object.fromEntries(columns.map((col,j)=>[col,rt(source.cells[j]??[])]))};
      });
    } else if (block.has_children) spec.children=children(block.id);
    if (['image','file','video','audio','pdf'].includes(type)) {
      spec.url=mediaURL(block);if (!spec.url) throw new Error('Source media has no exact exported private mapping');
      if (type==='file') spec.text=value.name??basename(new URL(spec.url).pathname);
    }
    if (['bookmark','embed','link_preview'].includes(type)) {
      spec.url=localLink(value.url);if (!safeURL(spec.url)) throw new Error('Unsupported source URL');
    }
    if (value.caption?.length) spec.props={...(spec.props??{}),caption:rt(value.caption)};
    return spec;
  }
  return {specs:children(page.id),counts,links};
}

export function planBodies({manifest,importPlan,checkpoint,containers,get,previous,origin,recordIds,mediaMap={},protectedReferences=new Set(),now=Date.now()}) {
  const baseline=new Map(importPlan.operations.filter(o=>o.pointer.table==='block' && o.command==='set' && !o.path.length).map(o=>[o.pointer.id,o.args]));
  const sourcePages=new Set([...manifest.documents.map(d=>d.id),...manifest.databases.map(d=>d.id)]);
  const knownPages=new Set([...sourcePages].map(compact));
  const availableBlocks=new Set(Object.values(containers).flatMap(c=>c.results.map(b=>b.id)));
  const operations=[], pageStates={}, results=[], expectedVersions={}, counts={};
  const oldPreviewIds=new Set(checkpoint.jpegPreviewBlocks??[]);
  function descendants(page,lookup) {
    const found=[],seen=new Set();
    function walk(id) {
      if (seen.has(id)) throw new Error('Body contains a cycle');seen.add(id);
      const b=lookup(id);if (!b) throw new Error('Body record is missing');
      if (sourcePages.has(id) || ['page','collection_view','collection_view_page'].includes(b.type)) return;
      found.push(b);for (const child of b.content??[]) walk(child);
    }
    for(const child of page.content??[]) walk(child);
    return found;
  }
  for (const page of manifest.documents) {
    const current=get('block',page.id);
    if (!current) throw new Error('Imported page is missing');
    if (!containers[page.id]) {results.push({id:page.id,status:'source_unavailable',reason:'Exported Markdown retained'});continue;}
    const last=previous?.pageStates?.[page.id] ? copy(previous.pageStates[page.id]) : undefined;
    if(last && !last.retiredIds)last.retiredIds=descendants(baseline.get(page.id),id=>baseline.get(id)).filter(b=>get('block',b.id)?.alive===false).map(b=>b.id);
    let old, expected;
    try {
      old=descendants(current,id=>get('block',id));
      expected=last?.records ?? Object.fromEntries(descendants(baseline.get(page.id),id=>baseline.get(id)).map(b=>[b.id,sourceFields(b)]));
    } catch {results.push({id:page.id,status:'user_edit_preserved',reason:'Body structure changed'});continue;}
    let changed=!same(current.content??[],last?.content??baseline.get(page.id)?.content??[]);
    for (const b of old) {
      const fields=sourceFields(b), before=expected[b.id];
      if (oldPreviewIds.has(b.id) && before) {fields.properties={...fields.properties,source:before.properties?.source}; fields.format=before.format;}
      if (!same(fields,before)) changed=true;
    }
    if (old.length!==Object.keys(expected).length) changed=true;
    if(old.some(b=>protectedReferences.has(b.id)))changed=true;
    if (changed) {results.push({id:page.id,status:'user_edit_preserved',reason:'Source-owned body changed since baseline'});if(last)pageStates[page.id]=last;continue;}
    // A read-only reference can be incomplete. Never turn an empty/unavailable
    // snapshot into a destructive replacement of nonempty exported content.
    const sourceDatabase=manifest.databases.find(d=>d.rowPageIds.includes(page.id));
    const exportedBody=page.text.split('\n').slice(1).filter(line=>line.trim() && !(sourceDatabase?.headers??[]).some(h=>line.startsWith(h+': '))).join('\n').trim();
    if (!containers[page.id].results.length && exportedBody) {results.push({id:page.id,status:'source_unavailable',reason:'Empty API body; exported Markdown retained'});continue;}
    const oldMedia=old.filter(b=>['image','file','video','audio','pdf'].includes(b.type));
    const usedMedia=new Set();
    const normalizedName = value => value.toLowerCase().replace(/^[a-f0-9]{8}-[a-f0-9-]{27}_/,'');
    const mediaURL = b => {
      const mapped=mediaMap[b.id];
      if(mapped){const file=checkpoint.files[mapped.sourcePath];if(file?.sha256!==mapped.sha256)throw new Error('Media hash snapshot differs');return origin+(b.type==='image'&&file.preview?file.preview.url:file.url);}
      const v=b[b.type], url=v[v.type]?.url;
      if (v.type==='external' && safeURL(url)) return url;
      if (!url) return undefined;
      const name=decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      let candidates=manifest.entries.filter(e=>normalizedName(basename(e.path))===normalizedName(name));
      const attachmentFolder=posix.join(posix.dirname(page.path),basename(page.path).replace(/\.[^.]+$/,'').replace(/ [a-f0-9]{32}$/i,''));
      const attached=candidates.filter(e=>e.path.startsWith(attachmentFolder+'/'));
      if(attached.length)candidates=attached;
      const folder=posix.dirname(page.path);
      const local=candidates.filter(e=>e.path.startsWith(folder+'/'));
      if(local.length===1)candidates=local;
      if(candidates.length>1 && new Set(candidates.map(e=>e.sha256)).size===1)candidates=[candidates[0]];
      if(candidates.length===1) {
        const file=checkpoint.files[candidates[0].path];
        if(!file)return undefined;
        return origin+(b.type==='image' && file.preview?file.preview.url:file.url);
      }
      // Baseline media already has exact local mappings; use it only when its
      // source filename agrees, never by a guess based on position.
      const matches=oldMedia.filter(m=>!usedMedia.has(m.id) && m.type===b.type && normalizedName(decodeURIComponent((m.properties?.source?.[0]?.[0]??'').split('/').at(-1)))===normalizedName(name));
      if(matches.length===1){usedMedia.add(matches[0].id);return matches[0].properties.source[0][0];}
      return undefined;
    };
    let built;
    try {built=bodySpecs({page,containers,sourceHash:manifest.sourceHash,knownPages,mediaURL,spaceId:checkpoint.spaceId,availableBlocks});}
    catch(error){results.push({id:page.id,status:'source_gap',reason:error.message});continue;}
    const builder=new OpsBuilder(checkpoint.spaceId,checkpoint.userId,now);
    const ids=built.specs.map(spec=>builder.block(spec,page.id,'block'));
    const generated=builder.ops.filter(o=>o.pointer.table==='block');
    const newRecords=Object.fromEntries(generated.map(o=>[o.pointer.id,sourceFields(o.args)]));
    const sourceDigest=hash(built.specs);
    if (last?.sourceDigest===sourceDigest) {pageStates[page.id]=last;results.push({id:page.id,status:'unchanged',blocks:generated.length});continue;}
    const append=(current.content??[]).filter(id=>!old.some(b=>b.id===id) && !built.links.includes(id));
    // Keep child pages/databases and user-owned siblings in their existing hierarchy.
    const content=[...ids,...append];
    for (const op of generated) {
      const existing=get('block',op.pointer.id);
      if(existing && !last?.records?.[op.pointer.id]) throw new Error('Native body identity belongs to another operation');
      if(existing){
        expectedVersions[op.pointer.id]=existing.version;
        for(const key of ['created_time','created_by_id','created_by_table'])if(existing[key]!==undefined)op.args[key]=existing[key];
      }
    }
    for(const b of old)expectedVersions[b.id]=b.version;
    expectedVersions[page.id]=current.version;
    operations.push(...generated);
    operations.push({pointer:{table:'block',id:page.id,spaceId:checkpoint.spaceId},path:['content'],command:'set',args:content});
    for(const b of old)if(!newRecords[b.id])operations.push({pointer:{table:'block',id:b.id,spaceId:checkpoint.spaceId},path:['alive'],command:'set',args:false});
    pageStates[page.id]={sourceDigest,records:newRecords,content,retiredIds:[...new Set([...(last?.retiredIds??[]),...old.filter(b=>!newRecords[b.id]).map(b=>b.id)])]};
    for(const [k,v]of Object.entries(built.counts))counts[k]=(counts[k]??0)+v;
    results.push({id:page.id,status:'repairable',blocks:generated.length});
  }
  // References may only point at a native synced original which exists after
  // this plan. If its page was protected, retain the affected exported copy too.
  const activeIds=new Set([...recordIds,...operations.filter(o=>!o.path.length).map(o=>o.pointer.id)]);
  for(const op of operations) {
    const target=op.args?.format?.transclusion_reference_pointer?.id;
    if(target && !activeIds.has(target))throw new Error('Synced reference target is not available in this repair');
  }
  return {operations,pageStates,results,expectedVersions,summary:{pages:results.length,repairable:results.filter(r=>r.status==='repairable').length,
    unchanged:results.filter(r=>r.status==='unchanged').length,preservedUserBodies:results.filter(r=>r.status==='user_edit_preserved').length,
    sourceGaps:results.filter(r=>['source_gap','source_unavailable'].includes(r.status)).length,blockTypes:counts,operations:operations.length}};
}

async function main(){
  const {values}=parseArgs({options:{'source-dir':{type:'string'},'reference-dir':{type:'string'},'base-url':{type:'string'},apply:{type:'boolean',default:false}}});
  const manifest=JSON.parse(readFileSync(join(values['source-dir'],'manifest.private.json')));
  const {db,DATA_DIR,getRecord,findUserIdByEmail}=await import('/app/apps/server/src/db.ts');
  const {applyTransactions,onBeforePersist}=await import('/app/apps/server/src/records.ts');
  const folder=join(DATA_DIR,'import-operations',manifest.sourceHash),statePath=join(folder,'native-bodies.private.json'),planPath=join(folder,'native-bodies-plan.private.json');
  const checkpoint=JSON.parse(readFileSync(join(folder,'checkpoint.private.json')));
  if(checkpoint.phase!=='committed'||findUserIdByEmail(process.env.NC_BOOTSTRAP_EMAIL??'')!==checkpoint.userId)throw new Error('Committed owner checkpoint required');
  const importPlan=JSON.parse(readFileSync(join(folder,'plan.private.json'))),containers={};
  for(const file of readdirSync(join(values['reference-dir'],'blocks')))if(file.endsWith('.private.json')){const d=JSON.parse(readFileSync(join(values['reference-dir'],'blocks',file)));containers[d.id]=d;}
  let previous=existsSync(statePath)?JSON.parse(readFileSync(statePath)):undefined;
  if(existsSync(planPath)){const saved=JSON.parse(readFileSync(planPath));if(saved.transactionId && db.prepare('SELECT 1 FROM applied_tx WHERE id=?').get(saved.transactionId))previous=saved;}
  const recordIds=db.prepare("SELECT id FROM records WHERE tbl='block' AND alive=1").all().map(r=>r.id);
  const protectedReferences=new Set(db.prepare("SELECT data FROM records WHERE alive=1 AND tbl IN ('discussion','comment')").all().flatMap(r=>{const d=JSON.parse(r.data);return [d.parent_id,d.block_id,d.context?.block_id].filter(Boolean);}));
  const mediaPath=join(values['reference-dir'],'media-map.private.json');
  const mediaMap=existsSync(mediaPath)?JSON.parse(readFileSync(mediaPath)):{};
  const plan=planBodies({manifest,importPlan,checkpoint,containers,get:getRecord,previous,origin:new URL(values['base-url']).origin,recordIds,mediaMap,protectedReferences});
  plan.transactionId='ni:'+manifest.sourceHash.slice(0,24)+':body:'+hash(plan.operations).slice(0,20);
  writeFileSync(planPath,JSON.stringify(plan),{mode:0o600});
  if(values.apply && plan.operations.length){
    for(const [id,version]of Object.entries(plan.expectedVersions))if(getRecord('block',id)?.version!==version)throw new Error('User edited body during planning; inspect before retry');
    onBeforePersist(()=>{for(const [id,version]of Object.entries(plan.expectedVersions))if(getRecord('block',id)?.version!==version)throw new Error('Concurrent body edit detected inside transaction');});
    applyTransactions(checkpoint.userId,[{id:plan.transactionId,spaceId:checkpoint.spaceId,operations:plan.operations}],undefined,{source:'notion-body-fidelity',userInitiated:true});
  }
  if(values.apply){writeFileSync(statePath+'.tmp',JSON.stringify(plan),{mode:0o600});renameSync(statePath+'.tmp',statePath);}
  console.log(JSON.stringify({...plan.summary,applied:values.apply}));
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
