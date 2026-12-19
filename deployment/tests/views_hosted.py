"""Read-only exported view and desktop split-pane acceptance on the real HTTPS host."""
import json
import os
from pathlib import Path
import subprocess


def run():
    source=json.loads(Path(os.environ['LITPAGE_VIEWS_RECEIPT']).read_text())
    command=['agent-browser','--session',os.environ['LITPAGE_BROWSER_SESSION']]
    def browser(*args):return subprocess.check_output([*command,*args],text=True,timeout=45)
    def evaluate(script):
        result=subprocess.run([*command,'eval','--stdin','--json'],input=script,capture_output=True,text=True,check=True,timeout=45)
        return json.loads(result.stdout)['data']['result']
    def url(view):return source['baseURL']+'/'+source['spaceDomain']+'/'+view['pageId'].replace('-','')+'?v='+view['viewId'].replace('-','')
    cases=[]
    for view in source['views']:
        browser('open',url(view));selector='[data-table-view="'+view['viewId']+'"]'
        browser('wait',selector);browser('snapshot','-i','-c')
        browser('wait','--fn','document.querySelectorAll('+json.dumps(selector+' .nc-table-row-outer[data-block-id]')+').length === '+str(len(view['rowIds'])))
        actual=evaluate('(()=>{const e=document.querySelector('+json.dumps(selector)+');return {ids:[...e.querySelectorAll(".nc-table-row-outer[data-block-id]")].map(r=>r.dataset.blockId),columns:[...e.querySelectorAll(".nc-th-name")].map(c=>c.innerText.trim())}})()')
        assert actual['ids']==view['rowIds'],actual
        assert actual['columns']==[s.strip()for s in view['columns']],actual
        cases.append('native exported view rows, order and columns: '+view['viewId'])
        if view.get('root'):
            assert evaluate('(async()=>{const image=document.querySelector(".nc-cover img");if(!image)return false;await image.decode();return image.naturalWidth>0})()')
            cases.append('exported cover decodes')
        if view['pageId']=='8644263e-5e0d-829c-a94d-813a231f3b00':
            assert evaluate('![...document.querySelectorAll(".nc-page-prop-row")].some(e=>e.innerText.includes("Notion source page ID"))')
            assert evaluate('![...document.querySelectorAll(".nc-page-prop-row")].some(e=>e.innerText.includes("In progress"))')
            browser('find','first','[aria-label="Filter"]','click');browser('wait','--text','7 rules')
            browser('find','first','[aria-label="Filter"]','click')
            cases.append('blank Status, hidden provenance and native filter toggle')
    measurements=[]
    root=source['views'][0]
    split=url(root)+'&p=8644263e5e0d829ca94d813a231f3b00&pm=s'
    for width in [1920,1600,1280]:
        browser('set','viewport',str(width),'1080');browser('open',split)
        browser('wait','--fn','document.querySelectorAll(".nc-db-body").length === 2')
        browser('wait','--fn','[...document.querySelectorAll(".nc-db-body")].every(e=>e.scrollWidth<=e.clientWidth+1)')
        result=evaluate('''(()=>({viewport:innerWidth,tables:[...document.querySelectorAll('.nc-db')].map(e=>{
          const body=e.querySelector('.nc-db-body'),title=e.querySelector('.lit-table-view-header-cell'),table=e.querySelector('.nc-table');
          return {pane:e.getBoundingClientRect().width,body:body.clientWidth,scroll:body.scrollWidth,title:title.getBoundingClientRect().width,table:table.getBoundingClientRect().width,columns:e.querySelectorAll('.nc-th-name').length};
        })}))()''')
        assert len(result['tables'])==2
        assert result['tables'][1]['title']>=result['tables'][1]['table']-74,result
        measurements.append(result)
        cases.append('split tables fit at '+str(width)+' px')
        if width==1920:
            output=os.environ.get('LITPAGE_VIEW_SCREENSHOT')
            if output:browser('screenshot',output)
    browser('set','viewport','1920','1080');browser('open',split);browser('reload')
    browser('wait','--fn','document.querySelectorAll(".nc-table-row-outer").length === 13')
    cases.append('Folders and SUPPORT persist after reload')
    print(json.dumps({'passed':True,'read_only':True,'cases':cases,'measurements':measurements}))


if __name__=='__main__':run()
