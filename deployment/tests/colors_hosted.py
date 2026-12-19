"""Authenticated same-page palette acceptance; no source values are changed."""
import json
import os
from pathlib import Path
import subprocess


def run():
    command=['agent-browser','--session',os.environ['LITPAGE_BROWSER_SESSION']]
    def browser(*args):return subprocess.check_output([*command,*args],text=True,timeout=45)
    def evaluate(script):
        result=subprocess.run([*command,'eval','--stdin','--json'],input=script,capture_output=True,text=True,check=True,timeout=45)
        return json.loads(result.stdout)['data']['result']
    def contrast(a,b):
        def lum(rgb):
            v=[x/255 for x in rgb]
            return sum(w*(x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4)for x,w in zip(v,[.2126,.7152,.0722]))
        x,y=sorted([lum(a),lum(b)]);return (y+.05)/(x+.05)
    url='https://litpage-trial.easyrentbali.com/easyrentdocs8705/b324263e5e0d8310b2bc01f96bf428a2?v=ffd37a5609ba50d2a2857f66965e4271&p=15f030c6605843abaaa39b20dc7ea120&pm=s'
    original_theme=evaluate('localStorage.getItem("nc:theme")')
    observations=[]
    for theme in ['dark','light']:
        browser('open',url);browser('wait','--text','VISUALISASI SOP')
        evaluate('localStorage.setItem("nc:theme",'+json.dumps(theme)+')');browser('reload')
        browser('wait','--fn','document.documentElement.classList.contains("lit-'+theme+'-theme") && document.querySelectorAll(".nc-db").length === 2 && document.querySelectorAll(".nc-side-peek .nc-status-pill").length === 3')
        browser('snapshot','-i','-c')
        result=evaluate('''(()=>{
          const rgb=v=>(v.match(/[\\d.]+/g)||[]).slice(0,3).map(Number);
          const root=document.documentElement,peek=document.querySelector('.nc-side-peek');
          const button=document.querySelector('.nc-side-peek .nc-db-new');
          const sample=e=>{const s=getComputedStyle(e);return {background:rgb(s.backgroundColor),text:rgb(s.color)}};
          const buttons=[...document.querySelectorAll('.nc-db-new')].map(sample);
          const pills=[...peek.querySelectorAll('.nc-status-pill')].map(sample);
          const cell=peek.querySelector('.lit-table-view-cell'),header=peek.querySelector('.lit-table-view-header-row');
          return {theme:root.className,main:getComputedStyle(root).getPropertyValue('--lp-bg-primary').trim(),peek:sample(peek),cell:sample(cell),header:sample(header),buttons,pills,
            rows:[...peek.querySelectorAll('.nc-table-row-outer')].map(e=>e.dataset.blockId),
            scrollbars:getComputedStyle(peek.querySelector('.nc-page-scroller')).scrollbarColor};
        })()''')
        assert len(result['buttons'])==2 and len(result['pills'])==3,result
        assert all(b['background']==[35,117,197]and b['text']==[255,255,255]for b in result['buttons']),result
        assert all(contrast(b['text'],b['background'])>=4.5 for b in result['buttons']),result
        assert all(contrast(p['text'],p['background'])>=4.5 for p in result['pills']),result
        if theme=='dark':
            assert result['main']=='#191919'
            assert result['peek']['background']==result['cell']['background']==result['header']['background']==[32,32,32],result
            assert result['pills'][0]['background']==[52,84,119],result
            assert result['pills'][2]['background']==[52,81,63],result
        result['buttonContrast']=round(contrast(result['buttons'][0]['text'],result['buttons'][0]['background']),2)
        result['labelContrasts']=[round(contrast(p['text'],p['background']),2)for p in result['pills']]
        observations.append(result)
        output=os.environ.get('LITPAGE_COLOR_SCREENSHOTS')
        if output:browser('screenshot',str(Path(output)/('after-'+theme+'.png')))
        browser('find','first','.nc-side-peek .nc-status-pill','click');browser('wait','[role=listbox]');browser('press','Escape')
    evaluate('localStorage.'+('removeItem("nc:theme")'if original_theme is None else 'setItem("nc:theme",'+json.dumps(original_theme)+')'))
    browser('reload')
    if os.environ.get('LITPAGE_COLOR_REPORT'):Path(os.environ['LITPAGE_COLOR_REPORT']).write_text(json.dumps(observations))
    print(json.dumps({'passed':True,'read_only':True,'cases':['dark main/peek/table surfaces match reference','blue actions and white text','semantic muted status fills','button and label contrast at least 4.5:1','native status menu still works','light theme retained'],'observations':observations}))


if __name__=='__main__':run()
