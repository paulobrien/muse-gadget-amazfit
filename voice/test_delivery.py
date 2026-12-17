"""Generated PCM only. Exercise the pinned SDK, relay encoder and timing boundaries."""
import asyncio
import base64
import json
import time
import unittest

from benchmark import Stream, Transport, TONE, server
from delivery import Delivery


class DeliveryTest(unittest.TestCase):
    def test_burst_credit_and_late_response(self):
        trace = Delivery()
        trace.responses = 1
        trace.queue(2 * 48000, 0)
        trace.queue(48000, 1)
        trace.queue(48000, 3)
        trace.responses += 1
        trace.queue(48000, 7.5)
        stats = {}
        trace.finish(stats)
        self.assertEqual(stats['maxGapMs'], 4500)
        self.assertEqual(stats['maxShortfallMs'], 3500)
        self.assertEqual(stats['totalShortfallMs'], 3500)
        self.assertEqual(stats['gapAfterMs'], 4000)
        self.assertEqual(stats['gapNewResponse'], 1)
        self.assertTrue(all(type(v) is int for v in stats.values()))

    def test_gate_does_not_duplicate_audio(self):
        trace = Delivery()
        trace.held_audio(4800, 1)
        trace.held_audio(4800, 1.1)
        trace.queue(9600, 2)
        trace.release(2)
        trace.queue(4800, 2.2)
        stats = {}
        trace.finish(stats)
        self.assertEqual(stats['audioChunks'], 3)
        self.assertEqual(stats['maxHoldMs'], 1000)
        self.assertEqual(stats['maxQueueGapMs'], 200)
        self.assertEqual(stats['incomingSpanMs'], 1200)
        self.assertEqual(trace.received, 14400)


class SyntheticStream(Stream):
    async def send_body(self, body, check=None):
        if check:
            check()
        event = json.loads(body)
        if event['type'] == 'hatch.voice.call.start':
            self.send('hatch.voice.session', call_id=event['call_id'], session_id='test')
        if event['type'] == 'input_audio_buffer.append':
            if len(self.received) < len(self.pcm):
                self.received.extend(base64.b64decode(event['audio']))
            else:
                self.trailing.append(time.monotonic())
                if len(self.trailing) == 3:
                    self.feed = asyncio.create_task(self.batches())

    async def batches(self):
        self.send('hatch.voice.turn_started', submission_message_id='q', item_id='voice')
        self.send('response.created', response={'id':'a'})
        for i in range(50):
            if i % 10 == 0:
                await asyncio.sleep(0.025)
            if self.gap and i == 10:
                await asyncio.sleep(1.1)
            self.send('response.output_audio.delta', delta=base64.b64encode(TONE).decode())
        self.send('response.done', response={'id':'a','status':'completed'})
        self.send('hatch.voice.turn_settled', response_message_id='q', async_handoffs_pending=0)


class LocalLink(Transport):
    async def stream_request(self, *a, **kw):
        self.stream = SyntheticStream(self.pcm)
        self.stream.gap = self.gap
        return self.stream


class RelayTest(unittest.IsolatedAsyncioTestCase):
    async def test_arrival_gap_vs_blocked_publish(self):
        for slow_input in (True, False):
            pcm = TONE * 20
            parts = []
            link = LocalLink(pcm)
            link.gap = slow_input
            metrics = {}

            def emit(part):
                if not parts and not slow_input:
                    time.sleep(0.35)
                parts.append(part)

            result = await server.voice_turn(link, 'test', pcm, metrics, 64, emit, True, True)
            parts.append(result)
            self.assertEqual(link.stream.received, pcm)
            self.assertTrue(metrics['drained'] and metrics['endAck'])
            self.assertEqual(b''.join(base64.b64decode(f['audio']) for f in parts),
                             server.encode(TONE*50 + bytes(960)))
            self.assertEqual(metrics['audioChunks'], 50)
            self.assertEqual(metrics['responses'], 1)
            self.assertEqual(metrics['replyMs'], 2000)
            self.assertEqual(metrics['maxHoldMs'], 0)
            if slow_input:
                self.assertGreaterEqual(metrics['maxGapMs'], 1050)
                self.assertGreaterEqual(metrics['maxShortfallMs'], 650)
                self.assertEqual(metrics['gapAfterMs'], 400)
                self.assertLess(metrics['maxEmitMs'], 150)
            else:
                self.assertGreaterEqual(metrics['maxEmitMs'], 330)
                self.assertGreaterEqual(metrics['maxWriteMs'], 330)
                self.assertGreaterEqual(metrics['maxLoopLagMs'], 200)
            print('input delay' if slow_input else 'output delay',
                  {k:v for k,v in metrics.items() if k.startswith('max')}, flush=True)


if __name__ == '__main__':
    unittest.main()
