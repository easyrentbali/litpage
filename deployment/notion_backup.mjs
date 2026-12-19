// Consistent SQLite snapshot plus the immutable blobs it references. No server.
import {DatabaseSync, backup} from 'node:sqlite';
import {mkdirSync, copyFileSync, cpSync, existsSync, writeFileSync, readFileSync, chmodSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {output: {type: 'string'}}});
if (!values.output) throw new Error('--output is required');
const source = process.env.NC_DATA_DIR ?? '/data', output = values.output;
if (existsSync(join(output, 'litpage.db'))) throw new Error('Backup destination already exists; inspect its receipt before reuse');
mkdirSync(output, {recursive: true, mode: 0o700});
const live = new DatabaseSync(join(source, 'litpage.db'), {readOnly: true});
await backup(live, join(output, 'litpage.db')); live.close();
chmodSync(join(output, 'litpage.db'), 0o600);
const db = new DatabaseSync(join(output, 'litpage.db'));
if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup integrity failed');
const files = db.prepare('SELECT id FROM files').all();
mkdirSync(join(output, 'files'), {mode: 0o700});
const hashes = {};
for (const {id} of files) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Unexpected stored blob identity');
  const target = join(output, 'files', id);
  copyFileSync(join(source, 'files', id), target); chmodSync(target, 0o600);
  hashes[id] = createHash('sha256').update(readFileSync(target)).digest('hex');
}
if (existsSync(join(source, 'import-operations'))) cpSync(join(source, 'import-operations'), join(output, 'import-operations'), {recursive: true});
const receipt = {createdAt: new Date().toISOString(), integrity: 'ok', records: db.prepare('SELECT count(*) AS n FROM records').get().n,
  files: files.length, fileSHA256: hashes};
db.close();
writeFileSync(join(output, 'backup.private.json'), JSON.stringify(receipt), {mode: 0o600});
console.log(JSON.stringify({integrity: receipt.integrity, records: receipt.records, files: receipt.files}));
