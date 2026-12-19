// Restore native property semantics from an authorized, offline Notion snapshot.
// The default is a dry-run; no user record/view is replaced or deleted.
import {readFileSync, writeFileSync, renameSync, existsSync, readdirSync} from 'node:fs';
import {join, basename, dirname, posix, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {toPlainText} from '/app/packages/shared/src/richtext.ts';
import {encodeDate, decodeStored} from '/app/packages/shared/src/database/values.ts';

const copy = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const titleOf = path => basename(path).replace(/\.[^.]+$/, '').replace(/ [a-f0-9]{32}$/i, '');

export function nativeSchema(source, current) {
  const type = {rich_text: 'text', files: 'file', unique_id: 'auto_increment_id', created_time: 'date', last_edited_time: 'date'}[source.type] ?? source.type;
  const result = {...current, type};
  if (source.description && !current.description) result.description = source.description;
  delete result.options; delete result.groups; delete result.defaultOption;
  if (['select', 'multi_select', 'status'].includes(type)) {
    result.options = source[source.type].options.map(o => ({id: o.id, value: o.name, color: o.color}));
    // Retain user-added choices as well as every exact source choice.
    for (const option of current.options ?? []) if (!result.options.some(o => o.value === option.value)) result.options.push(copy(option));
    if (type === 'status') result.groups = source.status.groups.map(g => ({id: g.id, name: g.name, color: g.color, optionIds: [...g.option_ids]}));
  }
  if (source.type === 'unique_id' && source.unique_id.prefix) result.prefix = source.unique_id.prefix;
  if (source.type === 'created_time' || source.type === 'last_edited_time') {
    // Native authorship is immutable. Preserve the original timestamp as a real
    // date property, rather than falsifying the application's audit metadata.
    result.imported_source_type = source.type;
    result.description = 'Original Notion timestamp; Litpage audit metadata retains the actual import/edit time.';
  }
  return result;
}

export function notionDate(value, timeZone = 'Asia/Makassar') {
  if (!value?.start) return undefined;
  const hasTime = value.start.includes('T');
  const parts = iso => {
    if (!iso.includes('T')) return {date: iso.slice(0, 10)};
    const format = new Intl.DateTimeFormat('en-CA', {timeZone: value.time_zone ?? timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
    const fields = Object.fromEntries(format.formatToParts(new Date(iso)).map(p => [p.type, p.value]));
    return {date: `${fields.year}-${fields.month}-${fields.day}`, time: `${fields.hour}:${fields.minute}`};
  };
  const start = parts(value.start), end = value.end ? parts(value.end) : null;
  return {type: value.end ? (hasTime ? 'datetimerange' : 'daterange') : (hasTime ? 'datetime' : 'date'),
    start_date: start.date, ...(start.time ? {start_time: start.time, time_zone: value.time_zone ?? timeZone} : {}),
    ...(end ? {end_date: end.date, ...(end.time ? {end_time: end.time} : {})} : {})};
}

export function repairGroupFormat(format, schema, aliases = {}) {
  const result = copy(format ?? {});
  for (const key of ['collection_group_by', 'board_columns_by', 'collection_subgroup_by']) {
    const group = result[key];
    if (!group?.property) continue;
    group.property = aliases[group.property] ?? group.property;
    const property = schema[group.property];
    if (!property) continue;
    group.type = property.type;
    if (['status', 'select', 'multi_select'].includes(property.type) && !['option', 'group'].includes(group.groupBy)) group.groupBy = 'option';
  }
  for (const key of ['collection_groups', 'board_columns']) {
    if (!Array.isArray(result[key])) continue;
    result[key] = result[key].map(saved => {
      const item = copy(saved), pid = aliases[item.property] ?? item.property, property = schema[pid];
      item.property = pid;
      if (!property || !item.value) return item;
      const text = item.value.type === 'text' ? item.value.value?.value : item.value.value;
      if (property.type === 'status' && typeof text === 'string') item.value = {type: 'status', value: {type: 'by_option', option: text}};
      else if (['select', 'multi_select'].includes(property.type) && typeof text === 'string') item.value = {type: property.type, value: text};
      return item;
    });
  }
  for (const key of ['table_properties', 'list_properties', 'board_properties', 'gallery_properties']) {
    if (Array.isArray(result[key])) for (const p of result[key]) p.property = aliases[p.property] ?? p.property;
  }
  return result;
}

function parseEditedDate(text, timeZone) {
  if (!text.trim()) return undefined;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new Error('User-edited date cannot be safely converted');
  const date = new Date(ms).toISOString().slice(0, 10);
  return notionDate({start: date}, timeZone);
}

function encodeValue({source, property, before, original, page, doc, csvPath, manifest, files, origin, timeZone}) {
  const plain = toPlainText(before ?? []), userEdited = plain !== original;
  if (['select', 'status', 'title', 'text', 'url', 'email', 'phone_number', 'auto_increment_id', 'number'].includes(property.type)) return before ?? [];
  if (property.type === 'multi_select') {
    const sourceValues = page?.properties?.[source.name]?.multi_select?.map(o => o.name);
    const names = !userEdited && sourceValues ? sourceValues : plain.split(',').map(s => s.trim()).filter(Boolean);
    if (names.some(n => n.includes(','))) throw new Error('A source option contains a comma unsupported by native multi-select storage');
    return names.length ? [[names.join(',')]] : [];
  }
  if (property.type === 'date') {
    if (before?.some(d => d[1]?.some(a => a[0] === 'd'))) return before;
    let date;
    if (userEdited) date = parseEditedDate(plain, timeZone);
    else if (source.type === 'created_time' || source.type === 'last_edited_time') {
      const iso = page?.properties?.[source.name]?.[source.type] ?? page?.[source.type];
      if (!iso && plain) throw new Error('Original source timestamp reference unavailable');
      date = iso ? notionDate({start: iso}, timeZone) : undefined;
    } else if (!plain.trim()) date = undefined;
    else {
      const ref = page?.properties?.[source.name]?.date;
      date = ref ? notionDate(ref, timeZone) : parseEditedDate(plain, timeZone);
    }
    return encodeDate(date) ?? [];
  }
  if (property.type === 'file') {
    if (before?.some(d => d[1]?.some(a => a[0] === 'a'))) return before;
    if (userEdited && plain) throw new Error('User-edited file text requires explicit attachment mapping');
    const references = page?.properties?.[source.name]?.files ?? [];
    if (!references.length && !plain.trim()) return [];
    const notionTarget = /https?:\/\/(?:app\.)?notion\.com\/p\/([a-f0-9]{32})/i.exec(original);
    if (notionTarget) {
      const compact = notionTarget[1];
      const represented = manifest.documents.find(d => d.id.replaceAll('-', '') === compact);
      if (!represented) throw new Error('Original Notion artifact link has no exported representation');
      return [[original.split(' (')[0] || represented.title, [['a', origin + '/' + compact]]]];
    }
    let decoded = original;
    try {decoded = decodeURIComponent(original);} catch {}
    const exportedPath = posix.normalize(posix.join(posix.dirname(csvPath), decoded));
    if (files[exportedPath]) return [[basename(exportedPath), [['a', origin + files[exportedPath].url]]]];
    const folder = posix.join(posix.dirname(doc.path), titleOf(doc.path));
    const candidates = manifest.entries.filter(e => e.path.startsWith(folder + '/'));
    const names = references.map(f => f.name);
    if (!names.length) throw new Error('Source file-property metadata unavailable');
    return names.map(name => {
      const found = candidates.filter(e => basename(e.path) === name);
      if (found.length !== 1 || !files[found[0].path]) throw new Error('Source file property does not uniquely map to an original private file');
      return [name, [['a', origin + files[found[0].path].url]]];
    });
  }
  throw new Error('Source property type needs an explicit supported mapping');
}

export function buildRepair({manifest, importPlan, checkpoint, schemas, pages, get, records, origin, timeZone = 'Asia/Makassar', previous}) {
  const operations = [], expectedCells = {}, conflicts = [], mappedTypes = [], viewIds = [], pidAliases = {}, collectionSchemas = {};
  let options = 0, groups = 0, userEditsPreserved = 0;
  const rowDocuments = new Map(manifest.documents.map(d => [d.id, d]));
  const importedKeys=new Set(importPlan.operations.map(op=>op.pointer.table+':'+op.pointer.id));
  const protections = records.filter(r => !importedKeys.has(r.tbl+':'+r.id)).map(r => ({table: r.tbl, id: r.id, data: copy(r)}));
  for (const sourceDatabase of manifest.databases) {
    const block = get('block', sourceDatabase.id), collection = get('collection', block.collection_id);
    const baseline = importPlan.databaseMap.find(d => d.pageId === sourceDatabase.id);
    const reference = schemas[sourceDatabase.id];
    if (!reference) throw new Error('A complete source database schema is missing');
    const schema = copy(collection.schema), aliases = copy(previous?.pidAliases?.[collection.id] ?? {}), nativeAliases = {};
    const plannedRows = [];
    for (const [baselinePid, baselineProperty] of Object.entries(baseline.schema)) {
      const name = baselineProperty.name, ref = reference.properties[name];
      if (!ref) {conflicts.push({scope: 'property', reason: 'source property unavailable', collectionId: collection.id}); continue;}
      const pid = aliases[baselinePid] ?? baselinePid, current = schema[pid];
      if (!current) {conflicts.push({scope: 'property', reason: 'user removed source property', collectionId: collection.id}); continue;}
      let mapped = nativeSchema({...ref, name}, current), targetPid = pid;
      const lastApplied = previous?.collectionSchemas?.[collection.id]?.[pid];
      if (lastApplied && (!same(current.options, lastApplied.options) || !same(current.groups, lastApplied.groups) || current.type !== lastApplied.type)) {
        // A later import is not permission to undo a user's native schema edits.
        mapped = copy(current);
      }
      if (ref.type === 'unique_id' && current.type !== 'auto_increment_id') {
        targetPid = createHash('sha256').update(sourceDatabase.id + ':' + baselinePid + ':native-id').digest('hex').slice(0, 12);
        if (schema[targetPid]) throw new Error('Native ID field identity conflicts');
        schema[pid] = {...current, name: current.name + ' (original export)'};
        nativeAliases[baselinePid] = targetPid;
        mapped = {...mapped, name: current.name};
      }
      const fieldOperations = [], cells = {};
      let fieldConflict;
      const rows = records.filter(r => r.tbl === 'block' && r.parent_table === 'collection' && r.parent_id === collection.id);
      for (const row of rows) {
        const sourceIndex = sourceDatabase.rowPageIds.indexOf(row.id);
        const original = sourceIndex >= 0 ? (sourceDatabase.rows[sourceIndex][sourceDatabase.headers.indexOf(name)] ?? '') : toPlainText(row.properties?.[pid] ?? []);
        const before = row.properties?.[pid] ?? [];
        try {
          const managed = previous?.expectedCells?.[row.id + ':' + name] && current.type === mapped.type && targetPid === pid;
          const value = managed ? before : encodeValue({source: {...ref, name}, property: mapped, before, original,
            page: pages[row.id], doc: rowDocuments.get(row.id), csvPath: sourceDatabase.path, manifest, files: checkpoint.files, origin, timeZone});
          if (!same(before, value) || targetPid !== pid) fieldOperations.push({pointer: {table: 'block', id: row.id, spaceId: checkpoint.spaceId}, path: ['properties', targetPid], command: 'set', args: value});
          if (sourceIndex >= 0) cells[row.id + ':' + name] = {propertyId: targetPid, value, sourceType: ref.type, nativeType: mapped.type};
          const lastCell = previous?.expectedCells?.[row.id + ':' + name];
          if (lastCell ? !same(before, lastCell.value) : toPlainText(before) !== original) userEditsPreserved++;
        } catch (error) {fieldConflict = String(error.message); break;}
      }
      if (fieldConflict) {conflicts.push({scope: 'property', collectionId: collection.id, property: name, reason: fieldConflict}); continue;}
      schema[targetPid] = mapped;
      plannedRows.push(...fieldOperations);
      Object.assign(expectedCells, cells);
      mappedTypes.push({collectionId: collection.id, property: name, sourceType: ref.type, nativeType: mapped.type});
      options += mapped.options?.length ?? 0; groups += mapped.groups?.length ?? 0;
    }
    Object.assign(aliases, nativeAliases);pidAliases[collection.id] = aliases;
    collectionSchemas[collection.id] = schema;
    // Convert data while its old editable type still applies; immutable ID fields
    // are newly added, never forced through a forbidden type conversion.
    operations.push(...plannedRows);
    if (!same(collection.schema, schema)) operations.push({pointer: {table: 'collection', id: collection.id, spaceId: checkpoint.spaceId}, path: ['schema'], command: 'set', args: schema});
    for (const view of records.filter(r => r.tbl === 'collection_view' && r.parent_id === sourceDatabase.id)) {
      const format = repairGroupFormat(view.format, schema, nativeAliases);
      if (!same(view.format, format)) operations.push({pointer: {table: 'collection_view', id: view.id, spaceId: checkpoint.spaceId}, path: ['format'], command: 'set', args: format});
      viewIds.push(view.id);
    }
    if (Object.keys(nativeAliases).length) {
      const format = copy(collection.format ?? {});
      for (const p of format.collection_page_properties ?? []) p.property = nativeAliases[p.property] ?? p.property;
      for (const old of Object.keys(nativeAliases)) if (!(format.collection_page_properties ?? []).some(p => p.property === old)) (format.collection_page_properties ??= []).push({property: old, visible: false});
      if (!same(format, collection.format)) operations.push({pointer: {table: 'collection', id: collection.id, spaceId: checkpoint.spaceId}, path: ['format'], command: 'set', args: format});
    }
  }
  const intro=importPlan.operations.find(op=>op.pointer.table==='block' && !op.path.length && op.args.parent_id===manifest.rootId && toPlainText(op.args.properties?.title??[]).startsWith('Complete source import.'));
  if(intro){
    const current=get('block',intro.pointer.id);
    if(same(current?.properties?.title,intro.args.properties.title))operations.push({pointer:intro.pointer,path:['properties','title'],command:'set',args:[['Original export files remain owner-private and downloadable. Native properties, colors and supported rich content are restored from an authorized Notion metadata snapshot. Original view definitions, history and source permissions are unavailable; pages with incomplete source metadata retain exported Markdown.']]});
  }
  // User-created views are protected except for necessary grouping type metadata.
  const touched = new Set(operations.map(o => o.pointer.table + ':' + o.pointer.id));
  return {operations, expectedCells, pidAliases, conflicts, mappedTypes, viewIds, collectionSchemas,
    protectedRecords: protections.filter(r => !touched.has(r.table + ':' + r.id)),
    summary: {sourceDatabases: manifest.databases.length, mappedProperties: mappedTypes.length,
      coloredOptions: options, statusGroups: groups, userEditsPreserved, preservedUserRecords: protections.filter(r => !touched.has(r.table + ':' + r.id)).length,
      sourceTypeMappings: mappedTypes.filter(p => p.sourceType !== p.nativeType).map(p => ({source: p.sourceType, native: p.nativeType})), conflicts: conflicts.length, operations: operations.length}};
}

async function main() {
  const {values} = parseArgs({options: {'source-dir': {type: 'string'}, 'reference-dir': {type: 'string'}, 'base-url': {type: 'string'}, apply: {type: 'boolean', default: false}, 'time-zone': {type: 'string', default: 'Asia/Makassar'}}});
  const manifest = JSON.parse(readFileSync(join(values['source-dir'], 'manifest.private.json')));
  const {db, DATA_DIR, getRecord, findUserIdByEmail} = await import('/app/apps/server/src/db.ts');
  const {applyTransactions,onBeforePersist} = await import('/app/apps/server/src/records.ts');
  await import('/app/apps/server/src/rowdefaults.ts');
  const folder = join(DATA_DIR, 'import-operations', manifest.sourceHash);
  const checkpoint = JSON.parse(readFileSync(join(folder, 'checkpoint.private.json')));
  if (findUserIdByEmail(process.env.NC_BOOTSTRAP_EMAIL ?? '') !== checkpoint.userId || checkpoint.phase !== 'committed') throw new Error('Established committed owner checkpoint required');
  const importPlan = JSON.parse(readFileSync(join(folder, 'plan.private.json')));
  const schemas = Object.fromEntries(manifest.databases.map(d => [d.id, JSON.parse(readFileSync(join(values['reference-dir'], 'database-' + d.id + '.private.json')))]));
  const pages = {};
  for (const file of readdirSync(join(values['reference-dir'], 'pages'))) if (file.endsWith('.private.json')) {const page = JSON.parse(readFileSync(join(values['reference-dir'], 'pages', file))); pages[page.id] = page;}
  const records = db.prepare("SELECT tbl,data FROM records WHERE alive=1").all().map(r => ({tbl: r.tbl, ...JSON.parse(r.data)}));
  const statePath = join(folder, 'native-fidelity.private.json'), planPath = join(folder, 'native-fidelity-plan.private.json');
  let previous = existsSync(statePath) ? JSON.parse(readFileSync(statePath)) : undefined;
  if (!previous && existsSync(planPath)) {
    const candidate = JSON.parse(readFileSync(planPath));
    if (candidate.transactionId && db.prepare('SELECT 1 AS yes FROM applied_tx WHERE id=?').get(candidate.transactionId)) previous = candidate;
  }
  const plan = buildRepair({manifest, importPlan, checkpoint, schemas, pages, get: getRecord, records, origin: new URL(values['base-url']).origin, timeZone: values['time-zone'], previous});
  const id = 'ni:' + manifest.sourceHash.slice(0, 32) + ':props:' + hash(plan.operations).slice(0, 20);
  plan.transactionId = id;
  writeFileSync(planPath, JSON.stringify(plan), {mode: 0o600});
  if (plan.conflicts.length) {console.log(JSON.stringify({...plan.summary, applied: false})); throw new Error('Fidelity conflicts require review; no property repair applied');}
  if (values.apply && plan.operations.length) {
    const expected = new Map(records.map(r => [r.tbl + ':' + r.id, r]));
    for (const operation of plan.operations) {
      const before = expected.get(operation.pointer.table + ':' + operation.pointer.id);
      const current = getRecord(operation.pointer.table, operation.pointer.id);
      if (before && current?.version !== before.version) throw new Error('User changed a repair target during planning; inspect and rerun the dry-run');
    }
    onBeforePersist(() => {
      for (const operation of plan.operations) {
        const before=expected.get(operation.pointer.table+':'+operation.pointer.id);
        if(before && getRecord(operation.pointer.table,operation.pointer.id)?.version!==before.version) throw new Error('Concurrent edit detected inside the repair transaction');
      }
    });
    applyTransactions(checkpoint.userId, [{id, spaceId: checkpoint.spaceId, debug: {userAction: 'notionNativePropertyRepair'}, operations: plan.operations}], undefined, {source: 'notion-import-fidelity', userInitiated: true});
  }
  if (values.apply) {
    for (const saved of plan.protectedRecords) {
      const current = getRecord(saved.table, saved.id), {tbl, ...before} = saved.data;
      if (!same(current, before)) throw new Error('A protected user record changed unexpectedly');
    }
    const temp = statePath + '.tmp'; writeFileSync(temp, JSON.stringify({...plan, summary: {...plan.summary, applied: true}}), {mode: 0o600}); renameSync(temp, statePath);
  }
  console.log(JSON.stringify({...plan.summary, applied: values.apply}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
