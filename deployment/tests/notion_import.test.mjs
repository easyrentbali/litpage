import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildImport, stableId,sourcePropertyOrder} from '/importer/notion_import.mjs';

test('numeric native property IDs cannot reorder source columns or swap the title cell',()=>{
  const schema={title:{name:'Name',type:'title'},'1234':{name:'CP',type:'text'},text:{name:'Status',type:'text'}};
  assert.deepEqual(Object.keys(schema),['1234','title','text']);
  assert.deepEqual(sourcePropertyOrder(schema,['Name','CP ','Status']),['title','1234','text']);
  assert.throws(()=>sourcePropertyOrder(schema,['Absent']),/exact native/);
});

function fixture() {
  const hash = 'a'.repeat(64), row = '22222222-2222-4222-8222-222222222222', database = '11111111-1111-4111-8111-111111111111';
  const child = '33333333-3333-4333-8333-333333333333';
  return {sourceHash: hash, rootId: stableId(hash, 'root'), filesIndexId: stableId(hash, 'index'),
    entries: [{path: 'Private/DB.csv', size: 1, sha256: 'b'.repeat(64)}, {path: 'Private/DB/Row/image.png', size: 1, sha256: 'c'.repeat(64)}],
    documents: [{path: 'Private/DB/Row 22222222222242228222222222222222.md', id: row, title: 'Row', text: '# Row\n\nBody\n\n![Image](Row/image.png)\n\n[Child](Row/Child%2033333333333343338333333333333333.md)\n'},
      {path: 'Private/DB/Row/Child 33333333333343338333333333333333.md', id: child, title: 'Child', text: '# Child\n\n[Absent](missing.md)'}],
    databases: [{path: 'Private/DB 11111111111141118111111111111111_all.csv', alias: 'Private/DB.csv', folder: 'Private/DB', id: database,
      title: 'DB', headers: ['Name','Date'], rows: [['Row','December 16, 2026 10:45 AM']], rowPageIds: [row], csv: 'Name,Date\nRow,"December 16, 2026 10:45 AM"\n'}],
    counts: {files: 2, markdown: 2, databases: 1, databaseRows: 1, equivalentRowAssignments: 0}};
}

test('stable IDs match the standard UUIDv5 source namespace', () => {
  assert.equal(stableId('source', 'path'), 'd922527b-0153-5254-a954-b6c4b3f8acee');
});

test('row identity, timestamp text, child hierarchy, local links and original index survive native operations', () => {
  const m = fixture();
  const fileMap = Object.fromEntries(m.entries.map((e,i) => [e.path, {url: '/files/' + i + '/source'}]));
  const p = buildImport(m, fileMap, 'space', 'owner', 'https://litpage-trial.easyrentbali.com');
  const sourceRow = p.operations.find(o => o.pointer.table === 'block' && o.pointer.id === m.documents[0].id)?.args;
  assert.equal(sourceRow.parent_table, 'collection');
  const collection = p.operations.find(o => o.pointer.table === 'collection' && o.pointer.id === sourceRow.parent_id).args;
  const dateId = Object.keys(collection.schema).find(k => collection.schema[k].name === 'Date');
  assert.equal(sourceRow.properties[dateId][0][0], 'December 16, 2026 10:45 AM');
  const child = p.operations.find(o => o.pointer.table === 'block' && o.pointer.id === m.documents[1].id)?.args;
  assert.equal(child.parent_id, sourceRow.id);
  assert.ok(sourceRow.content.includes(child.id));
  const view = p.operations.find(o => o.pointer.table === 'collection_view' && o.args.parent_id === m.databases[0].id).args;
  assert.deepEqual(view.page_sort, [sourceRow.id]);
  assert.ok(JSON.stringify(p.operations).includes('/33333333333343338333333333333333'));
  assert.ok(JSON.stringify(p.operations).includes('https://litpage-trial.easyrentbali.com/files/1/source'));
  assert.equal(p.missingLinks.length, 1);
  assert.ok(!JSON.stringify(p.operations).includes('["a","missing.md"]'));
  assert.equal(p.databaseMap[0].rowPageIds[0], sourceRow.id);
});

test('duplicate titles with no exported descendants do not claim conflicting folders', () => {
  const m = fixture();
  m.documents.push({path: 'Other/Untitled 44444444444444448444444444444444.md', id: '44444444-4444-4444-8444-444444444444', title: 'Untitled', text: '# Untitled'});
  m.documents.push({path: 'Other/Untitled 55555555555545558555555555555555.md', id: '55555555-5555-4555-8555-555555555555', title: 'Untitled', text: '# Untitled'});
  const fileMap = Object.fromEntries(m.entries.map((e,i) => [e.path, {url: '/files/' + i}]));
  const plan = buildImport(m, fileMap, 'space', 'owner', 'https://litpage-trial.easyrentbali.com');
  assert.ok(plan.operations.some(o => o.pointer.id === m.documents.at(-1).id));
});
