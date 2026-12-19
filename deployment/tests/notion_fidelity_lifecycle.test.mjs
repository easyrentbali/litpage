// Uses the recovered user-state rehearsal. Never point this at the live volume.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {applyTransactions} from '/app/apps/server/src/records.ts';
import {getRecord} from '/app/apps/server/src/db.ts';
import {OpsBuilder} from '/app/apps/server/src/content/spec.ts';
import {decodeStored} from '/app/packages/shared/src/database/values.ts';
import '/app/apps/server/src/rowdefaults.ts';

test('repair replays without duplicate changes, preserves cleared dates and reserves the next unique ID', () => {
  const source = process.env.LITPAGE_FIDELITY_SOURCE, reference = process.env.LITPAGE_FIDELITY_REFERENCE;
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.private.json')));
  const statePath = join(process.env.NC_DATA_DIR, 'import-operations', manifest.sourceHash, 'native-fidelity.private.json');
  const command = ['/importer/notion_fidelity.mjs', '--apply', '--source-dir', source, '--reference-dir', reference, '--base-url', 'https://litpage-trial.easyrentbali.com'];
  const run = () => spawnSync(process.execPath, command, {encoding: 'utf8', env: process.env, timeout: 60000});
  const initial=run();assert.equal(initial.status,0,initial.stderr);
  const receipt=JSON.parse(initial.stdout);assert.equal(receipt.mappedProperties,22);assert.equal(receipt.coloredOptions,63);assert.equal(receipt.statusGroups,9);assert.equal(receipt.conflicts,0);
  const before = JSON.parse(readFileSync(statePath));
  const repeated = run();
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(JSON.parse(repeated.stdout).operations, 0);
  const checkpoint = JSON.parse(readFileSync(join(process.env.NC_DATA_DIR, 'import-operations', manifest.sourceHash, 'checkpoint.private.json')));
  const due = Object.entries(before.expectedCells).find(([,cell]) => cell.sourceType === 'date' && cell.value.length);
  const rowId = due[0].split(':')[0], propertyId = due[1].propertyId;
  applyTransactions(checkpoint.userId, [{id: 'synthetic-clear-date-'+randomUUID(), spaceId: checkpoint.spaceId, operations: [
    {pointer: {table: 'block', id: rowId, spaceId: checkpoint.spaceId}, path: ['properties', propertyId], command: 'set', args: []}]}], undefined, {userInitiated: true});
  const afterClear = run();
  assert.equal(afterClear.status, 0, afterClear.stderr);
  assert.deepEqual(getRecord('block', rowId).properties[propertyId], []);
  assert.ok(JSON.parse(afterClear.stdout).userEditsPreserved >= 1);
  const database = new DatabaseSync(join(process.env.NC_DATA_DIR, 'litpage.db'));
  const collection = database.prepare("SELECT data FROM records WHERE tbl='collection' AND alive=1").all().map(r => JSON.parse(r.data))
    .find(c => Object.values(c.schema).some(p => p.type === 'auto_increment_id'));
  const idProperty = Object.keys(collection.schema).find(k => collection.schema[k].type === 'auto_increment_id');
  const rows = database.prepare("SELECT data FROM records WHERE tbl='block' AND parent_id=? AND parent_table='collection' AND alive=1").all(collection.id).map(r => JSON.parse(r.data));
  const highest = Math.max(...rows.map(r => decodeStored(r.properties?.[idProperty], collection.schema[idProperty], r).number ?? 0));
  const builder = new OpsBuilder(checkpoint.spaceId, checkpoint.userId);
  const newId = builder.block({type: 'page', text: 'Synthetic source-ID regression'}, collection.id, 'collection');
  applyTransactions(checkpoint.userId, [{id: 'synthetic-native-next-id-'+randomUUID(), spaceId: checkpoint.spaceId, operations: builder.ops}], undefined, {userInitiated: true});
  assert.equal(decodeStored(getRecord('block', newId).properties[idProperty], collection.schema[idProperty]).number, highest + 1);
  for (const [pid, schema] of Object.entries(collection.schema)) if (pid !== idProperty && schema.name.endsWith('(original export)')) {
    assert.equal(schema.type, 'text');
  }
});
