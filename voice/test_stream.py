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
