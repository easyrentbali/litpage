import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('capture',Path(__file__).resolve().parents[1]/'notion_capture.py')
capture=importlib.util.module_from_spec(spec);spec.loader.exec_module(capture)


class CaptureTests(unittest.TestCase):
    def test_cached_snapshot_traverses_nested_blocks_without_network_or_token_disclosure(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/'prepared';source.mkdir();reference=root/'reference'
            page='11111111-1111-1111-1111-111111111111';child='22222222-2222-2222-2222-222222222222'
            manifest={'sourceHash':'a'*64,'databases':[], 'documents':[{'id':page,'path':'Page '+page.replace('-','')+'.md'}]}
            capture.private_json(source/'manifest.private.json',manifest)
            capture.private_json(reference/'pages'/(page+'.private.json'),{'id':page})
            capture.private_json(reference/'blocks'/(page+'.private.json'),{'id':page,'results':[{'id':child,'type':'paragraph','has_children':True}]})
            capture.private_json(reference/'blocks'/(child+'.private.json'),{'id':child,'results':[]})
            with patch.object(capture,'urlopen',side_effect=AssertionError('Unexpected request')):
                result=capture.Capture(source,reference,'secret-never-serialized').run()
            self.assertEqual(result['requests'],0);self.assertEqual(result['containers'],2)
            report=(reference/'snapshot.private.json').read_text()
            self.assertNotIn('secret-never-serialized',report)
            self.assertEqual((reference/'snapshot.private.json').stat().st_mode&0o777,0o600)

    def test_endpoint_and_budget_guards_prevent_unbounded_or_wrong_service_reads(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);capture.private_json(root/'manifest.private.json',{'databases':[],'documents':[]})
            client=capture.Capture(root,root/'reference','secret',budget=0)
            with self.assertRaises(ValueError):client.request('https://attacker.invalid')
            with self.assertRaises(RuntimeError):client.request('pages/11111111-1111-1111-1111-111111111111')

    def test_paginated_capture_records_all_children_and_unavailable_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/'source';source.mkdir();reference=root/'ref'
            page='11111111-1111-1111-1111-111111111111'
            capture.private_json(source/'manifest.private.json',{'sourceHash':'a'*64,'databases':[], 'documents':[{'id':page,'path':'Page '+page.replace('-','')+'.md'}]})
            replies=[None,{'results':[{'id':'one','type':'paragraph'}],'has_more':True,'next_cursor':'next'}, {'results':[{'id':'two','type':'paragraph'}],'has_more':False}]
            with patch.object(capture.Capture,'request',side_effect=replies)as request:
                result=capture.Capture(source,reference,'secret').run()
            self.assertEqual(result['pages'],0)
            self.assertEqual(len(json.loads((reference/'blocks'/(page+'.private.json')).read_text())['results']),2)
            self.assertIn('start_cursor=next',request.call_args_list[-1].args[0])


if __name__=='__main__':unittest.main()
