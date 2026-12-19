"""Inventory an authorized Notion export without executing or publishing its contents."""
import argparse
import collections
import csv
import hashlib
import html
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import unicodedata
import uuid
import zipfile

NAMESPACE = uuid.UUID('a52f518a-9245-4ef8-afde-a90f87bd0597')
DOCUMENT_EXTENSIONS = {'.pdf', '.doc', '.docx', '.docm', '.odt', '.rtf', '.xls', '.xlsx', '.xlsm', '.ods', '.ppt', '.pptx', '.pptm', '.odp', '.pages', '.numbers', '.key', '.epub', '.txt'}


def stable_id(source_hash, name):
    return str(uuid.uuid5(NAMESPACE, source_hash + ':' + name))


def normalize(value):
    value = re.sub(r'\[([^\]]*)\]\(([^)]+)\)', r'\1', value)
    value = re.sub(r'\\([\\`*_{}\[\]()#+.!~<>|\-])', r'\1', value)
    value = html.unescape(value)
    value = re.sub(r'https?://', '', value)
    value = re.sub(r'(?<=[\w.])/(?=[\s,]|$)', '', value)
    return unicodedata.normalize('NFC', value).strip()


def title_key(value):
    return normalize(value) or 'Untitled'


def file_title(name):
    stem = PurePosixPath(name).stem.removesuffix('_all')
    return re.sub(r' [0-9a-f]{32}$', '', stem, flags=re.I)


def metadata(text):
    result = {}
    for line in text.splitlines()[1:30]:
        match = re.match(r'^([^:#\n]{1,50}): (.*)$', line)
        if match:
            result[match[1].strip().lower()] = normalize(match[2])
        elif line.startswith(('#', '```')):
            break
    return result


def map_rows(headers, rows, documents):
    """Map only exact normalized identities, using exported properties for duplicates."""
    remaining = {d['path']: d for d in documents}
    mapped = []
    ambiguous_equivalent = 0
    signatures = collections.Counter(tuple(r) for r in rows)
    for values in rows:
        key = title_key(values[0] if values else '')
        candidates = [d for d in remaining.values() if title_key(d['title']) == key]
        if not candidates:
            raise ValueError('A database row has no exact normalized Markdown identity')
        if len(candidates) > 1:
            def score(doc):
                props = metadata(doc['text'])
                pairs = [(props[h.strip().lower()], normalize(v)) for h, v in zip(headers[1:], values[1:]) if h.strip().lower() in props]
                return (sum(a == b for a, b in pairs), -sum(a != b for a, b in pairs))
            best = max(map(score, candidates))
            candidates = [d for d in candidates if score(d) == best]
            if len(candidates) > 1:
                # CSV has no page IDs. Indistinguishable source rows have no distinct
                # semantic association; keep every original page, in export order.
                if signatures[tuple(values)] < len(candidates):
                    raise ValueError('Ambiguous duplicate row identity; review exported properties')
                ambiguous_equivalent += 1
        selected = candidates[0]
        mapped.append(selected['id'])
        del remaining[selected['path']]
    if remaining:
        raise ValueError('Unconsumed direct Markdown pages in database folder')
    return mapped, ambiguous_equivalent


def checked_name(name):
    path = PurePosixPath(name)
    if not name or path.is_absolute() or '..' in path.parts or '\\' in name or '\x00' in name:
        raise ValueError('Unsafe archive path')
    return path.as_posix()


def prepare(source, output, max_document_bytes=None):
    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    entries_dir = output / 'entries'
    entries_dir.mkdir(mode=0o700, exist_ok=True)
    with source.open('rb') as original:
        archive_hash = hashlib.file_digest(original, 'sha256').hexdigest()
    source_hash=archive_hash if max_document_bytes is None else hashlib.sha256((archive_hash+':document-limit:'+str(max_document_bytes)).encode()).hexdigest()
    entries, documents, databases, excluded = [], [], [], []
    with zipfile.ZipFile(source) as archive:
        cleanup=json.loads(archive.read('_notion_cleanup_report.json'))if '_notion_cleanup_report.json'in archive.namelist()else None
        infos = [i for i in archive.infolist() if not i.is_dir()]
        if len(infos) > 10000 or sum(i.file_size for i in infos) > 2 * 1024**3:
            raise ValueError('Source exceeds this reviewed import budget')
        seen = set()
        for index, info in enumerate(infos):
            name = checked_name(info.filename)
            if name in seen or stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError('Duplicate or symbolic-link archive entry')
            seen.add(name)
            if name=='_notion_cleanup_report.json':continue
            if max_document_bytes is not None and PurePosixPath(name).suffix.lower() in DOCUMENT_EXTENSIONS and info.file_size > max_document_bytes:
                # Do not extract/upload excluded payloads. Outer archive and ZIP
                # CRC/size preserve provenance without pretending a file exists.
                excluded.append({'path': name, 'size': info.file_size, 'crc32': format(info.CRC, '08x'), 'reason': 'document_attachment_exceeds_limit'})
                continue
            target = entries_dir / f'{index:05d}.bin'
            digest = hashlib.sha256()
            with archive.open(info) as reader, target.open('wb') as writer:
                while chunk := reader.read(1024 * 1024):
                    digest.update(chunk)
                    writer.write(chunk)
            target.chmod(0o600)
            entry = {'path': name, 'size': info.file_size, 'sha256': digest.hexdigest(), 'blob': 'entries/' + target.name}
            entries.append(entry)
            if name.lower().endswith(('.md','.html')):
                text = target.read_text(encoding='utf-8-sig')
                first = text.splitlines()[0] if text else ''
                match = re.search(r' ([0-9a-f]{32})\.(?:md|html)$', name, re.I)
                documents.append({'path': name, 'id': str(uuid.UUID(match[1])) if match else stable_id(source_hash, name),
                                  'title': first[2:] if first.startswith('# ') else file_title(name), 'text': text})
                if name.lower().endswith('.html'):
                    from notion_html import metadata as html_metadata
                    title,properties=html_metadata(text)
                    documents[-1].update(title=title or file_title(name),html=text,htmlProperties=properties,text='# '+(title or file_title(name))+'\n\n'+'\n'.join(k+': '+v['text']for k,v in properties.items()))
        html_export=any(d.get('html')is not None for d in documents)
        for entry in ([] if html_export else entries):
            name = entry['path']
            if not name.lower().endswith('_all.csv'):
                continue
            rows = list(csv.reader(io.StringIO((output / entry['blob']).read_text(encoding='utf-8-sig'))))
            folder = str(PurePosixPath(name).parent / file_title(name))
            direct = [d for d in documents if str(PurePosixPath(d['path']).parent) == folder]
            mapping, equivalent = map_rows(rows[0], rows[1:], direct)
            match = re.search(r' ([0-9a-f]{32})_all\.csv$', name, re.I)
            if not match:
                raise ValueError('Complete database export lacks a stable source identity')
            databases.append({'path': name, 'alias': name.removesuffix('_all.csv') + '.csv', 'folder': folder,
                              'id': str(uuid.UUID(match[1])), 'title': file_title(name), 'headers': rows[0],
                              'rows': rows[1:], 'rowPageIds': mapping, 'equivalentRowAssignments': equivalent,
                              'csv': (output / entry['blob']).read_text(encoding='utf-8-sig')})
        missing_bodies=[]
        if html_export:
            from notion_html import build_databases
            databases,missing_bodies=build_databases(entries,documents,output,stable_id,source_hash,normalize)
        if cleanup:
            recorded=cleanup.get('includedSHA256',{})
            if set(recorded)!={e['path']for e in entries}:raise ValueError('Clean bundle file inventory differs from its receipt')
            if any(recorded[e['path']]!=e['sha256']for e in entries):raise ValueError('Clean bundle source hash differs from its receipt')
            excluded_names={e['path']for e in cleanup.get('excludedEntries',[])}
            if excluded_names&set(recorded):raise ValueError('Clean bundle includes a supposedly excluded attachment')
            limit=cleanup.get('policy',{}).get('maxAttachmentBytes')
            if not isinstance(limit,int)or limit<0:raise ValueError('Clean bundle has no valid attachment policy')
            if any(e['size']>limit and PurePosixPath(e['path']).suffix.lower()not in {'.html','.md','.csv'}for e in entries):raise ValueError('Clean bundle violates its attachment-size policy')
    ids = [d['id'] for d in documents] + [d['id'] for d in databases]
    if len(ids) != len(set(ids)):
        raise ValueError('Repeated page/database source UUID')
    manifest = {'version': 1, 'sourceHash': source_hash, 'sourceBytes': source.stat().st_size,
                'rootId': stable_id(source_hash, 'import-root'), 'filesIndexId': stable_id(source_hash, 'original-files'),
                'transactionId': 'notion:' + source_hash + ':v1', 'entries': entries,
                'documents': documents, 'databases': databases,
                'counts': {'files': len(entries), 'markdown': len(documents), 'databases': len(databases),
                           'databaseRows': sum(len(d['rows']) for d in databases),
                           'equivalentRowAssignments': sum(d['equivalentRowAssignments'] for d in databases)}}
    if max_document_bytes is not None:
        manifest['archiveHash']=archive_hash
        manifest['attachmentPolicy'] = {'maxDocumentBytes': max_document_bytes, 'documentExtensions': sorted(DOCUMENT_EXTENSIONS)}
        manifest['excludedEntries'] = excluded
        manifest['counts'].update(excludedFiles=len(excluded), excludedBytes=sum(e['size'] for e in excluded))
    if html_export:
        manifest.update(sourceFormat='notion_html_csv',sourceBodyMissing=missing_bodies)
        manifest['counts'].update(html=sum(e['path'].endswith('.html')for e in entries),sourceBodiesMissing=len(missing_bodies))
    if cleanup:
        manifest['cleanupProvenance']={k:v for k,v in cleanup.items()if k!='includedSHA256'}
        manifest['excludedEntries']=cleanup['excludedEntries']+manifest.get('excludedEntries',[])
        manifest['attachmentPolicy']=cleanup['policy']
        manifest['counts'].update(excludedFiles=len(manifest['excludedEntries']),excludedBytes=sum(e['size']for e in manifest['excludedEntries']))
    target = output / 'manifest.private.json'
    target.write_text(json.dumps(manifest, ensure_ascii=False) + '\n')
    target.chmod(0o600)
    return manifest['counts']


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--max-document-bytes', type=int)
    args = parser.parse_args()
    if args.max_document_bytes is not None and args.max_document_bytes < 0:
        parser.error('--max-document-bytes must be non-negative')
    print(json.dumps(prepare(args.source, args.output, args.max_document_bytes)))
