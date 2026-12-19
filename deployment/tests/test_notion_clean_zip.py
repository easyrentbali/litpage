import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import struct
import unittest
from unittest.mock import patch
import zipfile

spec=importlib.util.spec_from_file_location('clean_zip',Path(__file__).resolve().parents[1]/'notion_clean_zip.py')
cleaner=importlib.util.module_from_spec(spec);spec.loader.exec_module(cleaner)


class CleanerTests(unittest.TestCase):
    def source(self,files):
        buffer=io.BytesIO()
        with zipfile.ZipFile(buffer,'w',compression=zipfile.ZIP_DEFLATED)as archive:
            for name,data in files.items():archive.writestr(name,data)
        return buffer.getvalue()

    def fake(self,data,corrupt=False):
        class Source:
            def __init__(self,*args):self.size=len(data);self.requests=0
            def directory(self):return zipfile.ZipFile(io.BytesIO(data)).infolist(),hashlib.sha256(data).hexdigest()
            def read(self,start,end):
                value=bytearray(data[start:end+1])
                if corrupt:
                    header=struct.unpack('<4s5H3L2H',value[:30]);value[30+header[-2]+header[-1]]^=1
                return bytes(value)
        return Source

    def test_clean_package_retains_pages_and_boundary_attachments_with_exact_hashes(self):
        files={'Page.html':b'<h1>page text longer than limit</h1>','Page.md':b'# Markdown longer than limit','Rows.csv':b'Name,Status\nExample,Open\n','photo.png':b'1234567890','large.mp4':b'x'*11,'word.docx':b'y'*11}
        data=self.source(files)
        with tempfile.TemporaryDirectory()as directory:
            root=Path(directory);(root/'download-page.private.html').write_text('downloadDirect("https://example.filenowsv.com/source.zip")')
            with patch.object(cleaner,'RemoteZip',self.fake(data)):
                result=cleaner.clean('https://d.kuku.lu/synthetic',root,root/'clean.zip',10)
            self.assertEqual(result['excludedFiles'],2);self.assertEqual(result['includedFiles'],4)
            with zipfile.ZipFile(root/'clean.zip')as archive:
                report=json.loads(archive.read('_notion_cleanup_report.json'))
                for name in ['Page.html','Page.md','Rows.csv','photo.png']:
                    self.assertEqual(archive.read(name),files[name]);self.assertEqual(report['includedSHA256'][name],hashlib.sha256(files[name]).hexdigest())
                self.assertNotIn('large.mp4',archive.namelist());self.assertIsNone(archive.testzip())
            self.assertEqual((root/'clean.zip').stat().st_mode&0o777,0o600)

    def test_corrupt_source_and_unsafe_names_do_not_publish_output(self):
        for files,corrupt in [({'bad.txt':b'test payload'},True),({'../unsafe.md':b'# Page'},False)]:
            with self.subTest(corrupt=corrupt),tempfile.TemporaryDirectory()as directory:
                root=Path(directory);(root/'download-page.private.html').write_text('downloadDirect("https://example.filenowsv.com/source.zip")')
                with patch.object(cleaner,'RemoteZip',self.fake(self.source(files),corrupt)):
                    with self.assertRaises((ValueError,zipfile.BadZipFile,cleaner.zlib.error)):cleaner.clean('https://d.kuku.lu/synthetic',root,root/'clean.zip',100)
                self.assertFalse((root/'clean.zip').exists())

    def test_remote_ranges_validate_identity_cache_and_resume_existing_bytes(self):
        data=self.source({'Page.md':b'# page','large.bin':b'x'*1100000})
        class Response(io.BytesIO):
            status=206
            def __init__(self,value,headers):super().__init__(value);self.headers=headers
        def serve(request,timeout):
            match=cleaner.re.fullmatch(r'bytes=(\d+)-(\d+)',request.headers['Range']);start,end=map(int,match.groups())
            return Response(data[start:end+1],{'Content-Range':f'bytes {start}-{end}/{len(data)}'})
        with tempfile.TemporaryDirectory()as directory:
            root=Path(directory);remote=cleaner.RemoteZip('https://example.filenowsv.com/file.zip',root,'https://d.kuku.lu/test');remote.size=len(data)
            with patch.object(cleaner,'urlopen',side_effect=serve)as request:
                self.assertEqual(remote.read(0,99),data[:100]);self.assertEqual(remote.read(0,99),data[:100]);self.assertEqual(request.call_count,1)
                private=root/'remote-source.private.json';private.write_text(json.dumps({'bytes':len(data)}))
                entries,digest=remote.directory();self.assertEqual([e.filename for e in entries],['Page.md','large.bin']);self.assertEqual(entries[0].header_offset,0)
            (root/'source.zip.part').write_bytes(data[:500]);self.assertEqual(remote.read(100,199),data[100:200])
            with patch.object(cleaner,'urlopen',return_value=Response(b'wrong',{'Content-Range':'bytes 2-7/20'})),patch.object(cleaner.time,'sleep'):
                with self.assertRaisesRegex(RuntimeError,'bounded retries'):remote.request(700,704)


if __name__=='__main__':unittest.main()
