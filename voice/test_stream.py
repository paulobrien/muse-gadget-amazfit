"""Loopback-only checks for progressive delivery of generated Opus files."""
import base64
import http.client
import json
import threading
import unittest
from unittest.mock import patch
import server

class Streaming(unittest.TestCase):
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
