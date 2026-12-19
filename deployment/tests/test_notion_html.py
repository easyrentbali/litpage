import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('html_metadata',Path(__file__).resolve().parents[1]/'notion_html.py')
html=importlib.util.module_from_spec(spec);spec.loader.exec_module(html)


class HTMLTests(unittest.TestCase):
    def test_source_properties_have_types_options_colors_and_datetime(self):
        source='''<h1 class="page-title">Source &amp; Title</h1><table class="properties"><tr class="property-row property-row-select"><th>Status</th><td><span class="selected-value select-value-color-purple">Ready</span></td></tr><tr class="property-row property-row-date"><th>Due</th><td><time datetime="2026-12-17">Dec 17</time></td></tr></table><div class="page-body"><script>untrusted()</script><p>Visible</p></div>'''
        title,properties=html.metadata(source)
        self.assertEqual(title,'Source & Title');self.assertEqual(properties['Status']['type'],'select')
        self.assertEqual(properties['Status']['options'],[{'name':'Ready','color':'purple'}])
        self.assertEqual(properties['Due']['dates'],['2026-12-17'])
        self.assertNotIn('untrusted()',html.text(html.Tree(source).root))


if __name__=='__main__':unittest.main()
