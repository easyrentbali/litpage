"""Read-only hosted native-property/body checks; private fixture never leaves host."""
import json
import os
from pathlib import Path
import subprocess


def run():
    source=json.loads(Path(os.environ['LITPAGE_FIDELITY_RECEIPT']).read_text())
    session=os.environ['LITPAGE_BROWSER_SESSION'];anonymous=os.environ['LITPAGE_ANON_SESSION']
    base=source['base_url'];assert base=='https://litpage-trial.easyrentbali.com'
    def browser(*args,selected=session):
        return subprocess.check_output(['agent-browser','--session',selected,*args],text=True,timeout=45)
    def evaluate(script,selected=session):
        result=subprocess.run(['agent-browser','--session',selected,'eval','--stdin','--json'],input=script,text=True,capture_output=True,check=True,timeout=45)
        return json.loads(result.stdout)['data']['result']
    def page(pid,selector):
        browser('open',base+'/'+source['spaceDomain']+'/'+pid.replace('-',''))
        browser('wait',selector)
        browser('snapshot','-i','-c')
    cases=[]
    page(source['databaseId'],'.nc-status-pill')
    chips=evaluate("(()=>({statuses:document.querySelectorAll('.nc-status-pill').length,colors:new Set([...document.querySelectorAll('.nc-pill')].map(e=>e.className)).size,backgrounds:new Set([...document.querySelectorAll('.nc-pill')].map(e=>getComputedStyle(e).backgroundColor)).size}))()")
    assert chips['statuses']>0 and chips['colors']>4 and chips['backgrounds']>4,chips
    cases.append('native status/select/multi-select colored chips')
    browser('find','first','.nc-status-pill','click')
    browser('wait','[role=listbox]')
    assert evaluate('document.querySelectorAll("[role=listbox] [role=option]").length')==source['expectedStatusOptions']+1
    cases.append('original status option dropdown')
    browser('press','Escape')
    browser('find','role','tab','click','--name','List','--exact')
    browser('wait','.nc-group-header')
    assert evaluate("[...document.querySelectorAll('[role=tab]')].some(e=>e.textContent==='List'&&e.getAttribute('aria-selected')==='true')")
    cases.append('user List view and native status grouping preserved')
    # Actual source bodies: every selected block must render at its native ID.
    for kind,example in source['examples'].items():
        selector='[data-block-id="'+example['blockId']+'"]'
        page(example['pageId'],selector)
        if kind=='inline_color':assert evaluate('!!document.querySelector('+json.dumps(selector+' [class*=color]')+')')
        if kind=='column_list':assert evaluate('document.querySelector('+json.dumps(selector)+').querySelectorAll("[data-block-id]").length>=2')
        if kind=='table':assert evaluate('!!document.querySelector('+json.dumps(selector+' table')+')')
        if kind=='callout':assert evaluate('!!document.querySelector('+json.dumps(selector+' [role=note]')+')')
        cases.append('native '+kind)
    previews=evaluate('(async()=>{const urls='+json.dumps(source['previews'])+';for(const url of urls){const im=new Image();im.src=url;await im.decode();if(!im.naturalWidth)return false;}return true;})()')
    assert previews;cases.append('all three private JPEG previews decode')
    browser('open',base+'/login',selected=anonymous)
    assert evaluate('(async()=>{const urls='+json.dumps(source['previews'])+';for(const url of urls){const r=await fetch(url,{method:"HEAD"});if(![401,403,404].includes(r.status))return false;}return true;})()',selected=anonymous)
    cases.append('all preview downloads deny anonymous access')
    page(source['databaseId'],'.nc-status-pill')
    browser('find','role','tab','click','--name','Table','--exact')
    print(json.dumps({'passed':True,'read_only':True,'cases':cases}))


if __name__=='__main__':run()
