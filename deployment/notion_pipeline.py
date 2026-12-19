"""Repeatable Notion import/enrichment. Dry-run by default; never replaces a root."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
DOCKER = ROOT / 'bin/docker'


def run(args, log):
    with log.open('w') as output:
        log.chmod(0o600)
        result = subprocess.run(args, stdout=output, stderr=subprocess.STDOUT, timeout=600)
    if result.returncode:
        raise RuntimeError(f'Stage failed; inspect private log: {log}')
    text = log.read_text().strip().splitlines()
    return json.loads(text[-1]) if text else {}


def pipeline(args):
    work = args.work_dir.resolve()
    work.mkdir(parents=True, exist_ok=True, mode=0o700)
    prepared = work / 'prepared'
    if args.archive:
        with args.archive.open('rb') as archive:
            digest = hashlib.file_digest(archive, 'sha256').hexdigest()
        if (prepared / 'manifest.private.json').exists():
            prior=json.loads((prepared / 'manifest.private.json').read_text())
            if prior.get('archiveHash',prior['sourceHash']) != digest:
                raise ValueError('Work directory belongs to another archive; use a distinct operation directory')
            if not prior.get('cleanupProvenance') and prior.get('attachmentPolicy',{}).get('maxDocumentBytes') != getattr(args,'max_document_bytes',None):
                raise ValueError('Prepared attachment policy differs; preserve this operation and use a distinct directory')
        else:
            policy=['--max-document-bytes',str(args.max_document_bytes)] if getattr(args,'max_document_bytes',None) is not None else []
            run([sys.executable, str(ROOT / 'notion_prepare.py'), str(args.archive.resolve()), str(prepared),*policy], work / 'prepare.private.log')
    manifest = json.loads((prepared / 'manifest.private.json').read_text())
    reference = args.reference_dir.resolve() if args.reference_dir else work / 'notion-reference'
    if args.capture:
        run([sys.executable, str(ROOT / 'notion_capture.py'), '--source-dir', str(prepared),
             '--reference-dir', str(reference), '--env-file', str(args.env_file), '--resolve-media'], work / 'capture.private.log')
    # Refuse a typo that would silently create a different empty target volume.
    subprocess.run([str(DOCKER), 'volume', 'inspect', args.volume], stdout=subprocess.DEVNULL, check=True)
    image = json.loads((ROOT / 'deployment-manifest.json').read_text())['image_id']
    command = [str(DOCKER), 'run', '--rm', '--network', 'none', '--memory', '1g', '--cpus', '2',
               '-e', 'NC_DATA_DIR=/data', '-e', 'NC_AI_PROVIDER=none', '-e', 'NC_BOOTSTRAP_EMAIL=' + args.owner_email,
               '-v', args.volume + ':/data', '-v', str(prepared) + ':/import:ro',
               '-v', str(ROOT) + ':/importer:ro']
    if reference.exists():
        command += ['-v', str(reference) + ':/reference:ro']
    stages = {}
    if args.apply:
        backup = work / ('backup-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
        backup.mkdir(mode=0o700)
        stages['backup'] = run(command + ['-v', str(backup) + ':/backup', '--entrypoint', 'node', image,
                                         '/importer/notion_backup.mjs', '--output', '/backup'], work / 'backup.private.log')
    def native(script, options=(), apply=False):
        return run(command + ['--entrypoint', 'node', image, '/importer/' + script, '--source-dir', '/import',
                              *options, *(['--apply'] if apply else [])], work / (script + '.private.log'))
    stages['import'] = native('notion_import.mjs', ['--base-url', args.base_url], args.apply)
    if args.apply:
        if not (prepared / 'previews.private.json').exists():
            run([sys.executable, str(ROOT / 'notion_previews.py'), str(prepared)], work / 'previews-prepare.private.log')
        stages['previews'] = native('notion_previews.mjs', ['--base-url', args.base_url])
    # Enrichment needs a committed base. On a fresh dry-run, report pending stages
    # explicitly instead of pretending that native fidelity has been verified.
    committed = args.apply or subprocess.run(command + ['--entrypoint', 'node', image, '-e',
        'const fs=require("fs");process.exit(fs.existsSync("/data/import-operations/' + manifest['sourceHash'] + '/checkpoint.private.json")?0:1)'],
        stdout=subprocess.DEVNULL).returncode == 0
    if committed and manifest.get('sourceFormat')=='notion_html_csv':
        stages['views']=native('notion_views.mjs',['--base-url',args.base_url],args.apply)
        stages['fidelity']={'status':'from_exported_html','note':'Native types/colors and exported linked-view membership, column order and covers come from supplied HTML. Original saved filter rules/history and unmapped user identities are not invented.'}
        if args.apply:stages['reconciliation']=native('notion_verify.mjs',['--base-url',args.base_url])
    elif committed and reference.exists():
        options = ['--reference-dir', '/reference', '--base-url', args.base_url]
        stages['properties'] = native('notion_fidelity.mjs', options, args.apply)
        stages['bodies'] = native('notion_bodies.mjs', options, args.apply)
        if args.apply:
            stages['reconciliation'] = native('notion_verify.mjs', ['--reference-dir', '/reference','--base-url',args.base_url])
    else:
        stages['fidelity'] = {'status': 'pending', 'reason': 'A committed base and offline reference snapshot are required'}
    report = {'sourceHash': manifest['sourceHash'], 'applied': args.apply, 'stages': stages,
              'perfectParity': False, 'note': 'Notion view definitions/history/permissions and absent source files require explicit qualification.'}
    path = work / 'pipeline-report.private.json'
    path.write_text(json.dumps(report, indent=2) + '\n'); path.chmod(0o600)
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--reference-dir', type=Path)
    parser.add_argument('--volume', required=True)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--owner-email', required=True)
    parser.add_argument('--capture', action='store_true')
    parser.add_argument('--env-file', type=Path, default=Path('/home/it03/.env'))
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--max-document-bytes',type=int,help='Exclude document attachments larger than this byte limit; page Markdown/CSV and images remain included')
    args=parser.parse_args()
    args.work_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
    status_path=args.work_dir/'pipeline-status.private.json'
    def status(value):
        temporary=status_path.with_suffix('.tmp')
        temporary.write_text(json.dumps(value)+'\n');temporary.chmod(0o600);temporary.replace(status_path)
    status({'status':'running','apply':args.apply,'startedAt':datetime.now(timezone.utc).isoformat()})
    try:
        report=pipeline(args)
    except Exception:
        status({'status':'failed','apply':args.apply,'note':'Inspect stage logs and exact-operation readback before retry. No automatic rollback or root replacement.'})
        raise
    status({'status':'passed','apply':args.apply,'sourceHash':report['sourceHash']})
    print(json.dumps(report))
