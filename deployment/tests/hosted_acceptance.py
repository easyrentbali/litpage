"""Read-only replay of the already imported synthetic fixture and live AI answer.

Use the named authenticated agent-browser session; never start a server or replay imports.
"""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit


def run():
    receipt = json.loads(Path(os.environ['LITPAGE_FIXTURE_RECEIPT']).read_text())
    base = receipt['base_url'].rstrip('/')
    assert urlsplit(base).scheme == 'https'
    session = os.environ['LITPAGE_BROWSER_SESSION']
    command = ['agent-browser', '--session', session]

    def browser(*args):
        return subprocess.check_output([*command, *args], text=True, timeout=40)

    def evaluate(script):
        result = subprocess.run([*command, 'eval', '--stdin', '--json'], input=script,
                                text=True, capture_output=True, check=True, timeout=40)
        data = json.loads(result.stdout)
        assert data['success'], data
        return data['data']['result']

    def page(record_id, expected):
        browser('open', f"{base}/{receipt['spaceDomain']}/{record_id.replace('-', '')}")
        browser('wait', '--text', expected)
        # A fresh snapshot also confirms navigation resolved within this native session.
        browser('snapshot', '-i', '-c')
        assert evaluate('document.body.innerText.includes(' + json.dumps(expected) + ')')

    page(receipt['parentId'], 'Synthetic acceptance fixture')
    image = evaluate("(async()=>{const im=document.querySelector('img');await im.decode();const r=await fetch(im.src);return {loaded:im.naturalWidth>0,status:r.status}})()")
    assert image['loaded'] and image['status'] == 200, image
    page(receipt['childId'], 'Nested page survived import.')
    page(receipt['databaseId'], 'Alpha')
    assert evaluate("document.body.innerText.includes('Beta')")
    browser('open', base + receipt['chat_path'])
    browser('wait', '--text', 'LITPAGE_UI_AI_OK')
    assert evaluate("!!document.querySelector('.nc-ai-chat')?.innerText.includes('LITPAGE_UI_AI_OK')")
    print(json.dumps({'passed': True, 'synthetic': True,
                      'cases': ['parent page', 'nested page', 'image access', 'CSV rows', 'AI answer after restart'],
                      'whole_user_export_imported': False}))


if __name__ == '__main__':
    run()
