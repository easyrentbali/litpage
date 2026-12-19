"""Build a clean Notion ZIP from verified HTTP ranges, without large attachments."""
import argparse
import concurrent.futures
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import struct
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import zipfile
import zlib

PAGE_FORMATS={'.html','.md','.csv'}


def private_json(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,ensure_ascii=False)+'\n');temporary.chmod(0o600);temporary.replace(path)


class RemoteZip:
    def __init__(self,url,work,source_url):
        self.url,self.work,self.source_url=url,work,source_url
        work.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.size=None;self.requests=0

    def request(self,start,end):
        last=None
        for attempt in range(3):
            try:
                self.requests+=1
                with urlopen(Request(self.url,headers={'Range':f'bytes={start}-{end}','User-Agent':'Mozilla/5.0','Referer':self.source_url}),timeout=40)as response:
                    match=re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)',response.headers.get('Content-Range',''))
                    if response.status!=206 or not match or int(match[1])!=start or int(match[2])!=end:raise ValueError('Source range response differs')
                    total=int(match[3])
                    if total>2*1024**3 or(self.size is not None and self.size!=total):raise ValueError('Source size changed or exceeds bound')
                    self.size=total;data=response.read(end-start+2)
                    if len(data)!=end-start+1:raise ValueError('Incomplete source range')
                    return data
            except (OSError,ValueError)as error:
                last=error
                if attempt<2:time.sleep(2*(attempt+1))
        raise RuntimeError('Source range unavailable after bounded retries')from last

    def read(self,start,end):
        cache=self.work/f'range-{start}-{end}.bin'
        if cache.exists()and cache.stat().st_size==end-start+1:return cache.read_bytes()
        # Reuse completed ranges/partial sequential bytes of this exact source.
        sequential=self.work/'source.zip.part'
        if sequential.exists()and sequential.stat().st_size>end:
            with sequential.open('rb')as reader:reader.seek(start);return reader.read(end-start+1)
        chunk=8*1024*1024
        parts=[self.work/'download-parts'/f'{index:04d}.bin'for index in range(start//chunk,end//chunk+1)]
        if all(p.exists()for p in parts):
            combined=b''.join(p.read_bytes()for p in parts);offset=start%chunk;data=combined[offset:offset+end-start+1]
            if len(data)==end-start+1:return data
        data=self.request(start,end);cache.write_bytes(data);cache.chmod(0o600);return data

    def directory(self):
        saved=self.work/'remote-source.private.json'
        if saved.exists():self.size=json.loads(saved.read_text())['bytes']
        if self.size is None:
            with urlopen(Request(self.url,method='HEAD',headers={'User-Agent':'Mozilla/5.0','Referer':self.source_url}),timeout=30)as response:self.size=int(response.headers['Content-Length'])
            if self.size>2*1024**3:raise ValueError('Source exceeds 2 GiB')
            private_json(saved,{'bytes':self.size,'sourceURL':self.source_url})
        length=min(self.size,1024*1024);start=self.size-length
        tail=self.work/'zip-tail.private.bin'
        if tail.exists()and tail.stat().st_size==length:data=tail.read_bytes()
        else:data=self.read(start,self.size-1);tail.write_bytes(data);tail.chmod(0o600)
        # zipfile adjusts offsets for a directory-only buffer. Restore the
        # absolute source offsets explicitly; no untrusted extraction occurs.
        archive=zipfile.ZipFile(io.BytesIO(data));infos=archive.infolist()
        if len(infos)>10000 or sum(i.file_size for i in infos)>2*1024**3:raise ValueError('ZIP expansion exceeds reviewed bound')
        for info in infos:info.header_offset+=start
        return infos,hashlib.sha256(data).hexdigest()


def safe_name(name):
    path=PurePosixPath(name)
    if path.is_absolute()or'..'in path.parts or'\\'in name or'\x00'in name:raise ValueError('Unsafe source archive path')
    return path.as_posix()


def clean(source_url,work,output,limit=1000000):
    if not output.parent.exists():output.parent.mkdir(parents=True,mode=0o700)
    page=work/'download-page.private.html'
    work.mkdir(parents=True,exist_ok=True,mode=0o700)
    if not page.exists():
        with urlopen(Request(source_url,headers={'User-Agent':'Mozilla/5.0'}),timeout=30)as response:data=response.read(2*1024*1024)
        page.write_bytes(data);page.chmod(0o600)
    match=re.search(r'downloadDirect\("(https://[^"<>]+\.zip)"',page.read_text())
    if not match:raise ValueError('Source page has no direct ZIP download')
    direct=match[1];host=urlsplit(direct).hostname or''
    if not host.endswith('.filenowsv.com'):raise ValueError('Unexpected file-host origin')
    remote=RemoteZip(direct,work,source_url);infos,tail_hash=remote.directory()
    ordered=sorted(infos,key=lambda i:i.header_offset);seen=set();included=[];excluded=[]
    for i,info in enumerate(ordered):
        name=safe_name(info.filename)
        if name in seen:raise ValueError('Duplicate source entry')
        seen.add(name)
        if info.is_dir():continue
        if (info.external_attr>>16)&0o170000==0o120000:raise ValueError('Source symlink entry')
        entry={'path':name,'size':info.file_size,'crc32':format(info.CRC,'08x')}
        if info.file_size>limit and PurePosixPath(name).suffix.lower()not in PAGE_FORMATS:
            excluded.append({**entry,'reason':'attachment_exceeds_limit'});continue
        end=ordered[i+1].header_offset-1 if i+1<len(ordered)else remote.size-23
        included.append((info,end))
    # Coalesce adjacent retained entries, bounded to 2 MiB with at most 32 KiB
    # extra gap. Never fetch an excluded large payload merely to join requests.
    groups=[]
    for info,end in included:
        if groups and info.header_offset-groups[-1][1]<=32768 and end-groups[-1][0]<2*1024*1024:
            groups[-1][1]=end;groups[-1][2].append(info)
        else:groups.append([info.header_offset,end,[info]])
    contents={}
    def fetch(group):
        start,end,entries=group;raw=remote.read(start,min(end,remote.size-1));result=[]
        for info in entries:
            offset=info.header_offset-start;header=struct.unpack('<4s5H3L2H',raw[offset:offset+30])
            if header[0]!=b'PK\x03\x04':raise ValueError('Invalid local ZIP header')
            local_name=raw[offset+30:offset+30+header[-2]].decode('utf-8')
            if local_name!=info.filename or header[3]!=info.compress_type or header[2]&1:raise ValueError('Local ZIP identity/compression differs or is encrypted')
            begin=offset+30+header[-2]+header[-1];compressed=raw[begin:begin+info.compress_size]
            if info.compress_type==0:data=compressed
            elif info.compress_type==8:
                inflater=zlib.decompressobj(-15);data=inflater.decompress(compressed,info.file_size+1)
                if inflater.unconsumed_tail or not inflater.eof:raise ValueError('Incomplete or oversized deflate entry')
            else:raise ValueError('Unsupported ZIP compression')
            if len(data)!=info.file_size or zlib.crc32(data)&0xffffffff!=info.CRC:raise ValueError('Source entry CRC/size mismatch')
            result.append((info.filename,data))
        return result
    with concurrent.futures.ThreadPoolExecutor(max_workers=2)as pool:
        for group in pool.map(fetch,groups):contents.update(group)
    report={'version':1,'sourceURL':source_url,'sourceArchiveBytes':remote.size,'sourceDirectoryTailSHA256':tail_hash,
        'policy':{'maxAttachmentBytes':limit,'pageFormatsAlwaysRetained':sorted(PAGE_FORMATS)},'excludedEntries':excluded,
        'includedFiles':len(contents),'includedSHA256':{name:hashlib.sha256(data).hexdigest()for name,data in contents.items()},
        'verification':'Every included entry has exact source size/CRC and SHA256; full remote archive SHA256 is not claimed.'}
    temporary=output.with_suffix('.zip.part')
    with zipfile.ZipFile(temporary,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6)as archive:
        for info,_ in included:
            archive.writestr(info.filename,contents[info.filename])
        archive.writestr('_notion_cleanup_report.json',json.dumps(report,ensure_ascii=False,indent=2))
    temporary.chmod(0o600)
    with zipfile.ZipFile(temporary)as archive:
        if archive.testzip()is not None:raise ValueError('Clean ZIP verification failed')
    temporary.replace(output);private_json(work/'cleanup-report.private.json',report)
    with output.open('rb')as reader:digest=hashlib.file_digest(reader,'sha256').hexdigest()
    return {'output':str(output),'sha256':digest,'includedFiles':len(contents),'excludedFiles':len(excluded),
            'includedBytes':sum(len(v)for v in contents.values()),'excludedBytes':sum(e['size']for e in excluded),'rangeRequests':remote.requests}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-url',required=True);parser.add_argument('--work-dir',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--max-attachment-bytes',type=int,default=1000000)
    args=parser.parse_args()
    if args.max_attachment_bytes<0:parser.error('Attachment limit must be non-negative')
    print(json.dumps(clean(args.source_url,args.work_dir,args.output,args.max_attachment_bytes)))
