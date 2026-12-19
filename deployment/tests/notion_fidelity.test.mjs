import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeSchema, notionDate, repairGroupFormat} from '/importer/notion_fidelity.mjs';

test('source option colors/order and status group IDs are restored exactly', () => {
  const source = {type: 'status', status: {options: [{id: 'todo', name: 'Backlog', color: 'gray'}, {id: 'doing', name: 'Doing', color: 'blue'}],
    groups: [{id: 'g1', name: 'To do', color: 'gray', option_ids: ['todo']}, {id: 'g2', name: 'In progress', color: 'blue', option_ids: ['doing']}]}};
  const result = nativeSchema(source, {name: 'User-renamed Status', type: 'text'});
  assert.equal(result.name, 'User-renamed Status');
  assert.equal(result.type, 'status');
  assert.deepEqual(result.options, [{id: 'todo', value: 'Backlog', color: 'gray'}, {id: 'doing', value: 'Doing', color: 'blue'}]);
  assert.deepEqual(result.groups[1], {id: 'g2', name: 'In progress', color: 'blue', optionIds: ['doing']});
});

test('typed date conversion preserves local day, clock time and date ranges', () => {
  assert.deepEqual(notionDate({start: '2026-10-09'}), {type: 'date', start_date: '2026-10-09'});
  assert.deepEqual(notionDate({start: '2026-12-16T00:30:00Z', end: '2026-12-17T01:45:00Z'}),
    {type: 'datetimerange', start_date: '2026-12-16', start_time: '08:30', time_zone: 'Asia/Makassar', end_date: '2026-12-17', end_time: '09:45'});
  assert.equal(notionDate(null), undefined);
});

test('native readonly authorship is preserved while source timestamps become date values', () => {
  const value = nativeSchema({type: 'created_time'}, {name: 'created', type: 'text'});
  assert.equal(value.type, 'date');
  assert.equal(value.imported_source_type, 'created_time');
});

test('user List layout, collapse state and widths survive grouping type conversion', () => {
  const original = {collection_group_by: {property: 'st', type: 'text', groupBy: 'exact', hideEmptyGroups: true, sort: {type: 'ascending'}},
    collection_groups: [{property: 'st', value: {type: 'text', value: {type: 'exact', value: 'Backlog'}}, hidden: true}],
    list_properties: [{property: 'st', visible: true, width: 155}], customUserSetting: 'keep'};
  const result = repairGroupFormat(original, {st: {name: 'Status', type: 'status'}});
  assert.equal(original.collection_group_by.type, 'text');
  assert.deepEqual(result.collection_group_by, {...original.collection_group_by, type: 'status', groupBy: 'option'});
  assert.deepEqual(result.collection_groups[0].value, {type: 'status', value: {type: 'by_option', option: 'Backlog'}});
  assert.equal(result.collection_groups[0].hidden, true);
  assert.equal(result.customUserSetting, 'keep');
  assert.equal(result.list_properties[0].width, 155);
});

test('a native ID alias migrates view property references without dropping column preferences', () => {
  const result = repairGroupFormat({table_properties: [{property: 'old', width: 200, visible: false}]}, {id: {type: 'auto_increment_id'}}, {old: 'id'});
  assert.deepEqual(result.table_properties, [{property: 'id', width: 200, visible: false}]);
});
