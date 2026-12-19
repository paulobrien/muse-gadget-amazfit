"""Loopback-only checks for progressive delivery of generated Opus files."""
import asyncio
import base64
from types import SimpleNamespace
import http.client
import json
import threading
import unittest
from unittest.mock import patch
import server

class Streaming(unittest.TestCase):
    def test_search_probe(self):
        parts = []
        parts.append(server.turn(dict(streamTest=True, early=True, multi=True, replyKbps=10), parts.append))
        self.assertEqual(sum(p['ms'] for p in parts), 4600)
        self.assertEqual([p['ms'] for p in parts], [800,400,800,1600,1000])
        self.assertEqual([p['seal'].get('response', False) for p in parts if 'seal' in p], [True, True, False])

    def test_opening_batches_keep_opus_and_quiet_joins_identical(self):
        import zlib
        tone = b'\x40\x20'*24
        def collect(source, opening, step):
            chunks, files, pending = [], [], bytearray()
            with server.response_files(chunks.append, 10) as engine:
                engine.opening_ms = opening
                for pos in range(0, len(source), step*48):
                    pending.extend(source[pos:pos+step*48])
                    engine.push(pending)
                    self.assertTrue(pending)
                chunks.append(engine.take(pending, len(pending)))
            raw = b''
            for n, part in enumerate(chunks):
                self.assertEqual(part['part'], n)
                self.assertGreater(part['ms'], 0)
                raw += base64.b64decode(part['audio'])
                if 'seal' in part:
                    self.assertEqual(part['seal'], dict(bytes=len(raw), crc=zlib.crc32(raw)))
                    files.append(raw)
                    raw = b''
            self.assertFalse(raw)
            self.assertEqual(sum(p['ms'] for p in chunks), len(source)//48)
            return files, [p['ms'] for p in chunks]
        for ms in (480,800,820,1600,1620,2420,3000,3120,3200,3220,3400,9210):
            source = tone*ms
            old, _ = collect(source, 0, 40)
            new, times = collect(source, 800, 40)
            self.assertEqual(old, new)
            if ms >= 3220:
                self.assertEqual(times[:4], [800]*4)
            if ms == 9210:
                self.assertEqual(times[4:7], [1600]*3)
        for source in (tone*4500+bytes(400*48)+tone*4000,
                       tone*2400+bytes(2000*48)+tone*4520,
                       bytes(4500*48)+tone*4000):
            for step in (40, 173, 9000):
                old, _ = collect(source, 0, step)
                new, _ = collect(source, 800, step)
                self.assertEqual(old, new)

    def test_rates_on_sealed_files(self):
        import zlib
        for rate in (10, 14, 16, 18):
            parts = []
            last = server.turn(dict(streamTest=True, early=True, replyKbps=rate), parts.append)
            self.assertEqual(last['replyKbps'], rate)
            raw = b''
            durations = []
            for part in parts + [last]:
                raw += base64.b64decode(part['audio'])
                if 'seal' in part:
                    self.assertEqual(part['seal'], dict(bytes=len(raw), crc=zlib.crc32(raw)))
                    durations.append(len(server.decode(raw)) // 48)
                    raw = b''
            self.assertEqual(durations, [4760, 4080])  # 20 ms flush per independent file
            self.assertFalse(raw)
        for bad in (0, 8, True, '14', 15, 16.0, 99999):
            self.assertEqual(server.turn(dict(replyKbps=bad)), {'error':'Invalid reply rate'})

    def test_http_chunks_are_individually_decodable_before_end(self):
        resume = threading.Event()
        tone = b'\x40\x20\x00\xe0' * 12000
        def fake(payload,emit):
            clips = server.Segments(emit)
            reply = server.Reply(clips)
            reply.write(tone*3)
            if not resume.wait(5):
                raise RuntimeError()
            reply.write(tone*4)
            return clips.take(reply.audio,len(reply.audio))
        with patch('server.turn',fake), server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler) as httpd:
            thread = threading.Thread(target=httpd.handle_request)
            thread.start()
            conn = http.client.HTTPConnection(*httpd.server_address,timeout=7)
            try:
                conn.request('POST','/turn',body=json.dumps({'stream':True}))
                response = conn.getresponse()
                self.assertTrue(response.chunked)
                first = json.loads(response.readline())['clip']
                self.assertEqual(first['part'],0)
                resume.set()
                lines = [json.loads(line) for line in response]
                parts = [first]+[line['clip'] for line in lines[:-1]]+[lines[-1]['final']]
                self.assertEqual(sum(p['ms'] for p in parts),7000)
                for index,part in enumerate(parts):
                    self.assertEqual(part['part'],index)
                    pcm = server.decode(base64.b64decode(part['audio']))
                    self.assertEqual(len(pcm), (part['ms']+20)*48)
                    self.assertGreater(server.pcm_rms(pcm),300)
            finally:
                resume.set()
                conn.close()
                thread.join(3)

    def test_long_turn_releases_pcm_and_preserves_the_tail(self):
        parts = []
        clips = server.ContinuousSegments(parts.append)
        reply = server.Reply(clips)
        block = b'\x10\x19' * 24000
        for _ in range(77):
            reply.write(block)
            self.assertLess(len(reply.audio), 4400*48)
        reply.write(b'\x05\x32' * 4800)
        parts.append(clips.take(reply.audio, len(reply.audio)))
        self.assertEqual(sum(part['ms'] for part in parts), 77200)
        self.assertEqual(reply.received, 77200*48)
        self.assertLess(len(parts), 23)
        self.assertEqual([p['part'] for p in parts], list(range(len(parts))))
        self.assertEqual(reply.audio[-960:], b'\x05\x32' * 480)
        self.assertTrue(all(server.decode(base64.b64decode(p['audio'])) for p in parts))

    def test_early_seals_only_a_natural_pause_and_preserves_all_audio(self):
        import zlib
        tone = b'\x40\x20'*24
        for first, quiet, tail, expected in [(4500,400,8800,2),(6000,500,17000,2),
                (1400,500,1000,1),(6000,180,8000,1),(23000,0,0,1),(5600,800,0,1)]:
            source=tone*first+bytes(quiet*48)+tone*tail
            parts=[]
            with server.encoder() as start, server.encoder() as rest:
                stream=server.EarlyFile(parts.append,start,rest)
                buf=bytearray()
                for i in range(0,len(source),4320):
                    buf.extend(source[i:i+4320])
                    stream.push(buf)
                parts.append(stream.take(buf,len(buf)))
            offset=0
            raw=b''
            files=0
            for n,part in enumerate(parts):
                self.assertEqual(part['part'],n)
                raw+=base64.b64decode(part['audio'])
                if 'seal' in part:
                    self.assertEqual(part['seal'], {'bytes':len(raw),'crc':zlib.crc32(raw)})
                    end=sum(p['ms'] for p in parts[:n+1])*48
                    self.assertEqual(raw,server.encode(source[offset:end]+bytes(960)))
                    if end<len(source):
                        self.assertGreaterEqual(end//48,first+160)
                        self.assertLessEqual(end//48,first+quiet-160)
                    offset=end
                    files+=1
                    raw=b''
            self.assertEqual(offset,len(source))
            self.assertEqual(files,expected)

    def test_growing_file_matches_one_encode(self):
        for ms in (480, 3200, 3220, 9365, 73540):
            pcm = (bytes(range(256)) * (ms * 48 // 256 + 1))[:ms * 48]
            parts = []
            with server.encoder() as packets:
                stream = server.GrowingFile(parts.append, packets)
                pending = bytearray()
                for pos in range(0, len(pcm), 16922):
                    pending.extend(pcm[pos:pos+16922])
                    stream.push(pending)
                    self.assertLess(len(pending), stream.batch + 960)
                parts.append(stream.take(pending, len(pending)))
            self.assertEqual(sum(p['ms'] for p in parts), ms)
            self.assertTrue(all(p['growing'] and p['ms'] > 0 for p in parts))
            self.assertEqual([p['part'] for p in parts], list(range(len(parts))))
            file = b''.join(base64.b64decode(p['audio']) for p in parts)
            self.assertEqual(file, server.encode(pcm + bytes(960)))
            if ms < 30000:
                self.assertGreaterEqual(len(server.decode(file)), len(pcm))

    def test_send_pending_keeps_one_packet_and_preserves_late_audio(self):
        async def trial():
            parts = []
            with server.encoder() as packets:
                segments = server.GrowingFile(parts.append, packets)
                reply = server.Reply(segments)
                reply.call = SimpleNamespace(overall_timeout=35)
                reply.eof = True
                first = b'\x40\x20' * (24000 + 23)
                late = b'\x18\x32' * 9600
                reply.write(first)
                self.assertIsNone(reply.tail_timer)
                reply.completed = True
                reply.update_timeout()
                self.assertEqual(reply.call.idle_timeout, server.SETTLED_IDLE)
                await asyncio.sleep(server.TAIL_DELAY + 0.06)
                self.assertEqual([p['ms'] for p in parts], [980])
                self.assertEqual(len(reply.audio), 960 + 46)
                reply.write(late)
                self.assertIsNotNone(reply.tail_timer)
                reply.open = True
                reply.update_timeout()
                self.assertIsNone(reply.tail_timer)
                self.assertEqual(reply.call.idle_timeout, server.NORMAL_IDLE)
                parts.append(segments.take(reply.audio, len(reply.audio)))
                joined = b''.join(base64.b64decode(p['audio']) for p in parts)
                self.assertEqual(joined, server.encode(first + late + bytes(960)))
        asyncio.run(trial())

    def test_tiny_tail_stays_intact_and_failed_writes_are_not_retried(self):
        def broken(part):
            raise ConnectionError()
        with server.encoder() as packets:
            segments = server.GrowingFile(broken, packets)
            reply = server.Reply(segments)
            reply.call = object()
            reply.audio = bytearray(300 * 48)
            reply.publish_tail()
            self.assertFalse(reply.tail_failed)
            self.assertEqual(segments.index, 0)
            reply.audio.extend(bytes(100 * 48))
            reply.publish_tail()
            self.assertTrue(reply.tail_failed)
            self.assertEqual(segments.index, 1)

    def test_quiet_join_removes_only_silence(self):
        clips = server.ContinuousSegments(lambda part: parts.append(part))
        parts = []
        tone = b'\x40\x10' * 24
        audio = bytearray(tone*3500 + bytes(180*48) + tone*900)
        clips.push(audio)
        self.assertEqual(len(parts),1)
        self.assertTrue(3540 <= parts[0]['ms'] <= 3600)
        self.assertEqual(audio[-900*48:], tone*900)
        self.assertEqual(parts[0]['ms'] + len(audio)//48, 4540)

    def test_silence_cuts_and_limit(self):
        parts=[]
        clips=server.Segments(parts.append)
        audio=b'\x00\x18'*24000*16
        clips.push(audio)
        parts.append(clips.take(audio,len(audio)))
        self.assertEqual(sum(p['ms'] for p in parts),16000)
        self.assertLessEqual(len(parts),9)

if __name__ == '__main__':
    unittest.main()
