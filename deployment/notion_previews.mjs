// Source-scoped native image repair; preserves original owner-private HEIC files.
import {readFileSync, writeFileSync, renameSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {db, DATA_DIR, findUserIdByEmail, getRecord} from '/app/apps/server/src/db.ts';
import {storeFile, cleanFileName} from '/app/apps/server/src/content/files.ts';
import {applyTransactions} from '/app/apps/server/src/records.ts';

const {values} = parseArgs({options: {'source-dir': {type: 'string'}, 'base-url': {type: 'string'}}});
const source = values['source-dir'], origin = new URL(values['base-url']).origin;
if (!origin.startsWith('https://')) throw new Error('HTTPS origin required');
const prepared = JSON.parse(readFileSync(join(source, 'previews.private.json')));
const userId = findUserIdByEmail(process.env.NC_BOOTSTRAP_EMAIL ?? '');
const folder = join(DATA_DIR, 'import-operations', prepared.sourceHash);
const path = join(folder, 'checkpoint.private.json');
const checkpoint = JSON.parse(readFileSync(path));
const plan = JSON.parse(readFileSync(join(folder, 'plan.private.json')));
if (!userId || checkpoint.userId !== userId || checkpoint.sourceHash !== prepared.sourceHash || checkpoint.phase !== 'committed') throw new Error('Committed owner/source checkpoint required');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const save = () => {writeFileSync(path + '.tmp', JSON.stringify(checkpoint), {mode: 0o600}); renameSync(path + '.tmp', path);};
const operations = [];
const patchedIds = [];
for (const entry of prepared.previews) {
  const original = checkpoint.files[entry.sourcePath];
  if (!original || original.sha256 !== entry.sourceSHA256) throw new Error('Original image identity differs');
  const bytes = readFileSync(join(source, entry.blob));
  if (bytes.length !== entry.size || digest(bytes) !== entry.sha256) throw new Error('Prepared JPEG bytes differ');
  let preview = original.preview;
  if (!preview) {
    const candidates = db.prepare('SELECT * FROM files WHERE user_id=? AND name=? AND size=? AND private=1')
      .all(userId, cleanFileName(entry.name), entry.size);
    const existing = candidates.find(r => existsSync(join(DATA_DIR, 'files', r.id)) && digest(readFileSync(join(DATA_DIR, 'files', r.id))) === entry.sha256);
    preview = existing ? {id: existing.id, url: '/files/' + existing.id + '/' + encodeURIComponent(existing.name)}
      : storeFile(entry.name, bytes, userId, checkpoint.spaceId, 'image/jpeg', {private: true});
    original.preview = {...preview, sha256: entry.sha256};
    save();
  }
  const row = db.prepare('SELECT * FROM files WHERE id=?').get(preview.id);
  if (!row || row.private !== 1 || row.user_id !== userId || digest(readFileSync(join(DATA_DIR, 'files', row.id))) !== entry.sha256) throw new Error('Private JPEG readback differs');
  const before = origin + original.url, after = origin + preview.url;
  const planned = plan.operations.filter(o => o.pointer.table === 'block' && o.command === 'set' && o.args.type === 'image' && o.args.properties?.source?.[0]?.[0] === before);
  if (!planned.length) throw new Error('No source image block corresponds to prepared preview');
  for (const op of planned) {
    const block = getRecord('block', op.pointer.id);
    if(block?.alive===false && existsSync(join(folder,'native-bodies.private.json'))){
      const bodies=JSON.parse(readFileSync(join(folder,'native-bodies.private.json')));
      const retired=new Set(Object.values(bodies.pageStates??{}).flatMap(p=>p.retiredIds??[]));
      for(const operation of bodies.operations??[])if(operation.pointer.table==='block'&&operation.path?.[0]==='alive'&&operation.args===false)retired.add(operation.pointer.id);
      if(retired.has(block.id)){
        const replacement=Object.values(bodies.pageStates??{}).flatMap(p=>Object.keys(p.records)).map(id=>getRecord('block',id)).find(b=>b?.alive!==false&&b?.type==='image'&&b.properties?.source?.[0]?.[0]===after);
        if(!replacement)throw new Error('Reconstructed private preview image missing');
        patchedIds.push(op.pointer.id);continue;
      }
    }
    if (!block || block.space_id !== checkpoint.spaceId || ![before, after].includes(block.properties?.source?.[0]?.[0])) throw new Error('Source image was edited; preserve and review');
    operations.push({pointer: op.pointer, path: ['properties','source'], command: 'set', args: [[after]]},
                    {pointer: op.pointer, path: ['format','display_source'], command: 'set', args: after});
    patchedIds.push(op.pointer.id);
  }
}
applyTransactions(userId, [{id: 'notion:' + prepared.sourceHash + ':jpeg-previews:v1', spaceId: checkpoint.spaceId,
  debug: {userAction: 'notionCompatiblePreviews'}, operations}], undefined, {source: 'notion-import-preview', userInitiated: true});
checkpoint.jpegPreviewBlocks = patchedIds;
save();
console.log(JSON.stringify({passed: true, originalImagesPreserved: true, privateJPEGPreviews: prepared.previews.length, imageBlocksPatched: patchedIds.length}));
