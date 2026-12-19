"""Hosted read-only replay of the complete Notion import; never prints private content."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit


def run():
    source = json.loads(Path(os.environ['LITPAGE_NOTION_RECEIPT']).read_text())
    origin = source['base_url']
    assert urlsplit(origin).scheme == 'https' and urlsplit(origin).hostname == 'litpage-trial.easyrentbali.com'
    session = os.environ['LITPAGE_BROWSER_SESSION']
    anonymous = os.environ['LITPAGE_ANON_SESSION']

    def browser(*args, selected=session):
        return subprocess.check_output(['agent-browser', '--session', selected, *args], text=True, timeout=40)

    def evaluate(script, selected=session):
        r = subprocess.run(['agent-browser', '--session', selected, 'eval', '--stdin', '--json'],
                           input=script, text=True, capture_output=True, check=True, timeout=40)
        data = json.loads(r.stdout)
        assert data['success']
        return data['data']['result']

    def page(record_id, expected):
        browser('open', origin + '/' + source['spaceDomain'] + '/' + record_id.replace('-', ''))
        browser('wait', '--text', expected)
        browser('snapshot', '-i', '-c')
        assert evaluate('document.body.innerText.includes(' + json.dumps(expected) + ')')

    page(source['rootId'], 'Notion Import — 16 December 2026')
    browser('wait', '--text', '25 references')
    assert evaluate("document.body.innerText.includes('25 references')")
    page(source['databaseId'], source['databaseTitle'])
    browser('wait', '--text', source['rowTitle'])
    assert evaluate('document.body.innerText.includes(' + json.dumps(source['rowTitle']) + ')')
    page(source['rowId'], source['rowTitle'].strip())
    browser('wait', '--fn', "document.querySelectorAll('[data-content-editable-leaf]').length > 1")
    assert evaluate("document.querySelectorAll('[data-content-editable-leaf]').length > 1")
    page(source['standaloneId'], source['standaloneTitle'].strip())
    attachments = evaluate('(async()=>{const image=' + json.dumps(source['imageUrl']) + ';const archive=' + json.dumps(source['archiveUrl']) +
                          ';const im=new Image();im.src=image;await im.decode();const r=await fetch(archive,{method:"HEAD"});return {image:im.naturalWidth>0,archiveStatus:r.status,download:r.headers.get("content-disposition")?.startsWith("attachment")}})()')
    assert attachments['image'] and attachments['archiveStatus'] == 200 and attachments['download'], attachments
    root_path = '/' + source['spaceDomain'] + '/' + source['rootId'].replace('-', '')
    browser('open', origin + root_path, selected=anonymous)
    browser('wait', '--url', '**/login**', selected=anonymous)
    denied = evaluate('(async()=>({status:(await fetch(' + json.dumps(source['archiveUrl']) + ',{method:"HEAD"})).status}))()', selected=anonymous)
    assert denied['status'] in [401, 403, 404], denied
    page(source['rootId'], 'Notion Import — 16 December 2026')
    print(json.dumps({'passed': True, 'full_source_import': True, 'read_only': True,
                      'cases': ['import root and source-gap notice', 'complete source database', 'source row body',
                                'standalone Markdown', 'private image and original archive', 'anonymous page denial', 'anonymous original-file denial']}))


if __name__ == '__main__':
    run()
