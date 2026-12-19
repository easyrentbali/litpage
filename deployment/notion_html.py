"""Read exported HTML metadata locally; never execute scripts or fetch assets."""
import csv
from html.parser import HTMLParser
import io
from pathlib import PurePosixPath
import re
import uuid


class Tree(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root={'tag':'root','attrs':{},'children':[]};self.stack=[self.root]
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        node={'tag':tag,'attrs':dict(attrs),'children':[]};self.stack[-1]['children'].append(node)
        if tag not in {'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'}:self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag,attrs)
        if self.stack[-1]['tag']==tag:self.stack.pop()

    def handle_endtag(self, tag):
        for index in range(len(self.stack)-1,0,-1):
            if self.stack[index]['tag']==tag:self.stack=self.stack[:index];break

    def handle_data(self, value):self.stack[-1]['children'].append(value)


def nodes(node):
    if isinstance(node,str):return
    yield node
    for child in node['children']:yield from nodes(child)


def text(node):
    if isinstance(node,str):return node
    if node['tag'] in {'style','script','noscript'}:return ''
    if node['tag']=='br':return '\n'
    return ''.join(text(child)for child in node['children'])


def metadata(source):
    tree=Tree(source).root;title=next((text(n).strip()for n in nodes(tree)if 'page-title'in n['attrs'].get('class','').split()),'')
    properties={}
    for row in nodes(tree):
        kind=re.search(r'\bproperty-row-([a-z_]+)',row['attrs'].get('class',''))
        if row['tag']!='tr' or not kind:continue
        heading=next((n for n in row['children']if isinstance(n,dict)and n['tag']=='th'),None)
        value=next((n for n in row['children']if isinstance(n,dict)and n['tag']=='td'),None)
        if heading is None or value is None:continue
        options=[]
        for span in nodes(value):
            color=re.search(r'\bselect-value-color-([a-z_]+)',span['attrs'].get('class',''))
            if color:options.append({'name':text(span),'color':color[1]})
        dates=[n['attrs']['datetime']for n in nodes(value)if n['tag']=='time'and n['attrs'].get('datetime')]
        properties[text(heading).strip()]={'type':kind[1],'text':text(value).strip(),'options':options,'dates':dates}
    return title,properties


def build_databases(entries, documents, output, stable_id, source_hash, normalize):
    """CSV identity joins HTML page metadata; ambiguous joins abort before writes."""
    databases=[];by_id={d['id']:d for d in documents};claimed=set();missing=[]
    csvs=[e for e in entries if e['path'].lower().endswith('.csv')]
    paths={e['path']for e in csvs}
    for entry in csvs:
        name=entry['path']
        if not name.endswith('_all.csv')and name[:-4]+'_all.csv'in paths:continue
        raw=(output/entry['blob']).read_text(encoding='utf-8-sig');rows=list(csv.reader(io.StringIO(raw)))
        if not rows:raise ValueError('Empty exported CSV has no schema')
        match=re.search(r' ([a-f0-9]{32})(?:_all)?\.csv$',name,re.I)
        if not match:raise ValueError('HTML database CSV lacks stable source identity')
        db_id=str(uuid.UUID(match[1]));title=re.sub(r' [a-f0-9]{32}(?:_all)?$','',PurePosixPath(name).stem,flags=re.I)
        folder=str(PurePosixPath(name).parent/title);used=set();mapping=[]
        for index,values in enumerate(rows[1:]):
            key=normalize(values[0]if values else'')or'Untitled'
            candidates=[d for d in documents if d['id']not in used and d['id']not in claimed and d['id']!=db_id and(normalize(d['title'])or'Untitled')==key]
            local=[d for d in candidates if d['path'].startswith(folder+'/')]
            if local:candidates=local
            if candidates:
                def score(doc):
                    props={normalize(k).lower():v['text']for k,v in doc.get('htmlProperties',{}).items()}
                    pairs=[(normalize(props[normalize(h).lower()]),normalize(v))for h,v in zip(rows[0][1:],values[1:])if normalize(h).lower()in props]
                    return(sum(a==b for a,b in pairs),-sum(a!=b for a,b in pairs),int(str(PurePosixPath(doc['path']).parent)==folder))
                best=max(map(score,candidates));candidates=[d for d in candidates if score(d)==best]
            if len(candidates)>1:
                # Shared titles require an exact source-property match or a
                # semantically identical source row; never choose by last writer.
                if sum(tuple(r)==tuple(values)for r in rows[1:])<len(candidates):raise ValueError('Ambiguous HTML database-row identity')
            if candidates:doc=candidates[0]
            else:
                # CSV rows are still real source records when their body was not
                # exported. Mark them explicitly, with deterministic local IDs.
                rid=stable_id(source_hash,'csv-only-row:'+name+':'+str(index))
                doc={'id':rid,'path':folder+'/__csv_row_'+str(index)+'.md','title':values[0]if values else'Untitled','text':'# '+(values[0]if values else'Untitled')+'\n\nThis row is present in the source CSV; no matching HTML body was supplied.','sourceBodyMissing':True}
                documents.append(doc);missing.append(rid)
            used.add(doc['id']);mapping.append(doc['id'])
        claimed.update(used)
        databases.append({'path':name,'alias':name.removesuffix('_all.csv')+'.csv'if name.endswith('_all.csv')else name,
            'folder':folder,'id':db_id,'title':title,'headers':rows[0],'rows':rows[1:],'rowPageIds':mapping,'csv':raw,'equivalentRowAssignments':0,
            'htmlPage':by_id.get(db_id)})
    database_ids={d['id']for d in databases}
    documents[:]=[d for d in documents if d['id']not in database_ids]
    # Exported views and CSV snapshots can include different row subsets. Keep
    # HTML-only rows as real additional records, explicitly tagged as such.
    for database in databases:
        extras=[d for d in documents if d['id']not in claimed and str(PurePosixPath(d['path']).parent)==database['folder']]
        database['sourceCSVRows']=len(database['rows']);database['htmlOnlyRows']=[]
        for doc in extras:
            values=[doc['title']]+[doc.get('htmlProperties',{}).get(name,{}).get('text','')for name in database['headers'][1:]]
            database['rows'].append(values);database['rowPageIds'].append(doc['id']);database['htmlOnlyRows'].append(doc['id']);claimed.add(doc['id'])
        if extras:
            output_csv=io.StringIO();writer=csv.writer(output_csv);writer.writerow(database['headers']);writer.writerows(database['rows']);database['csv']=output_csv.getvalue()
    return databases,missing
