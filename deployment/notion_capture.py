"""Read-only Notion metadata capture, cached offline for repeatable native imports."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit, unquote
from urllib.request import Request, urlopen


def private_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False) + '\n')
    temp.chmod(0o600)
    temp.replace(path)


class Capture:
    def __init__(self, source, output, token, refresh=False, budget=1200):
        self.manifest = json.loads((source / 'manifest.private.json').read_text())
        self.output, self.token, self.refresh, self.budget = output, token, refresh, budget
        self.requests, self.errors = 0, []

    def request(self, route):
        # Only fixed GET endpoints are used. Exported content is never executed.
        if not re.fullmatch(r'(databases|pages|blocks)/[a-f0-9-]{36}(/children\?.*)?', route):
            raise ValueError('Invalid metadata endpoint')
        for attempt in range(3):
            if self.requests >= self.budget:
                raise RuntimeError('Read-only capture request budget exhausted; resume from cache')
            self.requests += 1
            request = Request('https://api.notion.com/v1/' + route, headers={
                'Authorization': 'Bearer ' + self.token, 'Notion-Version': '2022-06-28'})
            time.sleep(.35)
            try:
                with urlopen(request, timeout=30) as response:
                    return json.load(response)
            except HTTPError as error:
                if error.code in (429, 500, 502, 503, 504) and attempt < 2:
                    time.sleep(min(10, max(1, int(error.headers.get('Retry-After', '2')))))
                    continue
                self.errors.append({'endpoint': route.split('?')[0], 'http_status': error.code})
                return None
        return None

    def cached(self, path, route):
        if path.exists() and not self.refresh:
            return json.loads(path.read_text())
        result = self.request(route)
        if result is not None:
            private_json(path, result)
        # Failed refreshes must not silently masquerade as fresh source evidence.
        return result

    def run(self):
        for database in self.manifest['databases']:
            self.cached(self.output / ('database-' + database['id'] + '.private.json'), 'databases/' + database['id'])
        ids = [d['id'] for d in self.manifest['documents'] if re.search(r' [a-f0-9]{32}\.md$', d['path'], re.I)]
        pages = 0
        for page_id in ids:
            if self.cached(self.output / 'pages' / (page_id + '.private.json'), 'pages/' + page_id):
                pages += 1
        pending, seen = list(ids), set()
        while pending:
            block_id = pending.pop(0)
            if block_id in seen:
                continue
            seen.add(block_id)
            path = self.output / 'blocks' / (block_id + '.private.json')
            if path.exists() and not self.refresh:
                container = json.loads(path.read_text())
            else:
                results, cursor = [], None
                while True:
                    query = urlencode({'page_size': 100, **({'start_cursor': cursor} if cursor else {})})
                    page = self.request('blocks/' + block_id + '/children?' + query)
                    if page is None:
                        break
                    results.extend(page['results'])
                    if not page.get('has_more'):
                        container = {'id': block_id, 'results': results, 'fetched_at': time.time()}
                        private_json(path, container)
                        break
                    cursor = page['next_cursor']
                if page is None:
                    continue
            for block in container['results']:
                if block.get('has_children') and block['type'] not in ('child_page', 'child_database'):
                    pending.append(block['id'])
        hashes = {str(f.relative_to(self.output)): hashlib.sha256(f.read_bytes()).hexdigest()
                  for folder in [self.output, self.output / 'pages', self.output / 'blocks']
                  for f in folder.glob('*.private.json') if f.name != 'snapshot.private.json'}
        summary = {'sourceHash': self.manifest['sourceHash'], 'readOnly': True,
                   'capturedAt': time.time(), 'requests': self.requests, 'pages': pages,
                   'containers': len(list((self.output / 'blocks').glob('*.private.json'))),
                   'errors': self.errors, 'filesSHA256': hashes}
        private_json(self.output / 'snapshot.private.json', summary)
        return {k: summary[k] for k in ['readOnly', 'requests', 'pages', 'containers']} | {'unavailable': len(self.errors)}


def resolve_media(source, reference, client=None):
    """Resolve truncated export names by exact bytes, with a 32 MiB/file bound."""
    manifest = json.loads((source / 'manifest.private.json').read_text())
    entries = manifest['entries']
    names = {Path(e['path']).name.lower() for e in entries}
    path = reference / 'media-map.private.json'
    mapped = json.loads(path.read_text()) if path.exists() else {}
    failed = 0
    for file in (reference / 'blocks').glob('*.private.json'):
        for block in json.loads(file.read_text())['results']:
            if block['type'] not in ('image', 'file', 'video', 'audio', 'pdf') or block['id'] in mapped:
                continue
            value = block[block['type']]
            url = value.get('file', {}).get('url')
            if not url or unquote(urlsplit(url).path.split('/')[-1]).lower() in names:
                continue
            hostname = urlsplit(url).hostname or ''
            if urlsplit(url).scheme != 'https' or not hostname.endswith(('.amazonaws.com', '.notion-static.com')):
                failed += 1
                continue
            try:
                try:
                    with urlopen(url, timeout=30) as response:
                        data = response.read(32 * 1024 * 1024 + 1)
                except HTTPError as error:
                    if error.code not in (401, 403) or client is None:
                        raise
                    # Signed source URLs expire. Refresh this one block read-only
                    # and match exact bytes; do not infer from truncated names.
                    fresh = client.request('blocks/' + block['id'])
                    fresh_url = (fresh or {}).get(block['type'], {}).get('file', {}).get('url')
                    host = urlsplit(fresh_url or '').hostname or ''
                    if urlsplit(fresh_url or '').scheme != 'https' or not host.endswith(('.amazonaws.com', '.notion-static.com')):
                        raise ValueError('Unsupported refreshed source-media host')
                    with urlopen(fresh_url, timeout=30) as response:
                        data = response.read(32 * 1024 * 1024 + 1)
                if len(data) > 32 * 1024 * 1024:
                    raise ValueError('Source media exceeds hash-resolution bound')
                digest = hashlib.sha256(data).hexdigest()
                candidates = [e for e in entries if e['sha256'] == digest]
                if not candidates:
                    failed += 1
                    continue
                mapped[block['id']] = {'sourcePath': candidates[0]['path'], 'sha256': digest}
                private_json(path, mapped)
            except (OSError, ValueError):
                failed += 1
    return {'exactMediaHashMappings': len(mapped), 'unresolvedMedia': failed}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', type=Path, required=True)
    parser.add_argument('--reference-dir', type=Path, required=True)
    parser.add_argument('--env-file', type=Path, default=Path('/home/it03/.env'))
    parser.add_argument('--refresh', action='store_true')
    parser.add_argument('--resolve-media', action='store_true')
    parser.add_argument('--budget', type=int, default=1200)
    args = parser.parse_args()
    from common import read_env
    token = read_env(args.env_file)['NOTION_TOKEN']
    client=Capture(args.source_dir, args.reference_dir, token, args.refresh, args.budget)
    result = client.run()
    if args.resolve_media:
        result.update(resolve_media(args.source_dir, args.reference_dir, client))
        result['requests']=client.requests
        snapshot=json.loads((args.reference_dir/'snapshot.private.json').read_text())
        snapshot['requests']=client.requests
        media=args.reference_dir/'media-map.private.json'
        if media.exists():snapshot['filesSHA256'][media.name]=hashlib.sha256(media.read_bytes()).hexdigest()
        private_json(args.reference_dir/'snapshot.private.json',snapshot)
    print(json.dumps(result))
