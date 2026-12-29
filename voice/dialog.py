"""One short-lived, phone-owned call. No input device, transcript or durable state."""
import asyncio
import queue
import threading
import time
from contextlib import ExitStack

from musegadget.voice_call import FRAME_BYTES, ResponseStarted, InputSuppressed

LIFETIME = 300
ANSWER_WINDOW = 16  # the watch shows 12 seconds, allowing for BLE delivery
RESERVED = 60       # recording, stabilisation and upload
EXPIRED = 'Chat ended'


class Turn:
    def __init__(self, key, pcm, metrics):
        self.key, self.pcm, self.metrics = key, pcm, metrics
        self.out = queue.Queue(maxsize=32)
        self.created = time.monotonic()

    def send(self, part):
        self.out.put_nowait((False, part))


class Conversation:
    queue_bytes = 16 * 48000
    queued_bytes = 0

    def __init__(self, api, first):
        self.api = api
        self.lock = threading.Lock()
        self.key = first.key
        self.pending = first
        self.active = None
        self.reply = None
        self.state = 'queued'
        self.limit = time.monotonic() + LIFETIME
        self.until = self.limit
        self.stopped = threading.Event()
        self.closed = threading.Event()

    def control(self, key, action):
        with self.lock:
            if self.key != key or self.stopped.is_set():
                return False
            if action == 'done':
                self.stopped.set()
                return True
            now = time.monotonic()
            if now >= self.until or self.state not in ('playback','answer','recording'):
                return False
            if action == 'ready' and self.state == 'playback':
                self.state, self.until = 'answer', min(self.limit, now+ANSWER_WINDOW)
            elif action == 'speak' and self.state != 'recording':
                self.state, self.until = 'recording', min(self.limit, now+RESERVED)
            return True

    def submit(self, previous, turn):
        with self.lock:
            if (self.key != previous or self.state not in ('playback','answer','recording')
                    or self.stopped.is_set() or time.monotonic() >= self.until):
                return False
            self.pending, self.key = turn, turn.key
            self.state, self.until = 'queued', self.limit
            return True

    def event(self, event):
        if self.reply is not None:
            self.reply.event(event)
            if isinstance(event, InputSuppressed):
                self.suppressed = True
        elif isinstance(event, ResponseStarted):
            # Unsolicited late response. Never mix its audio with the next take.
            self.stopped.set()

    def write(self, data):
        if self.reply is not None:
            self.last_write = time.monotonic()
            return self.reply.write(data)
        if self.api.pcm_rms(data) >= 300:
            self.stopped.set()
        return 0

    def flush(self):
        return 0

    def begin(self, call, stack):
        with self.lock:
            self.active, self.pending = self.pending, None
            self.state = 'responding'
        self.suppressed = False
        self.last_write = time.monotonic()
        files = self.api.response_files(self.active.send, 10,
                                        self.active.metrics.get('flow') is True,
                                        self.active.metrics.get('quickHead') is True,
                                        self.active.metrics.get('smooth') is True)
        self.reply = self.api.Reply(stack.enter_context(files))
        self.reply.call = call
        self.reply.dialog = True
        call.sent = 0
        call.source_done = False
        call.first_send = call.last_send = None
        call.delivery = self.reply.delivery
        call.delivery.monitor()
        call.expected = (len(self.active.pcm)+FRAME_BYTES-1)//FRAME_BYTES

    def release(self):
        if self.reply:
            self.reply.cancel_tail()
            self.reply.delivery.finish(self.active.metrics)
            self.reply.call = None
            self.reply = None

    def finish(self, call, stack):
        r, turn = self.reply, self.active
        if call.sent != call.expected or r.tail_failed or r.cancelled or not r.eof:
            raise RuntimeError('Incomplete voice turn')
        files, t = r.segments, turn.metrics
        if r.audio:
            result = files.take(r.audio, len(r.audio))
        elif files.breaks:
            result = {'finished': True, 'part':files.index, 'growing':True}
        else:
            raise RuntimeError('Incomplete voice turn')
        if r.wants_reply(call):
            result['followUp'] = True
        elapsed = self.api.elapsed
        t.update(clipMs=len(turn.pcm)//48, replyMs=r.received//48, replyKbps=10,
                 responseSplits=files.breaks, parts=files.index, speed=64,
                 sentFrames=call.sent, inputFrames=call.expected, settled=True,
                 voiceMs=elapsed(r.started), firstAudioMs=elapsed(r.started,r.first),
                 receivingMs=elapsed(r.first,r.last), tailMs=elapsed(r.last),
                 engineMs=elapsed(turn.created), sendMs=elapsed(call.first_send,call.last_send))
        self.release()
        stack.close()
        with self.lock:
            self.state = 'playback'
            self.until = min(self.limit, time.monotonic()+min(75, 22+t['replyMs']/1000))
            self.active = None
        turn.pcm = None
        turn.out.put_nowait((True, {**result,'timings':t}))

    async def source(self, call, stack):
        while True:
            if self.pending is not None:
                self.begin(call,stack)
                async for frame in self.api.frames(self.active.pcm,self.reply,64):
                    yield frame
            elif self.reply is not None:
                r = self.reply
                if self.suppressed or r.tail_failed:
                    self.stopped.set()
                quiet = time.monotonic() - self.last_write
                if (r.eof and r.last and not r.open and not r.working and not r.cancelled
                        and (r.completed or r.settled) and quiet>=self.api.SETTLED_IDLE
                        # A pending handoff explicitly yields to the caller even
                        # when the provider has left a submission outstanding.
                        and (call._awaiting_caller or not (call._active_turns.keys() - call._work_retired))
                        and not call._playback and not call._waiting
                        and not call._gated()):
                    self.finish(call,stack)
                elif quiet>35:
                    self.stopped.set()
            # Do not end the iterator between turns. Keep the provider's
            # endpointing active, even when the watch is offline.
            await asyncio.sleep(0.04)
            yield bytes(FRAME_BYTES)

    async def run(self, link, node):
        call = self.api.MeasuredCall(link,idle_timeout=LIFETIME,device_id=node,half_duplex=True,overall_timeout=LIFETIME,
                        cleanup_timeout=3,on_event=self.event)
        call.delivery = self.api.Delivery()
        self.suppressed = False
        with ExitStack() as stack:
            task = asyncio.create_task(call.run(self.source(call,stack),self,realtime_input=True))
            try:
                while not task.done() and not self.stopped.is_set() and time.monotonic()<self.until:
                    await asyncio.wait([task],timeout=0.08)
            finally:
                self.stopped.set()
                if not task.done():
                    task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
                finally:
                    self.release()
        return {'error':'Try speaking again' if self.suppressed else EXPIRED}

    def worker(self, connect):
        answer = {'error':EXPIRED}
        try:
            answer = asyncio.run(connect(self))
        except Exception:
            pass
        finally:
            with self.lock:
                self.stopped.set()
                turn = self.pending or self.active
                if turn:
                    try:
                        turn.out.put_nowait((True, {'error':answer.get('error',EXPIRED)}))
                    except queue.Full:
                        pass
                self.pending = self.active = None
                self.closed.set()


_room = None
_guard = threading.Lock()


def control(key, action):
    room = _room
    return {'ok':bool(room and room.control(key, action))}


def handle(api, key, previous, pcm, metrics, emit, connect=None):
    global _room
    turn = Turn(key,pcm,metrics)
    with _guard:
        room = _room
        if previous:
            if not room or not room.submit(previous,turn):
                return {'error':EXPIRED}
        else:
            if room and not room.closed.is_set():
                room.stopped.set()
                if not room.closed.wait(4):
                    return {'error':'Busy'}
            room = _room = Conversation(api,turn)
            threading.Thread(target=room.worker,args=(connect,),daemon=True).start()
    try:
        while True:
            finished, value = turn.out.get(timeout=44)
            if finished:
                return value
            emit(value)
    except Exception:
        room.control(key,'done')
        return {'error':'Chat interrupted'}
