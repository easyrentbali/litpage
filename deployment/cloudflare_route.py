"""Add only Litpage to the existing trial tunnel, preserving all other routes.

Read back after any uncertain result before running again. Credentials stay in
the established data-only environment loader and private runtime directory.
"""
import copy
import os
import json
from pathlib import Path
import sys
from urllib.parse import quote

from cloudflare_client import Cloudflare
from common import private_json

HOST = 'litpage-trial.easyrentbali.com'
SERVICE = 'http://127.0.0.1:18301'
STATE = Path.home() / '.local/state/litpage-trial/cloudflare'


def with_litpage(config):
    result = copy.deepcopy(config)
    ingress = result.get('ingress', [])
    if not ingress or ingress[-1] != {'service': 'http_status:404'}:
        raise ValueError('Expected the existing terminal 404 route')
    existing = [r for r in ingress if r.get('hostname') == HOST]
    if existing:
        if existing != [{'hostname': HOST, 'service': SERVICE}]:
            raise ValueError('Existing Litpage route differs; preserve and review')
        return result
    result['ingress'] = ingress[:-1] + [{'hostname': HOST, 'service': SERVICE}] + ingress[-1:]
    return result


def main():
    c = Cloudflare()
    zone = c.api('GET', f'zones/{c.zone}')
    if zone['name'] != 'easyrentbali.com' or zone['account']['id'] != c.account:
        raise RuntimeError('Cloudflare zone/account identity mismatch')
    receipt = json.loads(Path(os.environ['LITPAGE_TUNNEL_RECEIPT']).read_text())
    tid = receipt['tunnel_id']
    root = f'accounts/{c.account}/cfd_tunnel/{tid}'
    tunnel = c.api('GET', root)
    if tunnel['name'] != 'it03-accounting-trial':
        raise RuntimeError('Existing trial tunnel identity differs')
    current = c.api('GET', root + '/configurations')
    desired = with_litpage(current['config'])
    records_path = f'zones/{c.zone}/dns_records'
    records = c.api('GET', records_path + '?name=' + quote(HOST))
    dns = {'type': 'CNAME', 'name': HOST, 'content': tid + '.cfargotunnel.com', 'proxied': True, 'ttl': 1}
    if records and (len(records) != 1 or any(records[0].get(k) != dns[k] for k in ['type', 'content', 'proxied'])):
        raise RuntimeError('Existing hostname DNS differs; preserve and review')
    private_json(STATE / 'operation-before.private.json', {'configuration': current, 'dns': records})
    if c.api('GET', root + '/configurations')['config'] != current['config']:
        raise RuntimeError('Tunnel configuration changed during inspection; inspect fresh state')
    if desired != current['config']:
        c.api('PUT', root + '/configurations', {'config': desired})
    after = c.api('GET', root + '/configurations')
    if after['config'] != desired:
        raise RuntimeError('Tunnel readback differs; preserve state and inspect')
    if not records:
        c.api('POST', records_path, dns)
    dns_after = c.api('GET', records_path + '?name=' + quote(HOST))
    if len(dns_after) != 1 or any(dns_after[0].get(k) != dns[k] for k in ['type', 'content', 'proxied']):
        raise RuntimeError('DNS readback differs; inspect before retry')
    private_json(STATE / 'operation-after.private.json', {'configuration': after, 'dns': dns_after})
    print(json.dumps({'hostname': HOST, 'tunnel_id': tid, 'tunnel_name': tunnel['name'],
                      'previous_routes_preserved': all(r in after['config']['ingress'] for r in current['config']['ingress']),
                      'dns_verified': True}))


if __name__ == '__main__':
    main()
