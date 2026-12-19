"""Build this fork native source over the reviewed dependency base, without patch overlays."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parent
BASE='sha256:2f7c51882743476b9692cefc9cd77a6401547c6d413fb6ff6852ae0eee6ce4ba'
REVISION='e4b70e01a70f1625a84e8ea7557aa66d2ef007bf'
PATCH=ROOT/'patches/list-alignment.patch'
PATCHES=[PATCH,ROOT/'patches/table-layout.patch',ROOT/'patches/reference-palette.patch']
FILES=['apps/web/src/features/database/views/list/ListView.view.tsx','apps/web/src/features/database/views/list/list.css',
       'apps/web/src/features/database/DatabaseView.tsx','apps/web/src/features/database/views/table/TableView.view.tsx','apps/web/src/styles/base.css']
HELPERS={'patches/table-fit.ts':'apps/web/src/features/database/views/table/table-fit.ts',
         'patches/reference-palette.css':'apps/web/src/styles/reference-palette.css'}


def retain_image(docker,image):
    tag='litpage-trial:retain-'+image.split(':',1)[1][:16]
    existing=subprocess.run([str(docker),'image','inspect',tag,'--format','{{.Id}}'],capture_output=True,text=True)
    if existing.returncode==0:
        if existing.stdout.strip()!=image:raise ValueError('Image retention tag belongs to another image')
    else:
        subprocess.run([str(docker),'tag',image,tag],check=True)
    return tag


def build(source,tag,log):
    subprocess.run(['git','merge-base','--is-ancestor',REVISION,'HEAD'],cwd=source,check=True)
    docker=ROOT/'bin/docker'
    previous=subprocess.run([str(docker),'image','inspect',tag,'--format','{{.Id}}'],capture_output=True,text=True)
    if previous.returncode==0:retain_image(docker,previous.stdout.strip())
    base_tag='litpage-trial:reviewed-base-e4b70e01a70f'
    subprocess.run([str(docker),'tag',BASE,base_tag],check=True)
    if subprocess.check_output([str(docker),'image','inspect',base_tag,'--format','{{.Id}}'],text=True).strip()!=BASE:
        raise ValueError('Base image tag does not resolve to reviewed immutable image')
    # Export only the reviewed original files; never copy credentials, runtime
    # data, browser state or a whole dependency tree into a build context.
    with tempfile.TemporaryDirectory(prefix='litpage-list-build-')as directory:
        context=Path(directory)
        for relative in FILES:
            target=context/relative;target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes((source/relative).read_bytes())
        for helper,target in HELPERS.items():shutil.copyfile(source/target,context/target)
        digest=hashlib.sha256(PATCH.read_bytes()).hexdigest()
        instructions=f'FROM {base_tag}\nWORKDIR /app\n'
        instructions+=''.join(f'COPY {relative} /app/{relative}\n'for relative in [*FILES,*HELPERS.values()])
        instructions+='RUN pnpm --filter @nc/web typecheck && pnpm --filter @nc/web build\n'
        instructions+=f'LABEL org.opencontainers.image.revision="{REVISION}" easyrent.patch.sha256="{digest}"\n'
        (context/'Dockerfile').write_text(instructions)
        with log.open('w')as output:
            subprocess.run([str(docker),'build','--network','none','--tag',tag,str(context)],stdout=output,stderr=subprocess.STDOUT,check=True)
    image=subprocess.check_output([str(docker),'image','inspect',tag,'--format','{{.Id}}'],text=True).strip()
    retained=retain_image(docker,image)
    return {'image':tag,'imageId':image,'upstreamRevision':REVISION,'baseImage':BASE,'patchSHA256':digest,
            'retentionTag':retained,'patches':{p.name:hashlib.sha256(p.read_bytes()).hexdigest()for p in [*PATCHES,*[ROOT/p for p in HELPERS]]}}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--source',type=Path,required=True)
    parser.add_argument('--tag',default='litpage:fork-local');parser.add_argument('--log',type=Path,required=True)
    args=parser.parse_args();print(json.dumps(build(args.source,args.tag,args.log)))
