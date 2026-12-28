# Native voice latency on Active 3 Premium

This investigation covers the 0.7.0 watch and phone code and the flow delivery path. The studies use generated audio and modelled links. They make no calls. The [Android call route experiment](../experiments/android-audio/README.md) stays parked. There are no watch or relay behaviour changes here.

## How to measure a useful improvement

Use **“Count from one to ten, once, with no introduction”** as the control. Numbers make it easy to spot a missed beginning, a long join, a duplicate or a missing ending. Log whether the first spoken word really was “one” and whether “ten” arrived. A change in speech cadence can change file boundaries even with the same prompt.

1. Keep the phone, watch, Zepp version, distance and network fixed. Start with Chat off. Run five baseline turns for a first check. Alternate builds if practical. Separate cold and prepared calls, then test Chat follow-ups in their own group.
2. Repeat with a longer question that asks for the **same short answer**, e.g. read a fixed ten-second preamble. This isolates upload cost. Next request a longer answer with pauses. Finally ask for a web lookup to exercise acknowledgements and handoffs. Measure time to the actual answer as well as first speech.
3. Use the existing private admin environment to run `python voice/metrics.py --by-response --recent 0`. It groups completed turns by delivery protocol and number of Muse responses. A lookup can produce one or several responses. An ordinary answer can contain many files. Response count alone cannot identify a search. Keep a separate test log with the order of prompts. Never post private timing rows, speech or account details.
4. Compare matched runs. Track the median and, after at least 20 runs per variant, p90. Include failures, cancellations, missed words, device disconnects and restarts separately. A faster first word with more dropouts fails the test.

The watch clock starts in [sendClip](../lib/session.js) after recorder finalisation. Upload includes the initial phone exchange and the final relay acknowledgement. First data is the first receive progress event. Playback start is a player event, which can precede audible speech. Completed download can occur during playback. Relay work can start before the watch receives the upload acknowledgement. Never add overlapping clocks or subtract group medians to estimate an individual phase.

For the next instrumented trial, use local elapsed times for Stop to stable file, scan, start round trip, first and final block acknowledgements, phone wait, first data, first verified file, release, PREPARE, PLAY, COMPLETE, next-file readiness and final save. Report numeric durations, block counts and outcomes only. Distinguish time waiting for a file from time reopening one already available. Preserve the existing limits on history. Measure a real Stop-to-sound sample separately.

## Upload

- The [recorder contract](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/Recorder/) exposes Opus to a target file. I found no documented bitrate selector, live PCM callback or flush operation. The relay's 10 kbps setting affects the reply. Transcoding on the phone happens after the expensive Bluetooth hop. A native watch encoder would need accessible samples, CPU, memory and a battery budget.
- [Activity scanning](../lib/activity.js) already trims sufficiently long quiet edges after Stop, retaining about 360 ms before speech and 480 ms after it. It keeps ambiguous recordings. Tightening these margins risks consonants. Measure retained silence with synthetic leading/trailing pauses and test quiet speakers before changing them.
- The [wire format](../lib/audio-wire.js) usually reduces each eight-byte recording header to one length byte. The phone restores frames and the relay ignores the final range field. For a 60 ms packet with 113 payload bytes, eliminating the last byte could save at most 0.88% of the packed payload. Keep the original file for retry and local playback.
- The watch [already pipelines two writes](../lib/voice.js) of up to 3,456 bytes, with the last write gated on all earlier acknowledgements. Only four or more blocks can benefit from a third slot. A second stream shares the radio. Increasing block size also risks crossing the messaging envelope. [Device TransferFile](https://docs.zepp.com/docs/reference/device-app-api/newAPI/transfer-file/TransferFile/) has an outbox and the [side service](https://docs.zepp.com/docs/reference/side-service-api/transfer-file/) exposes an inbox. Verify direction, file access, cleanup and cancellation with generated files before relying on this for uploads. Compare 4, 12 and 48 kB fixtures against packed messaging, including setup and phone receipt. The unmodified file costs extra bytes.
- **First transport trial** — return a short-lived capability on the existing preflight, then allow a combined start and first data block after Stop. Preserve the ordinary start for missing, expired or mismatched capabilities and near block boundaries. Never resend automatically after ambiguous acceptance. This targets one round trip and leaves the audio untouched.

### Synthetic question transfers

Run `python voice/upload_study.py`. One radio, 100 ms acknowledgement, decimal kB/s, 32-byte message header, two slots, a separate start round trip and a hypothetical 24-byte combined header extension. The lower bitrate comparison assumes the recorder could directly produce smaller packets. Neither the link nor the bitrate is a device measurement.

| Question | Link | Current model | Combined start saving | Third slot saving | Hypothetical 10 kbps saving |
|---|---:|---:|---:|---:|---:|
| 2 s | 7 kB/s | 863 ms | 97 ms | 0 | 289 ms |
| 6 s | 2 kB/s | 6,064 ms | 88 ms | 0 | 1,916 ms |
| 15 s | 7 kB/s | 4,413 ms | 97 ms | 0 | 1,371 ms |

The combined header can cost an extra block. A third slot can help when an ACK takes longer than transmitting another block. Neither change can exceed the physical link rate. Existing [window tests](../tests/window.test.js) cover reverse acknowledgements, cancellation and lost messages.

### Recording while transferring

[readSync](https://docs.zepp.com/docs/reference/device-app-api/newAPI/fs/readSync/) offers file reads without promising that the recorder publishes complete records while recording. Keep the current local prefix probe. If a firmware repeatedly exposes a growing prefix, stage only whole records in phone memory with a turn ID, offsets and checksums. Verify the final prefix and trim range before committing. Discard on mismatch, timeout, cancellation or route change. Require a fresh completed-file path when no data has been submitted. Never infer silence from a stale file or pass speculative speech to Muse.

Restarting the recorder every three seconds to obtain closed files risks nine holes in a 30-second question. Even 100 ms per restart would lose 900 ms. Consider this only after a local continuous reference test proves no missing or duplicated speech. The preferred fallback is a single intact recording.

## Overlap preparation with transfer

The [phone](../app-side/relay.js) already preflights while recording. The [relay](../voice/index.js) can warm the container and prepare a media link. A fresh call still needs lookup, registration and admission. Today the phone submits the turn only after restoring the last block. Existing Chat follow-ups can already reuse a call.

1. **Best next experiment** — on confirmed Stop, use the start exchange to trigger a bounded, authenticated preparation in parallel with upload. Initially overlap only safe lookup and transport work. Measure incremental benefit separately from the existing warm media link. The upper bound is the smaller of remaining upload time and eligible setup time, less any coordination cost.
2. Bind a single-use preparation to the authorised phone, relay identity and turn. Coalesce retries, set a short expiry, enforce one outstanding preparation and tear it down on cancel. Commit once after length, order and integrity checks. Ensure an old completion cannot submit against a new turn. Keep the existing path for older clients.
3. Evaluate registration and call admission separately. They can affect another session, history or billing even when an upload fails. Keep them behind explicit consent and a cancellation test. Avoid starting a real call merely because the user opened Muse or began recording. Use the existing Chat session for a follow-up.
4. The SDK already accepts recorded input at 64x. Faster submission only affects the brief relay-to-Muse step. Keeping the container alive longer affects cold starts and costs money. Compare cold turns separately before increasing the lifetime.

## Playback and buffering

The [device matrix](https://docs.zepp.com/docs/reference/related-resources/device-list/) lists API 4.2 for the Active and 4.4 for Bip Max. [4.2 media changes](https://docs.zepp.com/docs/guides/version-info/new-features-42/) and [Player](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/Player/) describe file playback, seeking, preparation and events. I found no documented queue for live PCM, appending beyond EOF or guaranteed concurrent [player instances](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/create/). Changing container alone would leave the same file and player lifecycle. Earlier growing-file trials could fall silent while the UI indicated playback.

**Keep verified, closed Opus files.** The [engine](../voice/server.py) sends batches before a file is playable. It closes files at response boundaries or sustained quiet inside an answer. The phone already prefetches up to three joined batches with one HTTP read in flight, combining compatible data up to a seal. The watch releases a response boundary promptly. Quiet joins normally require 1.6 seconds of the next file staged, reduced to 0.8 seconds on a fast link with a sufficiently long opening. A sealed successor also releases the preceding file. Staged bytes cannot tell us when the next file will close.

Before parallelising reads, address the consumptive result queue. Require sequence IDs, bounded replay until acknowledged, repeated reads returning identical bytes, cancellation, and no coalescing across encoder boundaries. Otherwise a lost response can strand playback. Multiple in-flight reads cannot bring forward a missing provider reply.

### What earlier data actually buys

[Offline study](../voice/native_study.py) uses the production flow encoder and real Opus packets, with generated 40 ms frames and simulated timing. Each file is checked against re-encoding, part order, bytes, duration and CRC. The model assumes real-time arrival, immediate completion signals, drained SDK queues, 350/450 ms response closing timers, a serial transfer per batch, 65 ms overhead and 140 ms per player change. It approximates the rate estimate with a fixed link rate. It excludes setup, initial player preparation, network jitter, late tails and phone coalescing. These results are sensitivity tests, not watch predictions.

Times below are seconds from the first incoming PCM at **4 kB/s**. Gap is added wait plus player changes, excluding encoded silence. The count fixture is ten 400 ms tones separated by 400 ms pauses. Its cadence is illustrative.

| Generated case | First playable release | Added gap | Release with no reserve | Gap with no reserve |
|---|---:|---:|---:|---:|
| Continuous 3.4 s | 4.30 | 0 | 4.30 | 0 |
| Continuous 8.8 s | 9.62 | 0 | 9.62 | 0 |
| Count cadence | 4.56 | 0.44 | 3.09 | 1.11 |
| Three phrases | 4.69 | 0.77 | 3.07 | 2.05 |
| Short opening, long unbroken tail | 4.69 | 4.50 | 3.07 | 6.12 |
| Two responses, 5 s handoff | 4.20 | 6.56 | 4.20 | 6.56 |

- **Earlier first batch** — releasing 800 ms after one extra 40 ms tick instead of waiting for the entire 1.2 s window advanced first data by 360 ms in all 21 cases at 2, 4 and 8 kB/s. It advanced playback by zero. Later packets and closing the file were decisive.
- **Adaptive reserve** — removing it can trade a quicker start for a longer stall. Track time to the next verified file, duration left in the playing file and measured prepare time. Evaluate shorter reserves only where the next boundary is predictable. Keep separate policies for handoffs and quiet joins.
- **Player preloading** — simulate zero reopen cost to bound the improvement. In the count example, two 140 ms restarts can cost at most 280 ms. A second prepared player cannot rescue a file that is still being encoded. First run an isolated two-file watch probe. Confirm two handles can coexist, PREPARE does not interrupt the first, both files play to their final marker and Stop releases both. Otherwise keep single-player reuse.
- **Unbroken speech** — this is the main limit of the closed-file approach. Trial shorter low-energy cuts offline against varied speech before changing thresholds. Preserve all samples and encoder flushes. Reject cuts that introduce clicks, skipped words or excessive restarts. A growing-file fallback requires affirmative device evidence of continued playback after the initial EOF.

### Reproduce offline

With the staged SDK, libopus and engine dependencies installed, run from `voice/`:

```sh
python -B native_study.py
python -B upload_study.py
python -B -m unittest test_metrics test_audio test_delivery test_stream test_flow test_stream_study
```

The SDK revision is in [sdk-revision.txt](../voice/sdk-revision.txt). [Stage.ps1](../voice/Stage.ps1) obtains that source. Use the [engine image](../voice/Dockerfile) with the test scripts mounted read-only and `PYTHONPATH=/app` for a Linux environment. Run `npm test` in the repository root for watch and phone protocol checks.

## Wi-Fi and target

Zepp's [Bluetooth messaging](https://docs.zepp.com/docs/guides/best-practice/bluetooth-communication/) links the device app to the phone side service. [fetch](https://docs.zepp.com/docs/reference/side-service-api/fetch/) is provided on that phone service. I found no supported direct device HTTP or WebSocket API for this target. Recheck if Zepp exposes one. Keep the phone as the authenticated endpoint in the meantime.

Treat two to four seconds from Stop to speech as a goal. If the first data reaches the watch after four seconds, player tuning alone cannot meet it. Start with matched single answers, quantify setup overlap, and measure actual player transitions before choosing the next runtime change.
