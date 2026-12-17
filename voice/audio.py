"""Zepp opus_demo packets, mono. Muse uses 24 kHz PCM16LE."""
from contextlib import contextmanager
import ctypes as c
import struct

lib = c.CDLL('libopus.so.0')
ptr, num = c.c_void_p, c.c_int
lib.opus_decoder_create.restype = lib.opus_encoder_create.restype = ptr
lib.opus_decode.argtypes = [ptr, ptr, num, ptr, num, num]
lib.opus_encode.argtypes = [ptr, ptr, num, ptr, num]
lib.opus_encoder_ctl.argtypes = [ptr, num]
lib.opus_encoder_destroy.argtypes = lib.opus_decoder_destroy.argtypes = [ptr]


MAX_UPLOAD = 288 * 1024
# Allow for the recorder finishing a packet after the watch's 30 s cutoff.
MAX_INPUT_PCM = 31 * 48000


def decode(data):
    if not 8 < len(data) <= MAX_UPLOAD:
        raise ValueError()
    handle = lib.opus_decoder_create(24000, 1, None)
    if not handle:
        raise RuntimeError()
    pcm = bytearray()
    buf = c.create_string_buffer(5760)
    try:
        i = 0
        while i < len(data):
            if i + 8 > len(data):
                raise ValueError()
            n, = struct.unpack_from('>I', data, i)
            i += 8  # skip final range
            if not 1 <= n <= 1500 or i + n > len(data):
                raise ValueError()
            count = lib.opus_decode(handle, data[i:i+n], n, buf, 2880, 0)
            if count <= 0 or len(pcm) + count * 2 > MAX_INPUT_PCM:
                raise ValueError()
            pcm.extend(buf.raw[:count*2])
            i += n
        return bytes(pcm)
    finally:
        lib.opus_decoder_destroy(handle)


@contextmanager
def encoder(kbps=18):
    """One Opus state across complete packets until the final flush."""
    if type(kbps) is not int or kbps not in (10, 14, 16, 18):
        raise ValueError("Invalid reply rate")
    handle = lib.opus_encoder_create(24000, 1, 2048, None)
    if not handle:
        raise RuntimeError()
    try:
        if lib.opus_encoder_ctl(handle, 4002, num(kbps * 1000)):
            raise RuntimeError()
        buf = c.create_string_buffer(1275)
        end = c.c_uint32()

        def packets(pcm):
            output = bytearray()
            for i in range(0, len(pcm), 960):
                frame = pcm[i:i+960].ljust(960, b'\0')
                n = lib.opus_encode(handle, frame, 480, buf, len(buf))
                if n <= 0 or lib.opus_encoder_ctl(handle, 4031, c.byref(end)):
                    raise RuntimeError()
                output += struct.pack('>II', n, end.value) + buf.raw[:n]
            return bytes(output)
        yield packets
    finally:
        lib.opus_encoder_destroy(handle)


def encode(pcm):
    with encoder() as packets:
        return packets(pcm)
