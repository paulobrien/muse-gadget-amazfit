"""Sensitivity model for Zepp question transfers. No audio or network access."""
from math import ceil

BLOCK = 3456  # lib/audio-wire.js


def transfer(payload, rate, ack, slots=2, combined=False):
    """Milliseconds, decimal kB/s. One radio with cumulative ACKs in order.

    In the combined variant an earlier capability exchange allows a small
    first-frame extension. Keep the final block behind all preceding ACKs.
    Exclude phone-to-relay work, scheduling jitter and file finalisation.
    """
    extra = 24 if combined else 0
    busy = 0 if combined else ack  # standalone start handshake
    pending = []
    blocks = 0
    while payload:
        n = min(BLOCK-extra, payload)
        if n == payload and pending:
            busy = max(busy, pending[-1])
            pending.clear()
        elif len(pending) == slots:
            busy = max(busy, pending.pop(0))
        busy += (n+32+extra)/rate
        pending.append(busy+ack)
        blocks += 1
        payload -= n
        extra = 0
    return pending[-1], blocks


def study():
    # Synthetic 60 ms packets. Use ceil so a partial recording still has a packet.
    print('seconds kB/s blocks current_ms | savings_ms combined third_slot 10kbps')
    for seconds in (1, 2, 6, 15, 30):
        count = ceil(seconds*1000/60)
        size = count*114  # 113 Opus bytes (~15 kbps) plus one length byte
        for rate in (2, 7):
            base, blocks = transfer(size, rate, 100)
            joined = transfer(size, rate, 100, combined=True)[0]
            third = transfer(size, rate, 100, slots=3)[0]
            lower = transfer(count*76, rate, 100)[0]
            print(seconds, rate, blocks, round(base), '|',
                  round(base-joined), round(base-third), round(base-lower))
    # Crossing a boundary can erase the handshake saving.
    assert transfer(BLOCK, 2, 100, combined=True)[0] > transfer(BLOCK, 2, 100)[0]
    assert transfer(4*BLOCK, 10, 500, slots=3)[0] < transfer(4*BLOCK, 10, 500)[0]
    assert transfer(6*BLOCK+400, BLOCK/180, 70)[1] == 7


if __name__ == '__main__':
    study()
