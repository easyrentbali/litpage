import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('pipeline',Path(__file__).resolve().parents[1]/'notion_pipeline.py')
pipeline=importlib.util.module_from_spec(spec);spec.loader.exec_module(pipeline)


class PipelineTests(unittest.TestCase):
    def test_other_archive_cannot_reuse_an_existing_import_operation(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);prepared=root/'prepared';prepared.mkdir();archive=root/'different.zip';archive.write_bytes(b'other archive')
            (prepared/'manifest.private.json').write_text(json.dumps({'sourceHash':'a'*64}))
            args=argparse.Namespace(work_dir=root,archive=archive)
            with patch.object(pipeline.subprocess,'run',side_effect=AssertionError('Must not touch a volume')):
                with self.assertRaisesRegex(ValueError,'another archive'):pipeline.pipeline(args)

    def test_failure_retains_private_stage_log_without_replaying_the_command(self):
        with tempfile.TemporaryDirectory() as directory:
            log=Path(directory)/'stage.log'
            with self.assertRaisesRegex(RuntimeError,'Stage failed'):
                pipeline.run([sys.executable,'-c','print("synthetic private marker");raise SystemExit(3)'],log)
            self.assertEqual(log.stat().st_mode&0o777,0o600)
            self.assertIn('synthetic private marker',log.read_text())

    def test_existing_target_is_verified_before_any_container_or_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);prepared=root/'prepared';prepared.mkdir()
            (prepared/'manifest.private.json').write_text(json.dumps({'sourceHash':'a'*64}))
            args=argparse.Namespace(work_dir=root,archive=None,reference_dir=None,capture=False,volume='misspelled-volume')
            with patch.object(pipeline.subprocess,'run',side_effect=pipeline.subprocess.CalledProcessError(1,'volume inspect'))as run:
                with self.assertRaises(pipeline.subprocess.CalledProcessError):pipeline.pipeline(args)
            self.assertEqual(run.call_count,1)
            self.assertEqual(run.call_args.args[0][-3:],['volume','inspect','misspelled-volume'])


if __name__=='__main__':unittest.main()
