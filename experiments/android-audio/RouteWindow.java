package com.paulobrien.muse.audiotest;

/** All times are monotonic milliseconds. No Android dependencies. */
final class RouteWindow {
    enum Step { WAIT, SETTLING, LOST, START, STOP }
    private long stableSince=-1, lostSince=-1;
    private boolean started, stopped;

    // Only the worker can start audio. Callbacks can invalidate an observation between polls.
    synchronized Step observe(long now, boolean selected, boolean channel, boolean worker) {
        if(stopped) return Step.STOP;
        if(selected && channel) {
            if(started) return Step.WAIT;
            if(lostSince>=0 && now-lostSince>=3000) return stop();
            lostSince=-1;
            if(stableSince<0) {
                stableSince=now;
                return Step.SETTLING;
            }
            if(worker && now-stableSince>=2000) {
                started=true;
                return Step.START;
            }
        } else {
            if(started) return stop();
            if(stableSince>=0) {
                stableSince=-1;
                lostSince=now;
                return Step.LOST;
            }
            if(lostSince>=0 && now-lostSince>=3000) return stop();
        }
        return Step.WAIT;
    }
    private Step stop() { stopped=true; return Step.STOP; }
    synchronized boolean hasSeenAudio() { return stableSince>=0 || lostSince>=0; }
    synchronized boolean started() { return started; }
}
