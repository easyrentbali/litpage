import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('litpage_route', Path(__file__).resolve().parents[1] / 'cloudflare_route.py')
route = importlib.util.module_from_spec(spec)
spec.loader.exec_module(route)


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.config = {'originRequest': {'connectTimeout': 30}, 'ingress': [
            {'hostname': 'erpnext-trial.easyrentbali.com', 'service': 'http://127.0.0.1:18080', 'originRequest': {'http2Origin': False}},
            {'hostname': 'odoo-trial.easyrentbali.com', 'service': 'http://127.0.0.1:18069'},
            {'service': 'http_status:404'}]}

    def test_preserves_all_existing_routes_options_and_original_input(self):
        original = copy.deepcopy(self.config)
        result = route.with_litpage(self.config)
        self.assertEqual(self.config, original)
        self.assertEqual(result['originRequest'], original['originRequest'])
        self.assertEqual(result['ingress'][:-2], original['ingress'][:-1])
        self.assertEqual(result['ingress'][-2], {'hostname': route.HOST, 'service': route.SERVICE})
        self.assertEqual(result['ingress'][-1], original['ingress'][-1])

    def test_repeat_reuses_exact_route(self):
        once = route.with_litpage(self.config)
        self.assertEqual(route.with_litpage(once), once)

    def test_conflicting_route_is_rejected(self):
        self.config['ingress'].insert(0, {'hostname': route.HOST, 'service': 'http://other:1234'})
        with self.assertRaisesRegex(ValueError, 'differs'):
            route.with_litpage(self.config)

    def test_unexpected_catchall_is_rejected(self):
        self.config['ingress'][-1] = {'service': 'http://other:1234'}
        with self.assertRaisesRegex(ValueError, 'terminal 404'):
            route.with_litpage(self.config)


if __name__ == '__main__':
    unittest.main()
