"""Minimal configured Cloudflare client; credentials are read as data, never sourced."""
import json
import os
from pathlib import Path
import urllib.request
import urllib.error
from common import read_env

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

class Cloudflare:
    def __init__(self):
        self.config=read_env(Path(os.environ.get('LITPAGE_CF_ENV',str(Path.home()/'.env'))))
        self.account=self.config['CLOUDFLARE_ACCOUNT_ID']
        self.zone=self.config['CLOUDFLARE_ZONE_ID']
        self.opener=urllib.request.build_opener(NoRedirect)

    def api(self,method,path,data=None):
        request=urllib.request.Request('https://api.cloudflare.com/client/v4/'+path,
            data=json.dumps(data).encode()if data is not None else None,
            headers={'Authorization':'Bearer '+self.config['CLOUDFLARE_API_TOKEN'],'Content-Type':'application/json'},method=method)
        try:
            with self.opener.open(request,timeout=30)as response:result=json.load(response)
        except urllib.error.HTTPError as exc:raise RuntimeError(f'Cloudflare {method} HTTP {exc.code}; response withheld')from None
        if not result.get('success'):raise RuntimeError('Cloudflare request rejected; response withheld')
        return result.get('result')
