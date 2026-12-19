// Notion HTML presentation adapter over Litpage's native tolerant HTML parser.
import {parseHtmlTree,parseHtml} from '/app/apps/server/src/content/html.ts';
import {normalize} from '/app/packages/shared/src/richtext.ts';
import {createHash} from 'node:crypto';

const cls=(n,c)=>(n.attrs?.class??'').split(/\s+/).includes(c);
const plain=n=>typeof n==='string'?n:n.tag==='br'?'\n':n.tag==='script'||n.tag==='style'?'':n.children.map(plain).join('');
const all=n=>typeof n==='string'?[]:[n,...n.children.flatMap(all)];
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const serialize=n=>typeof n==='string'?esc(n):`<${n.tag}${Object.entries(n.attrs??{}).map(([k,v])=>` ${k}="${esc(v)}"`).join('')}>${n.children.map(serialize).join('')}</${n.tag}>`;
const color=n=>(n.attrs?.class??'').split(/\s+/).map(c=>/^(?:highlight-|select-value-color-)([a-z]+)(?:_background)?$/.exec(c)?c.replace(/^(highlight-|select-value-color-)/,''):null).find(Boolean);

export function htmlRichText(nodes,resolveLink=x=>x,inherited=[]){
  const out=[];
  for(const n of nodes){
    if(typeof n==='string'){if(n)out.push(inherited.length?[n,inherited]:[n]);continue;}
    if(['script','style','img','input','svg'].includes(n.tag))continue;
    if(n.tag==='br'){out.push(['\n',inherited]);continue;}
    const annotations=[...inherited],code={strong:'b',b:'b',em:'i',i:'i',u:'_',s:'s',del:'s',code:'c'}[n.tag];
    if(code&&!annotations.some(a=>a[0]===code))annotations.push([code]);
    const c=color(n);if(c){const i=annotations.findIndex(a=>a[0]==='h');if(i>=0)annotations.splice(i,1);annotations.push(['h',c]);}
    if(n.tag==='a'){
      const href=resolveLink(n.attrs.href??'');if(href&&/^(https?:|mailto:|tel:|\/[^/]|#)/i.test(href))annotations.push(['a',href]);
    }
    out.push(...htmlRichText(n.children,resolveLink,annotations));
  }
  return normalize(out);
}

export function parseNotionHTML(source,context){
  const tree=parseHtmlTree(source),body=all(tree).find(n=>cls(n,'page-body'))??all(tree).find(n=>n.tag==='body')??tree;
  const title=all(tree).find(n=>cls(n,'page-title'));
  const pageIcon=all(tree).find(n=>cls(n,'page-icon'));
  const rich=nodes=>htmlRichText(nodes,context.resolveLink);
  function visit(node){
    if(typeof node==='string')return node.trim()?[{type:'text',text:node}]:[];
    if(['script','style','head','nav','form','footer'].includes(node.tag))return [];
    if(cls(node,'column-list'))return [{type:'column_list',children:node.children.flatMap(child=>{
      if(typeof child==='string')return [];
      const ratio=/width:\s*([\d.]+)%/.exec(child.attrs.style??'');return [{type:'column',format:{column_ratio:ratio?Number(ratio[1])/100:1/Math.max(1,node.children.filter(c=>typeof c!=='string').length)},children:child.children.flatMap(visit)}];
    })}];
    if(node.tag==='div'&&cls(node,'collection-content')){
      const target=context.resolveDatabase?.(node);
      if(target)return [{type:'alias',format:{alias_pointer:{id:target,table:'block',spaceId:context.spaceId}}}];
    }
    if(['div','section','article','main'].includes(node.tag)&&!cls(node,'callout'))return node.children.flatMap(visit);
    if(node.tag==='figure'&&!cls(node,'callout')){
      const image=all(node).find(n=>n.tag==='img');
      if(image&&!context.resolveImage(image.attrs.src??''))return [{type:'callout',text:'Image attachment excluded by the 1 MB policy or unavailable in the source: '+(image.attrs.alt||image.attrs.src?.split('/').at(-1)||'image')}];
      if(!image){const anchor=all(node).find(n=>n.tag==='a'&&n.attrs.href);if(anchor){const url=context.resolveLink(anchor.attrs.href);if(url&&url.includes('/files/'))return [{type:/\.mp4(?:[?#]|$)/i.test(anchor.attrs.href)?'video':'file',url,text:plain(anchor)}];}}
    }
    const transformed=structuredClone(node);
    for(const element of all(transformed)){
      if(element.tag==='a'&&element.attrs.href){const link=context.resolveLink(element.attrs.href);if(link)element.attrs.href=link;else{element.tag='span';delete element.attrs.href;}}
      if(element.tag==='img'&&element.attrs.src){const image=context.resolveImage(element.attrs.src);if(image)element.attrs.src=image;else element.attrs.src='';}
    }
    const specs=parseHtml('<div class="page-body">'+serialize(transformed)+'</div>').blocks;
    if(specs.length===1){
      if(['p','h1','h2','h3','h4','h5','h6','blockquote'].includes(node.tag)&&!all(node).some(n=>n.tag==='img'))specs[0].text=rich(node.children);
      if(color(node))specs[0].format={...(specs[0].format??{}),block_color:color(node)};
      if(node.tag==='table'){
        const rows=all(node).filter(n=>n.tag==='tr');specs[0].table=rows.map(row=>row.children.filter(n=>typeof n!=='string'&&['td','th'].includes(n.tag)).map(cell=>rich(cell.children)));
      }
    }
    return specs;
  }
  const blocks=body.children.flatMap(visit);
  return {title:title?plain(title).trim():undefined,blocks,icon:pageIcon&&!all(pageIcon).some(n=>n.tag==='img')?plain(pageIcon).trim():undefined};
}

export function enrichHTMLDatabase(database,source,documents){
  const byId=new Map(documents.map(d=>[d.id,d]));
  const mappings=[];
  for(const [pid,prop]of Object.entries(database.schema)){
    if(prop.type==='title')continue;
    const references=source.rowPageIds.map(id=>byId.get(id)?.htmlProperties?.[prop.name]).filter(Boolean);
    const types=[...new Set(references.map(p=>p.type))];
    if(types.length!==1)continue;
    const sourceType=types[0];
    if(['select','multi_select','status'].includes(sourceType)){
      const options=[];
      for(const ref of references)for(const option of ref.options??[])if(!options.some(o=>o.value===option.name))options.push({id:createHash('sha256').update(source.id+':'+prop.name+':'+option.name).digest('hex').slice(0,12),value:option.name,color:option.color});
      prop.type=sourceType;prop.options=options;
      mappings.push({propertyId:pid,sourceType,nativeType:sourceType});
    }
    if(sourceType==='date'&&source.rowPageIds.every((id,index)=>!(source.rows[index][source.headers.indexOf(prop.name)]??'').trim()||byId.get(id)?.htmlProperties?.[prop.name]?.dates?.length)){
      // CSV remains authoritative for cell contents. Exact native dates come
      // from exported HTML <time datetime> values when available.
      prop.type='date';mappings.push({propertyId:pid,sourceType,nativeType:'date'});
    }
    if(sourceType==='person')mappings.push({propertyId:pid,sourceType,nativeType:'text',reason:'Source user identities retained as text; no Litpage accounts invented'});
    if(sourceType==='checkbox'){prop.type='checkbox';mappings.push({propertyId:pid,sourceType,nativeType:'checkbox'});}
    if(sourceType==='url'){prop.type='url';mappings.push({propertyId:pid,sourceType,nativeType:'url'});}
  }
  return mappings;
}
