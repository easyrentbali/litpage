// Execute only inside the pinned Litpage image, with a private prepared source mount.
// Reuses native parsers, storage and permission-checked transactions; starts no server.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync, renameSync, mkdirSync} from 'node:fs';
import {basename, dirname, join, posix, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {parseMarkdown} from '/app/apps/server/src/content/markdown.ts';
import {csvToDb} from '/app/apps/server/src/content/csv.ts';
import {OpsBuilder} from '/app/apps/server/src/content/spec.ts';
import {parseNotionHTML,enrichHTMLDatabase} from './notion_html.mjs';
import {encodeDate} from '/app/packages/shared/src/database/values.ts';
import {notionDate} from './notion_fidelity.mjs';

const NAMESPACE = Buffer.from('a52f518a92454ef8afdea90f87bd0597', 'hex');
export function stableId(source, name) {
  const digest = createHash('sha1').update(NAMESPACE).update(source + ':' + name).digest().subarray(0, 16);
  digest[6] = (digest[6] & 15) | 80;
  digest[8] = (digest[8] & 63) | 128;
  const hex = digest.toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const cleanTitle = path => basename(path).replace(/\.[^.]+$/, '').replace(/_all$/, '').replace(/ [0-9a-f]{32}$/i, '');
export function sourcePropertyOrder(schema,headers){
  return headers.map(header=>{
    const found=Object.entries(schema).find(([,property])=>property.name===header.trim());
    if(!found)throw new Error('CSV column has no exact native property mapping');return found[0];
  });
}
function atomicJson(path, value) {
  const temporary = path + '.tmp';
  writeFileSync(temporary, JSON.stringify(value), {mode: 0o600});
  renameSync(temporary, path);
}

export function buildImport(manifest, fileMap, spaceId, userId, baseUrl) {
  const pagePaths = new Map(manifest.documents.map(d => [d.path, d.id]));
  for (const database of manifest.databases) {
    pagePaths.set(database.path, database.id);
    pagePaths.set(database.alias, database.id);
    if(database.htmlPage)pagePaths.set(database.htmlPage.path,database.id);
  }
  const sourceIds = new Set(pagePaths.values());
  const missingLinks = new Set();
  const excludedPaths=new Set((manifest.excludedEntries??[]).map(e=>e.path)),excludedLinks=new Set();
  const resolveDatabase=(from,node)=>{
    if(node.attrs?.id && sourceIds.has(node.attrs.id))return node.attrs.id;
    return null;
  };
  let internalLinks = 0;
  let attachmentLinks = 0;
  function target(from, href) {
    if (!href || /^(mailto:|tel:|data:|https?:)/i.test(href)) return null;
    let local = href.split('#')[0].split('?')[0];
    try {local = decodeURIComponent(local);} catch {}
    if (local.startsWith('/')) return null;
    return posix.normalize(posix.join(posix.dirname(from), local));
  }
  const contexts = from => ({
    resolveLink(href) {
      const local = target(from, href);
      if(local&&excludedPaths.has(local)){excludedLinks.add(local);return null;}
      if (local && pagePaths.has(local)) {
        internalLinks++;
        return '/' + pagePaths.get(local).replaceAll('-', '') + (href.includes('#') ? '#' + href.split('#').slice(1).join('#') : '');
      }
      if (local && fileMap[local]) {attachmentLinks++; return baseUrl + fileMap[local].url;}
      if (/^https?:\/\/(?:www\.)?notion\.so\//i.test(href)) {
        const id = href.match(/([a-f0-9]{32})(?:[?#]|$)/i)?.[1];
        if (id) {
          const uuid = `${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`;
          if (sourceIds.has(uuid)) {internalLinks++; return '/' + id;}
        }
      }
      if (local) {missingLinks.add(from + ' → ' + href); return null;}
      return href;
    },
    resolveImage(href) {
      const local = target(from, href);
      if(local&&excludedPaths.has(local)){excludedLinks.add(local);return null;}
      if (local && fileMap[local]) {attachmentLinks++; return baseUrl + fileMap[local].url;}
      if (local) missingLinks.add(from + ' → ' + href);
      return /^https?:/i.test(href) ? href : null;
    },
  });
  const docs = new Map(manifest.documents.map(d => {
    const context=contexts(d.path);
    const parsed = d.html?parseNotionHTML(d.html,{...context,resolveDatabase:node=>resolveDatabase(d.path,node),spaceId}):parseMarkdown(d.text,context);
    return [d.id, {type: 'page', id: d.id, text: parsed.title ?? cleanTitle(d.path),children: parsed.blocks,...(parsed.icon?{icon:parsed.icon}:{})}];
  }));
  const root = {type: 'page', id: manifest.rootId, text: manifest.label ?? 'Notion Import — ' + manifest.sourceHash.slice(0,12),
    format: {notion_import_source_hash: manifest.sourceHash}, children: [
      {type: 'text', text: 'Complete source import. Original files are owner-private and available in the original-files index. CSV properties retain exported text; native Notion history, formulas and permissions are not supplied by this export.'},
    ]};
  if (missingLinks.size) root.children.push({type: 'callout', text: `${missingLinks.size} references point to files absent from the supplied export. Their labels remain visible and the exact references remain in the original Markdown downloads; no missing source file was invented.`});
  if(excludedPaths.size)root.children.push({type:'callout',text:`${excludedPaths.size} attachments larger than ${manifest.attachmentPolicy.maxAttachmentBytes??manifest.attachmentPolicy.maxDocumentBytes} bytes were intentionally excluded. Source names remain visible; excluded file bytes are not uploaded. Page text and databases remain included.`});
  const owners = new Map([['.', root], ['', root]]);
  for (const d of manifest.documents) {
    const folder = posix.join(posix.dirname(d.path), cleanTitle(d.path));
    if (!manifest.entries.some(e => e.path.startsWith(folder + '/'))) continue;
    if (owners.has(folder) && owners.get(folder).id !== d.id) throw new Error('Conflicting Markdown folder owner');
    owners.set(folder, docs.get(d.id));
  }
  const rowIds = new Set();
  const databaseSpecs = [];
  const originalDocs=new Map(manifest.documents.map(d=>[d.id,d]));
  for (const d of manifest.databases) {
    // The export supplies values, not native property type metadata. Preserve every
    // CSV cell exactly as text instead of silently dropping times or coercing IDs.
    const overrides = Object.fromEntries(d.headers.slice(1).map((_, i) => [i + 1, 'text']));
    const database = csvToDb(d.title, d.csv, overrides);
    const htmlMappings=manifest.sourceFormat==='notion_html_csv'?enrichHTMLDatabase(database,d,manifest.documents):[];
    if (database.rows.length !== d.rows.length) throw new Error('Native CSV row count differs from source');
    // Numeric short property IDs enumerate before "title" in JavaScript;
    // source column order must come from explicit names, never object order.
    const properties = sourcePropertyOrder(database.schema,d.headers);
    database.rows.forEach((row, i) => {
      row.values = Object.fromEntries(properties.map((p, column) => [p, d.rows[i][column] ?? '']));
      const sourceDoc = docs.get(d.rowPageIds[i]);
      if (!sourceDoc || rowIds.has(sourceDoc.id)) throw new Error('Missing or duplicated source row page');
      row.children = sourceDoc.children;
      rowIds.add(sourceDoc.id);
    });
    const spec = {type: 'collection_view_page', id: d.id, db: database};
    owners.set(d.folder, spec);
    databaseSpecs.push({source: d, spec,htmlMappings});
  }
  const syntheticFolders = [];
  function ownerFor(folder) {
    if (owners.has(folder)) return owners.get(folder);
    const parent = ownerFor(posix.dirname(folder));
    const spec = {type: 'page', id: stableId(manifest.sourceHash, 'folder:' + folder), text: posix.basename(folder), children: []};
    if (parent.type === 'collection_view_page') throw new Error('Unmapped child folder directly under a database');
    parent.children.push(spec);
    owners.set(folder, spec);
    syntheticFolders.push(spec.id);
    return spec;
  }
  for (const d of manifest.documents) {
    if (rowIds.has(d.id)) continue;
    const parent = ownerFor(posix.dirname(d.path));
    if (parent.type === 'collection_view_page') throw new Error('Unmapped Markdown directly under a database');
    parent.children.push(docs.get(d.id));
  }
  for (const {source, spec} of databaseSpecs) {
    const parent = ownerFor(posix.dirname(source.path));
    if (parent.type === 'collection_view_page') throw new Error('Database requires an explicit owning source page');
    parent.children.push(spec);
  }
  const index = {type: 'collection_view_page', id: manifest.filesIndexId, db: {
    name: 'Original export files — all source bytes',
    schema: {title: {name: 'Source path', type: 'title'}, size: {name: 'Bytes', type: 'number'},
      hash: {name: 'SHA256', type: 'text'}, download: {name: 'Download original', type: 'url'}},
    rows: manifest.entries.map(e => ({values: {title: e.path, size: e.size, hash: e.sha256, download: baseUrl + fileMap[e.path].url},
      children: [{type: 'file', text: basename(e.path), url: baseUrl + fileMap[e.path].url}]})),
    views: [{type: 'table', name: 'All original files'}],
  }};
  root.children.unshift(index);
  const builder = new OpsBuilder(spaceId, userId);
  builder.block(root, spaceId, 'space', {permissions: [{type: 'user_permission', role: 'editor', user_id: userId}]});
  if (builder.blockCount > 20000) throw new Error('Native 20,000-block import budget exceeded');
  const replacements = new Map();
  const databaseMap = [];
  for (const {source} of databaseSpecs) {
    const collection = builder.ops.find(op => op.pointer.table === 'collection' && op.args.parent_id === source.id)?.args;
    if (!collection) throw new Error('Native collection not created');
    const rows = builder.ops.filter(op => op.pointer.table === 'block' && op.args.parent_table === 'collection' && op.args.parent_id === collection.id);
    if (rows.length !== source.rows.length) throw new Error('Native row operation count differs');
    rows.forEach((row, i) => replacements.set(row.pointer.id, source.rowPageIds[i]));
    databaseMap.push({source: source.path, pageId: source.id, collectionId: collection.id, schema: collection.schema,
      rowPageIds: source.rowPageIds});
  }
  const replace = value => typeof value === 'string' ? replacements.get(value) ?? value
    : Array.isArray(value) ? value.map(replace)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v)])) : value;
  const operations = replace(builder.ops);
  const htmlExpectedCells={},htmlSchemaMappings=[];
  for(const {source,htmlMappings}of databaseSpecs){
    htmlSchemaMappings.push(...htmlMappings.map(m=>({...m,databaseId:source.id})));
    const nativeCollection=databaseMap.find(d=>d.pageId===source.id);
    for(const mapping of htmlMappings)if(mapping.nativeType==='status'){
      const column=source.headers.findIndex(h=>h.trim()===nativeCollection.schema[mapping.propertyId].name);
      if(source.rows.some(r=>!r[column]?.trim()))nativeCollection.schema[mapping.propertyId].defaultOption='';
    }
    const collectionOp=operations.find(o=>o.pointer.table==='collection'&&o.pointer.id===nativeCollection.collectionId&&!o.path.length);
    collectionOp.args.schema=structuredClone(nativeCollection.schema);
    for(const rowId of source.rowPageIds){
      const op=operations.find(o=>o.pointer.table==='block'&&o.pointer.id===rowId&&!o.path.length);
      for(const mapping of htmlMappings){
        if(mapping.nativeType==='date'){
          const property=databaseMap.find(d=>d.pageId===source.id).schema[mapping.propertyId];
          const dates=originalDocs.get(rowId)?.htmlProperties?.[property.name]?.dates??[];
          op.args.properties??={};
          if(dates.length)op.args.properties[mapping.propertyId]=encodeDate(notionDate({start:dates[0],end:dates[1]??null}));
        }
        htmlExpectedCells[rowId+':'+mapping.propertyId]=op.args.properties?.[mapping.propertyId]??[];
      }
    }
  }
  const generatedIds = operations.filter(op => op.path.length === 0 && op.command === 'set').map(op => `${op.pointer.table}:${op.pointer.id}`);
  if (new Set(generatedIds).size !== generatedIds.length) throw new Error('Duplicate native record identity');
  return {operations, databaseMap, missingLinks: [...missingLinks],excludedLinks:[...excludedLinks],syntheticFolders,htmlSchemaMappings,htmlExpectedCells,
    summary: {...manifest.counts, blockCount: builder.blockCount, operations: operations.length,
      internalLinks, attachmentLinks, missingSourceLinks: missingLinks.size, equivalentRowAssignments: manifest.counts.equivalentRowAssignments}};
}

async function main() {
  const {values} = parseArgs({options: {'source-dir': {type: 'string'}, 'base-url': {type: 'string'}, apply: {type: 'boolean', default: false}}});
  const sourceDir = resolve(values['source-dir']);
  const baseUrl = new URL(values['base-url']).origin;
  if (!baseUrl.startsWith('https://')) throw new Error('Use the authenticated hosted HTTPS origin');
  const manifest = JSON.parse(readFileSync(join(sourceDir, 'manifest.private.json'), 'utf8'));
  if (!values.apply) {
    const fake = Object.fromEntries(manifest.entries.map(e => [e.path, {url: '/files/' + stableId(manifest.sourceHash, e.path) + '/' + encodeURIComponent(basename(e.path))}]));
    const plan = buildImport(manifest, fake, stableId(manifest.sourceHash, 'dry-space'), stableId(manifest.sourceHash, 'dry-user'), baseUrl);
    console.log(JSON.stringify({...plan.summary, dryRun: true}));
    return;
  }
  const {db, DATA_DIR, findUserIdByEmail, getRecord} = await import('/app/apps/server/src/db.ts');
  const {applyTransactions} = await import('/app/apps/server/src/records.ts');
  const {storeFile, cleanFileName, mimeFor} = await import('/app/apps/server/src/content/files.ts');
  const userId = findUserIdByEmail(process.env.NC_BOOTSTRAP_EMAIL ?? '');
  if (!userId) throw new Error('Established owner account unavailable');
  const userRoot = getRecord('user_root', userId);
  const views = (userRoot?.space_views ?? []).map(id => getRecord('space_view', id)).filter(v => v?.alive !== false && v?.parent_id === userId);
  if (views.length !== 1) throw new Error('Expected exactly the established owner workspace');
  const view = views[0], space = getRecord('space', view.space_id), spaceId = space.id;
  if (!space.permissions.some(p => p.user_id === userId && ['owner', 'editor'].includes(p.role))) throw new Error('Owner lacks native workspace edit permission');
  const rootBefore = getRecord('block', manifest.rootId);
  if (rootBefore) {
    if (rootBefore.format?.notion_import_source_hash !== manifest.sourceHash || rootBefore.space_id !== spaceId) throw new Error('Preexisting root conflicts with this operation');
    console.log(JSON.stringify({alreadyImported: true, rootId: manifest.rootId, sourceHash: manifest.sourceHash}));
    return;
  }
  for (const id of [manifest.filesIndexId, ...manifest.documents.map(d => d.id), ...manifest.databases.map(d => d.id)]) {
    if (getRecord('block', id)) throw new Error('Source ID already belongs to an existing page; do not overwrite');
  }
  const checkpointDir = join(DATA_DIR, 'import-operations', manifest.sourceHash);
  mkdirSync(checkpointDir, {recursive: true, mode: 0o700});
  const checkpointPath = join(checkpointDir, 'checkpoint.private.json');
  const checkpoint = existsSync(checkpointPath) ? JSON.parse(readFileSync(checkpointPath, 'utf8')) : {sourceHash: manifest.sourceHash, userId, spaceId, files: {}, phase: 'files'};
  if (checkpoint.sourceHash !== manifest.sourceHash || checkpoint.userId !== userId || checkpoint.spaceId !== spaceId) throw new Error('Checkpoint target differs');
  const candidates = db.prepare('SELECT id,name,size,path,private FROM files WHERE user_id=? AND name=? AND size=? AND private=1');
  for (const entry of manifest.entries) {
    const bytes = readFileSync(join(sourceDir, entry.blob));
    if (bytes.length !== entry.size || sha(bytes) !== entry.sha256) throw new Error('Prepared source bytes differ from manifest');
    let file = checkpoint.files[entry.path];
    if (file) {
      const row = db.prepare('SELECT id,private,user_id FROM files WHERE id=?').get(file.id);
      if (!row || row.private !== 1 || row.user_id !== userId || sha(readFileSync(join(DATA_DIR, 'files', row.id))) !== entry.sha256) throw new Error('Checkpoint file readback differs');
    } else {
      const existing = candidates.all(userId, cleanFileName(basename(entry.path)), entry.size)
        .find(row => existsSync(join(DATA_DIR, 'files', row.id)) && sha(readFileSync(join(DATA_DIR, 'files', row.id))) === entry.sha256);
      file = existing ? {id: existing.id, name: existing.name, size: existing.size, url: '/files/' + existing.id + '/' + encodeURIComponent(existing.name)}
        : storeFile(basename(entry.path), bytes, userId, spaceId, mimeFor(entry.path), {private: true});
      checkpoint.files[entry.path] = {...file, sha256: entry.sha256};
      atomicJson(checkpointPath, checkpoint);
    }
  }
  const planPath = join(checkpointDir, 'plan.private.json');
  let plan;
  if (existsSync(planPath)) {
    plan = JSON.parse(readFileSync(planPath, 'utf8'));
    if (plan.sourceHash !== manifest.sourceHash || plan.userId !== userId || plan.spaceId !== spaceId) throw new Error('Planned operation target differs');
  } else {
    plan = {...buildImport(manifest, checkpoint.files, spaceId, userId, baseUrl), sourceHash: manifest.sourceHash, userId, spaceId};
    plan.operations.push({pointer: {table: 'space_view', id: view.id, spaceId}, path: ['private_pages'], command: 'listBefore', args: {id: manifest.rootId}});
    atomicJson(planPath, plan);
  }
  checkpoint.phase = 'planned';
  atomicJson(checkpointPath, checkpoint);
  applyTransactions(userId, [{id: manifest.transactionId, spaceId, debug: {userAction: 'completeNotionImport'}, operations: plan.operations}], undefined, {source: 'notion-import', userInitiated: true});
  const rootAfter = getRecord('block', manifest.rootId);
  if (rootAfter?.format?.notion_import_source_hash !== manifest.sourceHash) throw new Error('Native committed root readback differs');
  checkpoint.phase = 'committed';
  atomicJson(checkpointPath, checkpoint);
  console.log(JSON.stringify({...plan.summary, rootId: manifest.rootId, filesIndexId: manifest.filesIndexId, sourceHash: manifest.sourceHash, committed: true}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
