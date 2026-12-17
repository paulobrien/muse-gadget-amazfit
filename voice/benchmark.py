"""Replay identical generated PCM through the actual SDK; no VM, credentials or files."""
import asyncio
import base64
import json
import math
import struct
import time
from unittest.mock import patch

import server

TONE = b''.join(struct.pack('<h', int(12000*math.sin(i*0.13))) for i in range(960))


class Stream:
    def __init__(self):
        self.queue = asyncio.Queue()
        self.ended = False
        self.uploaded = 0

    async def send_body(self, body, check=None):
        if check:
            check()
        event = json.loads(body)
        if event['type'] == 'hatch.voice.call.start':
            self.send('hatch.voice.session', call_id=event['call_id'], session_id='test')
        if event['type'] == 'input_audio_buffer.append':
            self.uploaded += 1
            if self.uploaded == 12:
                self.send('hatch.voice.turn_started', submission_message_id='q', item_id='voice')
                self.send('response.created', response={'id':'a'})
                self.send('response.output_audio.delta', delta=base64.b64encode(TONE*25).decode())
                self.send('response.done', response={'id':'a','status':'completed'})
                self.send('hatch.voice.turn_settled', response_message_id='q', async_handoffs_pending=0)
                self.done_at = time.monotonic()
                # The last audio may legally follow the response completion marker.
                asyncio.get_running_loop().call_later(0.35, self.late)

    def late(self):
        self.send('response.output_audio.delta', delta=base64.b64encode(TONE*10).decode())

    def send(self, kind, **args):
        self.queue.put_nowait((json.dumps(dict(type=kind,**args))+'\n').encode())

    async def wait_response(self):
        return None

    def __aiter__(self):
        return self

    async def __anext__(self):
        piece = await self.queue.get()
        if piece is None:
            raise StopAsyncIteration
        return piece

    async def half_close(self):
        self.queue.put_nowait(None)

    async def aclose(self):
        self.ended = True


class Transport:
    def __init__(self, **kwargs):
        self.stream = stream

    async def run(self,stop):
        await stop.wait()

    async def wait_transport_ready(self,timeout):
        pass

    async def stream_request(self,*a,**kw):
        return self.stream

    async def request(self, method, path, *args, **kwargs):
        assert path == '/voice/end-call'
        self.stream.ack = True
        return {'ok':True,'response':{'ok':True,'result':{'ok':True}}}


stream = Stream()
with patch('server.LinkSession',Transport):
    started = time.monotonic()
    reply = asyncio.run(server.ask(dict(node_id='test',noise_host=''),
        dict(vm_id='test',vm_auth_token='test'),TONE*10))
    elapsed = time.monotonic() - started
    assert 'audio' in reply, reply
    assert reply['ms'] == 1400 and stream.ended and stream.ack, reply.keys()
    assert base64.b64decode(reply['audio']) == server.encode(TONE*35)
    print('Total %.2f seconds, %.2f from completion, %d ms of matched audio, end-call acknowledged' %
          (elapsed, time.monotonic()-stream.done_at,reply['ms']))
