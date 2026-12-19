import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import uuid
import zipfile
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))

spec = importlib.util.spec_from_file_location('notion_prepare', Path(__file__).resolve().parents[1] / 'notion_prepare.py')
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


class MappingTests(unittest.TestCase):
    def test_escaped_link_and_url_normalization(self):
        self.assertEqual(prepare.title_key('Read \\[docs\\] https://example.com/'), 'Read [docs] example.com')
        self.assertEqual(prepare.title_key('[https://example.com/](https://example.com/)'), 'example.com')
        self.assertEqual(prepare.title_key('  '), 'Untitled')

    def test_duplicate_titles_use_source_properties(self):
        docs = [{'path': 'a.md', 'id': 'a', 'title': 'Untitled', 'text': '# Untitled\n\nID: 2\nStatus: Open'},
                {'path': 'b.md', 'id': 'b', 'title': 'Untitled', 'text': '# Untitled\n\nID: 1\nStatus: Closed'}]
        ids, equivalent = prepare.map_rows(['Name', 'ID', 'Status'], [['', '1', 'Closed'], ['', '2', 'Open']], docs)
        self.assertEqual(ids, ['b', 'a'])
        self.assertEqual(equivalent, 0)

    def test_indistinguishable_duplicate_rows_keep_both_source_pages(self):
        docs = [{'path': 'a.md', 'id': 'a', 'title': 'Same', 'text': '# Same'},
                {'path': 'b.md', 'id': 'b', 'title': 'Same', 'text': '# Same'}]
        ids, equivalent = prepare.map_rows(['Name'], [['Same'], ['Same']], docs)
        self.assertEqual(ids, ['a', 'b'])
        self.assertEqual(equivalent, 1)

    def test_ambiguous_nonidentical_rows_fail(self):
        docs = [{'path': 'a.md', 'id': 'a', 'title': 'Same', 'text': '# Same'},
                {'path': 'b.md', 'id': 'b', 'title': 'Same', 'text': '# Same'}]
        with self.assertRaisesRegex(ValueError, 'Ambiguous'):
            prepare.map_rows(['Name', 'Status'], [['Same', 'Open'], ['Same', 'Closed']], docs)

    def test_missing_row_and_leftover_document_fail(self):
        doc = {'path': 'a.md', 'id': 'a', 'title': 'First', 'text': '# First'}
        with self.assertRaisesRegex(ValueError, 'no exact'):
            prepare.map_rows(['Name'], [['Other']], [doc])
        with self.assertRaisesRegex(ValueError, 'Unconsumed'):
            prepare.map_rows(['Name'], [], [doc])

    def test_unsafe_paths_are_rejected(self):
        for path in ['../x', '/absolute', 'a/../../x', 'a\\x', 'x\x00y']:
            with self.subTest(path=path), self.assertRaises(ValueError):
                prepare.checked_name(path)

    def test_full_source_bytes_and_database_mapping(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            database_id = '1' * 32
            row_id = '2' * 32
            source = root / 'source.zip'
            files = {f'Private/Tasks {database_id}.csv': b'Name\nA\n',
                     f'Private/Tasks {database_id}_all.csv': b'Name,Status\nA,Open\n',
                     f'Private/Tasks/A {row_id}.md': b'# A\n\nStatus: Open\n\nBody\n',
                     'Private/Tasks/A/attachment.bin': b'\x00\x01\xff',
                     'Private/Tasks/A/readme.md': b'# Attached documentation\n'}
            with zipfile.ZipFile(source, 'w') as archive:
                for path, content in files.items():
                    archive.writestr(path, content)
            result = prepare.prepare(source, root / 'prepared')
            manifest = json.loads((root / 'prepared/manifest.private.json').read_text())
            self.assertEqual(result['files'], 5)
            self.assertEqual(result['markdown'], 2)
            self.assertEqual(result['databases'], 1)
            self.assertEqual(manifest['databases'][0]['rowPageIds'], [str(uuid.UUID(row_id))])
            for entry in manifest['entries']:
                self.assertEqual((root / 'prepared' / entry['blob']).read_bytes(), files[entry['path']])

    def test_duplicate_archive_paths_fail(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with zipfile.ZipFile(root / 'source.zip', 'w') as archive:
                archive.writestr('same.md', '# A')
                archive.writestr('same.md', '# B')
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                prepare.prepare(root / 'source.zip', root / 'prepared')

    def test_document_limit_is_strict_and_does_not_drop_pages_csv_or_images(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);source=root/'source.zip'
            with zipfile.ZipFile(source,'w')as archive:
                for name,data in {'Page.md':b'# Page','small.pdf':b'x'*10,'large.DOCX':b'x'*11,'photo.png':b'x'*11,'source.csv':b'x'*11}.items():archive.writestr(name,data)
            result=prepare.prepare(source,root/'prepared',10)
            manifest=json.loads((root/'prepared/manifest.private.json').read_text())
            self.assertEqual(result['excludedFiles'],1)
            self.assertEqual({e['path']for e in manifest['entries']},{'Page.md','small.pdf','photo.png','source.csv'})
            self.assertEqual(manifest['excludedEntries'][0]['path'],'large.DOCX')
            self.assertEqual(len(list((root/'prepared/entries').glob('*.bin'))),4)

    def test_html_csv_mapping_uses_source_identity_and_retains_html_only_rows(self):
        with tempfile.TemporaryDirectory()as directory:
            root=Path(directory);db='1'*32;row='2'*32;extra='3'*32
            page=lambda title,body='':f'<h1 class="page-title">{title}</h1><div class="page-body">{body}</div>'
            with zipfile.ZipFile(root/'source.zip','w')as archive:
                archive.writestr(f'Tasks {db}.csv','Name,Status\nExample,Open\nNo body,Closed\n')
                archive.writestr(f'Tasks {db}.html',page('Tasks'))
                archive.writestr(f'Tasks/Example {row}.html',page('Example','<p>Keep body</p>'))
                archive.writestr(f'Tasks/Extra {extra}.html',page('Extra','<p>HTML only</p>'))
            prepare.prepare(root/'source.zip',root/'prepared')
            manifest=json.loads((root/'prepared/manifest.private.json').read_text());database=manifest['databases'][0]
            self.assertEqual(database['sourceCSVRows'],2);self.assertEqual(len(database['rows']),3)
            self.assertEqual(database['rowPageIds'][0],str(uuid.UUID(row)))
            self.assertEqual(database['htmlOnlyRows'],[str(uuid.UUID(extra))]);self.assertEqual(len(manifest['sourceBodyMissing']),1)
            self.assertEqual(manifest['sourceFormat'],'notion_html_csv')
            self.assertNotIn(str(uuid.UUID(db)),[d['id']for d in manifest['documents']])

    def test_clean_bundle_receipt_must_match_bytes_and_exclusion_policy(self):
        import hashlib
        with tempfile.TemporaryDirectory()as directory:
            root=Path(directory);source=root/'source.zip';payload=b'# Page'
            report={'includedSHA256':{'Page.md':hashlib.sha256(payload).hexdigest()},'excludedEntries':[{'path':'large.pdf','size':1000001}],'policy':{'maxAttachmentBytes':1000000}}
            with zipfile.ZipFile(source,'w')as archive:
                archive.writestr('Page.md',payload);archive.writestr('_notion_cleanup_report.json',json.dumps(report))
            prepare.prepare(source,root/'valid')
            manifest=json.loads((root/'valid/manifest.private.json').read_text());self.assertEqual(manifest['counts']['excludedFiles'],1)
            self.assertEqual(len(manifest['entries']),1)
            report['includedSHA256']['Page.md']='f'*64
            with zipfile.ZipFile(root/'bad.zip','w')as archive:
                archive.writestr('Page.md',payload);archive.writestr('_notion_cleanup_report.json',json.dumps(report))
            with self.assertRaisesRegex(ValueError,'hash differs'):prepare.prepare(root/'bad.zip',root/'invalid')


if __name__ == '__main__':
    unittest.main()
