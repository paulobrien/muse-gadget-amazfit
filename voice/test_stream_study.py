"""Offline experiment. Run with the relay's libopus and generated PCM only.

The model compares timing budgets. The codec test checks whether closed,
independently encoded files can preserve all frames at quiet boundaries.
Neither module is imported by the app or production relay.
"""
from pathlib import Path
import struct
import sys
import unittest
import audio
import server
from stream_study import model

FRAME = 960   # 20 ms, 24 kHz mono signed PCM16


def phrases(pcm):
    """Confirm 320 ms of quiet and wait for speech to resume before a cut.

    A long passage without a safe seam stays in one file. This offline
    harness retains the test fixture for byte comparisons. A live encoder
    could send earlier packets while withholding the last 160 ms of
    silence. Trailing silence stays with the final phrase.
    """
    assert len(pcm) % FRAME == 0
    start = quiet = 0
    heard = False
    for pos in range(0, len(pcm), FRAME):
        level = server.pcm_rms(pcm[pos:pos+FRAME])
        if level < 60:
            quiet += 1
            continue
        if heard and quiet >= 16 and pos - 8*FRAME - start >= 2400 * 48:
            cut = pos - 8*FRAME
            yield pcm[start:cut]
            start = cut
        quiet = 0
        heard = True
    if start < len(pcm):
        yield pcm[start:]


def verify(pcm):
    assert pcm and len(pcm) % FRAME == 0
    # A full decoder reset is intentional. Never treat an arbitrary
    # suffix of an Opus stream as a self-contained file.
    files = list(phrases(pcm))
    assert b''.join(files) == pcm
    sizes = []
    for piece in files:
        with audio.encoder() as packets:
            chunks = [packets(piece[pos:pos+40*FRAME]) for pos in range(0,len(piece),40*FRAME)]
            chunks.append(packets(bytes(FRAME)))
        blob = b''.join(chunks)
        assert blob == audio.encode(piece + bytes(FRAME))
        # The production decode helper limits question length to 31s.
        if len(piece) <= 30000 * 48:
            assert len(audio.decode(blob)) == len(piece) + FRAME
        sizes.append((len(piece)//48, len(blob)))
    return sizes


def example(duration=18000, cut=2960, gap=4880, rate=5):
    return dict(replyMs=duration, uploadMs=1500, firstClipMs=5600,
                totalMs=5500+duration+gap+1400, startMs=145, down=rate,
                incomingSpanMs=duration-40+gap, maxShortfallMs=gap,
                gapAfterMs=cut, gapNewResponse=int(gap>0))


class BudgetTests(unittest.TestCase):
    def test_early_pause_and_late_pause(self):
        self.assertGreater(model(example(), reserve=0).stalled, 4400)
        self.assertEqual(model(example()).stalled, 0)
        self.assertGreater(model(example(cut=9000)).stalled, 3000)
        self.assertEqual(model(example(cut=9000), reserve=5600).stalled, 0)

    def test_bandwidth_and_final_short_answer(self):
        self.assertGreater(model(example(gap=0,rate=2)).stalled, 2000)
        self.assertEqual(model(example(gap=0,rate=2),rate=2).stalled,0)
        short = model(example(duration=2000,cut=0,gap=0))
        self.assertEqual(short.joins,0)
        self.assertEqual(short.finish-short.start,2000)

    def test_no_forced_cut_or_discarded_samples(self):
        tone = struct.pack('<hh', 4000, -4000) * (FRAME//4)
        self.assertEqual(len(verify(tone*650)),1)
        self.assertEqual(len(verify(tone*200 + bytes(15*FRAME) + tone*100)),1)
        self.assertEqual(len(verify(tone*200 + bytes(16*FRAME) + tone*100)),2)
        self.assertEqual(len(verify(tone*200 + bytes(45*FRAME))),1)
        self.assertEqual(len(verify(bytes(150*FRAME) + tone*20)),1)
        # Vary every frame. The partition must cover the last frame too.
        varied = b''.join(struct.pack('<h', i)*480 for i in range(700,940))
        verify(varied + bytes(30*FRAME) + varied[::-1])


if __name__ == '__main__':
    if len(sys.argv) == 2 and sys.argv[1].endswith('.pcm'):
        clip = Path(sys.argv.pop()).read_bytes()
        print('File list (ms, Opus bytes)', verify(clip + bytes(-len(clip)%FRAME)))
    unittest.main()
