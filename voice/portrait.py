"""Read a pinned gadget identity and convert a single cached idle clip in memory."""
from imageio_ffmpeg import get_ffmpeg_exe
import asyncio
import os
import base64
import colorsys
import hashlib
import re
import struct
import subprocess
import zlib


def source_key(response):
    # Match avatar_clip_source_key in the ESP32 SDK, including its NUL separator.
    if response.get('ok') is not True:
        return None
    identity = response.get('result') or {}
    image = (identity.get('avatar') or {}).get('image') or {}
    ms = identity.get('updated_ms')
    if type(ms) not in (int, float) or not 0 <= ms < 2**53:
        return None
    for kind in ('light', 'dark'):
        path = image.get(kind)
        if (isinstance(path, str) and len(path) < 512 and path.isascii() and
                path.startswith('/api/gadget/identity/avatar?') and path.isprintable()):
            canonical = re.sub(r'&size=[0-9]{1,4}&format=webp$', '', path)
            return hashlib.sha256((canonical+'\0'+str(int(ms))).encode()).hexdigest()
    return None


async def identity(link):
    reply = await link.request('GET', '/api/gadget/identity', headers=link._http_headers(),
                               timeout=6, service='gadget')
    if reply.get('ok'):
        return reply.get('response') or {}
    return {}


async def read_key(link):
    return source_key(await identity(link))


def idle_path(response, key):
    if not key or source_key(response) != key:
        return None
    avatar = response['result']['avatar']
    variants = avatar.get('video_variants') or {}
    item = variants.get('idle') or {}
    for kind in ('light', 'dark'):
        path = item.get(kind)
        if (isinstance(path, str) and len(path) < 512 and
                re.fullmatch(r'/api/gadget/identity/avatar\?[!-~]+', path) and
                not any(c in path for c in ('#', '"', '\\'))):
            return path
    return None


async def download(link, path):
    # The pinned SDK's stream_http routes to daemon. Use its bounded response
    # reader with the same gadget service and headers as the identity request.
    from musegadget.link_client import HttpStream
    limit = 2 * 1024 * 1024
    stream = HttpStream(limit)
    sid = None

    def begin():
        nonlocal sid
        req = link._transport.encrypt_http_request('GET', path, service='gadget',
                                                   headers=link._http_headers())
        sid = req.stream_id
        link._streams[sid] = stream
        return req

    try:
        async with asyncio.timeout(15):
            await link._send_complete(begin)
            await stream.ready
            if stream.status != 200:
                return None
            data = bytearray()
            async for chunk in stream:
                if len(data)+len(chunk) > limit:
                    return None
                data.extend(chunk)
            return data if data[4:8] == b'ftyp' else None
    finally:
        if sid is not None:
            link._streams.pop(sid, None)
            if not stream.ended and not stream.reset_requested:
                try:
                    await asyncio.wait_for(link._send_complete(lambda: link._transport.encrypt_reset(
                        sid, service='gadget', reason='portrait closed')), 1)
                except Exception:
                    pass
        stream.close()


async def fetch_idle(link, key):
    path = idle_path(await identity(link), key)
    if not path:
        return {'error': 'No idle clip'}
    movie = await download(link, path)
    if not movie:
        return {'error': 'Clip unavailable'}
    if idle_path(await identity(link), key) != path:
        return {'error': 'Outfit changed'}
    return {'movie': movie}


def from_movie(movie, key, edge):
    # A seekable anonymous descriptor handles MP4 indexes at either end.
    # Only this descriptor is accessible to the demuxer. Never follow a URL.
    ff = [get_ffmpeg_exe(), '-v','error','-nostdin','-threads','1','-filter_threads','1']
    raw = ['-frames:v','12','-pix_fmt','rgb24','-f','rawvideo','pipe:1']
    with os.fdopen(os.memfd_create('idle'), 'w+b') as src:
        src.write(movie)
        src.seek(0)
        cmd = ff + ['-hide_banner','-v','info','-protocol_whitelist','fd','-f','mov','-enable_drefs','0','-max_pixels','4194304',
                    '-fd',str(src.fileno()),'-i','fd:', '-map','0:v:0','-an','-sn','-dn',
                    '-vf','fps=4,scale=480:480:force_original_aspect_ratio=decrease,'
                    'pad=480:480:(ow-iw)/2:(oh-ih)/2:white'] + raw
        decoded = subprocess.run(cmd, pass_fds=(src.fileno(),), timeout=8,
                                 check=True, capture_output=True)
        frames = decoded.stdout
        dims = re.search(rb'Video:.*? (\d{2,5})x(\d{2,5})\b', decoded.stderr.split(b'Stream mapping:')[0])
    count, tail = divmod(len(frames), 480*480*3)
    if tail or count < 3:
        raise ValueError('Short idle')
    frames = (frames * ((11+count)//count))[:12*480*480*3]
    matted = subprocess.check_output(['/app/matte'], input=frames, timeout=4)
    side = 212 if edge == 224 else 176
    pixels = subprocess.check_output(ff + ['-protocol_whitelist','pipe','-f','rawvideo','-pix_fmt','rgb24',
                                    '-s','480x480','-i','pipe:0','-vf',f'scale={side}:{side}'] + raw,
                                    input=matted, stderr=subprocess.DEVNULL, timeout=4)
    if len(pixels) != 12*side*side*3:
        raise ValueError('Missing poses')
    result = render_sheet(pixels, 12, edge, ['-f','rawvideo','-pix_fmt','rgb24','-s',f'{side}x{side}'])
    if dims:
        result.update(sourceWidth=int(dims[1]), sourceHeight=int(dims[2]))
    return result


def idle(data, key):
    # Accept only the independently cached 192px, 16 fps idle envelope.
    def check(ok):
        if not ok:
            raise ValueError('Bad clip')
    check(80 < len(data) <= 1048576 and data[:8] == b'MAVPK01\0')
    check(struct.unpack_from('<IHHHHI',data,8) == (len(data),192,192,16,1,1))
    check(data[28:60].hex() == key and zlib.crc32(data[:60]) == int.from_bytes(data[60:64],'little'))
    check(zlib.crc32(data[64:]) == int.from_bytes(data[24:28],'little'))
    kind, loop, count, length, crc = struct.unpack_from('<HHIII',data,64)
    check(kind == 0 and loop == 1 and 12 <= count <= 160 and length == len(data)-80)
    check(zlib.crc32(data[80:]) == crc)
    pos = 80
    stream = bytearray()
    for _ in range(count):
        check(pos+8 <= len(data))
        size, crc = struct.unpack_from('<II',data,pos)
        pos += 8
        part = data[pos:pos+size]
        check(6 <= size <= 32768 and len(part)==size and part.startswith(b'\0\0\0\1\x09'))
        check(zlib.crc32(part) == crc)
        stream.extend(part)
        pos += size
    check(pos == len(data))
    return stream, count


def accent_pair(rgb):
    """Find two distinct garment hues, favouring colour over black, skin and glare."""
    votes = [0.0] * 24
    for i in range(0, len(rgb)-2, 3):
        r, g, b = rgb[i:i+3]
        hi, lo = max(r,g,b), min(r,g,b)
        if hi < 42 or hi-lo < 24:
            continue
        hue, sat, _ = colorsys.rgb_to_hsv(r/255, g/255, b/255)
        x, y = i//3 % 24, i//72 % 24
        weight = 3 if 4 <= x <= 19 and 12 <= y <= 21 else 1
        if 0.015 < hue < 0.12 and sat < 0.6 and r > g > b:
            weight *= 0.15
        votes[round(hue*24) % 24] += weight * sat**2 * (hi-lo)
    def score(h):
        return votes[h]*2 + votes[h-1] + votes[(h+1)%24]
    main = max(range(24), key=score)
    if not score(main):
        return 'c6afff79f6d1'
    other = max((h for h in range(24) if 4 <= (h-main)%24 <= 20), key=score)
    if score(other) < 0.12 * score(main):
        other = (main + 4) % 24
    def pastel(h, saturation):
        return ''.join('%02x' % round(255*v) for v in colorsys.hsv_to_rgb(h/24, saturation, 1))
    return pastel(main,0.49) + pastel(other,0.38)


FEATHER = 14


def watch_layout():
    # The falloff is fixed for every pose. Blend just the edge strips in
    # native FFmpeg instead of evaluating a formula for every RGB sample.
    filters = ['scale=212:212', 'pad=224:224:6:6:black', 'format=rgb24']
    for i in range(FEATHER):
        t = i / FEATHER
        opacity = round(255 * (1 - t*t*(3 - 2*t)))
        for offset in (6+i, 217-i):
            for rect in (f'{offset}:6:1:212', f'6:{offset}:212:1'):
                filters.append(f'drawbox={rect}:0x000000{opacity:02x}:t=fill')
    return ','.join(filters)


def sheet(data, key, edge=176):
    if edge not in (176, 224):
        raise ValueError('Invalid cell size')
    stream, count = idle(data, key)
    return render_sheet(stream, count, edge, ['-f','h264'])


def render_sheet(stream, count, edge, source):
    if edge not in (176, 224):
        raise ValueError('Invalid cell size')
    step = min(4, count//12)
    # Pad each complete pose before tiling so a neighbour can't bleed into it.
    layout = watch_layout() if edge == 224 else 'scale=176:176'
    command = [get_ffmpeg_exe(),'-v','error','-nostdin','-threads','1','-filter_threads','1',
               '-protocol_whitelist','pipe','-max_pixels','44944',*source,'-i','pipe:0',
               '-an','-vf',f"select='not(mod(n,{step}))',{layout},tile=3x4",
               '-frames:v','1','-c:v','png','-pix_fmt','rgb24','-f','image2pipe','pipe:1']
    raw = subprocess.run(command,input=stream,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                         check=True,timeout=8).stdout
    if not raw.startswith(b'\x89PNG\r\n\x1a\n') or struct.unpack_from('>II',raw,16)!=(edge*3,edge*4):
        raise ValueError('Invalid sheet')
    # Sample the same twelve frames without modifying the PNG transfer.
    result = {'edge':edge,'png':base64.b64encode(raw).decode('ascii')}
    if edge == 224:
        result['feather'] = FEATHER
    try:
        sample = command[:command.index('-vf')] + [
            '-vf', f"select='not(mod(n,{step}))'" + (',scale=192:192' if edge == 224 else ',scale=24:24'),
            '-frames:v','12','-pix_fmt','rgb24','-f','rawvideo','pipe:1']
        rgb = subprocess.run(sample, input=stream, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, check=True, timeout=4).stdout
        if edge == 224 and len(rgb) == 12*192*192*3:
            # Report only an aggregate of bright side contacts above the hem.
            stride = 192*3
            result['sideFrames'] = sum(
                sum(max(rgb[i:i+3]) >= 45 for y in range(172)
                    for i in (base+y*stride, base+(y+1)*stride-3)) >= 3
                for base in range(0, len(rgb), 192*stride))
            rgb = b''.join(rgb[i:i+3] for y in range(4, 12*192, 8)
                           for i in range(y*stride+12, (y+1)*stride, 24))
        result['palette'] = accent_pair(rgb)
    except (subprocess.SubprocessError, OSError):
        pass  # The artwork can still be used with the default colours.
    return result
