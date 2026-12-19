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


class SearchStream(SyntheticStream):
    async def batches(self):
        self.send('hatch.voice.turn_started', submission_message_id='q', item_id='voice')
        self.send('response.created', response={'id':'a'})
        self.send('response.output_audio.delta', delta=base64.b64encode(TONE*20).decode())
        self.send('response.done', response={'id':'a','status':'completed'})
        # Late PCM must stay attached to the acknowledgement.
        await asyncio.sleep(0.16)
        self.send('response.output_audio.delta', delta=base64.b64encode(TONE*5).decode())
        await asyncio.sleep(0.70)
        self.before_followup = len(self.out)
        if self.followup:
            for name, count in [('b',15), ('c',55)]:
                self.send('response.created', response={'id':name})
                self.send('response.output_audio.delta', delta=base64.b64encode(TONE*count).decode())
                self.send('response.done', response={'id':name,'status':'completed'})
        self.send('hatch.voice.turn_settled', response_message_id='q', async_handoffs_pending=0)


class SearchLink(Transport):
    async def stream_request(self, *a, **kw):
        self.stream = SearchStream(self.pcm)
        self.stream.out = self.out
        self.stream.followup = self.followup
        return self.stream


class PromptStream(SyntheticStream):
    async def send_body(self, body, check=None):
        event = json.loads(body)
        if event['type'] == 'hatch.voice.call.start':
            self.requested_thread = event.get('thread_id')
            self.send('hatch.voice.session', call_id=event['call_id'], session_id='fresh',
                      thread_id='fixture-thread')
            return
        await super().send_body(body, check)

    async def batches(self):
        self.send('hatch.voice.turn_started', submission_message_id='q', item_id='voice')
        self.send('response.created', response={'id':'answer'})
        self.send('response.output_audio.delta', delta=base64.b64encode(TONE*12).decode())
        if self.message:
            self.send('response.output_audio_transcript.done', transcript=self.message)
        self.send('response.done', response={'id':'answer','status':'completed'})
        self.send('hatch.voice.turn_settled', response_message_id='q',
                  async_handoffs_pending=self.pending)


class PromptLink(Transport):
    async def stream_request(self, *a, **kw):
        self.stream = PromptStream(self.pcm)
        self.stream.pending = self.pending
        self.stream.message = self.message
        return self.stream


class TwoTurnStream(Stream):
    # Deliberately stay on one call. Three quiet frames stand in for the
    # remote provider's end-of-speech detector. No manual commit.
    async def send_body(self, body, check=None):
        if check:
            check()
        event = json.loads(body)
        if event['type'] == 'hatch.voice.call.start':
            self.starts += 1
            self.send('hatch.voice.session', call_id=event['call_id'], session_id='synthetic')
        elif event['type'] == 'input_audio_buffer.append':
            pcm = base64.b64decode(event['audio'])
            if any(pcm):
                self.received.extend(pcm)
                self.trailing.clear()
            else:
                self.trailing.append(1)
                if len(self.trailing) == 3:
                    self.answers += 1
                    ident = str(self.answers)
                    self.send('hatch.voice.turn_started', submission_message_id=ident, item_id='q'+ident)
                    self.send('response.created', response={'id':ident})
                    self.send('response.output_audio.delta', delta=base64.b64encode(TONE*8).decode())
                    self.send('response.done', response={'id':ident,'status':'completed'})
                    self.send('hatch.voice.turn_settled', response_message_id=ident, async_handoffs_pending=int(self.answers==1))


class TwoTurnLink(Transport):
    async def stream_request(self, *a, **kw):
        self.stream = TwoTurnStream(self.pcm)
        self.stream.starts = self.stream.answers = 0
        return self.stream


class ConversationTest(unittest.TestCase):
    def test_relay_reuses_one_admission_and_rejects_stale_turns(self):
        link = TwoTurnLink(TONE*8)
        sessions = []
        def connect(room):
            sessions.append(room)
            return room.run(link, 'test')
        first, second = 'a'*64, 'b'*64
        def send(key, old):
            packets = []
            result = server.dialog.handle(server,key,old,TONE*8,{},packets.append,connect)
            self.assertNotIn('error',result)
            raw = b''.join(base64.b64decode(p['audio']) for p in packets+[result])
            self.assertEqual(raw, self.expected)
            self.assertEqual(result['timings']['replyMs'],320)
            self.assertEqual(result['timings']['sentFrames'],8)
            self.assertEqual(bool(result.get('followUp')),old is None)
        with server.encoder(10) as encode:
            self.expected = encode(TONE*8 + bytes(960))
        send(first,None)
        self.assertTrue(server.dialog.control(first,'ready')['ok'])
        self.assertTrue(server.dialog.control(first,'speak')['ok'])
        self.assertFalse(server.dialog.control(second,'done')['ok'])
        send(second,first)
        self.assertEqual(len(sessions),1)
        self.assertFalse(server.dialog.control(first,'done')['ok'])
        self.assertTrue(server.dialog.control(second,'done')['ok'])
        self.assertTrue(sessions[0].closed.wait(5))
        self.assertTrue(link.stream.ack)
        self.assertEqual(link.stream.starts,1)
        self.assertEqual(link.stream.answers,2)
        self.assertEqual(link.stream.received,TONE*16)
        self.assertEqual(server.dialog.handle(server,'c'*64,second,TONE,{},None)['error'],'Chat ended')

    def test_expiry_without_watch(self):
        from unittest.mock import patch
        with patch.object(server.dialog,'ANSWER_WINDOW',0.1):
            link = TwoTurnLink(TONE*8)
            sessions=[]
            def connect(room):
                sessions.append(room)
                return room.run(link,'test')
            key = 'd'*64
            answer=server.dialog.handle(server,key,None,TONE*8,{},lambda part:None,connect)
            self.assertIn('seal',answer)
            self.assertTrue(server.dialog.control(key,'ready')['ok'])
            self.assertTrue(sessions[0].closed.wait(4))
            self.assertFalse(server.dialog.control(key,'speak')['ok'])
            self.assertTrue(link.stream.ack)


class RelayTest(unittest.IsolatedAsyncioTestCase):
    async def test_one_call_with_two_turns(self):
        link = TwoTurnLink(TONE*8)
        out = server.Reply()
        call = server.VoiceCall(link, device_id='test', half_duplex=True, idle_timeout=2,
                                overall_timeout=6, on_event=out.event)

        async def source():
            for _ in range(2):
                for _ in range(8):
                    yield TONE
                for _ in range(3):
                    yield bytes(len(TONE))
                # Keep input alive until the speaker drains. Ending the
                # iterator permanently switches the SDK to quiet frames.
                await asyncio.sleep(0.5)
                while call._gated():
                    await asyncio.sleep(0.04)

        await call.run(source(),out)
        self.assertEqual(link.stream.starts,1)
        self.assertEqual(link.stream.answers,2)
        self.assertEqual(link.stream.received,link.pcm*2)
        self.assertEqual(out.audio,TONE*16)
        self.assertEqual(out.delivery.responses,2)
        self.assertTrue(call.end_call_acknowledged)


    async def test_cues_through_sdk(self):
        for message, pending, cue in [('Which one?',0,True), ('',1,True), ('All done.',0,False)]:
            pcm = TONE*10
            link = PromptLink(pcm)
            link.message, link.pending = message, pending
            metrics, parts = {}, []
            result = await server.voice_turn(link, 'test', pcm, metrics, 64, parts.append,
                                             True, True, True, 10, multi=True)
            self.assertEqual(result.get('followUp', False), cue)
            self.assertNotIn('followUp', metrics)
            if message:
                self.assertNotIn(message, str((metrics, parts, result)))

    async def test_target_same_thread_on_fresh_call(self):
        # SDK capability check only. No real thread or device identity.
        thread = None
        for i in range(2):
            link = PromptLink(TONE*10)
            link.message, link.pending = '', 0
            reply = server.Reply()
            call = server.MeasuredCall(link, device_id='test', thread_id=thread,
                                       on_event=reply.event, overall_timeout=6)
            call.delivery = reply.delivery
            reply.call = call
            await call.run(server.frames(link.pcm, reply, 64),reply,realtime_input=True)
            self.assertEqual(link.stream.requested_thread, thread)
            self.assertTrue(call.end_call_acknowledged)
            self.assertEqual(call.thread_id, 'fixture-thread')
            if i:
                self.assertNotEqual(last,call.call_id)
            last, thread = call.call_id, call.thread_id

    def test_cues_are_final_only(self):
        from types import SimpleNamespace
        call = SimpleNamespace(_awaiting_caller=False)
        r = server.Reply()
        r.last = 1
        r.event(server.ResponseStarted('one'))
        r.event(server.TranscriptDone('one', 'A question?'))
        self.assertFalse(r.wants_reply(call))
        r.event(server.ResponseStarted('two'))
        r.event(server.TranscriptDone('one', 'Stale?'))
        r.event(server.ResponseDone('two','completed'))
        self.assertFalse(r.wants_reply(call))
        r.event(server.TranscriptDone('two','A final question?” '))
        self.assertTrue(r.wants_reply(call))
        r.event(server.InputSuppressed())
        self.assertFalse(r.wants_reply(call))


    async def test_search_ack_before_results(self):
        for followup in (True, False):
            pcm = TONE*20
            link = SearchLink(pcm)
            link.out = []
            link.followup = followup
            metrics = {}
            result = await server.voice_turn(link, 'test', pcm, metrics, 64, link.out.append,
                                             True, True, True, 10, multi=True)
            self.assertEqual(link.stream.before_followup, 2, metrics)
            self.assertEqual([p['ms'] for p in link.out[:2]], [800,200])
            self.assertNotIn('seal', link.out[0])
            self.assertTrue(link.out[1]['seal']['response'])
            self.assertEqual(metrics['responseSplits'], 2 if followup else 1)
            self.assertEqual(result.get('finished',False), not followup)
            self.assertTrue(metrics['drained'] and metrics['endAck'])
            parts = link.out + ([result] if followup else [])
            files, raw = [], b''
            for i, part in enumerate(parts):
                self.assertEqual(part['part'], i)
                raw += base64.b64decode(part['audio'])
                if part.get('seal'):
                    self.assertEqual(len(raw), part['seal']['bytes'])
                    self.assertEqual(server.zlib.crc32(raw), part['seal']['crc'])
                    files.append(raw)
                    raw = b''
            lengths = [25,15,55] if followup else [25]
            for n, encoded in zip(lengths, files, strict=True):
                with server.encoder(10) as encode:
                    self.assertEqual(encoded, encode(TONE*n + bytes(960)))
            self.assertFalse(raw)
            print('Synthetic search, verified files (ms)', [v*40 for v in lengths])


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
