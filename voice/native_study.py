"""Offline Zepp playback sensitivity study. Generated tones only, no network."""
import base64
import unittest
from contextlib import ExitStack

from benchmark import TONE, server
from test_flow import verify


class EarlierOpening(server.FlowFiles):
    """Move only the first 800 ms forward, before any legal quiet cut."""
    def push(self, audio):
        if not self.breaks and self.sent_ms == 0 and len(audio) >= 820*48:
            self.voiced = any(server.pcm_rms(audio[i:i+960]) >= 300
                              for i in range(0, 800*48, 960))
            self.emit(self.take(audio, 800*48, final=False))
            del audio[:800*48]
        super().push(audio)


def encode(scenario, writer):
    """Each tuple contains PCM and a pause *after* that response, in ms."""
    parts = []
    now = 0
    with ExitStack() as stack:
        files = writer(lambda part: parts.append(dict(part, at=now)), 10, stack)
        for pcm, pause in scenario:
            pending = bytearray()
            for i in range(0, len(pcm), len(TONE)):
                frame = pcm[i:i+len(TONE)]
                now += len(frame)//48
                pending.extend(frame)
                if server.pcm_rms(frame) >= 300:
                    files.audible = True
                files.push(pending)
            # Assume immediate provider completion and an empty SDK queue.
            delay = 350 if pause else 450
            now += delay
            files.boundary(pending)
            if pause:
                assert pause >= delay
                now += pause - delay
            assert not pending
    sizes = verify(unittest.TestCase(), parts, b''.join(p for p, _ in scenario))
    return parts, sizes


def wire_bytes(part):
    # lib/audio-wire.js packLengths: omit three leading zeros per length.
    data = base64.b64decode(part['audio'])
    i, size = 0, 2
    while i < len(data):
        n = int.from_bytes(data[i:i+4], 'big')
        if not 0 < n <= 255:
            return len(data)
        i += 8+n
        size += 5+n
    assert i == len(data)
    return size


def simulate(encoded, rate, reserve=None, reopen=140, overhead=65):
    """Times from first incoming PCM. Decimal kB/s equals bytes per ms."""
    parts, lengths = encoded
    available = []
    closed = buffered = ready = 0
    for i, p in enumerate(parts):
        ready = max(ready, p['at']) + overhead + wire_bytes(p)/rate
        if not i:
            first = ready
        buffered += p['ms']
        seal = p.get('seal', {})
        if seal:
            closed += 1
            need = reserve if reserve is not None else (
                800 if rate >= 3.2 and buffered >= 2400 else 1600)
            buffered = 0
        while len(available) < closed and (
                closed > len(available)+1 or buffered >= need or seal.get('response')):
            available.append(ready)
    assert len(lengths) == len(available)
    end = available[0] + lengths[0]
    wait = 0
    for at, length in zip(available[1:], lengths[1:]):
        wait += max(0, at-end)
        end = max(at, end) + reopen + length
    return dict(data=first, start=available[0], wait=wait,
                gap=wait+reopen*(len(lengths)-1), complete=ready)


# A cadence fixture, not a claim about the timing of any spoken words.
PAUSE = bytes(400*48)
CASES = {
    'short': [(TONE*85, 0)],
    'continuous': [(TONE*220, 0)],
    'count': [((TONE*10+PAUSE)*9+TONE*10, 0)],
    'phrases': [(TONE*50+PAUSE+TONE*80+PAUSE+TONE*100, 0)],
    'long-tail': [(TONE*50+PAUSE+TONE*200, 0)],
    'handoff': [(TONE*85, 1500), (TONE*120, 0)],
    'lookup': [(TONE*85, 5000), (TONE*120, 0)],
}


def study():
    print('case rate files(ms) data start wait gap complete | early data/start gain | no reserve start gain/gap')
    for name, scenario in CASES.items():
        base = encode(scenario, server.FlowFiles)
        early = encode(scenario, EarlierOpening)
        assert base[1] == early[1]
        for rate in (2, 4, 8):
            b = simulate(base, rate)
            e = simulate(early, rate)
            r = simulate(base, rate, reserve=0)
            instant = simulate(base, rate, reopen=0)
            assert instant['start'] == b['start']
            assert -0.001 <= b['gap']-instant['gap'] <= 140*(len(base[1])-1)+0.001
            print(name, rate, '/'.join(map(str, base[1])),
                  *(round(b[k]) for k in ('data', 'start', 'wait', 'gap', 'complete')),
                  '|', round(b['data']-e['data']), round(b['start']-e['start']),
                  '|', round(b['start']-r['start']), round(r['gap']))


if __name__ == '__main__':
    study()
