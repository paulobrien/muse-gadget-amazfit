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
        for bad in (b'', self.data[:-1], self.data*32, bytes(330)):
            with self.assertRaises(ValueError):
                decode(bad)
        reply = Reply()
        reply.write(self.pcm)
        self.assertEqual(reply.flush(), 0)
        self.assertEqual(bytes(reply.audio), self.pcm)
        with self.assertRaises(Full):
            Reply().write(bytes(LIMIT + 10))

    async def test_pacing_refuses_dropped_frames_and_invalid_rates(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        reply = Reply()
        gate = Mock(side_effect=[True, False, False])
        reply.call = SimpleNamespace(sent=0, _gated=gate)
        source = frames(self.pcm, reply, 4)
        self.assertEqual(await anext(source), self.pcm[:1920])
        self.assertEqual(gate.call_count, 2)
        # Simulate an input gate racing the SDK send. Don't advance or retry.
        with self.assertRaises(ConnectionError):
            await anext(source)
        self.assertFalse(reply.eof)
        with self.assertRaises(ValueError):
            await anext(frames(self.pcm, reply, 128))

    def test_thirty_seconds_and_recorder_tail(self):
        from audio import MAX_UPLOAD
        self.assertEqual(len(decode(self.data*30)), 30*48000)
        self.assertEqual(len(decode(self.data*31)), 31*48000)
        with self.assertRaises(ValueError):
            decode(self.data*31 + self.data)
        with self.assertRaises(ValueError):
            decode(bytes(MAX_UPLOAD+1))

    async def test_wait_for_input_speech_and_completion(self):
        from types import SimpleNamespace
        from server import Working, ResponseStarted, ResponseDone, InputSuppressed, NORMAL_IDLE, SETTLED_IDLE
        reply = Reply()
        reply.call = SimpleNamespace(idle_timeout=NORMAL_IDLE)
        reply.event(Working(True))
        reply.event(ResponseStarted('a'))
        reply.write(bytes(1920))
        reply.event(ResponseDone('a', 'completed'))
        reply.event(Working(False))
        self.assertEqual(reply.call.idle_timeout, NORMAL_IDLE)
        self.assertEqual(reply.write(self.pcm), 0)
        self.assertEqual(reply.call.idle_timeout, NORMAL_IDLE)
        async for _ in frames(self.pcm, reply):
            pass
        self.assertEqual(reply.call.idle_timeout, SETTLED_IDLE)
        reply.event(Working(True))
        self.assertEqual(reply.call.idle_timeout, NORMAL_IDLE)
        reply.event(ResponseStarted('b'))
        reply.event(ResponseDone('a', 'completed'))
        reply.event(Working(False))
        self.assertEqual(reply.call.idle_timeout, NORMAL_IDLE)
        reply.event(ResponseDone('b', 'cancelled'))
        self.assertEqual(reply.call.idle_timeout, NORMAL_IDLE)
        reply.event(ResponseStarted('c'))
        reply.write(self.pcm)
        reply.event(ResponseDone('c', 'completed'))
        self.assertEqual(reply.call.idle_timeout, SETTLED_IDLE)
        reply.event(InputSuppressed())
        self.assertEqual(reply.call.idle_timeout, NORMAL_IDLE)

    @patch('server.LinkSession.run')
    @patch('server.LinkSession.wait_transport_ready')
    @patch('server.VoiceCall.run')
    async def test_registration_required_before_audio(self, call, ready, link):
        import asyncio
        from server import exchange
        import threading
        transport = threading.Event()
        async def connected(timeout):
            transport.set()
        ready.side_effect = connected
        def blocked(*args):
            self.assertTrue(transport.wait(2))
            return {'error': 'Registration timeout'}
        vm = dict(vm_id='chosen',vm_auth_token='test')
        with patch('server.register', side_effect=blocked):
            result = await asyncio.wait_for(exchange(self.d, vm, self.pcm, {}), 4)
        self.assertEqual(result, {'error': 'Registration timeout'})
        call.assert_not_called()

    def test_control_stays_online_and_expires(self):
        import server
        import threading
        running = threading.Event()
        async def connected(stop):
            running.set()
            await stop.wait()
        vm = dict(vm_id='chosen', vm_auth_token='test')
        with patch('server.LinkSession.run',side_effect=connected) as run, \
                patch('server.LinkSession.wait_transport_ready'), \
                patch('server.LinkSession.wait_registered'):
            try:
                self.assertEqual(server.register(self.d,vm),{'status':'registered'})
                active = server._current
                self.assertTrue(active.worker.is_alive())
                self.assertEqual(server.register(self.d,vm),{'status':'registered'})
                self.assertIs(server._current,active)
                self.assertEqual(server.register(dict(self.d,node_id='other'),vm),{'error':'Busy'})
                self.assertTrue(running.wait(2))
                run.assert_awaited_once()
            finally:
                server._current.until = 0
                server._current.worker.join(3)
            self.assertFalse(active.worker.is_alive())

    @patch('server.muse_api.fetch_vms_with_status')
    @patch('server.LinkSession.run')
    @patch('server.LinkSession.wait_transport_ready')
    @patch('server.LinkSession.wait_registered')
    @patch('server.VoiceCall.run')
    def test_probe(self, call, registered, ready, link, fetch):
        fetch.return_value = ([dict(vm_id='chosen', vm_auth_token='test')], 200)
        result = turn({'probe':True,'device':self.d})
        self.assertEqual(result,{'registered':True,'status':'ready'})
        registered.assert_awaited_once()
        self.assertEqual(ready.await_count,2)
        call.assert_not_called()
        import server
        server._current.worker.join(2)
        registered.side_effect = ValueError('fake-secret')
        result = turn({'probe':True,'device':self.d})
        self.assertEqual(result['stage'],'register')
        self.assertNotIn('fake-secret',str(result))
        server._current.worker.join(2)
        registered.side_effect = None
        call.side_effect = ConnectionError('voice end-call was not acknowledged')
        self.assertEqual(turn(self.payload)['reason'], 'end_call')

    @patch('server.muse_api.fetch_vms_with_status')
    @patch('server.exchange')
    def test_input_speed(self, exchange, fetch):
        fetch.return_value = ([dict(vm_id='chosen', vm_auth_token='test')], 200)
        exchange.return_value = {'error': 'No voice reply'}
        for invalid in (0, True, 1.5, '2', 128):
            result = turn(dict(self.payload, inputSpeed=invalid))
            self.assertEqual(result['error'], 'Invalid input speed')
        exchange.assert_not_awaited()
        for rate in (10, 14, 16, 18):
            result = turn(dict(self.payload, continuous=True, growing=True, replyKbps=rate), lambda p: None)
            self.assertEqual(exchange.await_args.kwargs['kbps'], rate)
            self.assertEqual(result['timings']['replyKbps'], rate)
        for speed in (1, 2, 4, 8, 16, 32, 64):
            turn(dict(self.payload, inputSpeed=speed))
            self.assertEqual(exchange.await_args.args[-1], speed)

    @patch('server.muse_api.fetch_vms_with_status')
    @patch('server.muse_api.refresh_device_token')
    def test_rotation(self, refresh, fetch):
        fetch.return_value = ([], 401)
        refresh.return_value = (dict(access_token='a', refresh_token='b'), 200)
        self.assertEqual(turn(self.payload), dict(renew=True))
        self.assertEqual(turn(dict(device=self.d,portrait=True)),dict(renew=True))
        refresh.assert_not_called()
        fetch.reset_mock()
        self.assertEqual(turn(dict(device=self.d,renewOnly=True)),dict(rotate=refresh.return_value[0]))
        fetch.assert_not_called()
        refresh.assert_called_once()
        refresh.return_value = (None,401)
        self.assertEqual(turn(dict(device=self.d,renewOnly=True)),dict(error='Pair Muse again'))
        for status in (403,429,503,None):
            fetch.return_value = ([],status)
            self.assertEqual(turn(dict(device=self.d,portrait=True)),dict(key=None,reason='lookup'))
        self.assertEqual(refresh.call_count,2)
        fetch.return_value = ([dict(vm_id='wrong')], 200)
        self.assertEqual(turn(self.payload)['error'], 'Check Muse VM')

    @patch('server.muse_api.fetch_vms_with_status')
    @patch('server.LinkSession.run')
    @patch('server.LinkSession.wait_transport_ready')
    @patch('server.register', return_value={'status':'registered'})
    @patch('server.VoiceCall.run')
    def test_reply(self, call, control, ready, link, fetch):
        fetch.return_value = ([dict(vm_id='chosen', vm_auth_token='test')], 200)
        async def fake(source, output):
            async for frame in source:
                output.write(frame)
        call.side_effect = fake
        result = turn(self.payload)
        self.assertEqual(result['ms'], 1000, result.get('error'))
        timings = result['timings']
        self.assertEqual(timings['speed'], 1)
        self.assertEqual(timings['clipMs'], 1000)
        for key in ('lookupMs','connectMs','controlMs','transportMs','voiceMs',
                    'receivingMs','tailMs','disconnectMs','encodeMs','engineMs'):
            self.assertGreaterEqual(timings[key], 0)
        self.assertTrue(all(type(value) in (int, bool) for value in timings.values()))
        self.assertEqual(len(decode(base64.b64decode(result['audio']))), 48000)


if __name__ == '__main__':
    unittest.main()
