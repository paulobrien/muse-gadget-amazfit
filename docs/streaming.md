# Progressive voice on Zepp OS

## 0.7.6 local Replay on Active 3 Premium

With engine 38 the watch requests joinHead alongside smooth. A forced
first cut during continuous speech keeps the encoder open. The relay
marks it as joinable with noTrim so live playback keeps every packet.
On the binary link, the high two bits of byte 30 encode separate files
(00), a short quiet cut (01), an untrimmed cut (10) or a long quiet cut
(11). Older clients keep the original behaviour. A separate Muse response
still flushes the encoder and starts a new file.

First playback still starts early. Replay uses the saved originals. For
compatible runs above 24 KiB, Replay copies in 4 KiB blocks, verifying
each source and the finished copy before opening it. A failed copy or
decoder setup falls back to individual clips. Replay sends no timing
receipt. For a spoken count, compare the initial playback with Replay,
listen for skipped syllables and check the final word and Joined label.
Test a lookup separately as it may include multiple responses.

## 0.7.5 playback diagnostics on Active 3 Premium

Home opens with cached artwork while Zepp checks the saved link. A tap on
**Speak** during that check shows **Checking link** with **Cancel** for up
to two seconds. A late result requires another tap. A missing link or
unconfigured relay opens the existing setup page. A failed network check
can be retried with **Speak**. This probe never starts the mic or a Muse
call. The recording preflight still starts only after the recorder starts.

Use the app normally, then run the private [metrics report](relay.md)
with `--days 3 --recent 30`. Leave the cut and buffering policy unchanged
for a comparable sample. The relay tracks the first and second file
lengths and completion times from turn creation. The watch records the
corresponding verification times from send, the initial link check and
tap delay when available, and download batch counts. Once audio has
arrived, the phone wait measures time awaiting results. The remaining
request time includes Bluetooth, phone and watch scheduling. Neither is
a radio signal measurement.

Multipart turns allow a second timing receipt when the last player starts.
It records counts, reserve at first playback, sums and maxima for waits
and local restarts, plus the first six transitions. Each row contains the
two playback lengths, time awaiting the verified successor, remaining
local switch time and a flag for a new Muse response. The two times add
up to the observed COMPLETE-to-start gap. The speaker may differ. Counts
include local joins that avoided a restart. Replay is excluded. A stop
after delivery can produce a partial sample. Closing the app, a lost phone
link or a receipt older than three minutes can leave a report incomplete.
The same authenticated, 30-day or 500-turn limits apply. No recording,
transcript, file name or pairing detail is saved in this history.

## 0.7.4 single-player trial on Active 3 Premium

Use the Active preview with the Active relay on engine 37. Both the first
play and Replay in 0.7.3 returned **Create failed** on our test device.
The new build reuses one player. Leave Chat off, ask Muse to count slowly
to ten and check the last word on both playback and Replay. Try a longer
answer with pauses next. **Joined 2** means the app avoided two player
restarts. The time in milliseconds is the most recent COMPLETE to confirmed
start interval, including any wait for the next file. It does not measure
the audible gap. These indicators stay on the watch.

The watch requests smooth mode through the phone. Earlier clients keep their
previous file boundaries. A quiet opening can close from 1.8 s. Continuous
speech keeps the existing low-energy cut at up to 4 s. After a short opener
the next file can close at a 200 ms pause. Later files look for 320 ms gaps,
with the minimum length increasing to 6 s. Separate Muse responses can
still close immediately.

At eligible pauses the engine marks a packet boundary and continues the same
Opus encoder. The watch checks the original sizes and CRCs and can join up to
24 KiB at a time. Neither a forced cut nor a response boundary permits a
splice. The watch prepares a temporary file while the current one plays if
at least 300 ms remain. Two temporary paths keep the playing file immutable.
Replay uses the originals and often has more opportunities to join.

A real restart can replace 40 or 100 ms of confirmed quiet at the start of
the next clip, retaining at least 80 ms before speech. Joined interior
boundaries retain all packets. The originals remain available if temporary
storage, readback or preparation fails. No audio is uploaded on Replay.

## 0.7.3 playback diagnostics on Active 3 Premium

With Chat off, ask Muse to count slowly to ten. Check the result after the
last word, then tap Replay. Replay tries to prepare the next verified local
file again, even after an earlier failure. It makes no new Muse request.
Listen for gaps, repeats and missing numbers. Compare the two results.

| Watch result | Meaning |
| --- | --- |
| Dual | The next file started on the prepared second player. |
| File wait | The current clip finished before a successor was queued. |
| One file | No join was needed. Try a longer answer. |
| Create failed / Same player | Zepp could not supply a separate player. |
| Bind failed / Source failed / File failed | Event setup, local source selection or file inspection failed. |
| Prepare failed / Prepare late | The second player rejected preparation or missed the end of the current clip. |
| Start failed / Start timeout | The prepared player rejected playback or gave no start confirmation within four seconds. |
| Single player | An earlier failure disabled speculation for live playback. Tap Replay to run a new test. |

The milliseconds measure the interval from one player's COMPLETE event to
the next confirmed start, including any wait for data or fallback. The watch
cannot measure the acoustic gap. The first failed join stays visible through
the rest of that playback. Otherwise the result describes the last join.
These diagnostics stay on the watch. The existing transfer metrics, relay
and Bip Max preview are unchanged.

## 0.7.2 trial on Active 3 Premium

Install the Active preview, leave Chat off and ask Muse to count slowly from one to ten. Listen for the first word, any missing or repeated numbers at the join and the last word. Then tap Replay. A second test with continuous speech helps assess cuts outside a natural pause. Use Stop to interrupt if necessary.

- **Dual 35 ms** (example) means the next verified file was prepared on a separate player before the current one finished. The number measures the last COMPLETE to PLAY or progress confirmation interval on the watch. It does not measure the acoustic gap. A replay can use both players even when the original transfer was too slow to prepare ahead.
- **Single player** indicates a failed or late second-player attempt. The watch stays on the sequential path until the app reopens. **Single handoff** means a switch without a prepared successor. **One file** means the reply never needed a switch. Chat and follow-up prompts take precedence on the results screen.
- The watch never intentionally plays both files simultaneously or opens an unverified growing file. The second player can only help when the next file is ready before the first one ends. Physical decoder independence remains a hardware test.

Engine 36 honours the opt-in quickHead flag for progressive replies from this preview. Starting at 1.8 seconds of audio, an opening file can close in a 160 ms pause. If speech continues, the engine looks for the lowest-energy 20 ms boundary between 3.28 and 4 seconds after gathering 4.4 seconds. A forced cut can occur inside a word. All PCM samples are retained in order, and each file has an independent Opus encoder, length and CRC. Subsequent files keep the existing 320 ms pause rule. Muse response boundaries still take priority. Short replies may arrive as one file. The four seconds refer to the length of the first audio file, not the wait after Stop. Look at headMs, headReadyMs, firstDataMs, audibleMs and totalMs in the private timing history. The player indicator stays local.

## 0.7.1 trial on Active 3 Premium

The Active device sources opt in to two changes. The Bip Max continues to use the previous policy. See the [baseline study](native-voice-study.md) for the control protocol and simulated trade-offs.

- After Stop, the side service hints that the saved question is about to cross Bluetooth. Engine 35 performs the fresh Muse VM lookup during upload and can prepare a missing media connection. The Worker binds the result to one phone, recording ID and encrypted credential revision. The engine keeps the minimum VM route for at most eight seconds. Cancelled uploads cannot start a call. A slow or failed hint, stale pairing or early finish falls back to normal lookup. Existing Chat follow-ups reuse their call. There is no microphone upload before Stop.
- At a quiet join the first closed file can start with 800 ms of its successor staged if the observed link delivers at least 2.2 kB/s, transport time stays within 80% of the audio duration and the next batch arrives within its duration plus 100 ms. The combined audio must cover at least 2.6 seconds. Otherwise hold 1.6 seconds or wait for the next verified file, whichever comes first. After first playback begins, each verified successor can join the player queue without waiting for another reserve. A Muse response boundary still releases immediately. Every playable file retains the length and CRC checks.

Use three count-to-ten questions with Chat off, then one longer question requesting the same answer. Listen for missing, repeated or delayed numbers. Check Replay and then try a lookup with an acknowledgement. The private metrics command `python voice/metrics.py --by-response` shows successful upload lookup reuse among matched hints, separately from media reuse. Compare the first player event and listen for gaps. Results from simulation alone cannot establish a hardware speedup.

## 0.7.0 on Active 3 Premium

See the [native voice study](native-voice-study.md) for a counting control, upload and playback simulations, and the measurement plan.

The default preview targets the Active 3 Premium. The Bip Max shares the source. Build and deploy each target independently. The native app plays complete verified files while later files arrive. The separate [Android audio experiment](../experiments/android-audio/README.md) is parked after the watch lost its call route before playback started. No Android APK is needed.

### Hardware acceptance for this release

1. Start a question of at least five seconds. After Stop, look for **Mic live**, **Mic buffered** or **Mic changed** while the watch shows **Asking Muse**. Repeat three times. Keep manual Stop. A local check samples complete records every 500 ms for the first 8.5 seconds and compares the prefix checksum with the final file. A positive result means the prefix looked usable on that take. It does not enable sending before Stop. No samples or mic test flags are uploaded during capture.
2. Request a short reply, then one with several sentences and a distinct last word. Listen for gaps and check Replay reaches the same ending. Repeat with Chat enabled and a follow-up. Cancel once during delivery and start a fresh turn.
3. Check the private [relay timing report](relay.md) for prepared transport reuse, first data, player start and final save. Compare similar answers with 0.6.1. Player events cannot prove audible playback. Ask for a search separately so time spent waiting for the search is distinguishable from playback stalls.
4. Test one missed connection and one background/foreground switch. Never automatically retry a question after an ambiguous submission.

### Protocol and constraints

A confirmed recording sends a preparation hint. After approval of the phone credential, an idle relay may make a VM lookup and open a single unregistered media transport. This can consume paid container time even for discarded questions. The ticket stays inside the relay, can be used once and expires after 35 seconds. An actual turn requires a fresh VM lookup and control registration. A missed preflight uses the ordinary path. Conversation follow-ups keep the existing call. A failed claimed turn cannot fall back to sending the same audio again.

The watch requests flow=1 with its multi-response capability. Only a compatible relay uses the new cuts. Engine 34 uses 800 ms transfer batches with a 400 ms lookahead. It looks for 320 ms of quiet between voiced regions, first at 1.8 seconds or later and then at 2.6 seconds or later within a response. The watch verifies the length and CRC before releasing a file. For a mid-response join, a fast link with a head of at least 2.4 seconds can start with 800 ms staged. A slower link or shorter opening normally waits for 1.6 seconds. An already verified successor or the end of the reply also releases the preceding file.

A completed response can close a file after 350 ms while Muse is working, or after 450 ms once settled with input complete and SDK buffers drained. This leaves the call open for late audio. The watch can therefore hear a short additional file. No pause guarantee is possible when speech is continuous, the Bluetooth link stalls or the provider delays the next response.

Run the offline relay tests including test_flow.py with the staged Linux SDK. The admin probe with streamTest=true, early=true, multi=true and flow=1 generates 10 seconds of synthetic audio in three verified files. The first is 2240 ms. This tests the relay path without contacting Muse or using recorded audio.

## 0.4.31 with engine 26

The watch still starts playback only from a complete, verified file. The relay can transfer the opening packets earlier because the first quiet join cannot occur before 4 seconds. In Fast mode, engine 26 sends the first 3.2 seconds of the first response in 800 ms batches with one 20 ms packet held back. The original 1.6 second batches needed 400 ms of quiet detection lookahead. The new schedule rejoins the previous one at 3.2 seconds, or switches back immediately on a response boundary.

Run `node --experimental-vm-modules --test tests/prefetch.test.js` for a simulated watch and phone comparison. Generated 10 kbps packets use 40 ms input steps, 65 ms fixed transfer overhead and a 350 ms response guard. The three opening durations were 3.00–3.40 seconds, with effective download rates of 3.91–5.12 kB/s. Estimates below are relative to engine 25. They exclude hardware player startup and do not predict time saved on every call.

| Opening batch | Mean first write gain | Mean playback handoff gain | Extra binary reads per example |
| --- | ---: | ---: | ---: |
| 400 ms | 1975 ms | 467 ms | 6–7 |
| 640 ms | 1652 ms | 414 ms | 3–4 |
| 800 ms | 1437 ms | 379 ms | 2–3 |

800 ms keeps the extra phone polls and Bluetooth reads limited. An earlier write can have little effect on playback when Muse is still speaking. A short response that finishes just after a batch can incur extra transfer overhead. The offline engine tests compare concatenated Opus bytes, file boundaries and CRCs against the prior schedule.

## 0.4.30 playback preference

Fast starts on unless the watch has a saved off preference. The watch verifies the one-byte muse-fast.bin file after each change. Audio cleanup leaves it alone. Test both settings by closing and reopening the page, then check the bright button and the mode of the next phone request. A Fast request can still return a single file when there is no qualifying pause.

## 0.4.28 question uploads

After Stop the existing scan counts payload bytes and packet durations across the full recording, before trimming. For supported single-frame mono SILK and hybrid Opus, both ends negotiate lean=1 over the binary bridge. The watch sends each retained packet as one length byte plus the original encoded payload. Lengths above 255 use a zero marker and two big-endian bytes. The phone restores the four-byte length and inserts zeros for the four-byte final range skipped by the relay decoder. This format applies only to questions. Local recordings, phone echo tests and replies retain their original records.

The reader sends blocks of up to 3456 bytes, with reads of at most 4096 bytes for recordings outside the small-file buffer. Length and final byte count are checked before the phone submits a question. Older clients and unrecognised files use the earlier transport. A broken transfer is never resubmitted automatically.

Four generated questions with 11.8 seconds of speech after trimming decoded to identical PCM on the relay. Compared with 0.4.27's length packing, the payloads went from 17,761 to 15,399 bytes, 21,824 to 19,462, 24,076 to 21,714 and 26,265 to 23,903. The reduction depends on packet duration and size. These samples used 20 ms packets. Watch recordings with 60 ms packets save fewer bytes per second.

For a hardware check, use Speak for a short and a longer question, finish both replies and run the private timing summary. Mic kbps is the average of the full recording including silence, excluding record headers. The percentage saved compares the Bluetooth payload to the trimmed Zepp file before any packing. Both counts exclude Bluetooth transport headers.

## 0.4.27 transport changes

A confirmed Speak recording triggers the phone's authenticated health check immediately. Test mic stays local. The phone reuses a successful check once for the same key within 35 seconds. If the user stops quickly, it waits up to 400 ms for a check already in progress before falling back to the ordinary status request. No Muse call starts during recording.

The watch and phone negotiate a two-request window for binary question uploads. With one shared simulated radio, seven blocks, 180 ms per write and a 70 ms acknowledgement delay, submission took 1400 ms versus 1750 ms in serial mode. With a zero acknowledgement delay both took 1260 ms. The watch tracks contiguous progress and holds back the final block until all previous writes are confirmed. This saves no round trips for one or two blocks. The real Zepp library also transferred a synthetic 128001-byte question across mocked BLE unchanged. Hardware latency still needs measuring.

Engine 24 uses a fixed 10 kbps target for clients that support relay-selected rates. It replaces Engine 23's history-based 14–18 kbps selection. Both files in Fast mode use the same setting. The listening comparison favoured 10 kbps as the lowest rate with no noticeable difference from 18 kbps for the tester. Quality dropped noticeably at 8 kbps. An 11.8-second generated speech sample yielded 26,186 compact packet bytes at 18 kbps, 24,066 at 16 and 21,849 at 14, excluding group headers. All decoded to the original duration. Listen for quality on slow links. The new column in the private timing report shows the actual encoder target.

An offline sweep with the same fixture and a temporary encoder override measured 17,745 bytes at 12 kbps, 15,517 at 10 and 12,718 at 8. Each rate decoded to 11.8 seconds. The libopus packet bandwidth was wideband at 12 and 10 kbps and narrowband at 8. This reflects one sample and encoder version. Packet bandwidth alone cannot establish perceived quality. The current relay excludes 8 kbps.

For a watch comparison, use similar questions and the same Fast setting on both builds. Compare uploadMs and the first player start, then check for missing words or a long join. Upstream pauses can dominate individual runs. Keep the 90-second idle timeout and 64× input pacing for now.

## 0.4.26 field test

In 0.4.26 the default was to wait for the complete reply. Fast mode allowed one file change. The phone starts polling as soon as the relay accepts a turn. The relay looks for resumed speech after a quiet window of 320 ms at RMS 60 or lower, in 20 ms PCM frames. A join requires at least 4000 ms of first-file content. The cut leaves 160 ms before resumed speech. The first encoder flushes once and a new encoder handles the rest. The final response still waits for the original SDK settlement and drain checks. The Worker and phone carry an explicit file boundary, byte length and CRC-32. The phone cannot combine batches across that boundary. The watch validates the original bytes after unpacking, checks the written length and starts from the closed first file after receiving at least 1600 ms into a separate tail file. Only COMPLETE may advance the experimental queue. Cancel removes incomplete files, and a completed pair replays from file one.

The watch's normal upload keeps the full local recording and trims only quiet outer packets after Stop. Three hardware tests produced just 0.1 seconds of usable live audio. The directory size stayed near zero and the exact offset probe returned mismatched bytes in the final test. No recording data is staged during capture.

In the simulated phone and watch test with 1300 ms per relay batch and 300 ms per Bluetooth response, a 12-second answer released the first file at 5800 ms and finished at 10700 ms. These are synthetic times. The first file was 4800 ms long, so this example can still produce a gap. Real-world acceptance needs a watch test with clear speech, slow links, late data, cancellation and replay.

## Earlier design notes

Keep complete-file playback as the default until a closed-file experiment passes on the physical watch. Prior builds that appended audio under the open decoder could show playback while producing silence. A successful PLAY event does not prove that the rest of the file will be audible.

The relay already accepts recorded input at up to 64× pacing, encodes the response as it arrives and emits blocks into the Worker. The phone prefetches while Bluetooth is occupied. The watch writes incoming blocks before the call ends. Playback still waits for the final reply and size check. These transport blocks share one encoder state. Playing a block as a standalone file is unsafe.

[Zepp Player](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/Player/) documents a file source with preparation, play and completion events. No documented push buffer, gapless queue or tail-following contract was found. [Recorder](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/Recorder/) documents an Opus file with start and stop events. [Positioned reads](https://docs.zepp.com/docs/reference/device-app-api/newAPI/fs/readSync/) can be attempted but availability during recording is firmware-dependent.

## Response experiment

1. Negotiate an explicit new mode on all three legs before submission. Fall back to the current request format on capability mismatch. Never resend an accepted question automatically. Keep the current cancellation and backlog limits.
2. On the relay, keep a short PCM lookahead. Forward roughly 0.8 s of Opus per network block, independent of playback boundaries. A long phrase can be written to a temporary file on the watch while it is still being encoded. At roughly 2.4 to 4 seconds search for sustained quiet. The lab splitter uses 320 ms below RMS 60 in 20 ms frames, leaving 160 ms of quiet before speech resumes. This is a test threshold and needs calibration. Prefer fewer transitions to arbitrary mid-word cuts. If no safe cut appears, allow a longer segment, including a whole reply.
3. Restart the encoder only at a chosen boundary. Flush the old encoder once, keep the exact source sample range, and begin the next file with a fresh encoder. Model encoder lookahead and padding separately from speech duration. A safe boundary may be suggested by a response transition. A response event alone never ends the job. Late audio after a provider completion still belongs to the same turn. Do not reduce settlement guards to manufacture an earlier finish.
4. Use a turn nonce, sequence, clip index, byte offset, packet count and content duration. Require a final byte length and checksum at each file seal. Verify contiguous offsets, framing and checksum before closing and renaming a temporary file. Treat identical retries as duplicates. Reject conflicting, missing or cross-turn blocks. The existing destructive result poll needs idempotent delivery or an acknowledgement window before retrying any lost result. Do not expose internal IDs to timing history.
5. Keep transfer, decoder and user intent in separate state machines. Start from a verified closed file once another 0.8 to 1.6 s has reached disk. For a one-file reply start at completion. Prefer a larger reserve if the effective download rate is near the audio payload rate or the first response is followed by a gap. If the incoming stream is too slow, finish downloading first. A small reserve cannot cover all later gaps.
6. Use one player. Re-prepare it for the next immutable file only after confirmed completion. Keep callbacks specific to the current generation, fence stale STOP events, and never advance for an unsolicited STOP. Measure actual COMPLETE-to-next-PLAY delay and verify audibly. The local player start measurement is only a proxy. Handle silence by monitoring progress where available. A long delay should show Buffering, not Speaking. If progress stalls, stop the decoder and preserve verified files. Offer replay from the first unconfirmed phrase. Never seek by elapsed wall time to infer a word boundary.
7. Preserve a manifest of closed files for replay. Success requires a final envelope, exact counts, and completion of the last file. Distinguish partial replies from complete ones. Cancel stops transfer and playback, discards pending and completed files and ignores late callbacks. Keep storage bounded, abort on low space and clean up on exit. Do not assemble a replay file by blindly concatenating independently restarted Opus encoders.

## Recording experiment

Run Test mic for 8 to 10 seconds and pause. The 0.4.21 diagnostic records a local first-read time and number of reads with newly visible bytes. A single late burst is weak evidence. Check repeatability, time to first packet, longest interval without progress and whether the final recording has the same bytes as the live prefix. The watch must see fresh complete frames to detect silence. It must never infer silence from a file that stopped growing. An unsupported codec mode may still allow staging even when speech detection is unavailable.

If verified, send complete packets to a bounded, expiring phone buffer while recording. Keep a single request in flight initially and use the phone's authenticated preflight in parallel. Stage only in RAM. Do not submit to Cloudflare until Stop, the existing stable-file check and full length plus digest comparison pass. Re-read the finalized file to validate the prefix. Discard staged data on mismatch, cancellation, link loss or expiry. A normal upload is possible only before a commit. Use a stable idempotency token for the commit and check its status after an ambiguous failure. Test mic must remain local. If the file stays inaccessible, keep manual stop and upload after close. Stopping and restarting the recorder every second risks losing speech and should not be used.

## Reproducible offline checks

Run from the project root with the same Python setup used by the timing report.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/stream_study.py
.local/pair-venv/Scripts/python.exe -B voice/stream_study.py --history
```

The first command uses synthetic inputs only. The second reads the existing private timing history. No audio is needed. The model approximates the arrival pattern, assumes available cut opportunities and measures stalls separately from fixed reopen delays. It is optimistic about suitable pauses, release of final audio before the end handshake and transfer overhead. The default 2.5 bytes/ms is an illustrative compact 18 kbps payload including framing. Max wait is the worst sum of extra buffering within a turn. Joins counts all player switches across the sample. Gains are medians of paired differences. The model and codec test are separate experiments.

Run the codec and stress tests with the existing relay image, built from the staged SDK. The tests are outside the production image.

```powershell
$voice = Join-Path (Get-Location) 'voice'
docker run --rm --network none --mount "type=bind,source=$voice,target=/checks,readonly" --entrypoint python muse-watch-voice:diagnostics-19 -B -c "import sys,runpy;sys.path.append('/checks');runpy.run_path('/checks/test_stream_study.py',run_name='__main__')"
```

The test accepts an optional generated 24 kHz mono PCM16LE fixture with a .pcm suffix. With the short synthetic speech used in development, 11.8 seconds split into 4.58, 2.78 and 4.44 seconds. The test verified byte-for-byte PCM partitioning before encoding, independent decode lengths and final flushes. Opus is lossy. No claim about perceived join quality follows from these tests.

## Hardware acceptance

Compare repeated short and long replies, a follow-up response after a 5 s wait, a delayed last packet, low Bluetooth throughput, a dropped or duplicate block, caller cancellation, page close, an interrupted player and replay. Include an unmistakable final word. Keep a full-download control. Retain only numerical timings and counts. Track Stop to first confirmed play, longest extra pause, transitions, last word completeness, time to finish, retry count, peak bytes and battery. Total file save, first play and final playback must remain distinct metrics. A streaming watch cannot send the current timing receipt at first playback because the final poll may not have happened yet. Collect the startup timestamp locally and attach the final report only when both events have occurred.
