"""Replay anonymous engine 19 timing summaries. No network access on import.

This is a model of immutable files, not a Zepp emulator. No attempt to
reconstruct content. All times are ms relative to Send. No stored traces.
"""
from dataclasses import dataclass
from statistics import median
from math import ceil

FIELDS = ('replyMs', 'uploadMs', 'firstClipMs', 'totalMs', 'startMs', 'down',
          'incomingSpanMs', 'maxShortfallMs', 'gapAfterMs', 'gapNewResponse')


@dataclass
class Playback:
    start: float
    stalled: float
    joins: int
    finish: float


def model(row, *, target=3200, reserve=800, join=160, block=800,
          rate=2.5, overhead=60, seal=240, trust_boundary=True, slow=1.0):
    """Transport small blocks into closed files. No reads from the open writer.

    Trace lacks each arrival, waveform, hardware restart cost or actual
    file sizes. Spread arrivals over the observed SDK span, reinserting the
    largest uncovered pause. Anchor the first 1.6 s at firstClipMs. Assume
    40 ms SDK chunks and an independent Opus encoder per closed file.
    """
    size = row['replyMs']
    gap = row['maxShortfallMs']
    cut = row['gapAfterMs']
    if not (0 < cut < size and gap >= 200):
        gap, cut = 0, size
    slope = max(0, row['incomingSpanMs'] - gap) / max(40, size-40)

    def relative(x):
        return max(0, x-40)*slope + (gap if x > cut else 0)

    origin = row['uploadMs'] + row['firstClipMs'] - relative(min(size, 1600))
    if target <= 0 or block <= 0 or reserve < 0:
        raise ValueError('Invalid segmentation')
    # A response boundary or quiet interval is a cue to seal, never EOF.
    # The two-response cases are opportunities, not guaranteed safe cuts.
    ends = []
    boundary = trust_boundary and gap >= seal and row['gapNewResponse']
    pos = 0
    while pos < size:
        end = min(size, pos+target)
        if boundary and pos < cut < end:
            end = cut
        ends.append(end)
        pos = end

    # One shared radio. Use effective measured B/ms; overhead is an extra
    # sensitivity allowance for more requests than the installed build.
    ready, received = [], []
    pos = radio = 0
    for end in ends:
        while pos < end:
            n = min(block, end-pos)
            pos += n
            flush = pos == end
            produced = origin + relative(pos)
            # Only a fixed-size cut is predictable. The rest require a timer.
            if flush and (pos == size or (pos == cut and boundary)):
                produced += seal
            payload = (n + (20 if flush else 0))*rate
            radio = max(radio, produced) + payload*slow/row['down'] + ceil(payload/3456)*overhead
            received.append((pos, radio))
        ready.append(radio)

    # Start after a closed first file plus a small reserve of the next
    # segment; subsequent files may only start after they are sealed.
    mark = min(size, ends[0]+reserve)
    first = next(t for pos, t in received if pos >= mark) + row['startMs']
    cursor = first
    prev = 0
    stall = 0
    for i, (end, available) in enumerate(zip(ends,ready)):
        if i:
            stall += max(0, available-cursor)
            cursor = max(cursor, available)+join
        cursor += end-prev
        prev = end
    return Playback(first, stall, len(ends)-1, cursor)


SCENARIOS = {
    '1600 unguarded': dict(target=1600, reserve=0),
    '3200 unguarded': dict(reserve=0),
    '3200 + 800': {},
    '3200 + 1600': dict(reserve=1600),
    '3200 + 3200': dict(reserve=3200),
    '4800 + 800': dict(target=4800),
    'two 800 blocks in reserve, 14k': dict(rate=2.0,reserve=1600),
    'no boundary hints': dict(trust_boundary=False),
    'slower transfer': dict(slow=1.5,overhead=120),
    'slower player': dict(join=350)
}


def run(rows):
    rows = [r for r in rows if all(type(r.get(k)) in (int,float) for k in FIELDS)
            and r['down'] > 0 and r['replyMs'] >= 1600 and r['firstClipMs']>0]
    if not rows:
        print('No matching timing rows')
        return
    starts = [r['totalMs']+r['startMs'] for r in rows]
    print('Turns', len(rows), 'actual median start', round(median(starts)))
    print('Model                            start    gain  max wait  joins  end gain')
    for label,options in SCENARIOS.items():
        plays = [model(row,**options) for row in rows]
        gain = median(t-p.start for t,p in zip(starts,plays))
        finish = median(t+r['replyMs']-p.finish for t,r,p in zip(starts,rows,plays))
        print(f'{label:32}{median(p.start for p in plays):6.0f} {gain:7.0f} '
              f'{max(p.stalled for p in plays):9.0f} {sum(p.joins for p in plays):6d} {finish:9.0f}')
    print('Per turn in input order: actual, modeled start, extra wait, file switches (3200 + 800)')
    for row,t in zip(rows,starts):
        p = model(row)
        print(t, round(p.start), round(p.stalled), p.joins)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history',action='store_true',help='Read the existing private report from Cloudflare')
    if parser.parse_args().history:
        from authorise import admin
        run(admin('metrics',{})['turns'])
    else:
        run([dict(replyMs=duration, uploadMs=1500, firstClipMs=5600, totalMs=5500+duration+gap+1400,
                  startMs=145, down=5, incomingSpanMs=duration-40+gap, maxShortfallMs=gap,
                  gapAfterMs=2960, gapNewResponse=int(gap>0))
             for duration,gap in [(4400,0),(9000,0),(9000,4800),(14000,0),(60000,0)]])
