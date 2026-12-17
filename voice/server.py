"""Private Cloudflare Container. No command handler, audio files or request logs."""
import asyncio
import base64
import json
import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from musegadget import __version__, muse_api, server_hosts, tls
from musegadget.link_client import DeviceDescription, LinkSession
from musegadget.voice_call import VoiceCall, FRAME_BYTES
from audio import decode, encode

logging.disable(logging.CRITICAL)
LIMIT = 16 * 48000


class Reply:
    def __init__(self):
        self.audio = bytearray()

    def write(self, data):
        self.audio.extend(data[:LIMIT-len(self.audio)])
        if len(self.audio) == LIMIT:
            raise Full()


class Full(Exception):
    pass


async def frames(pcm):
    for i in range(0, len(pcm), FRAME_BYTES):
        yield pcm[i:i + FRAME_BYTES]


async def ask(device, vm, pcm):
    node = device['node_id']
    link = LinkSession(
        noise_host=server_hosts.noise_host(device['noise_host']),
        vm_id=muse_api.vm_session_id(vm), vm_auth_token=vm['vm_auth_token'],
        app_id='hatch-web', register_device=False,
        device=DeviceDescription(node, 'Muse Mic', __version__, {}),
        run_command=lambda *args: {'ok': False, 'error': 'unsupported command'},
    )
    stop = asyncio.Event()
    task = asyncio.create_task(link.run(stop))
    reply = Reply()
    try:
        await link.wait_transport_ready(12)
        call = VoiceCall(link, device_id=node, half_duplex=True, idle_timeout=7,
                         overall_timeout=35, cleanup_timeout=3)
        try:
            await call.run(frames(pcm), reply)
        except Full:
            pass
    finally:
        stop.set()
        try:
            await asyncio.wait_for(task, 3)
        except TimeoutError:
            pass
    if not reply.audio:
        return {'error': 'No voice reply'}
    return {'audio': base64.b64encode(encode(bytes(reply.audio))).decode(),
            'ms': len(reply.audio) // 48}


def turn(payload):
    try:
        pcm = decode(base64.b64decode(payload['audio'], validate=True))
    except (ValueError, KeyError, TypeError):
        return {'error': 'Clip format'}
    d = payload['device']
    if not server_hosts.api_allowed(d['api_url_v2']) or not server_hosts.noise_allowed(d['noise_host']):
        return {'error': 'Muse host'}
    api = muse_api.api_root(d['api_url_v2'])
    vms, status = muse_api.fetch_vms_with_status(d['access_token'], api)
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
        return asyncio.run(ask(d, matches[0], pcm))
    except Exception:
        return {'error': 'Call failed'}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        try:
            size = int(self.headers.get('Content-Length', 0))
            if self.path != '/turn' or not 0 < size <= 180000:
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
    ThreadingHTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
