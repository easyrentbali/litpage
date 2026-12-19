import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fitImportedColumns,databasePanePadding} from '../patches/table-fit.ts';
test('single columns fill the pane and two columns fit desktop split panes without changing stored widths',()=>{
  for(const pane of [370,530,690,960,1650]){
    const available=pane-2*databasePanePadding(pane,96);
    const original=[{w:420,left:0},{w:180,left:420}];
    const two=fitImportedColumns(original,available);
    assert.ok(two[0].w>=140&&two[1].w>=100);assert.ok(two[0].w+two[1].w+72<=available);
    assert.equal(two[1].left,two[0].w);assert.equal(original[0].w,420);
    const one=fitImportedColumns(original.slice(0,1),available);assert.equal(one[0].w+72,available);
  }
});
test('manual resize, wide tables and not-yet-measured tables retain their widths',()=>{
  const manual=[{w:321,left:0,notion_import_manual_width:true}];assert.equal(fitImportedColumns(manual,600),manual);
  const wide=Array.from({length:10},(_,i)=>({w:200,left:200*i}));assert.equal(fitImportedColumns(wide,600),wide);
  assert.equal(fitImportedColumns(wide,0),wide);assert.deepEqual(fitImportedColumns([],600),[]);
  assert.equal(databasePanePadding(0,76),76);assert.equal(databasePanePadding(1650,76),76);
});
