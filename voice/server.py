"""Private Cloudflare Container. No command handler, audio files or request logs."""
import asyncio
import base64
import json
import logging
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from musegadget import __version__, muse_api, server_hosts, tls
from musegadget.link_client import DeviceDescription, LinkSession
from musegadget.voice_call import (VoiceCall, FRAME_BYTES, Working, ResponseStarted,
                                   ResponseDone, PlaybackFlushed, InputSuppressed, pcm_rms)
from portrait import read_key, sheet
from audio import decode, encode

logging.disable(logging.CRITICAL)
LIMIT = 16 * 48000
NORMAL_IDLE = 7.0
SETTLED_IDLE = 0.95


class Reply:
    # This is a memory sink, not a speaker. Report zero pending samples so
    # the SDK can drain received audio without a second real-time playback.
    queue_bytes = LIMIT
    queued_bytes = 0

    def __init__(self):
        self.audio = bytearray()
        self.call = None
        self.eof = self.working = self.settled = self.completed = False
        self.open = self.cancelled = False
        self.response_id = None
        self.first = self.last = None

    def update_timeout(self):
        if self.call is None:
            return
        # A provider can finish before the last audio arrives. Leave the
        # SDK watchdog in charge of queued audio, active turns and cleanup.
        done = (self.eof and self.last is not None and not self.working and
                not self.open and not self.cancelled and (self.completed or self.settled))
        self.call.idle_timeout = SETTLED_IDLE if done else NORMAL_IDLE

    def event(self, ev):
        if isinstance(ev, Working):
            self.working = ev.working
            self.settled = not ev.working
            if self.working:
                self.completed = False
        elif isinstance(ev, ResponseStarted):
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
        else:
            return
        self.update_timeout()

    def flush(self):
        # Like the SDK's WAV sink, there is no pending hardware queue.
        return 0

    def write(self, data):
        if pcm_rms(data) >= 300:
            self.last = time.monotonic()
            if self.first is None:
                self.first = self.last
            self.update_timeout()
        self.audio.extend(data[:LIMIT-len(self.audio)])
        if len(self.audio) == LIMIT:
            raise Full()
        return 0


class Full(Exception):
    pass


async def frames(pcm, reply=None):
    for i in range(0, len(pcm), FRAME_BYTES):
        yield pcm[i:i + FRAME_BYTES]
    if reply is not None:
        reply.eof = True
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


def register(device, vm):
    global _current
    with _guard:
        if _current is not None and _current.worker.is_alive():
            if _current.owner != (device['node_id'],muse_api.vm_session_id(vm)):
                return {'error':'Busy'}
            _current.until = time.monotonic() + 75
        else:
            _current = Presence(device,vm)
        current = _current
    if not current.ready.wait(30):
        return {'error':'Registration timeout'}
    return current.result


async def exchange(device, vm, pcm, metrics):
    # Both transport handshakes can start together. No voice session or
    # audio is admitted until registration has been acknowledged.
    control = asyncio.create_task(asyncio.to_thread(register, device, vm))
    try:
        return await ask(device, vm, pcm, control=control, metrics=metrics)
    finally:
        await control


async def ask(device, vm, pcm, *, presence=None, control=None, metrics=None, portrait=False):
    register = presence is not None
    node = device['node_id']
    link = LinkSession(
        noise_host=server_hosts.noise_host(device['noise_host']),
        vm_id=muse_api.vm_session_id(vm), vm_auth_token=vm['vm_auth_token'],
        app_id=None if register else 'hatch-web', register_device=register,
        device=DeviceDescription(node, 'Muse Mic', __version__, {}, model_id='muse-mic-zepp',
                                 model_name='Amazfit Active 3 Premium'),
        run_command=lambda *args: {'ok': False, 'error': 'unsupported command'},
    )
    stop = asyncio.Event()
    task = asyncio.create_task(link.run(stop))
    reply = Reply()
    stage = 'transport'
    try:
        await link.wait_transport_ready(15)
        if portrait:
            return {'key': await read_key(link)}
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
        if pcm is None:
            return {'status': 'ready'}
        stage = 'voice'
        started = time.monotonic()
        # Keep the original deadline for short clips. Muse consumes PCM at 1x.
        deadline = 35 + max(0, len(pcm) / 48000 - 10)
        call = VoiceCall(link, device_id=node, half_duplex=True, idle_timeout=NORMAL_IDLE,
                         overall_timeout=deadline, cleanup_timeout=3, on_event=reply.event)
        reply.call = call
        try:
            await call.run(frames(pcm,reply), reply)
        except Full:
            pass
        finally:
            reply.call = None
        if metrics is not None and reply.last is not None:
            metrics.update(firstAudioMs=round(1000*(reply.first-started)),
                           tailMs=round(1000*(time.monotonic()-reply.last)),
                           settled=call.idle_timeout == SETTLED_IDLE)
    except Exception as exc:
        return {'error':'Call failed', 'stage':stage, 'reason':failure_code(exc)}
    finally:
        stop.set()
        try:
            outcome = await asyncio.wait_for(task, 4)
            if outcome is not None and getattr(outcome,'value',None) in (
                    'auth_rejected', 'forbidden', 'unreachable', 'unpaired'):
                raise ConnectionError(outcome.value)
        except TimeoutError:
            pass
    if not reply.audio:
        return {'error': 'No voice reply'}
    return {'audio': base64.b64encode(encode(bytes(reply.audio))).decode(),
            'ms': len(reply.audio) // 48}


# No exception messages, HTTP bodies, credentials or speech cross the admin API.
def failure_code(exc):
    known = {
        'voice readiness timed out':'voice_timeout',
        'voice response ended before readiness':'voice_eof',
        'voice session failed':'voice_rejected',
        'voice end-call was not acknowledged':'end_call',
        'voice playback buffer full':'playback_full',
        'Noise transport did not become ready':'noise_unavailable',
        'session ended before registration':'register_closed',
    }
    return known.get(str(exc),type(exc).__name__)


def turn(payload):
    if payload.get('health') is True:
        return {'version':7}
    if 'idle' in payload:
        return sheet(base64.b64decode(payload['idle'], validate=True), payload['key'])
    portrait = payload.get('portrait') is True
    start = time.monotonic()
    probe = payload.get('probe') is True
    pcm = None
    if not probe and not portrait:
        try:
            pcm = decode(base64.b64decode(payload['audio'], validate=True))
        except (ValueError, KeyError, TypeError):
            return {'error': 'Clip format'}
    d = payload['device']
    if not server_hosts.api_allowed(d['api_url_v2']) or not server_hosts.noise_allowed(d['noise_host']):
        return {'error': 'Muse host'}
    api = muse_api.api_root(d['api_url_v2'])
    vms, status = muse_api.fetch_vms_with_status(d['access_token'], api)
    if portrait and status != 200:
        return {'key': None}  # Token rotation belongs to the serialised voice path.
    if status == 401:
        tokens, code = muse_api.refresh_device_token(d['refresh_token'], d['node_id'], api)
        if not tokens:
            return {'error': 'Pair Muse again' if code == 401 else 'Refresh failed'}
        # Commit rotation in the encrypted vault before any voice connection.
        return {'rotate': {k: tokens[k] for k in ('access_token', 'refresh_token')}}
    if status != 200:
        return {'error': 'Muse offline'}
    matches = [vm for vm in vms if muse_api.vm_session_id(vm) == d['vm_id']]
    if len(matches) != 1:
        return {'error': 'Check Muse VM'}
    try:
        if portrait:
            return asyncio.run(ask(d, matches[0], None, portrait=True))
        metrics = {}
        result = asyncio.run(exchange(d, matches[0], pcm, metrics))
        if probe and result.get('status') == 'ready':
            result['registered'] = True
        if 'audio' in result:
            metrics['engineMs'] = round(1000*(time.monotonic()-start))
            result['timings'] = metrics
        return result
    except Exception as exc:
        reason = str(exc) if str(exc) in ('auth_rejected','forbidden','unreachable','unpaired') else failure_code(exc)
        return {'error': 'Call failed', 'stage':'session', 'reason':reason}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        try:
            size = int(self.headers.get('Content-Length', 0))
            if self.path != '/turn' or not 0 < size <= 1410000:
                return self.send_error(400)
            result = turn(json.loads(self.rfile.read(size)))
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
