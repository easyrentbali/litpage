"""New HTML import acceptance: native labels, rows, private files and exclusions."""
import json
import os
from pathlib import Path
import subprocess


def run():
    source=json.loads(Path(os.environ['LITPAGE_HTML_RECEIPT']).read_text());session=os.environ['LITPAGE_BROWSER_SESSION'];anonymous=os.environ['LITPAGE_ANON_SESSION']
    def browser(*args,selected=session):return subprocess.check_output(['agent-browser','--session',selected,*args],text=True,timeout=45)
    def evaluate(script,selected=session):
        result=subprocess.run(['agent-browser','--session',selected,'eval','--stdin','--json'],input=script,text=True,capture_output=True,check=True,timeout=45)
        return json.loads(result.stdout)['data']['result']
    base='https://litpage-trial.easyrentbali.com'
    def page(id,expected):
        browser('open',base+'/easyrentdocs8705/'+id.replace('-',''));browser('wait','--text',expected);browser('snapshot','-i','-c')
    page(source['rootId'],source['rootTitle']);browser('wait','--text','121 attachments')
    cases=['new private root and 121-file exclusion notice']
    page(source['databaseId'],source['databaseTitle']);browser('wait','.nc-pill')
    assert evaluate('document.querySelectorAll(".nc-pill[class*=nc-color-]").length')>0
    cases.append('exported HTML native colored labels')
    page(source['rowId'],source['rowTitle']);browser('wait','--text',source['rowBodyMarker']);cases.append('source HTML row body')
    page(source['missingRowId'],source['missingRowTitle']);browser('wait','--text','no matching HTML body was supplied');cases.append('CSV-only row keeps values with explicit missing-body notice')
    assert evaluate('(async()=>{const image=new Image();image.src='+json.dumps(source['imageURL'])+';await image.decode();return image.naturalWidth>0;})()')
    cases.append('retained private image decodes')
    browser('open',base+'/easyrentdocs8705/'+source['rootId'].replace('-',''),selected=anonymous)
    browser('wait','--url','**/login**',selected=anonymous)
    assert evaluate('(async()=>({status:(await fetch('+json.dumps(source['imageURL'])+',{method:"HEAD"})).status}))()',selected=anonymous)['status']in [401,403,404]
    cases.append('new root and retained file deny anonymous access')
    page(source['rootId'],source['rootTitle'])
    print(json.dumps({'passed':True,'read_only':True,'cases':cases}))


if __name__=='__main__':run()
