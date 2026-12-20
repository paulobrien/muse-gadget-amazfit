"""Offline checks for the button deployment's setup client."""
import hashlib
import io
import json
import unittest
from unittest.mock import patch
import setup_relay as setup


class SetupTest(unittest.TestCase):
    base = 'https://relay.example.workers.dev'
    admin = 'ab' * 32
    key = admin + 'cd' * 32

    def test_origin(self):
        self.assertEqual(setup.origin(self.base + '/'), self.base)
        for address in ('http://relay.example.workers.dev', self.base + '/admin',
                        self.base + '.example.org', self.base + '?x', self.base + '@example.org'):
            with self.assertRaises(ValueError):
                setup.origin(address)

    @patch('urllib.request.build_opener')
    def test_wrong_owner(self, opener):
        def wrong(*args, **kwargs):
            return io.BytesIO(b'{"service":"muse-watch-relay","owner":"wrong"}')
        opener.return_value.open.side_effect = wrong
        with self.assertRaises(ValueError):
            setup.connect(self.base, self.key)
        opener.return_value.open.assert_called_once_with(self.base + '/health', timeout=12)

    @patch('urllib.request.build_opener')
    def test_approval(self, opener):
        health = dict(service='muse-watch-relay', owner=hashlib.sha256(self.admin.encode()).hexdigest())
        opener.return_value.open.side_effect = [
            io.BytesIO(json.dumps(health).encode()), io.BytesIO(b'{"linked":false}')]
        client = setup.connect(self.base, self.key)
        self.assertFalse(client('check', {})['linked'])
        check, admin = opener.return_value.open.call_args_list
        self.assertEqual(check.args[0], self.base + '/health')
        req = admin.args[0]
        self.assertEqual(req.full_url, self.base + '/admin/check')
        self.assertEqual(req.get_header('Authorization'), 'Bearer ' + self.admin)
        self.assertEqual(req.data, b'{}')
        for call in opener.call_args_list:
            self.assertIsNone(call.args[0]().redirect_request(None))
