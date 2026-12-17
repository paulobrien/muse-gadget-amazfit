"""Replay identical generated PCM through the actual SDK; no VM, credentials or files."""
import asyncio
import base64
import json
import math
import struct
import time
import sys

import server

TONE = b''.join(struct.pack('<h', int(12000*math.sin(i*0.13))) for i in range(960))


class Stream:
    def __init__(self, pcm):
        self.pcm = pcm
        self.received = bytearray()
        self.trailing = []
        self.queue = asyncio.Queue()
        self.ended = False

    async def send_body(self, body, check=None):
        if check:
            check()
        event = json.loads(body)
        if event['type'] == 'hatch.voice.call.start':
            self.send('hatch.voice.session', call_id=event['call_id'], session_id='test')
        if event['type'] == 'input_audio_buffer.append':
            data = base64.b64decode(event['audio'])
            if len(self.received) < len(self.pcm):
                self.received.extend(data)
            else:
                assert not any(data)
                self.trailing.append(time.monotonic())
            if len(self.trailing) == 3:
                self.send('hatch.voice.turn_started', submission_message_id='q', item_id='voice')
                self.send('response.created', response={'id':'a'})
                self.send('response.output_audio.delta', delta=base64.b64encode(TONE*25).decode())
                self.send('response.done', response={'id':'a','status':'completed'})
                self.send('hatch.voice.turn_settled', response_message_id='q', async_handoffs_pending=0)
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
    def __init__(self, pcm):
        self.pcm = pcm
        self.stream = None

    async def stream_request(self,*a,**kw):
        self.stream = Stream(self.pcm)
        return self.stream

    async def request(self, method, path, *args, **kwargs):
        assert path == '/voice/end-call'
        self.stream.ack = True
        return {'ok':True,'response':{'ok':True,'result':{'ok':True}}}


async def benchmark(seconds):
    # Vary the content of every frame to detect reordering, repeats and gaps.
    pcm = b''.join(struct.pack('<h', i+1000) + TONE[2:] for i in range(seconds * 25))
    link = Transport(pcm)
    for speed in (tuple(map(int, sys.argv[2:])) or server.INPUT_SPEEDS):
        metrics = {}
        reply = await server.voice_turn(link, 'test', pcm, metrics, speed)
        stream = link.stream
        assert 'audio' in reply, reply
        assert reply['ms'] == 1400 and stream.ended and stream.ack, reply.keys()
        assert base64.b64decode(reply['audio']) == server.encode(TONE*35)
        assert stream.received == pcm
        assert stream.trailing[2] - stream.trailing[0] >= 0.06
        assert metrics['sentFrames'] == metrics['inputFrames'] == seconds * 25
        assert metrics['endAck'] and metrics['drained'] and metrics['settled']
        target = (seconds * 1000 - 40) / speed
        assert target - 20 <= metrics['sendMs'] < target * 1.2 + 250, metrics
        print(json.dumps(metrics), flush=True)


if __name__ == '__main__':
    asyncio.run(benchmark(int(sys.argv[1]) if len(sys.argv)>1 else 3))
