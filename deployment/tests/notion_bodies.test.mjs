import {test} from 'node:test';
import assert from 'node:assert/strict';
import {notionRichText,bodySpecs,planBodies} from '/importer/notion_bodies.mjs';

const rich=(text,annotations={})=>[{type:'text',text:{content:text},annotations}];
const block=(id,type,data,has_children=false)=>({id,type,[type]:data,has_children});
const common={sourceHash:'synthetic-source',spaceId:'space',knownPages:new Set(),mediaURL:()=>'/files/private/example.png',availableBlocks:new Set()};

test('Notion inline colors, emphasis, equations and safe local links keep native decorations',()=>{
  const value=notionRichText([...rich('Red',{color:'red',bold:true,underline:true,strikethrough:true,italic:true,code:true}),
    {type:'equation',equation:{expression:'x^2'}}, {type:'text',text:{content:'link',link:{url:'javascript:alert(1)'}}}]);
  assert.deepEqual(value[0][1],[['b'],['i'],['_'],['s'],['c'],['h','red']]);
  assert.deepEqual(value[1],['⁍',[['e','x^2']]]);
  assert.deepEqual(value[2],['link']);
});

test('headings, checkboxes, table headers, callouts, column widths and native sync pointers survive',()=>{
  const containers={page:{results:[block('heading','heading_4',{rich_text:rich('Deep heading'),is_toggleable:true}),
    block('callout','callout',{rich_text:rich('Note'),color:'gray_background',icon:{type:'emoji',emoji:'💡'}}),
    block('todo','to_do',{rich_text:rich('Task'),checked:true}),block('code','code',{rich_text:rich('let x=1'),language:'javascript'}),
    block('columns','column_list',{},true),block('table','table',{table_width:2,has_column_header:false,has_row_header:true},true),
    block('sync','synced_block',{synced_from:{block_id:'original'}})]},
    columns:{results:[block('col','column',{width_ratio:.4},true)]},col:{results:[block('para','paragraph',{rich_text:rich('Body')})]},
    table:{results:[block('row','table_row',{cells:[rich('A'),rich('B',{color:'yellow_background'})]})]}};
  const result=bodySpecs({...common,page:{id:'page'},containers,availableBlocks:new Set(['original'])});
  assert.equal(result.specs[0].type,'header_4');assert.equal(result.specs[0].format.toggleable,true);
  assert.equal(result.specs[1].icon,'💡');assert.equal(result.specs[1].format.block_color,'gray_background');
  assert.equal(result.specs[2].checked,true);assert.equal(result.specs[3].language,'javascript');
  assert.equal(result.specs[4].children[0].format.column_ratio,.4);
  assert.equal(result.specs[5].format.table_block_column_header,false);
  assert.equal(result.specs[5].children[0].props.col1[0][1][0][1],'yellow_background');
  assert.equal(result.specs[6].type,'transclusion_reference');assert.equal(result.specs[6].format.transclusion_reference_pointer.table,'block');
});

test('external source children remain explicit links; unsupported or inaccessible content cannot erase originals',()=>{
  const source={...common,page:{id:'page'},containers:{page:{results:[block('missing','child_page',{title:'Outside archive'})]}}};
  assert.equal(bodySpecs(source).specs[0].type,'bookmark');
  assert.throws(()=>bodySpecs({...source,containers:{page:{results:[block('bad','unsupported',{})]}}}),/Unsupported/);
  assert.throws(()=>bodySpecs({...source,containers:{}}),/unavailable/);
  assert.throws(()=>bodySpecs({...source,containers:{page:{results:[block('img','image',{type:'file',file:{url:'https://example.com/private'}})]}},mediaURL:()=>null}),/media/);
});

function fixture(){
  const page={id:'page',type:'page',alive:true,parent_id:'root',parent_table:'block',content:['old'],version:1};
  const child={id:'old',type:'text',properties:{title:[['Original']]},alive:true,parent_id:'page',parent_table:'block',version:1};
  const records={page,old:child};
  return {records,args:{manifest:{sourceHash:'fixture',documents:[{id:'page',path:'Page.md',text:'# Page\n\nOriginal'}],databases:[]},
    importPlan:{operations:[page,child].map(b=>({pointer:{table:'block',id:b.id},path:[],command:'set',args:structuredClone(b)}))},
    checkpoint:{spaceId:'space',userId:'owner'},containers:{page:{results:[block('rich','paragraph',{rich_text:rich('Original',{color:'red'})})]}},
    get:(table,id)=>records[id],recordIds:Object.keys(records),origin:'https://example.com',now:1}};
}

test('body plan replays with zero changes, retains user edits, comments and missing snapshots',()=>{
  const f=fixture(),first=planBodies(f.args);assert.equal(first.summary.repairable,1);
  for(const op of first.operations){const id=op.pointer.id;if(!op.path.length)f.records[id]=op.args;else f.records[id][op.path[0]]=op.args;}
  const replay=planBodies({...f.args,previous:first});assert.equal(replay.operations.length,0);assert.equal(replay.summary.unchanged,1);
  const updated=structuredClone(f.args.containers);updated.page.results[0].paragraph.rich_text=rich('New source text',{color:'yellow'});
  const refresh=planBodies({...f.args,previous:first,containers:updated,now:999});
  const refreshed=refresh.operations.find(op=>!op.path.length&&op.args.type==='text');
  assert.equal(refreshed.args.created_time,1);assert.equal(refreshed.args.created_by_id,'owner');
  const id=first.pageStates.page.content[0];f.records[id].properties.title=[['My own edit']];
  const edited=planBodies({...f.args,previous:first});assert.equal(edited.summary.preservedUserBodies,1);assert.equal(edited.operations.length,0);
  const g=fixture();assert.equal(planBodies({...g.args,protectedReferences:new Set(['old'])}).summary.preservedUserBodies,1);
  assert.equal(planBodies({...g.args,containers:{}}).summary.sourceGaps,1);
  assert.equal(planBodies({...g.args,containers:{page:{results:[]}}}).summary.sourceGaps,1);
});
