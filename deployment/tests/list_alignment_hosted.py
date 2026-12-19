"""Hosted List geometry and native editing acceptance; never changes row values."""
import json
import os
from pathlib import Path
import subprocess


def run():
    session=os.environ['LITPAGE_BROWSER_SESSION'];command=['agent-browser','--session',session]
    def browser(*args):return subprocess.check_output([*command,*args],text=True,timeout=45)
    def evaluate(script):
        result=subprocess.run([*command,'eval','--stdin','--json'],input=script,text=True,capture_output=True,check=True,timeout=45)
        return json.loads(result.stdout)['data']['result']
    url='https://litpage-trial.easyrentbali.com/easyrentdocs8705/3f34263e5e0d8092bdbdf67bc6d9af0b?v=20e32c5901334cf686bc79c2b39480ee'
    cases=[];measurements=[]
    for width in [1920,1280]:
        browser('set','viewport',str(width),'1080');browser('open',url)
        browser('wait','.nc-list-item');browser('snapshot','-i','-c')
        result=evaluate('''(()=>{
          const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}};
          const inner=document.querySelector('.nc-list-inner'),rows=[...document.querySelectorAll('.nc-list-item')].filter(e=>e.getBoundingClientRect().width>0);
          return {viewport:innerWidth,inner:rect(inner),rows:rows.map(e=>({row:rect(e),title:rect(e.querySelector('.nc-list-title-cell')),
            cells:[...e.querySelectorAll('.nc-list-prop')].map(c=>({id:c.dataset.propertyId,...rect(c),align:getComputedStyle(c).justifyContent})),
            overlap:[...e.querySelectorAll('.nc-list-prop .nc-pill')].some(p=>{const cell=p.closest('.nc-list-prop').getBoundingClientRect(),r=p.getBoundingClientRect();return r.right>cell.right+1||r.left<cell.left-1})}))};
        })()''')
        assert result['rows']
        first=result['rows'][0];assert len(first['cells'])==3
        for row in result['rows']:
            assert abs(row['row']['right']-result['inner']['right'])<1
            assert abs(row['row']['width']-result['inner']['width'])<1
            assert [c['id']for c in row['cells']]==[c['id']for c in first['cells']]
            assert not row['overlap']
            for index,cell in enumerate(row['cells']):
                assert abs(cell['left']-first['cells'][index]['left'])<1
                assert abs(cell['width']-144)<1 and cell['align']=='flex-start'
            assert row['title']['right']<=row['cells'][0]['left']
        measurements.append({'viewport':width,'rowWidth':first['row']['width'],'availableWidth':result['inner']['width'],'checkedRows':len(result['rows']),'columns':3})
        cases.append('aligned full-width List at '+str(width)+' px')
    browser('find','first','.nc-list-prop .nc-status-pill','click');browser('wait','[role=listbox]')
    assert evaluate('document.querySelectorAll("[role=listbox] [role=option]").length')>=7
    browser('press','Escape');cases.append('native status editor opens without changing a value')
    browser('set','viewport','1920','1080')
    print(json.dumps({'passed':True,'read_only':True,'cases':cases,'measurements':measurements}))


if __name__=='__main__':run()
