"""Create bounded local JPEG previews; original manifest entries remain unchanged."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess


def prepare(source):
    path = source / 'manifest.private.json'
    manifest = json.loads(path.read_text())
    folder = source / 'previews'
    folder.mkdir(mode=0o700, exist_ok=True)
    previews = []
    for index, entry in enumerate(manifest['entries']):
        if not entry['path'].lower().endswith('.heic'):
            continue
        target = folder / f'{index:05d}.jpg'
        subprocess.run(['magick', '-limit', 'memory', '128MiB', '-limit', 'map', '256MiB',
                        '-limit', 'disk', '512MiB', str(source / entry['blob']) + '[0]',
                        '-auto-orient', '-quality', '90', str(target)], check=True,
                       capture_output=True, timeout=45)
        target.chmod(0o600)
        with target.open('rb') as preview:
            digest = hashlib.file_digest(preview, 'sha256').hexdigest()
        previews.append({'sourcePath': entry['path'], 'sourceSHA256': entry['sha256'],
                         'blob': 'previews/' + target.name, 'sha256': digest,
                         'size': target.stat().st_size, 'name': Path(entry['path']).stem + '-preview.jpg'})
    output = source / 'previews.private.json'
    output.write_text(json.dumps({'sourceHash': manifest['sourceHash'], 'previews': previews}, ensure_ascii=False) + '\n')
    output.chmod(0o600)
    return len(previews)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    args = parser.parse_args()
    print(json.dumps({'previewsPrepared': prepare(args.source), 'originalsUnchanged': True}))
