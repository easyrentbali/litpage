import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('patched_build',Path(__file__).resolve().parents[1]/'build_patched.py')
build=importlib.util.module_from_spec(spec);spec.loader.exec_module(build)


class ImageRetentionTests(unittest.TestCase):
    def test_missing_reference_retains_image_without_moving_the_build_tag(self):
        image='sha256:'+'a'*64
        with patch.object(build.subprocess,'run',side_effect=[subprocess.CompletedProcess([],1,stdout=''),subprocess.CompletedProcess([],0)])as run:
            tag=build.retain_image('docker',image)
            self.assertEqual(tag,'litpage-trial:retain-'+'a'*16)
            self.assertEqual(run.call_args.args[0],['docker','tag',image,tag])

    def test_collision_preserves_the_existing_reference(self):
        with patch.object(build.subprocess,'run',return_value=subprocess.CompletedProcess([],0,stdout='sha256:other\n'))as run:
            with self.assertRaisesRegex(ValueError,'another image'):build.retain_image('docker','sha256:'+'a'*64)
            self.assertEqual(run.call_count,1)

    def test_matching_reference_requires_no_mutation(self):
        image='sha256:'+'a'*64
        with patch.object(build.subprocess,'run',return_value=subprocess.CompletedProcess([],0,stdout=image+'\n'))as run:
            build.retain_image('docker',image)
            self.assertEqual(run.call_count,1)
