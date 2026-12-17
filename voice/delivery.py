"""Per-turn delivery timings. Inputs are timestamps and byte counts only."""
import asyncio


class Delivery:
    def __init__(self):
        self.first = self.last = self.covered = None
        self.held = self.queued_at = self.written_at = None
        self.chunks = self.responses = self.previous_responses = 0
        self.received = self.gap_after = self.crossed = 0
        self.gap = self.shortfall = self.total_shortfall = 0
        self.hold = self.queue_gap = self.sink_gap = 0
        self.write = self.emit = self.lag = 0
        self.timer = None

    def monitor(self):
        # A blocked event loop can make healthy incoming traffic look late.
        loop = asyncio.get_running_loop()

        def sample(due):
            now = loop.time()
            self.lag = max(self.lag, now - due)
            self.timer = loop.call_at(now + 0.1, sample, now + 0.1)
        sample(loop.time())

    def incoming(self, size, now):
        if self.first is None:
            self.first = self.covered = now
        else:
            self.gap = max(self.gap, now - self.last)
            # A burst may already have supplied seconds of future audio.
            # Compare elapsed time with the end of that virtual playout.
            missing = max(0, now - self.covered)
            self.total_shortfall += missing
            if missing > self.shortfall:
                self.shortfall = missing
                self.gap_after = self.received // 48
                self.crossed = int(self.responses != self.previous_responses)
        self.last = now
        self.covered = max(now, self.covered) + size / 48000
        self.previous_responses = self.responses
        self.received += size
        self.chunks += 1

    def held_audio(self, size, now):
        self.incoming(size, now)
        if self.held is None:
            self.held = now

    def release(self, now):
        if self.held is not None:
            self.hold = max(self.hold, now - self.held)
            self.held = None

    def queue(self, size, now):
        # The pinned SDK replays held PCM into the queue before clearing
        # its waiting list. Those bytes were already counted at arrival.
        if self.held is None:
            self.incoming(size, now)
        if self.queued_at is not None:
            self.queue_gap = max(self.queue_gap, now - self.queued_at)
        self.queued_at = now

    def output(self, now):
        if self.written_at is not None:
            self.sink_gap = max(self.sink_gap, now - self.written_at)
        self.written_at = now

    def finish(self, metrics):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        if self.first is None:
            return
        metrics.update(audioChunks=self.chunks, responses=self.responses,
                       gapAfterMs=self.gap_after, gapNewResponse=self.crossed)
        durations = dict(incomingSpanMs=self.last - self.first, maxGapMs=self.gap,
                         maxShortfallMs=self.shortfall, totalShortfallMs=self.total_shortfall,
                         maxHoldMs=self.hold, maxQueueGapMs=self.queue_gap,
                         maxSinkGapMs=self.sink_gap, maxWriteMs=self.write,
                         maxEmitMs=self.emit, maxLoopLagMs=self.lag)
        metrics.update((name, round(value * 1000)) for name, value in durations.items())
