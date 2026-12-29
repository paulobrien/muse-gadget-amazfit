"""Print a read-only latency summary from the private watch relay."""
import argparse
import math
from datetime import datetime, timezone
from statistics import median
from time import time


def measurements(row):
    values = {k: v for k, v in row.items() if type(v) in (int, float)
              and math.isfinite(v) and v >= 0}
    if 'audibleMs' in values:
        values['toPlay'] = values['audibleMs']
        values.pop('startMs', None)
    elif 'totalMs' in values and 'startMs' in values:
        values['toPlay'] = values['totalMs'] + values['startMs']
    for field, end, start in [('waiting', 'firstDataMs', 'uploadMs'),
                              ('remaining', 'totalMs', 'firstDataMs'),
                              ('overhead', 'relayMs', 'engineMs'),
                              ('outsideRelay', 'totalMs', 'relayMs'),
                              ('queue', 'servedMs', 'relayMs')]:
        if start in values and end in values and values[end] >= values[start]:
            values[field] = values[end] - values[start]
    # The upload acknowledgement reaches the watch after the relay job starts.
    # Its return journey makes this a conservative estimate without clock sync.
    if all(k in values for k in ('totalMs', 'uploadMs', 'servedMs')):
        values['deliveryFloor'] = max(0, values['totalMs'] - values['uploadMs'] - values['servedMs'])
    # These are comparisons of elapsed intervals. They are not additional
    # latency components, nor can they identify where a network stall happened.
    if 'receivingMs' in values and 'replyMs' in values:
        values['excess'] = max(0, values['receivingMs'] - values['replyMs'])
    if 0 < values.get('uploadBytes', 0) < values.get('questionBytes', 0):
        values['packedPercent'] = 100 * (1 - values['uploadBytes']/values['questionBytes'])
    return values


def response_groups(replies):
    """Keep different delivery protocols and missing response counts separate."""
    groups = {}
    for reply in replies:
        row = measurements(reply)
        count = row.get('responses', 0)
        kind = 'single' if count == 1 else 'multi' if count > 1 else 'unknown'
        protocol = 'flow' if reply.get('flow') is True else 'other'
        if 'toPlay' in row and 'firstDataMs' in row and row['toPlay'] >= row['firstDataMs']:
            row['toStart'] = row['toPlay'] - row['firstDataMs']
        groups.setdefault((protocol, kind), []).append(row)
    lines = ['', 'Completed replies by protocol and Muse response count. Multiple responses do not prove a lookup.',
             'Median seconds (sample count). Start is the player event. Gap is the largest incoming shortfall.',
             'Protocol Count      N       Upload    ACK->data  Data->start        Start          Gap        Saved']
    for (protocol, kind), rows in sorted(groups.items()):
        cells = []
        for field in ('uploadMs', 'waiting', 'toStart', 'toPlay', 'maxShortfallMs', 'totalMs'):
            sample = [r[field] for r in rows if field in r]
            cells.append(f'{median(sample)/1000:.3f}({len(sample)})' if sample else '-')
        lines.append(f'{protocol:8} {kind:8} {len(rows):3}' + ''.join(f'{v:>13}' for v in cells))
    return lines


def summary(report, days=30, recent=5, now=None, by_response=False):
    cutoff = int(((time() if now is None else now) - days * 86400) // 60)
    turns = [r for r in report['turns'] if r['minute'] >= cutoff]
    replies = [r for r in turns if r['outcome'] == 'reply']
    rows = [measurements(r) for r in replies]
    matched = sum('toPlay' in r for r in rows)
    failed = sum(r['outcome'] == 'failed' for r in turns)
    cancelled = sum(r['outcome'] == 'cancelled' for r in turns)
    lines = [f"Last {days} days within the {report['limit']}-turn history",
             f"{len(replies)} replies, {matched} watch reports, {failed} failed, {cancelled} cancelled"]
    flow=[r for r in replies if r.get('flow')]
    if flow:
        lines.append(f"Progressive replies {len(flow)}, prepared media reused {sum(bool(r.get('mediaReused')) for r in flow)}")
        attempts = [r for r in flow if 'lookupReused' in r]
        if attempts:
            lines.append(f"Upload lookup reused {sum(r['lookupReused'] is True for r in attempts)} of {len(attempts)} matched hints")
    if rows:
        lines += ['', 'Seconds unless marked. Relay and watch intervals overlap.',
                  f"{'Reply measurements':36} {'n':>4} {'median':>8} {'p90':>8}"]

    def add(label, field, data=rows, divisor=1000):
        sample = sorted(row[field]/divisor for row in data if field in row)
        if sample:
            p90 = sample[math.ceil(len(sample)*0.9)-1]
            lines.append(f"{label:36} {len(sample):4d} {median(sample):8.2f} {p90:8.2f}")

    for label, field in [
        ('Send to player start', 'toPlay'), ('Send to saved reply', 'totalMs'),
        ('  Connect and upload', 'uploadMs'), ('  Upload done to first data', 'waiting'),
        ('  First data to saved reply', 'remaining'), ('Saved reply to player start', 'startMs'),
        ('Relay total', 'relayMs'), ('  Outside container processing', 'overhead'),
        ('  First streamed clip', 'firstClipMs'),
        ('  First batch audio length', 'firstBatchMs'),
        ('  First file ready at relay', 'headReadyMs'),
        ('  VM lookup', 'lookupMs'), ('  Media transport', 'transportMs'),
        ('  Control registration', 'controlMs'),
        ('  Engine', 'engineMs'), ('  Connection', 'connectMs'),
        ('  Voice setup to first sound', 'firstAudioMs'),
        ('  First to last sound', 'receivingMs'), ('  Last sound to close', 'tailMs'),
        ('Relay done to final poll', 'queue'),
        ('Final delivery lower bound', 'deliveryFloor'),
        ('Saved time outside relay', 'outsideRelay'),
        ('Reception beyond audio duration', 'excess'),
        ('SDK input span', 'incomingSpanMs'),
        ('  Longest incoming gap', 'maxGapMs'),
        ('  Longest uncovered gap', 'maxShortfallMs'),
        ('  Total uncovered gaps', 'totalShortfallMs'),
        ('  Longest SDK confirmation hold', 'maxHoldMs'),
        ('  Longest SDK queue gap', 'maxQueueGapMs'),
        ('  Longest output gap', 'maxSinkGapMs'),
        ('  Slowest output write', 'maxWriteMs'),
        ('  Slowest batch publication', 'maxEmitMs'),
        ('  Peak event loop delay', 'maxLoopLagMs'),
        ('Question length', 'clipMs'),
        ('Answer length', 'replyMs')]:
        add(label, field)
    for flag, label in [(True, 'Reused'), (False, 'New')]:
        add(label + ' control connection, relay', 'relayMs',
            [v for r, v in zip(replies, rows) if r.get('controlReused') is flag])
    add('Recorder Opus kbps', 'recordKbps', divisor=1)
    add('Trimmed question bytes', 'questionBytes', divisor=1)
    add('Bluetooth question payload bytes', 'uploadBytes', divisor=1)
    add('Question packing saved %', 'packedPercent', divisor=1)
    add('Upload kB/s', 'up', divisor=1)
    add('Download kB/s', 'down', divisor=1)
    downloads = [measurements(t['rx']) for t in replies if isinstance(t.get('rx'), dict)]
    plays = [measurements(t['playback']) for t in replies if isinstance(t.get('playback'), dict)]
    if downloads:
        add('Initial link check', 'linkMs', downloads)
        add('Speak waiting for link', 'linkWaitMs', downloads)
        add('First file verified on watch', 'firstVerifiedMs', downloads)
        add('Second file verified on watch', 'secondVerifiedMs', downloads)
        add('Second file ready at relay', 'secondReadyMs')
        add('Longest phone wait after data', 'maxPhoneWaitMs', downloads)
        add('Longest transfer less phone wait', 'maxTransferMs', downloads)
    if plays:
        full = [p for p in plays if p.get('partial') == 0]
        lines.append(f'Multipart reports {len(plays)}, final clip started {len(full)}')
        add('Audio ahead at first start', 'reserveMs', full)
        switches = [p for p in full if p.get('switches', 0)]
        add('Largest watch gap', 'maxGapMs', switches)
        add('Longest wait for next file', 'maxWaitMs', switches)
        add('Longest local player switch', 'maxSwitchMs', switches)
        if recent:
            lines += ['', 'Watch handoffs in ms, first six per reply. New=1 starts a new Muse response.',
                      'UTC minute           From      To    Wait   Local    New']
            for turn in replies[:recent]:
                sample = turn.get('playback') or {}
                dt = datetime.fromtimestamp(turn['minute']*60, timezone.utc)
                for edge in sample.get('edges', [])[:6]:
                    if isinstance(edge, list) and len(edge) == 5 and all(type(n) is int for n in edge):
                        lines.append(f'{dt:%Y-%m-%d %H:%M}  ' + ''.join(f'{n:7}' for n in edge))
    if replies and by_response:
        lines.extend(response_groups(replies))
    if turns and recent:
        lines += ['', 'UTC minute         Outcome     Question    Answer     Relay     Saved     Start    Excess  Reply kbps  Mic kbps']
        for turn in turns[:recent]:
            dt = datetime.fromtimestamp(turn['minute']*60, timezone.utc)
            outcome = turn['outcome'] if turn['outcome'] in ('reply', 'failed', 'cancelled') else '?'
            row = measurements(turn)
            parts = [f"{row[field]/1000:9.2f}" if field in row else '        -'
                     for field in ('clipMs', 'replyMs', 'relayMs', 'totalMs', 'toPlay', 'excess')]
            lines.append(f"{dt:%Y-%m-%d %H:%M}   {outcome:9} " + ' '.join(parts)
                         + f" {turn.get('replyKbps','-'):>11} {row.get('recordKbps','-'):>9}")
    partial = [t for t in turns[:recent] if 'publishedParts' in t]
    if partial:
        lines += ['', 'Interrupted streams in ms. Returned means sent by the Worker, without a watch acknowledgement.',
                  'UTC minute         Fast   Audio  Returned  Parts  Sent  Polls  Empty   First    Last  LastOut  LastPoll    Head  Cancel']
        columns = [('publishedMs', 7), ('returnedMs', 9), ('publishedParts', 6),
                   ('returnedParts', 5), ('polls', 6), ('emptyPolls', 6), ('firstClipMs', 7),
                   ('lastClipMs', 7), ('lastReturnMs', 8), ('lastPollMs', 9), ('headMs', 7), ('cancelMs', 7)]
        for turn in partial:
            dt = datetime.fromtimestamp(turn['minute']*60, timezone.utc)
            row = measurements(turn)
            fields = [f"{round(row[k]):{w}}" if k in row else '-'.rjust(w) for k, w in columns]
            fast = 'on' if turn.get('fast') else 'off'
            lines.append(f"{dt:%Y-%m-%d %H:%M}   {fast:>4} " + ' '.join(fields))
    details = [t for t in turns[:recent] if 'maxGapMs' in t]
    if details:
        lines += ['', 'Delivery timings in ms. After is audio delivered before the largest uncovered gap.',
                  'UTC minute          InGap  Uncovered   After  NewResp    Hold   Queue    Sink   Write    Emit     Lag  Splits']
        for turn in details:
            dt = datetime.fromtimestamp(turn['minute']*60, timezone.utc)
            row = measurements(turn)
            columns = [('maxGapMs', 7), ('maxShortfallMs', 10), ('gapAfterMs', 7),
                       ('gapNewResponse', 8), ('maxHoldMs', 7), ('maxQueueGapMs', 7),
                       ('maxSinkGapMs', 7), ('maxWriteMs', 7), ('maxEmitMs', 7), ('maxLoopLagMs', 7), ('responseSplits', 7)]
            fields = [f"{round(row[k]):{w}}" if k in row else '-'.rjust(w) for k, w in columns]
            lines.append(f"{dt:%Y-%m-%d %H:%M}  " + ' '.join(fields))
    return '\n'.join(lines)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bip', action='store_true', help='Read the isolated Bip Max relay')
    parser.add_argument('--avatars', action='store_true', help='Show private avatar activity instead of voice timings')
    parser.add_argument('--days', type=int, default=30)
    parser.add_argument('--recent', type=int, default=5)
    parser.add_argument('--by-response', action='store_true', help='Separate single and multi-response replies by protocol')
    args = parser.parse_args()
    if not (1 <= args.days <= 30 and 0 <= args.recent <= 500):
        parser.error('Use 1 to 30 days and 0 to 500 recent turns.')
    try:
        from authorise import admin
        if args.avatars:
            rows = admin('avatar-history', {}, bip=args.bip)['events']
            cutoff = time() - args.days*86400
            rows = [row for row in rows if row['minute']*60 >= cutoff]
            print(f'{len(rows)} avatar events in the last {args.days} days, newest first')
            for row in rows[:args.recent]:
                dt = datetime.fromtimestamp(row['minute']*60, timezone.utc)
                detail = ' '.join(f'{k}={row[k]}' for k in ('bytes','attempt','percent','elapsedMs','dueMs','lateMs','skipped') if k in row)
                print(f"{dt:%Y-%m-%d %H:%M} UTC  {row['origin']:10} {row['screen']:7} {row['part']:8} {row['action']:14} {detail}")
        else:
            print(summary(admin('metrics', {}, bip=args.bip), args.days, args.recent, by_response=args.by_response))
    except Exception as error:
        parser.exit(1, f'Timing report unavailable ({type(error).__name__}).\n')
