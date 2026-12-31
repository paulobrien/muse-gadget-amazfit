"""Private Cloudflare Container. No command handler, audio files or request logs."""
import asyncio
import dialog
from contextlib import ExitStack, contextmanager
import base64
import zlib
import json
import logging
import signal
import subprocess
import sys
import threading
from concurrent.futures import Future
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from musegadget import __version__, muse_api, server_hosts, tls
from musegadget.link_client import DeviceDescription, LinkSession
from musegadget.voice_call import (VoiceCall, FRAME_BYTES, Working, ResponseStarted,
                                   ResponseDone, TranscriptDone, PlaybackFlushed, InputSuppressed, pcm_rms)
from portrait import preview_frame, profile, fetch_still, from_still, sheet, fetch_idle, from_movie, fetch_motion, motion_sheet
from delivery import Delivery
from audio import decode, encode, encoder

logging.disable(logging.CRITICAL)
LIMIT = 16 * 48000
NORMAL_IDLE = 7.0
SETTLED_IDLE = 0.95
TAIL_DELAY = 0.12
INPUT_SPEEDS = (1, 2, 4, 8, 16, 32, 64)


class Segments:
    """Publish independently playable Opus files. Leave enough PCM for a final file."""
    def __init__(self, emit):
        self.emit = emit
        self.offset = self.index = 0

    def take(self, audio, end):
        pcm = bytes(audio[self.offset:end])
        # A new Opus encoder has lookahead. Flush the last frame at each join.
        encoded = encode(pcm + bytes(960))
        part = {'audio': base64.b64encode(encoded).decode(), 'ms': len(pcm)//48,
                'part': self.index}
        self.index += 1
        self.offset = end
        return part

    def push(self, audio):
        # Prefer low-energy joins between 1.9 and 2.4 seconds, on packet boundaries.
        while len(audio) - self.offset >= 2580*48:
            end = min(range(self.offset+2400*48, self.offset+1880*48, -960),
                      key=lambda i: pcm_rms(audio[i-480:i+480]))
            self.emit(self.take(audio, end))


class ContinuousSegments(Segments):
    """Keep only the unsent tail. Choose a quiet join on a 20 ms Opus boundary."""
    def push(self, audio):
        frame = 960
        while len(audio) >= 4400*48:
            # Score 60 ms around each candidate. A single zero crossing isn't
            # evidence of a pause. Prefer a cut near 3.8 seconds for even pacing.
            energy = {i: pcm_rms(audio[i*frame:(i+1)*frame]) for i in range(157,214)}
            def score(i):
                return (max(energy[j] for j in range(i-1,i+2)), abs(i-190))
            pauses = [i for i in range(160,211)
                      if max(energy[j] for j in range(i-3,i+3)) <= 45]
            if pauses:
                centre = min(pauses, key=lambda i: abs(i-190))
                # Leave 40 ms of quiet on each side and let player setup
                # occupy the middle 40 ms. Never shorten voiced material.
                cut, resume = (centre-1)*frame, (centre+1)*frame
            else:
                cut = resume = min(range(160,211), key=score)*frame
            part = self.take(audio, cut)
            del audio[:resume]
            self.offset = 0
            self.emit(part)


class GrowingFile(ContinuousSegments):
    """Transmit whole packets from one encoder. Only the final batch flushes."""
    batch = 1600 * 48

    def __init__(self, emit, packets):
        super().__init__(emit)
        self.packets = packets

    def take(self, audio, end, final=True):
        pcm = bytes(audio[:end])
        data = self.packets(pcm + bytes(960) if final else pcm)
        part = {'part': self.index, 'growing': True, 'ms': end // 48,
                'audio': base64.b64encode(data).decode()}
        self.index += 1
        return part

    def send_pending(self, audio):
        # The next packet (and any partial frame) stays pending until the
        # SDK confirms the end. A late delta continues in the same encoder.
        end = (len(audio) // 960 - 1) * 960
        if end >= 320 * 48:
            self.emit(self.take(audio, end, final=False))
            del audio[:end]

    def push(self, audio):
        # Keep an uncommitted packet for a non-empty final response.
        while len(audio) >= self.batch + 960:
            self.emit(self.take(audio, self.batch, final=False))
            del audio[:self.batch]


class EarlyFile(GrowingFile):
    """At most one player change. Split only in a sustained pause between
    voiced regions, with a fresh encoder for all remaining audio."""
    def __init__(self, emit, packets, second):
        super().__init__(emit, packets)
        self.second = second
        self.sent_ms = self.length = self.crc = 0
        self.voiced = False

    def take(self, audio, end, final=True):
        part = super().take(audio, end, final)
        data = base64.b64decode(part['audio'])
        self.length += len(data)
        self.crc = zlib.crc32(data, self.crc)
        self.sent_ms += part['ms']
        if final:
            part['seal'] = {'bytes': self.length, 'crc': self.crc}
            self.length = self.crc = 0
        return part

    def push(self, audio):
        if self.second is None:
            return super().push(audio)
        # Retain 400 ms between windows so a 320 ms pause can span a batch.
        # Never infer silence from a network stall or a provider event.
        while len(audio) >= self.batch + 400*48:
            quiet = 0
            for frame in range(100):
                energy = pcm_rms(audio[frame*960:(frame+1)*960])
                if energy >= 300:
                    if self.voiced and quiet >= 16:
                        cut = (frame-8)*960
                        if self.sent_ms + cut//48 >= 4000:
                            first = self.take(audio, cut)
                            del audio[:cut]
                            self.packets, self.second = self.second, None
                            self.emit(first)
                            return super().push(audio)
                    self.voiced = True
                quiet = quiet+1 if energy <= 60 else 0
            self.emit(self.take(audio, self.batch, final=False))
            del audio[:self.batch]



@contextmanager
def response_files(emit, kbps, flow=False, quick=False, smooth=False, join_head=False):
    # Drop each encoder as soon as its file closes. No limit on the number
    # of responses and no native state retained for previous responses.
    with ExitStack() as stack:
        files = (FlowFiles if flow else ResponseFiles)(emit, kbps, stack)
        if flow:
            files.quick = quick
            files.smooth = quick and smooth
            files.join_head = files.smooth and join_head
        yield files


class ResponseFiles(EarlyFile):
    """Close a playable file at a Muse response boundary, even for a short
    acknowledgement. Still allow one ordinary quiet join in a long answer."""
    def __init__(self, emit, kbps, stack):
        self.kbps, self.stack = kbps, stack
        self.file_ms = self.breaks = 0
        self.audible = False
        packets = stack.enter_context(encoder(kbps))
        super().__init__(emit, packets, packets)

    def take(self, audio, end, final=True):
        part = super().take(audio, end, final)
        self.file_ms += part['ms']
        if final:
            self.file_ms = 0
            self.audible = False
            # Both quiet joins and response boundaries switch to second.
            # No subsequent writes can reach the flushed encoder.
            self.stack.close()
            self.second = self.stack.enter_context(encoder(self.kbps))
        return part

    # Engine 25: set to zero for the original EarlyFile schedule in offline comparisons.
    opening_ms = 800

    def push(self, audio):
        # Quiet joins are forbidden before 4000 ms. The first two 1600 ms
        # windows need no pause lookahead. Keep one packet for a possible
        # final seal. Never restart this schedule on a subsequent response.
        if self.opening_ms and not self.breaks and self.sent_ms < 3200:
            size = self.opening_ms * 48
            while self.sent_ms + self.opening_ms <= 3200 and len(audio) >= size + 960:
                if not self.voiced:
                    self.voiced = any(pcm_rms(audio[i:i+960]) >= 300 for i in range(0, size, 960))
                self.emit(self.take(audio, size, final=False))
                del audio[:size]
        # Preserve the 3200 ms alignment for quiet detection and the
        # 1600 ms reserve for playback after a mid-response quiet join.
        super().push(audio)

    def boundary(self, audio):
        if not self.audible or not audio or self.file_ms + len(audio)//48 < 240:
            return
        part = self.take(audio, len(audio))
        part['seal']['response'] = True
        audio.clear()
        self.packets = self.second
        self.voiced = False
        self.sent_ms = 0
        self.breaks += 1
        self.emit(part)


class FlowFiles(ResponseFiles):
    """Look for word gaps without waiting for the entire answer or restarting
    the player at arbitrary time intervals. Only complete Opus files play."""
    quick = smooth = join_head = False

    def packet_cut(self, audio, cut, long_pause=None):
        # Seal a complete range of packets without flushing or restarting
        # the encoder. Concatenating marked neighbours is byte-identical
        # to encoding one file. Only quiet cuts reserve 120 or 200 ms
        # on the right. A forced opening must retain every speech packet.
        part = self.take(audio, cut, final=False)
        part['seal'] = {'bytes': self.length, 'crc': self.crc, 'join': True}
        if long_pause is None:
            part['seal']['noTrim'] = True
        else:
            part['seal']['longPause'] = long_pause
        self.file_ms = self.length = self.crc = 0
        self.voiced = False
        self.audible = True  # the next voiced frame is already in the retained audio
        del audio[:cut]
        self.emit(part)

    def close_at(self, audio, cut):
        part = self.take(audio, cut)
        del audio[:cut]
        self.packets = self.second
        self.voiced = False
        self.emit(part)

    def push(self, audio):
        # Keep a 400 ms overlap so even a gap spanning two batches is visible.
        # The opening needs less reserve than subsequent, longer phrases.
        while len(audio) >= 1200 * 48:
            quiet = 0
            previous = self.sent_ms - self.file_ms
            minimum = 1800 if not previous else 2600
            opening = self.quick and not previous
            if self.smooth and previous:
                # Avoid an oversized second clip after a short opener. As
                # speech accumulates, spread later reopens up to 6 s apart.
                minimum = min(6000, max(2600, previous - 400))
            # A short opener buys little time to close the next file.
            # Take a 200 ms word gap there, then require 320 ms again.
            half = 4 if opening else (5 if self.smooth and previous < 4000 else 8)
            levels = []
            for i in range(60):
                energy = pcm_rms(audio[i*960:(i+1)*960])
                levels.append(energy)
                if energy >= 300:
                    if self.smooth and self.voiced and quiet >= 2*half:
                        long_pause = quiet >= 13
                        cut = (i-(10 if long_pause else 6))*960
                        at = self.file_ms + cut//48
                        if at >= minimum and (not opening or at <= 4000):
                            self.packet_cut(audio, cut, long_pause)
                            break
                    cut = (i-half)*960
                    at = self.file_ms + cut//48
                    if (self.voiced and quiet >= 2*half and at >= minimum
                            and (not opening or at <= 4000)):
                        self.close_at(audio, cut)
                        break
                    self.voiced = True
                quiet = quiet+1 if energy <= 60 else 0
            else:
                if opening and self.file_ms == 3200:
                    # No clear word gap. Minimise energy across both sides of
                    # a 20 ms boundary, retaining every sample and at least
                    # 400 ms of the successor. Prefer the later cut on ties.
                    edge = min(range(40, 3, -1), key=lambda j: (
                        sum(levels[j-2:j+2]), sum(levels[j-1:j+1])))
                    if self.join_head:
                        self.packet_cut(audio, edge*960)
                    else:
                        self.close_at(audio, edge*960)
                else:
                    self.emit(self.take(audio, 800*48, final=False))
                    del audio[:800*48]


class Reply:
    # This is a memory sink, not a speaker. Report zero pending samples so
    # the SDK can drain received audio without a second real-time playback.
    queue_bytes = LIMIT
    queued_bytes = 0

    def __init__(self, segments=None):
        self.segments = segments
        self.delivery = Delivery()
        self.continuous = isinstance(segments, ContinuousSegments)
        self.started = time.monotonic()
        self.received = 0
        self.audio = bytearray()
        self.call = None
        self.eof = self.working = self.settled = self.completed = False
        self.open = self.cancelled = False
        self.response_id = None
        self.first = self.last = None
        self.tail_timer = None
        self.tail_failed = False
        self.multi = isinstance(segments, ResponseFiles)
        self.audio_id = None
        self.ends_question = False
        self.ack_timer = None
        self.dialog = False

    def update_timeout(self):
        if self.call is None:
            return
        # A provider can finish before the last audio arrives. Leave the
        # SDK watchdog in charge of queued audio, active turns and cleanup.
        done = (self.eof and self.last is not None and not self.working and
                not self.open and not self.cancelled and (self.completed or self.settled))
        if not self.dialog:
            self.call.idle_timeout = SETTLED_IDLE if done else NORMAL_IDLE
        if isinstance(self.segments, GrowingFile):
            self.cancel_tail()
            if done and not self.tail_failed:
                self.tail_timer = asyncio.get_running_loop().call_later(TAIL_DELAY, self.publish_tail)

        if self.multi:
            self.defer_boundary()

    def defer_boundary(self):
        if self.ack_timer:
            self.ack_timer.cancel()
            self.ack_timer = None
        # ResponseDone can precede its PCM. Wait for the SDK to drain.
        # Legacy clients only get a boundary if Muse remains busy.
        # A closed file can be played while the SDK still waits for a late
        # tail. Leave the call and input queue open until normal settlement.
        final = isinstance(self.segments, FlowFiles) and self.eof and self.settled
        if ((self.working or final) and self.completed and not self.open and not self.cancelled
                and self.audio and self.audio_id == self.response_id and self.audio_id is not None):
            self.ack_timer = asyncio.get_running_loop().call_later(0.45 if final else 0.35, self.publish_boundary)

    def publish_boundary(self):
        self.ack_timer = None
        if self.call is None or self.tail_failed or self.call._playback or self.call._waiting:
            return
        try:
            self.segments.boundary(self.audio)
        except Exception:
            self.tail_failed = True

    def cancel_tail(self):
        if self.ack_timer:
            self.ack_timer.cancel()
            self.ack_timer = None
        if self.tail_timer is not None:
            self.tail_timer.cancel()
            self.tail_timer = None

    def publish_tail(self):
        # Runs on the same event loop as write(). Do not shorten the SDK
        # idle guard, close the call, or issue a final result from this timer.
        self.tail_timer = None
        if self.call is not None:
            try:
                self.segments.send_pending(self.audio)
            except Exception:
                # The encoder may have advanced. Fail closed without a retry.
                self.tail_failed = True

    def wants_reply(self, call):
        # Working(False) alone also occurs at the end of an ordinary answer.
        # The pinned SDK sets _awaiting_caller only for a pending handoff.
        if self.cancelled or self.open or self.working or self.last is None:
            return False
        return bool(getattr(call, '_awaiting_caller', False) or
                    (self.completed and self.ends_question))

    def event(self, ev):
        if isinstance(ev, TranscriptDone):
            # Read only the last response's final punctuation. Never keep
            # words, combine fragments or restart timers from text events.
            if ev.response_id == self.response_id and not self.cancelled:
                self.ends_question = ev.text[-32:].rstrip(" \t\n\r\"')]}”’»」』").endswith(('?', '？', '؟'))
            return
        if isinstance(ev, Working):
            self.working = ev.working
            self.settled = not ev.working
            if self.working:
                self.completed = False
        elif isinstance(ev, ResponseStarted):
            self.ends_question = False
            self.delivery.responses += 1
            self.response_id = ev.response_id
            self.open = True
            self.settled = self.completed = self.cancelled = False
        elif isinstance(ev, ResponseDone):
            if self.response_id is not None and ev.response_id != self.response_id:
                return
            self.open = False
            self.completed = ev.status == 'completed'
            self.cancelled = ev.status not in (None, 'completed')
        elif isinstance(ev, (PlaybackFlushed, InputSuppressed)):
            self.completed = self.settled = False
            self.cancelled = True
            self.ends_question = False
        else:
            return
        self.update_timeout()

    def flush(self):
        # Like the SDK's WAV sink, there is no pending hardware queue.
        return 0

    def write(self, data):
        now = time.monotonic()
        self.delivery.output(now)
        if self.multi:
            # The pinned SDK writes the queue head before popping it. Use
            # its PCM identity, never the newest control event, for late audio.
            current = self.call._playback[0][2]
            if current is not None and self.audio_id is not None and current != self.audio_id and not self.cancelled:
                self.segments.boundary(self.audio)
            self.audio_id = current
        if pcm_rms(data) >= 300:
            if self.multi:
                self.segments.audible = True
            self.last = time.monotonic()
            if self.first is None:
                self.first = self.last
            self.update_timeout()
            if self.continuous and self.call is not None:
                # Renew only on audible output. Silence still trips the SDK's idle guard.
                self.call.overall_timeout = max(self.call.overall_timeout, self.last-self.started+35)
        self.received += len(data)
        self.audio.extend(data if self.continuous else data[:LIMIT-len(self.audio)])
        if self.segments:
            self.segments.push(self.audio)
            if self.multi:
                self.defer_boundary()
        if not self.continuous and len(self.audio) == LIMIT:
            raise Full()
        self.delivery.write = max(self.delivery.write, time.monotonic() - now)
        return 0


class Full(Exception):
    pass


def elapsed(start, end=None):
    return round(1000 * ((time.monotonic() if end is None else end) - start))


class MeasuredCall(VoiceCall):
    """Observe successful SDK sends and teardown. Never retain event payloads."""
    sent = 0
    source_done = False
    first_send = last_send = cleanup = None

    # Observe the pinned SDK's accepted PCM before and after turn confirmation.
    # Keep its gating, buffering, drop policy and frame order untouched.
    def _hold(self, held, size):
        if isinstance(held, tuple):
            self.delivery.held_audio(size, time.monotonic())
        return super()._hold(held, size)

    def _clear_waiting(self):
        self.delivery.release(time.monotonic())
        return super()._clear_waiting()

    def _queue_pcm(self, pcm, response_id):
        self.delivery.queue(len(pcm), time.monotonic())
        return super()._queue_pcm(pcm, response_id)

    async def _event(self, event):
        admitted = await super()._event(event)
        if event['type'] == 'input_audio_buffer.append' and not self.source_done:
            self.sent += 1
            self.last_send = time.monotonic()
            if self.first_send is None:
                self.first_send = self.last_send
        return admitted

    async def _cleanup(self):
        self.cleanup = time.monotonic()
        await super()._cleanup()


async def frames(pcm, reply=None, speed=1):
    if speed not in INPUT_SPEEDS:
        raise ValueError('Invalid input speed')
    due = time.monotonic()
    for i in range(0, len(pcm), FRAME_BYTES):
        if speed != 1:
            # Live mode would discard gated frames. Pause the recorded source
            # and fail closed if the gate races a send. Never replay a turn.
            call = reply.call
            await asyncio.sleep(max(0, due - time.monotonic()))
            while call._gated():
                await asyncio.sleep(0.04)
            due = max(due + FRAME_BYTES / (48000 * speed), time.monotonic())
        yield pcm[i:i + FRAME_BYTES]
        if speed != 1 and call.sent != i // FRAME_BYTES + 1:
            raise ConnectionError('Skipped voice frame')
    if reply is not None:
        reply.eof = True
        if reply.call is not None:
            reply.call.source_done = True
        reply.update_timeout()


class Presence:
    """Keep the SDK control connection separate from the single-turn media connection."""
    def __init__(self, device, vm):
        self.owner = (device['node_id'], muse_api.vm_session_id(vm))
        self.ready = threading.Event()
        self.result = {'error':'Call failed','stage':'register'}
        self.until = time.monotonic() + 75
        # The long-lived control task needs no device access or refresh token.
        identity = {k:device[k] for k in ('node_id','noise_host')}
        self.worker = threading.Thread(target=self.run,args=(identity,vm),daemon=True)
        self.worker.start()

    def run(self, identity, vm):
        try:
            self.result = asyncio.run(ask(identity,vm,None,presence=self))
        except Exception as exc:
            self.result = {'error':'Call failed','stage':'register','reason':failure_code(exc)}
        finally:
            self.ready.set()

    def ack(self):
        self.result = {'status':'registered'}
        self.ready.set()


_current = None
_guard = threading.Lock()


def register(device, vm, metrics=None):
    global _current
    with _guard:
        if _current is not None and _current.worker.is_alive():
            if _current.owner != (device['node_id'],muse_api.vm_session_id(vm)):
                return {'error':'Busy'}
            if metrics is not None:
                metrics['controlReused'] = True
            _current.until = time.monotonic() + 75
        else:
            if metrics is not None:
                metrics['controlReused'] = False
            _current = Presence(device,vm)
        current = _current
    if not current.ready.wait(30):
        return {'error':'Registration timeout'}
    return current.result


async def voice_turn(link, node, pcm, metrics, speed=1, emit=None, continuous=False, growing=False, early=False, kbps=18, multi=False):
    if growing and continuous and emit and early and multi:
        with response_files(None, kbps, metrics.get('flow') is True, metrics.get('quickHead') is True,
                            metrics.get('smooth') is True, metrics.get('joinHead') is True) as files:
            return await _voice_turn(link, node, pcm, metrics, speed, emit, continuous, None, files=files)
    if growing and continuous and emit and early:
        with encoder(kbps) as packets, encoder(kbps) as second:
            return await _voice_turn(link, node, pcm, metrics, speed, emit, continuous, packets, second)
    if growing and continuous and emit:
        with encoder(kbps) as packets:
            return await _voice_turn(link, node, pcm, metrics, speed, emit, continuous, packets)
    return await _voice_turn(link, node, pcm, metrics, speed, emit, continuous, None)


async def _voice_turn(link, node, pcm, metrics, speed, emit, continuous, packets, second=None, files=None):
    """One admission and explicit end-call per recording, even on a warm link."""
    started = time.monotonic()
    def publish(part):
        if continuous and _current is not None and _current.owner[0] == node:
            _current.until = time.monotonic() + 75
        before = time.monotonic()
        emit(part)
        reply.delivery.emit = max(reply.delivery.emit, time.monotonic() - before)
    if files is not None:
        segments = files
        segments.emit = publish
    elif packets:
        segments = EarlyFile(publish, packets, second) if second else GrowingFile(publish, packets)
    else:
        segments = (ContinuousSegments if continuous else Segments)(publish) if emit else None
    reply = Reply(segments)
    deadline = 35 + max(0, len(pcm) / 48000 - 10)
    call = MeasuredCall(link, device_id=node, half_duplex=True, idle_timeout=NORMAL_IDLE,
                        overall_timeout=deadline, cleanup_timeout=3, on_event=reply.event)
    call.expected = (len(pcm) + FRAME_BYTES - 1) // FRAME_BYTES
    reply.call = call
    call.delivery = reply.delivery
    reply.delivery.monitor()
    try:
        source = frames(pcm, reply, speed)
        if speed == 1:
            await call.run(source, reply)
        else:
            await call.run(source, reply, realtime_input=True)
    except Full:
        metrics["limited"] = True
    finally:
        reply.delivery.finish(metrics)
        reply.cancel_tail()
        reply.call = None
        finished = time.monotonic()
        metrics.update(replyMs=reply.received//48, speed=speed, clipMs=round(len(pcm)/48), voiceMs=elapsed(started, finished),
                       sentFrames=call.sent, inputFrames=call.expected, endAck=call.end_call_acknowledged,
                       drained=not call.media_drain_incomplete)
        if call.first_send is not None:
            metrics.update(setupMs=elapsed(started, call.first_send),
                           sendMs=elapsed(call.first_send, call.last_send))
            if reply.first is not None:
                metrics['afterSendMs'] = elapsed(call.last_send, reply.first)
        if reply.last is not None:
            metrics.update(firstAudioMs=elapsed(started, reply.first),
                           receivingMs=elapsed(reply.first, reply.last),
                           tailMs=elapsed(reply.last, finished), settled=call.idle_timeout == SETTLED_IDLE)
        if call.cleanup is not None:
            metrics['cleanupMs'] = elapsed(call.cleanup, finished)
    if speed != 1 and (call.sent != call.expected or not reply.eof or not call.end_call_acknowledged):
        raise ConnectionError('Incomplete voice turn')
    if reply.tail_failed:
        return {'error': 'Reply interrupted'}
    if continuous and (call.reason == 'overall_timeout' or call.media_drain_incomplete):
        return {'error': 'Reply interrupted'}
    cue = {'followUp': True} if reply.wants_reply(call) else {}
    if files is not None:
        metrics['responseSplits'] = files.breaks
        if not reply.audio and files.breaks:
            # No follow-up came. Confirm the already delivered file without
            # manufacturing a silence clip or replaying it.
            return {'finished': True, 'part': files.index, 'growing': True, **cue}
    if not reply.audio:
        return {'error': 'No voice reply'}
    encoding = time.monotonic()
    if segments and (segments.index or packets or files is not None):
        result = segments.take(reply.audio, len(reply.audio))
        metrics.update(encodeMs=elapsed(encoding), parts=segments.index)
        return {**result, **cue}
    audio = base64.b64encode(encode(bytes(reply.audio))).decode()
    metrics['encodeMs'] = elapsed(encoding)
    return {'audio': audio, 'ms': len(reply.audio) // 48}


class PreparedMedia:
    """One expiring, unregistered transport. No session admission before Stop."""
    def __init__(self, owner):
        self.owner = owner
        self.deadline = time.monotonic() + 35
        self.lock = threading.Lock()
        self.ready = False
        self.request = None
        self.done = Future()

    def submit(self, owner, operation):
        with self.lock:
            if owner != self.owner or not self.ready or self.request or time.monotonic() >= self.deadline:
                return None
            self.request = operation
            return self.done

    async def wait(self, link, task):
        with self.lock:
            self.ready = True
        try:
            while not task.done() and time.monotonic() < self.deadline:
                with self.lock:
                    op = self.request
                if op:
                    return await op(link)
                await asyncio.sleep(0.025)
            return {'error':'Connection expired'}
        finally:
            with self.lock:
                self.ready = False

    def run(self, identity, vm):
        global _spare
        result = {'error':'Connection failed'}
        try:
            result = asyncio.run(ask(identity, vm, None, prepared=self))
        except Exception:
            pass
        finally:
            with self.lock:
                self.ready = False
                self.request = None
            # Do not retain the last voice result or its ticket in a global.
            with _guard:
                if _spare is self:
                    _spare = None
            if not self.done.done():
                self.done.set_result(result)


_spare = None

# One post-Stop lookup, scoped to a server-generated ticket and the
# encrypted credential revision checked by the Worker. Keep only VM
# routing information in RAM. A miss never delays an ordinary lookup.
_upload = None


def forget_upload(owner):
    global _upload
    with _guard:
        if _upload and _upload[0] == owner:
            _upload = None


def remember_upload(owner, vm, deadline):
    global _upload
    remaining = deadline - time.monotonic()
    if remaining <= 0 or not vm.get('vm_auth_token'):
        return
    route = {'vm_id': muse_api.vm_session_id(vm), 'vm_auth_token': vm['vm_auth_token']}
    with _guard:
        _upload = (owner, deadline, route)
    timer = threading.Timer(remaining, forget_upload, args=(owner,))
    timer.daemon = True
    timer.start()


def claim_upload(owner):
    global _upload
    with _guard:
        if _upload and _upload[0] == owner:
            _, deadline, vm = _upload
            _upload = None
            if time.monotonic() < deadline:
                return vm


def media_owner(ticket, device, vm):
    return (ticket, device['node_id'], device['noise_host'], muse_api.vm_session_id(vm))


def prepare_media(ticket, device, vm):
    global _spare
    with _guard:
        if _spare and not _spare.done.done():
            return {'prepared':False}
        _spare = PreparedMedia(media_owner(ticket,device,vm))
        identity = {k:device[k] for k in ('node_id','noise_host')}
        threading.Thread(target=_spare.run, args=(identity,vm), daemon=True).start()
        return {'prepared':True}


async def exchange(device, vm, pcm, metrics, speed=1, emit=None, continuous=False, growing=False, early=False, kbps=18, multi=False, room=None, ticket=None):
    # Both transport handshakes can start together. No voice session or
    # audio is admitted until registration has been acknowledged.
    async def registration():
        started = time.monotonic()
        try:
            return await asyncio.to_thread(register, device, vm, metrics)
        finally:
            metrics['controlMs'] = elapsed(started)

    control = asyncio.create_task(registration())
    try:
        spare = _spare
        if ticket and (pcm is not None or room):
            metrics['mediaReused'] = False
            owner = media_owner(ticket,device,vm)
            if spare and spare.owner == owner and spare.ready:
                started = time.monotonic()
                status = await control
                if status.get('status') != 'registered':
                    return status

                async def use(link):
                    metrics.update(connectMs=elapsed(started), transportMs=0, mediaReused=True)
                    if room:
                        return await room.run(link, device['node_id'])
                    return await voice_turn(link, device['node_id'], pcm, metrics, speed, emit,
                                            continuous, growing, early, kbps, multi)
                done = spare.submit(owner, use)
                if done is not None:
                    # A claimed turn must never be resubmitted on another link.
                    return await asyncio.shield(asyncio.wrap_future(done))
        return await ask(device, vm, pcm, control=control, metrics=metrics, speed=speed, emit=emit, continuous=continuous, growing=growing, early=early, kbps=kbps, multi=multi, room=room)
    finally:
        await control


async def ask(device, vm, pcm, *, presence=None, prepared=None, control=None, metrics=None, portrait=False, speed=1, emit=None, continuous=False, growing=False, early=False, kbps=18, multi=False, room=None):
    register = presence is not None
    node = device['node_id']
    link = LinkSession(
        noise_host=server_hosts.noise_host(device['noise_host']),
        vm_id=muse_api.vm_session_id(vm), vm_auth_token=vm['vm_auth_token'],
        app_id=None if register else 'hatch-web', register_device=register,
        device=DeviceDescription(node, 'Muse', __version__, {}, model_id='muse-mic-zepp',
                                 model_name='Amazfit Active 3 Premium'),
        run_command=lambda *args: {'ok': False, 'error': 'unsupported command'},
    )
    stop = asyncio.Event()
    task = asyncio.create_task(link.run(stop))
    metrics = metrics if metrics is not None else {}
    connecting = time.monotonic()
    stage = 'transport'
    try:
        await link.wait_transport_ready(15)
        metrics['transportMs'] = elapsed(connecting)
        if prepared:
            return await prepared.wait(link, task)
        if portrait:
            if isinstance(portrait, tuple):
                if portrait[1]=='still':
                    return await fetch_still(link, portrait[0])
                return await fetch_motion(link, portrait[0], portrait[1]=='extra')
            if isinstance(portrait, str):
                return await fetch_idle(link, portrait)
            return await profile(link)
        if register:
            stage = 'register'
            await link.wait_registered(12)
            presence.ack()
            while not task.done() and time.monotonic() < presence.until:
                await asyncio.wait([task],timeout=1)
            return {'status': 'registered'}
        if control is not None:
            registration = await control
            if registration.get('status') != 'registered':
                return registration
        if room is not None:
            metrics['connectMs'] = elapsed(connecting)
            return await room.run(link,node)
        if pcm is None:
            return {'status': 'ready'}
        metrics['connectMs'] = elapsed(connecting)
        stage = 'voice'
        return await voice_turn(link, node, pcm, metrics, speed, emit, continuous, growing, early, kbps, multi)
    except Exception as exc:
        return {'error':'Call failed', 'stage':stage, 'reason':failure_code(exc)}
    finally:
        closing = time.monotonic()
        stop.set()
        try:
            outcome = await asyncio.wait_for(task, 4)
            if outcome is not None and getattr(outcome,'value',None) in (
                    'auth_rejected', 'forbidden', 'unreachable', 'unpaired'):
                raise ConnectionError(outcome.value)
        except TimeoutError:
            pass
        metrics['disconnectMs'] = elapsed(closing)


# No exception messages, HTTP bodies, credentials or speech cross the admin API.
def failure_code(exc):
    known = {
        'Skipped voice frame':'input_gated',
        'Incomplete voice turn':'input_incomplete',
        'voice readiness timed out':'voice_timeout',
        'voice response ended before readiness':'voice_eof',
        'voice session failed':'voice_rejected',
        'voice end-call was not acknowledged':'end_call',
        'voice playback buffer full':'playback_full',
        'Noise transport did not become ready':'noise_unavailable',
        'session ended before registration':'register_closed',
    }
    return known.get(str(exc),type(exc).__name__)


def turn(payload, emit=None):
    kbps = payload.get('replyKbps', 18)
    if type(kbps) is not int or kbps not in (10, 14, 16, 18):
        return {'error': 'Invalid reply rate'}
    if emit and payload.get('streamTest') is True:
        # Admin transport test. No device identity, network call or user audio.
        if payload.get('early') is True and payload.get('multi') is True:
            if payload.get('flow') == 1:
                with response_files(emit,kbps,True,payload.get('quickHead') is True,payload.get('smooth') is True,
                                    payload.get('joinHead') is True) as clips:
                    tone=b'\x40\x20'*24
                    pcm=bytearray(tone*2000 + bytes(400*48) + tone*3200 + bytes(400*48) + tone*4000)
                    if clips.join_head:
                        pcm = bytearray(tone*10000)
                    elif clips.smooth:
                        pcm = bytearray((tone*3000 + bytes(400*48))*3 + tone*3000)
                    elif payload.get('quickHead') is True:
                        pcm = bytearray(tone*10000)
                    clips.push(pcm)
                    return {**clips.take(pcm,len(pcm)), 'replyKbps':kbps}
            with response_files(emit, kbps) as clips:
                for duration in (1200, 800, 2600):
                    pcm = bytearray(b'\x40\x20'*(duration*24))
                    clips.audible = True
                    clips.push(pcm)
                    if duration != 2600:
                        clips.boundary(pcm)
                return {**clips.take(pcm, len(pcm)), 'replyKbps': kbps}
        if payload.get('early') is True:
            with encoder(kbps) as first, encoder(kbps) as tail:
                clips = EarlyFile(emit, first, tail)
                pcm = bytearray(b'\x40\x20'*108000 + bytes(19200) + b'\x40\x20'*93600)
                clips.push(pcm)
                return {**clips.take(pcm, len(pcm)), 'replyKbps': kbps}
        with encoder(kbps) as packets:
            clips = GrowingFile(emit, packets)
            pcm = bytearray(48000)
            clips.send_pending(pcm)
            time.sleep(0.5)
            return {**clips.take(pcm, len(pcm)), 'replyKbps': kbps}
    if payload.get('health') is True:
        return {'version':38}
    if 'previewFrame' in payload:
        try:
            return preview_frame(payload['previewFrame'])
        except (TypeError, ValueError, subprocess.SubprocessError):
            return {'error': 'Invalid preview'}
    if 'idle' in payload:
        try:
            return sheet(base64.b64decode(payload['idle'], validate=True), payload['key'], payload.get('edge', 176))
        except subprocess.TimeoutExpired:
            return {'error': 'Portrait timeout'}
        except (ValueError, subprocess.CalledProcessError):
            return {'error': 'Invalid portrait'}
    if payload.get('chatControl'):
        return dialog.control(payload.get('chatKey'),payload['chatControl'])
    portrait = payload.get('portrait') is True
    start = time.monotonic()
    probe = payload.get('probe') is True
    pcm = None
    renew_only = payload.get('renewOnly') is True
    ticket = payload.get('ticket')
    if not isinstance(ticket, str) or len(ticket) != 64:
        ticket = None
    prepare = ticket and payload.get('prepare') is True
    if not probe and not portrait and not renew_only and not prepare:
        try:
            pcm = decode(base64.b64decode(payload['audio'], validate=True))
        except (ValueError, KeyError, TypeError):
            return {'error': 'Clip format'}
    metrics = {'decodeMs': elapsed(start)}
    if payload.get('flow') == 1 and payload.get('multi') is True:
        metrics['flow'] = True
        if payload.get('quickHead') is True:
            metrics['quickHead'] = True
            if payload.get('smooth') is True:
                metrics['smooth'] = True
                if payload.get('joinHead') is True:
                    metrics['joinHead'] = True
    chat_key = payload.get('chatKey')
    if chat_key:
        if not (emit and pcm and payload.get('multi') and len(chat_key)==64):
            return {'error':'Invalid chat'}
        if payload.get('previous'):
            return dialog.handle(sys.modules[__name__], chat_key, payload['previous'], pcm, metrics, emit)
    d = payload['device']
    if not server_hosts.api_allowed(d['api_url_v2']) or not server_hosts.noise_allowed(d['noise_host']):
        return {'error': 'Muse host'}
    api = muse_api.api_root(d['api_url_v2'])
    # Only the room requests rotation. It joins concurrent 401s and saves
    # the new encrypted record before retrying the original operation.
    if renew_only:
        tokens, code = muse_api.refresh_device_token(d['refresh_token'], d['node_id'], api)
        if not tokens:
            return {'error': 'Pair Muse again' if code == 401 else 'Refresh failed'}
        # Commit rotation in the encrypted vault before any voice connection.
        return {'rotate': {k: tokens[k] for k in ('access_token', 'refresh_token')}}
    lookup = time.monotonic()
    lease = payload.get('lease')
    owner = None
    if ticket and isinstance(lease, str) and len(lease) == 64:
        owner = (lease, ticket, d['node_id'], d['noise_host'], d['vm_id'], api)
    cached = claim_upload(owner) if owner and pcm and metrics.get('flow') else None
    if owner and pcm:
        metrics['lookupReused'] = cached is not None
    if cached is not None:
        vms, status = [cached], 200
    else:
        vms, status = muse_api.fetch_vms_with_status(d['access_token'], api)
    metrics['lookupMs'] = elapsed(lookup)
    if status == 401:
        return {'renew': True}
    if portrait and status != 200:
        return {'key': None, 'reason': 'lookup'}
    if status != 200:
        return {'error': 'Muse offline'}
    matches = [vm for vm in vms if muse_api.vm_session_id(vm) == d['vm_id']]
    if len(matches) != 1:
        return {'error': 'Check Muse VM'}
    if prepare:
        if owner:
            remember_upload(owner, matches[0], lookup + 8)
        return prepare_media(ticket, d, matches[0])
    try:
        if portrait:
            # Internal operation only, after checking the paired device's current lease.
            if payload.get('wakePortrait') is True:
                answer = muse_api.wake_vm(d['access_token'], d['vm_id'], api)
                return {'wakeStatus': answer.status, 'retryAfter': answer.retry_after}
            key = payload.get('idleKey')
            action = 'extra' if payload.get('extra') is True else 'motion' if payload.get('motion') is True else 'still' if payload.get('still') is True else None
            result = asyncio.run(ask(d, matches[0], None, portrait=(key,action) if action else key or True))
            if not any(field in result for field in ('movie','movies','still')):
                return result
            try:
                if 'still' in result:
                    return from_still(result['still'])
                if 'movies' in result:
                    return motion_sheet(result['movies'], key, action=='extra')
                return from_movie(result['movie'], key, payload.get('edge',176))
            except subprocess.TimeoutExpired:
                return {'error': 'Portrait timeout'}
            except (ValueError, OSError, subprocess.CalledProcessError):
                return {'error': 'Invalid portrait'}
        if chat_key:
            identity = {k:d[k] for k in ('node_id','noise_host')}
            vm = matches[0]
            return dialog.handle(sys.modules[__name__], chat_key, None, pcm, metrics, emit,
                                 lambda room: exchange(identity, vm, None, metrics, room=room, ticket=ticket))
        speed = payload.get('inputSpeed', 1) if pcm is not None else 1
        if type(speed) is not int or speed not in INPUT_SPEEDS:
            return {'error': 'Invalid input speed'}
        continuous = emit is not None and payload.get('continuous') is True
        growing = continuous and payload.get('growing') is True
        if pcm is not None and growing:
            metrics['replyKbps'] = kbps
        early = growing and payload.get('early') is True
        result = asyncio.run(exchange(d, matches[0], pcm, metrics, speed, emit=emit, continuous=continuous, growing=growing, early=early, kbps=kbps, multi=payload.get("multi") is True, ticket=ticket))
        if probe and result.get('status') == 'ready':
            result['registered'] = True
        if pcm is not None:
            metrics['engineMs'] = elapsed(start)
            result['timings'] = metrics
        return result
    except Exception as exc:
        reason = str(exc) if str(exc) in ('auth_rejected','forbidden','unreachable','unpaired') else failure_code(exc)
        return {'error': 'Call failed', 'stage':'session', 'reason':reason}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def stream_turn(self, payload):
        self.protocol_version = 'HTTP/1.1'
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('Transfer-Encoding', 'chunked')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True

        def send(value):
            data = json.dumps(value, separators=(',', ':')).encode() + b'\n'
            self.wfile.write(b'%x\r\n' % len(data) + data + b'\r\n')
            self.wfile.flush()

        try:
            try:
                result = turn(payload, lambda part: send({'clip': part}))
            except Exception:
                result = {'error':'Relay error'}
            send({'final': result})
            self.wfile.write(b'0\r\n\r\n')
        except OSError:
            pass

    def do_POST(self):
        try:
            size = int(self.headers.get('Content-Length', 0))
            if self.path != '/turn' or not 0 < size <= 2500100:
                return self.send_error(400)
            payload = json.loads(self.rfile.read(size))
            if payload.get('stream') is True:
                return self.stream_turn(payload)
            result = turn(payload)
        except Exception:
            result = {'error': 'Relay error'}
        body = json.dumps(result).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    tls.client_context()
    # PID 1 must handle SIGTERM for Cloudflare to retire idle instances promptly.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    ThreadingHTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
