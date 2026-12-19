import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseNotionHTML,htmlRichText,enrichHTMLDatabase} from '/importer/notion_html.mjs';
import {buildImport} from '/importer/notion_import.mjs';
const context={resolveLink:u=>u==='big.pdf'?null:u==='photo.png'?'https://example.com/files/photo.png':u,resolveImage:u=>u==='photo.png'?'https://example.com/files/photo.png':null,spaceId:'space'};

test('HTML native colors, columns, page text and attachment mapping survive without executing scripts',()=>{
  const result=parseNotionHTML('<html><head><script>alert(1)</script></head><body><h1 class="page-title">Example</h1><div class="page-body"><div class="column-list"><div class="column" style="width:40%"><p><mark class="highlight-red"><strong>Red</strong></mark></p></div><div class="column" style="width:60%"><figure><img src="photo.png"></figure></div></div><p><a href="big.pdf">Excluded document</a></p></div></body></html>',context);
  assert.equal(result.title,'Example');assert.equal(result.blocks[0].type,'column_list');assert.equal(result.blocks[0].children[0].format.column_ratio,.4);
  assert.deepEqual(result.blocks[0].children[0].children[0].text,[['Red',[['h','red'],['b']]]]);
  assert.equal(result.blocks[0].children[1].children[0].url,'https://example.com/files/photo.png');
  assert.ok(!JSON.stringify(result).includes('alert(1)'));assert.ok(!JSON.stringify(result).includes('big.pdf'));
  assert.ok(JSON.stringify(result).includes('Excluded document'));
});

test('HTML exported property metadata restores represented option colors; person identities stay readable',()=>{
  const database={schema:{title:{name:'Name',type:'title'},status:{name:'Status',type:'text'},assignee:{name:'Owner',type:'text'}}};
  const docs=[{id:'row',htmlProperties:{Status:{type:'select',options:[{name:'Ready',color:'purple'}]},Owner:{type:'person',text:'Source Person'}}}];
  const mapped=enrichHTMLDatabase(database,{id:'db',rowPageIds:['row']},docs);
  assert.equal(database.schema.status.type,'select');assert.equal(database.schema.status.options[0].color,'purple');
  assert.equal(database.schema.assignee.type,'text');assert.equal(mapped.find(m=>m.propertyId==='assignee').sourceType,'person');
});

test('excluded paths become explicit import notices and never receive file URLs',()=>{
  const hash='a'.repeat(64),id='11111111-1111-4111-8111-111111111111';
  const manifest={sourceHash:hash,rootId:'root',filesIndexId:'files',entries:[{path:'Page.html',size:1,sha256:'h'}],
    documents:[{path:'Page.html',id,title:'Example',text:'# Example',html:'<h1 class="page-title">Example</h1><div class="page-body"><p><a href="big.pdf">Keep label</a></p></div>'}],databases:[],
    excludedEntries:[{path:'big.pdf',size:1000001}],attachmentPolicy:{maxAttachmentBytes:1000000},counts:{files:1,markdown:1,databases:0,equivalentRowAssignments:0}};
  const result=buildImport(manifest,{'Page.html':{url:'/files/original/Page.html'}},'space','owner','https://example.com');
  assert.deepEqual(result.excludedLinks,['big.pdf']);assert.equal(result.missingLinks.length,0);
  assert.ok(JSON.stringify(result.operations).includes('Keep label'));assert.ok(!JSON.stringify(result.operations).includes('/files/big.pdf'));
});
