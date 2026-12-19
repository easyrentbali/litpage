// Independent read-only SQLite and byte-level reconciliation in the pinned image.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync, statSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {toPlainText} from '/app/packages/shared/src/richtext.ts';
import {decodeStored} from '/app/packages/shared/src/database/values.ts';
import {verifyViews} from './notion_views.mjs';

const {values} = parseArgs({options: {'source-dir': {type: 'string'},'reference-dir':{type:'string'},'base-url':{type:'string',default:'https://litpage-trial.easyrentbali.com'}}});
const origin=new URL(values['base-url']).origin;
const manifest = JSON.parse(readFileSync(join(values['source-dir'], 'manifest.private.json'), 'utf8'));
const referenceDir=values['reference-dir'];
const dataDir = process.env.NC_DATA_DIR ?? '/data';
const database = new DatabaseSync(join(dataDir, 'litpage.db'), {readOnly: true});
const get = (table, id) => {
  const row = database.prepare('SELECT data FROM records WHERE tbl=? AND id=? AND alive=1').get(table, id);
  return row && JSON.parse(row.data);
};
const root = get('block', manifest.rootId);
if (root?.format?.notion_import_source_hash !== manifest.sourceHash) throw new Error('Import root source mismatch');
const checkpoint = JSON.parse(readFileSync(join(dataDir, 'import-operations', manifest.sourceHash, 'checkpoint.private.json'), 'utf8'));
const plan = JSON.parse(readFileSync(join(dataDir, 'import-operations', manifest.sourceHash, 'plan.private.json'), 'utf8'));
const operationDir=join(dataDir,'import-operations',manifest.sourceHash);
const fidelity=existsSync(join(operationDir,'native-fidelity.private.json'))?JSON.parse(readFileSync(join(operationDir,'native-fidelity.private.json'))):null;
const bodies=existsSync(join(operationDir,'native-bodies.private.json'))?JSON.parse(readFileSync(join(operationDir,'native-bodies.private.json'))):null;
const views=existsSync(join(operationDir,'native-views.private.json'))?JSON.parse(readFileSync(join(operationDir,'native-views.private.json'))):null;
const retiredIds=new Set(Object.values(bodies?.pageStates??{}).flatMap(s=>s.retiredIds??[]));
for(const state of Object.values(views?.viewStates??{}))for(const row of state.retired)retiredIds.add(row.id);
// Compatibility with the first repair receipt, whose atomic plan records its
// retired blocks even before a later no-op replay adds explicit retiredIds.
for(const op of bodies?.operations??[])if(op.pointer.table==='block'&&op.path?.[0]==='alive'&&op.args===false)retiredIds.add(op.pointer.id);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
if (checkpoint.phase !== 'committed' || checkpoint.spaceId !== root.space_id) throw new Error('Uncommitted or mismatched checkpoint');
if (!root.permissions?.length || root.permissions.some(p => p.type !== 'user_permission' || p.user_id !== checkpoint.userId)) throw new Error('Import root is not owner-private');
let filesVerified = 0;
for (const source of manifest.entries) {
  const stored = checkpoint.files[source.path];
  if (!stored) throw new Error('Missing original-file checkpoint entry');
  const row = database.prepare('SELECT * FROM files WHERE id=?').get(stored.id);
  if (!row || row.private !== 1 || row.user_id !== checkpoint.userId || row.space_id !== checkpoint.spaceId) throw new Error('Original file privacy/target mismatch');
  const bytes = readFileSync(join(dataDir, 'files', row.id));
  if (bytes.length !== source.size || createHash('sha256').update(bytes).digest('hex') !== source.sha256) throw new Error('Original source bytes differ');
  filesVerified++;
}
const expectedRows = new Set(manifest.databases.flatMap(d => d.rowPageIds));
let markdownVerified = 0;
for (const source of manifest.documents) {
  const page = get('block', source.id);
  if (!page || page.type !== 'page' || page.space_id !== checkpoint.spaceId) throw new Error('Markdown page missing from target');
  if (expectedRows.has(source.id) !== (page.parent_table === 'collection')) throw new Error('Markdown row/page association differs');
  // Every rendered source page must reach the owner-private root without cycles.
  let record = page;
  const seen = new Set();
  while (record.id !== root.id) {
    if (seen.has(record.id) || !['block', 'collection'].includes(record.parent_table)) throw new Error('Source page is orphaned or cyclic');
    seen.add(record.id);
    record = get(record.parent_table, record.parent_id);
    if (!record) throw new Error('Missing ancestor in source hierarchy');
  }
  markdownVerified++;
}
let rowsVerified = 0, cellsVerified = 0, userEditsPreserved=0, sourceOptionOrderDifferences=0, sourceSnapshotCellDifferences=0, optionsVerified=0, groupsVerified=0, propertiesVerified=0;
for (const source of manifest.databases) {
  const page = get('block', source.id);
  if (page?.type !== 'collection_view_page') throw new Error('Source database page missing');
  const collection = get('collection', page.collection_id);
  const properties = new Map(Object.entries(collection.schema).map(([id, value]) => [value.name.trim(), id]));
  if (source.headers.some(h => !properties.has(h.trim()))) throw new Error('Source database headers differ');
  const actualRows = database.prepare("SELECT id FROM records WHERE tbl='block' AND parent_id=? AND parent_table='collection' AND alive=1").all(collection.id);
  if (source.rowPageIds.some(id=>!actualRows.some(r=>r.id===id))) throw new Error('Source database row is missing');
  const reference=values['reference-dir']?JSON.parse(readFileSync(join(values['reference-dir'],'database-'+source.id+'.private.json'))):null;
  if(reference && fidelity)for(const [name,ref]of Object.entries(reference.properties)){
    const pid=properties.get(name),prop=collection.schema[pid];
    const expectedType={created_time:'date',last_edited_time:'date',unique_id:'auto_increment_id',files:'file',rich_text:'text'}[ref.type]??ref.type;
    if(prop?.type!==expectedType)throw new Error('Native source property type differs');propertiesVerified++;
    for(const option of ref[ref.type]?.options??[]){
      if(!prop.options?.some(o=>o.id===option.id&&o.value===option.name&&o.color===option.color))throw new Error('Native source option/color differs');optionsVerified++;
    }
    for(const group of ref.status?.groups??[]){
      if(!prop.groups?.some(g=>g.id===group.id&&g.name===group.name&&g.color===group.color&&same(g.optionIds,group.option_ids)))throw new Error('Native source status group differs');groupsVerified++;
    }
  }
  source.rows.forEach((values, index) => {
    const row = get('block', source.rowPageIds[index]);
    const pageReference=referenceDir?JSON.parse(readFileSync(join(referenceDir,'pages',row.id+'.private.json'))):null;
    if (row?.parent_id !== collection.id) throw new Error('Database row ownership missing');
    source.headers.forEach((header, column) => {
      const pid=properties.get(header.trim()),stored=row.properties?.[pid]??[],prop=collection.schema[pid];
      const managed=fidelity?.expectedCells?.[row.id+':'+header];
      if(managed){
        if(!same(stored,managed.value)){userEditsPreserved++;cellsVerified++;return;}
        const original=values[column]??'',decoded=decodeStored(stored,prop,row);
        if(prop.type==='multi_select'){
          const actual=toPlainText(stored).split(',').map(s=>s.trim()).filter(Boolean),exported=original.split(',').map(s=>s.trim()).filter(Boolean);
          if(!same([...actual].sort(),[...exported].sort())){
            const snapshot=pageReference?.properties?.[header]?.multi_select?.map(o=>o.name);
            if(!snapshot || !same(actual,snapshot))throw new Error('Multi-select choices match neither source export nor authorized metadata snapshot');
            sourceSnapshotCellDifferences++;
          }else if(!same(actual,exported))sourceOptionOrderDifferences++;
        }else if(prop.type==='date'){
          if(stored.length && !decoded.date?.start)throw new Error('Native date value is malformed');
        }else if(prop.type==='file'){
          for(const decoration of stored)for(const a of decoration[1]??[])if(a[0]==='a'){
            const target=new URL(a[1],origin);
            if(target.origin!==origin || !/^\/(files\/|[a-f0-9]{32}(?:$|[#?]))/.test(target.pathname))throw new Error('Source file property lost its local mapping');
          }
        }else if(toPlainText(stored)!==original)userEditsPreserved++;
      }else if(manifest.sourceFormat==='notion_html_csv' && Object.hasOwn(plan.htmlExpectedCells??{},row.id+':'+pid)){
        if(!same(stored,plan.htmlExpectedCells[row.id+':'+pid]))userEditsPreserved++;
      }else if(toPlainText(stored)!==(values[column]??''))throw new Error('Exported database cell value differs');
      cellsVerified++;
    });
    rowsVerified++;
  });
}
const indexPage = get('block', manifest.filesIndexId);
const index = get('collection', indexPage.collection_id);
const indexRows = database.prepare("SELECT data FROM records WHERE tbl='block' AND parent_id=? AND parent_table='collection' AND alive=1").all(index.id).map(r => JSON.parse(r.data));
if (indexRows.length !== manifest.entries.length) throw new Error('Original-file index count differs');
const indexedPaths = new Set(indexRows.map(r => toPlainText(r.properties.title ?? [])));
if (manifest.entries.some(e => !indexedPaths.has(e.path))) throw new Error('Original-file index omits a source entry');
let internalLinksVerified = 0;
for (const operation of plan.operations) {
  if (operation.pointer.table !== 'block' || operation.path.length || operation.command !== 'set') continue;
  const actual = get('block', operation.pointer.id);
  if (!actual) {
    if(retiredIds.has(operation.pointer.id))continue;
    throw new Error('A planned content block is absent');
  }
  const visit = value => {
    if (Array.isArray(value) && value[0] === 'a' && typeof value[1] === 'string') {
      const match = /^\/([a-f0-9]{32})(?:#|$)/i.exec(value[1]);
      if (match) {
        const id = match[1], uuid = `${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`;
        if (!get('block', uuid)) throw new Error('Imported local page link is unresolved');
        internalLinksVerified++;
      }
    }
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit(actual.properties);
}
const summary = {passed: true, sourceHash: manifest.sourceHash, rootId: root.id,
  filesVerified, uniqueStoredFiles: new Set(Object.values(checkpoint.files).map(f => f.id)).size,
  markdownVerified, databasesVerified: manifest.databases.length, rowsVerified, cellsVerified,
  originalIndexRows: indexRows.length, internalLinksVerified, sourceMissingReferences: plan.missingLinks.length,
  equivalentRowAssignments: manifest.counts.equivalentRowAssignments, originalFilesOwnerPrivate: true,
  integrity: database.prepare('PRAGMA integrity_check').get().integrity_check,
  nativePropertiesVerified:propertiesVerified,nativeOptionsVerified:optionsVerified,nativeStatusGroupsVerified:groupsVerified,userEditsPreserved,sourceOptionOrderDifferences,sourceSnapshotCellDifferences};
if(views)summary.exportedViewsVerified=verifyViews({plan:views,get,rowsFor:id=>database.prepare("SELECT data FROM records WHERE tbl='block' AND parent_table='collection' AND parent_id=? AND alive=1").all(id).map(r=>JSON.parse(r.data))});
const previewManifest = JSON.parse(readFileSync(join(values['source-dir'], 'previews.private.json'), 'utf8'));
let previewsVerified = 0;
for (const preview of previewManifest.previews) {
  const original = checkpoint.files[preview.sourcePath];
  if (original?.sha256 !== preview.sourceSHA256 || original.preview?.sha256 !== preview.sha256) throw new Error('Preview/source identity differs');
  const row = database.prepare('SELECT * FROM files WHERE id=?').get(original.preview.id);
  if (!row || row.private !== 1 || row.user_id !== checkpoint.userId || row.mime !== 'image/jpeg') throw new Error('JPEG preview privacy/type differs');
  if (createHash('sha256').update(readFileSync(join(dataDir, 'files', row.id))).digest('hex') !== preview.sha256) throw new Error('JPEG preview bytes differ');
  previewsVerified++;
}
if ((checkpoint.jpegPreviewBlocks ?? []).length !== previewsVerified) throw new Error('Preview image count differs');
for (const id of checkpoint.jpegPreviewBlocks ?? []) {
  const image = get('block', id);
  if (!image && retiredIds.has(id))continue;
  if (image?.type !== 'image' || !/\.jpg$/i.test(image.properties?.source?.[0]?.[0] ?? '')) throw new Error('Source image does not use its compatible preview');
}
summary.privateJPEGPreviewsVerified = previewsVerified;
let richBlocksVerified=0;
for(const [pageId,state]of Object.entries(bodies?.pageStates??{})){
  const page=get('block',pageId);if(!page)throw new Error('Repaired page is missing');
  if(!same(page.content??[],state.content)){userEditsPreserved++;continue;}
  for(const [id,expected]of Object.entries(state.records)){
    const current=get('block',id);if(!current)throw new Error('Repaired native block missing');
    const fields=Object.fromEntries(['type','properties','format','content','parent_id','parent_table','alive'].map(k=>[k,current[k]??null]));
    if(!same(fields,expected)){userEditsPreserved++;continue;}
    richBlocksVerified++;
    const target=current.format?.alias_pointer?.id??current.format?.transclusion_reference_pointer?.id;
    if(target&&!get('block',target))throw new Error('Native reference target missing');
  }
}
summary.richBlocksVerified=richBlocksVerified;summary.userEditsPreserved=userEditsPreserved;
summary.bodySourceGaps=bodies?.results?.filter(r=>['source_gap','source_unavailable'].includes(r.status)).length??0;
if(manifest.sourceFormat==='notion_html_csv'){
  let labels=0,typed=0;
  for(const source of plan.databaseMap){
    const collection=get('collection',source.collectionId);
    for(const [pid,expected]of Object.entries(source.schema)){
      const actual=collection.schema[pid];
      if(actual?.type!==expected.type)throw new Error('Exported HTML native property type differs');
      if(!same(actual.options,expected.options))throw new Error('Exported HTML option colors differ');
      typed++;labels+=expected.options?.length??0;
    }
  }
  summary.htmlNativePropertiesVerified=typed;summary.htmlColoredOptionsVerified=labels;
  summary.sourceHTMLFiles=manifest.counts.html;
}
const excluded=manifest.excludedEntries??[];
for(const entry of excluded)if(checkpoint.files[entry.path])throw new Error('An excluded document was uploaded');
summary.intentionallyExcludedFiles=excluded.length;
summary.intentionallyExcludedBytes=excluded.reduce((sum,e)=>sum+e.size,0);
summary.sourceBodiesMissing=manifest.sourceBodyMissing?.length??0;
console.log(JSON.stringify(summary));
