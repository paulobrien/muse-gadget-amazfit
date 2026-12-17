import unittest
import base64
import math
import struct
from unittest.mock import patch
from server import ask, turn, decode, encode, tls, frames, LIMIT, Reply, Full


class Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.pcm = b''.join(struct.pack('<h', int(12000*math.sin(i*0.12))) for i in range(24000))
        self.data = encode(self.pcm)
        self.d = dict(api_url_v2='', noise_host='', node_id='dummy', access_token='test',
                      refresh_token='test', vm_id='chosen')
        self.payload = dict(audio=base64.b64encode(self.data).decode(), device=self.d)

    async def test_roundtrip(self):
        tls.client_context()
        decoded = decode(self.data)
        self.assertEqual(len(decoded), len(self.pcm))
        self.assertGreater(max(struct.unpack('<24000h', decoded)), 8000)
        self.assertEqual([len(p) async for p in frames(decoded)], [1920]*25)
        for bad in (b'', self.data[:-1], self.data*12, bytes(330)):
            with self.assertRaises(ValueError):
                decode(bad)
        with self.assertRaises(Full):
            Reply().write(bytes(LIMIT + 10))

    @patch('server.muse_api.fetch_vms_with_status')
    @patch('server.muse_api.refresh_device_token')
    def test_rotation(self, refresh, fetch):
        fetch.return_value = ([], 401)
        refresh.return_value = (dict(access_token='a', refresh_token='b'), 200)
        self.assertEqual(turn(self.payload), dict(rotate=refresh.return_value[0]))
        fetch.return_value = ([dict(vm_id='wrong')], 200)
        self.assertEqual(turn(self.payload)['error'], 'Check Muse VM')

    @patch('server.muse_api.fetch_vms_with_status')
    @patch('server.LinkSession.run')
    @patch('server.LinkSession.wait_transport_ready')
    @patch('server.VoiceCall.run')
    def test_reply(self, call, ready, link, fetch):
        fetch.return_value = ([dict(vm_id='chosen', vm_auth_token='test')], 200)
        async def fake(source, output):
            async for frame in source:
                output.write(frame)
        call.side_effect = fake
        result = turn(self.payload)
        self.assertEqual(result['ms'], 1000, result.get('error'))
        self.assertEqual(len(decode(base64.b64decode(result['audio']))), 48000)


if __name__ == '__main__':
    unittest.main()
