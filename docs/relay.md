# Voice relay and pairing

**New owner?** Start with the [watch setup guide](../README.md#install-and-test). The deployment commands below are for the older manual profiles. For existing installations, [check the saved approvals](#first-use) before repeating pairing.

The Worker uses one Durable Object for phone authorisation, an encrypted device record and a single in-memory job. A separate Cloudflare Container runs the pinned [Muse Linux SDK](https://github.com/meta/muse-gadget-sdk/tree/c32fbfaebe4b95fa6b0c704c46e96ec20ab26c18/linux) with no shell command handler. It sleeps after 90 seconds. The private PACKS bucket stores generated watch artwork. An Active installation can also read compatible existing gadget packs. Bip Max uses its own bucket.

## Avatar activity

The metrics commands below default to Active 3 Premium. Add `--bip` to read the Bip Max relay.

In 0.5.12 the phone reports **timerSet**, **timerFired**, **timerCancelled** and **timerExpired**. All times are milliseconds from the first lookup in a background check. **dueMs** identifies the intended deadline and **elapsedMs** identifies when the phone reported the event. **lateMs** is the delay beyond the deadline. **skipped** counts other slots combined into the current lookup, including any due in the next 30 seconds. On expiry it counts all remaining slots, including the expired one. No new lookup starts beyond 630 seconds.

For example, a timer due at 60000 that fires at 301000 reports 241000 late and two skipped. One lookup starts immediately. If the outfit is incomplete, the next target stays at 600000. A late **timerSet** indicates that earlier work took time before the timer could be armed. An on-time set followed by a late **timerFired** points to callback scheduling. A missing event is inconclusive because telemetry is best effort. Look for **retry** and a server **lookup** to verify the attempt.

Version 0.5.11 uses avatar protocol 2 with engine 33. The paired phone requests outfitInfo on 224px checks. The Worker scopes the opaque outfit identifier to the pairing and the SDK source key. This keeps stills usable when the idle or pose files change. A different source timestamp or pairing gets a distinct identifier. Old phones keep their original response format. Use the private admin check for avatarProtocol and active, and the avatar probe with edge 224 and outfitInfo true for availability flags only.

- **lastKnown** means the relay used its saved identity while Muse was unreachable. This schedules another check even for a legacy entry without an outfit identifier. **sameOnWatch** means the manual test still saw the saved revision. **waitIdle**, **waitMotion** and **waitExtra** identify incomplete animation sets. **cooldown** limits repeated background work. These labels describe the condition. A subsequent **retry** records a new attempt.
- **hintSaved** means a preview is eligible on the next launch. **instant** means the phone selected it before confirmation. Check **sending**, **sent** and **installed** for the actual transfer. **sameOutfit** permits reuse across sheet revisions. **newOutfit** means the revision changed without a matching identity.
- **noHint**, **hintExpired**, **baseChanged**, **slotChanged**, **fileMissing**, **fileChanged**, **noBaseline**, **hintInvalid**, **hintFailed** and **previewMiss** describe skipped or unsuccessful preview paths. The event log never stores outfit identifiers.

Starting in 0.5.10 a recently prepared preview can start transferring at the same time as the foreground revision check. Its cacheHit and sending elapsedMs measure time since the phone received the foreground request. A preview installed receipt can describe a temporary display. The muse installed receipt confirms that the full animation was saved. Events inside a minute can reach the server out of order.

A pending primary lookup can be followed by up to four phone retries. The **muse** part has nominal deadlines of 60000, 180000, 300000 and 600000 ms. The initial test or hourly origin is retained. The screen field on a timer retry is unknown because the phone has no new watch reading. A retry event describes the attempt. Check for the related lookup event to confirm it reached Cloudflare.

With 0.5.8 and later, a scheduled or test lookup can produce cache events for preview, muse (idle), motion and extra. File transfers to the watch now start only in the foreground. Expect a current-revision lookup, preview cache hit, preview send and an idle transfer when the watch app opens after a changed outfit. The existing engine 33 routes support this without a new deployment.

From the watch project root on the paired PC run the following read-only command.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/metrics.py --avatars --days 1 --recent 40
```

The private admin route returns up to 500 avatar events from the last 30 days, newest first. The same alarm that expires voice timing records prunes this separate table. The report reads SQLite without waking the voice container. Entries store the server UTC minute, fixed labels and bounded counts only. No request body, credentials, images, revisions, IP addresses or raw errors are kept in this table.

* **hourly**, **test** and **foreground** distinguish automatic alarms, the one-minute test and an open page. **off** or **on** is the display state at alarm time, not a measurement of the wearer's sleep. Older clients or unavailable readings produce **unknown**.
* **lookup** proves the authorised request reached the relay. **current**, **pending**, **ready**, **previewReady** and **busy** record the result. **download** means the relay served the image response. A phone-side idle download during an alarm prepares a local file only.
* **converted**, **cached**, **cacheHit**, **sending**, **retry**, **failedFile** and **sent** are best-effort companion reports. **installed** comes from the foreground watch after display and metadata checks. **kept** means a duplicate preview was ignored. **rejected** indicates a validation failure or stale file. A receipt can be missed if Zepp is suspended.
* Check the watch's alarm marker alongside gaps in the report. An absent lookup alone cannot distinguish a missed alarm, a lost Bluetooth handoff, a suspended phone, failed authentication or an offline connection.

## Engine 33

For scheduled updates, 0.5.6 requests a private single-frame preview when the outfit changes. The Worker derives its key from the complete parent revision, validates the 224 × 224 PNG and reuses the existing private R2 lifetime. The container crops the first frame from a verified 672 × 896 sheet in memory. Only the authorised phone can download it. The admin probe with avatar, preview and storedOnly set to true and edge set to 224 reports preview and full byte counts without returning the picture. This probe can populate the preview cache.

## Engine 32

Version 0.5.5 opts in to a separate reactions sheet. The relay checks the current owner and avatar, derives an independent cache revision from the outfit and the three-bit availability mask, and keeps the older two-pose sheet compatible. Bits 1, 2 and 4 select waking, making_something and milestone_level_up. Use the authenticated probe with motion and extra both true to check the current sheet without returning artwork. A mask of 7 means all three actions are ready. A missing source file is never stored as a complete sheet. No live voice call is needed.

## Build and deploy from the project root

Use PowerShell 7, Git, Node 24, Docker Desktop with Linux containers, Windows Python 3.13 with Tk and your own Cloudflare Workers Paid account. Use the watch repository root for each block. These instructions cover the current local deployment. The [hosted template](public-install.md) uses its own configuration.

### Prepare the tools

```powershell
npm ci --ignore-scripts
npm ci --prefix voice
./voice/Stage.ps1
python -m venv .local/pair-venv
.local/pair-venv/Scripts/python.exe -m pip install -r voice/requirements-win.txt
npm test
.local/pair-venv/Scripts/python.exe -B -m unittest discover -s voice -p test_bip.py
.local/pair-venv/Scripts/python.exe -B -m unittest discover -s voice -p test_pair.py
```

Stage downloads the pinned upstream SDK and extracts the Linux package and licence into the ignored `voice/.sdk` directory. For offline staging pass `-Sdk` with a local checkout containing the pinned commit. Keep the staging directory for desktop pairing.

```powershell
docker build -t muse-watch-voice:local voice
Get-Content -Raw voice/test_audio.py | docker run --rm -i --network none muse-watch-voice:local python -B -
Get-Content -Raw voice/test_portrait.py | docker run --rm -i --network none muse-watch-voice:local python -B -
./voice/node_modules/.bin/wrangler.cmd login
./voice/node_modules/.bin/wrangler.cmd whoami
```

### Choose one deployment

Verify the Cloudflare login and account first. The script requires exactly one account ID in Wrangler's output and a matching email. Check existing Workers and buckets before running it. If a matching Worker already exists, stop and restore the original profile or choose an unused account. The Active script lacks the lab's new-Worker check. Keep the Worker names as shown because the deployment, pairing and packaging tools validate them.

Create the private R2 bucket in your own account. Set a [lifecycle rule](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) to delete objects under `v1/idle/` after 30 days. Verify the prefix and leave public access disabled.

| Target | Config in `voice/` | Worker | R2 bucket | Local folder |
| --- | --- | --- | --- | --- |
| Active 3 Premium | `wrangler.active.jsonc` | `muse-watch-voice` | `muse-avatar-packs` by default | `WatchVoice` |
| Bip Max | `wrangler.bip.jsonc` | `muse-watch-bip-max` | `muse-watch-bip-max` | `WatchVoiceBip` |

For Active only, you can change `PACKS`'s bucket name in `wrangler.active.jsonc` to a dedicated private bucket. The Bip Max script checks the exact bucket and `SETUP_PROFILE`.

**Bip Max only**

```powershell
pwsh -NoProfile -File ./voice/Deploy.ps1 -BipMax -Email (Read-Host 'Cloudflare account email')
```

**Active 3 Premium only**

```powershell
pwsh -NoProfile -File ./voice/Deploy.ps1 -Email (Read-Host 'Cloudflare account email')
```

Running the deploy script in a child PowerShell keeps your shell in the project root. Deployment generates the phone endpoint module and a profile under `$HOME/AppData/Local/MuseGadget/`. Back up the profile's `worker.json` and `host.txt` securely. The former holds independent random ADMIN and VAULT secrets sent to Cloudflare. Keep the original vault key on updates. The 0.6.0 phone package ignores generated endpoint modules. Enter the Worker URL from `host.txt` in Zepp settings. For an idle upgrade with no active call, `-IdleUpdate` requests immediate Durable Object and container rollout.

Return to [preview and installation](setup.md#2-deploy-and-install-your-own-preview).

## First use

Follow the [two approvals](setup.md#3-link-your-phone-and-muse) for your watch. **Bip Max Setup.cmd** handles both for the lab. Running `authorise.py` or `pair_watch.py` directly selects Active. To preserve Muse Lab while installing Muse 0.6.0, follow [Upgrade from Muse Lab](bip-max.md#upgrade-from-muse-lab). For radio issues see [Windows Bluetooth](windows-bluetooth.md).

### Check saved state without starting a call

Run the matching command on the deployment PC. Each prints only the target and approval flags. A fresh relay should have no approvals. After setup expect `confirmed` and `paired` to be true. The Active phone must reconnect once after code approval to complete confirmation.

**Bip Max**

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys; sys.path.insert(0,'voice'); from authorise import admin; s=admin('check',{},bip=True); print({k:s.get(k) for k in ('setupProfile','confirmed','paired')})"
```

**Active 3 Premium**

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys; sys.path.insert(0,'voice'); from authorise import admin; s=admin('check',{},bip=False); print({k:s.get(k) for k in ('setupProfile','confirmed','paired')})"
```

These flags confirm saved state. To check live registration, use the corresponding command above with `'probe'` instead of `'check'` and `('registered','status')` as the fields. This wakes the container and opens a Muse transport without making a voice call. Run it only when idle. Expect `registered` true and `status` equal to `ready`. The connection can remain open for up to 75 seconds after a request. Watch questions renew registration. An absent Devices entry alone is insufficient reason to repeat pairing.

The pairing helper verifies the selected Muse VM before saving its identity and device credentials to the encrypted vault. The Worker refuses to overwrite a stored identity. Revoke unwanted devices in Muse. A revoked pairing needs deliberate recovery before pairing again. Protect working keys and profiles while investigating.

## Checks and limits

- Verify the public health response, rejection of unauthorised requests, phone challenge and authenticated container test. The container test rejects malformed synthetic input before looking up a VM.
- The local audio test uses libopus and mocked Muse calls. Run `npm test` from the project root for the Zepp transport, base64 and vault tests.
- The live synthetic test returned 3960 ms of Opus audio. Hardware tests confirmed spoken replies on both Active 3 Premium and Bip Max. Device access is refreshed after a 401. The Worker saves changed tokens with a fresh AES-GCM nonce before retrying. It refuses to select a different VM.

## Private timing report

From the project root on the paired Windows PC, use the local admin credentials already installed by the deployment script. The examples default to Active. For Bip Max append `--bip` to each metrics command, including avatar reports.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/metrics.py
.local/pair-venv/Scripts/python.exe -B voice/metrics.py --days 7 --recent 10
```

Use `--recent 0` to suppress individual rows. The command reads `POST /admin/metrics` over HTTPS and prints a summary without saving a local copy. Only the admin key can retrieve history. Reading it does not wake the voice container or make a Muse call.

The Room stores the latest 500 admitted turns from the last 30 days, whichever is fewer. SQL rows contain the UTC completion minute, outcome (reply, failed or cancelled), durations, rates, frame counts and status flags. The table excludes audio, transcripts, credentials, phone identifiers, job IDs and error messages. The active history is pruned on writes and reads. A Durable Object alarm also clears old rows during inactivity. This limit applies to the active table. Earlier turns cannot be reconstructed from the history.

Muse 0.4.18 submits watch timings through the linked phone after the player confirms startup. The relay accepts one update for the last delivered reply for up to three minutes using an in-memory receipt. Replay does not send another measurement. A dropped connection, relay restart, old client or failure to start playback can leave a relay row without watch data. A relay reply alone does not verify audible playback.

### Reading the report

The median and nearest-rank 90th percentile use only the available samples for each line. The summary measures successful replies and counts failures and cancellations separately. Avoid interpreting a small sample's p90 as a trend.

- **Start** in recent rows is the wait from sending a saved question to player startup. **Saved** is the watch's Total. Both exclude recording time. Startup is the player event, not an acoustic measurement.
- The watch measures setup and upload, the wait from upload acknowledgement to first data, the interval until the complete file is saved, and player startup. The third interval can include more speech generation as well as Bluetooth transfer.
- **Relay** overlaps the watch timeline. Do not add it to the watch times. Time outside the engine can include container startup, retries and network overhead. Compare new and reused control connections with similar question and answer lengths. Final poll lag indicates how long the last response waited for collection, before the phone finished delivering it. The final delivery lower bound subtracts the upload interval and the relay job time through final collection from Total, with a floor of zero. This underestimates the remaining phone, Bluetooth and file-write delay by the time the upload acknowledgement took to reach the watch.
- The watch rates are decimal kB/s. They describe the app's audio payload, including the effect of acknowledgements and excluding measured phone waits for Cloudflare.

Run `npm test` with Node 24 for the synthetic transfer and SQLite retention tests and `.local/pair-venv/Scripts/python.exe -B voice/test_metrics.py` for the report tests.

## Interpreting transfer performance

The local report computes two comparisons from existing counters. **Excess** is the positive part of the time from first audible audio to last audible audio minus the whole reply duration. A high value warrants checking for pauses upstream of the watch. It cannot identify whether the provider, network, SDK or relay caused them. **Saved time outside relay** subtracts the relay interval from the time to save the reply. It includes phone and watch overhead. Most of the download can overlap generation and will already be inside the relay interval. The control and media connections also overlap.

### Offline observations for 0.4.19

- With the engine 18 container isolated from the network, a 5.48 s synthetic SDK response delivered in 400 ms batches at 25 ms intervals took 338 ms from first to last audible data. Inserting a 2.5 s delay increased this interval to 2830 ms. Both reconstructed Opus outputs matched a complete encode. Always pace synthetic bursts within the SDK playback queue.
- One 11.8 s synthetic speech fixture produced 26,263 compact packet bytes at 18 kbps, 24,074 at 16, 21,822 at 14 and 17,759 at 12. These counts exclude the two-byte group size. At 14 kbps, all eight 1.6 s or shorter batches fit in one binary message each. At 18 kbps, sending the batches separately took 13 messages. Queue coalescing changes the count. Speech quality still needs a listening comparison.
- Each direction currently waits for an acknowledgement before sending the next 3456-byte payload. Multiple outstanding requests could hide scheduling delays but would share one link. At an assumed 9 kB/s effective upload and 120 ms fixed delay per message, an ideal two-request window lowered the simulated transfer from 2.97 s to 2.13 s for the same sample. At zero fixed delay it saved nothing. This model assumes ordered delivery, a shared serial link and no packet loss. It is not an on-watch benchmark.
- If reads during recording work, local phone staging with a final confirmation could overlap most of a long upload. The phone would need to discard cancelled and expired buffers, verify the final file and submit exactly once. This build keeps audio on the watch during capture. The relay still uses a 75 s control reuse window and 90 s container idle period.

## Reply latency

The timing measurements below used the 0.3.0 watch and phone. The service opens the registration and media transports concurrently and requires registration before starting a voice call. The original measurements used normal speaking speed. The in-memory output accepts audio immediately, so the server no longer simulates speaker playback. A response remains capped at 16 seconds.

The SDK normally waits seven seconds for inactivity. After input ends, the relay requires audible output and a completion or settlement signal before using a 950 ms idle window. Open, cancelled and working responses keep the longer wait. The SDK still handles late audio, active turns and end-call acknowledgement. An unusually long gap after a completion signal could still clip the end of a reply.

The phone leaves up to 1.2 seconds between polls. The Worker can hold each authenticated result request for up to 3.5 seconds and return as soon as the reply is ready. A timeout leaves the answer available to the next poll.

Run the same scripted exchange through the SDK with networking disabled, using the Docker image built above.

```powershell
Get-Content -Raw voice/benchmark.py | docker run --rm -i --network none muse-watch-voice:local python -B -
```

In a local replay, the previous relay (decb4ef) took 8.88 s and this version took 1.85 s. The 1.4 s reply included a final 400 ms chunk delivered 350 ms after completion. The test checks the entire encoded reply and the call teardown. This measures SDK behaviour in a scripted exchange and excludes cloud startup, Muse processing and Bluetooth.

One live synthetic test on a warm, registered version 5 relay took 9.966 s in the Worker for a 3.920 s spoken answer. The first audible chunk arrived 3.948 s after voice call setup began. Call closure took 1.505 s after the last audible chunk. The short idle window was active. The earlier live test recorded only the reply length, so there is no paired live latency comparison.

The local admin check below includes timings for the last watch request while the Worker object is still in memory. It returns no audio or transcripts.

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys;sys.path.insert(0,'voice');import authorise;print(authorise.admin('check',{}))"
```

- `relayMs` measures the Worker job through receipt of the answer, including container startup if needed.
- `engineMs` measures the successful container request, including the VM lookup, connection, voice turn and encoding.
- `firstAudioMs` starts at voice call setup and ends with the first audible output. `tailMs` runs from the last audible output to SDK call closure. `settled` indicates whether the short idle window was selected.
- Watch recording, Bluetooth transfer, phone polling and local playback are outside these timings.

### Measuring recorded input

Set `inputSpeed` in `voice/index.js` to 1, 2, 4, 8, 16, 32 or 64 and redeploy the relay. Use 1 to restore normal pacing. Only the Worker chooses the speed. The authenticated admin test reports this setting. The watch app needs no changes.

The watch supplies a complete recording. Input speed controls how frequently the relay sends the original 40 ms PCM frames. The sample rate and contents stay the same. With normal pacing the SDK sends one frame every 40 ms. The accelerated path uses the SDK live-input interface and a monotonic clock to target an interval of 40 ms divided by the selected speed. The SDK still sends quiet frames at normal speed after the clip so Muse can detect the end of speech. The relay waits during a half-duplex hold. A skipped accelerated frame aborts the attempt without automatically resending the question.

The timing hooks use the pinned SDK's `_event`, `_gated` and `_cleanup` methods. Check these on SDK upgrades. The local benchmark uses the real SDK with a scripted in-memory transport. It checks every input frame, paced silence, late reply audio and separate end-call acknowledgements across fresh calls on one link. Run the full 30-second case with

```powershell
Get-Content -Raw voice/benchmark.py | docker run --rm -i --network none muse-watch-voice:local python -B - 30
```

Read the following fields in the authenticated admin check. All durations use milliseconds.

- `decodeMs` and `lookupMs` measure clip decoding and the authenticated VM lookup.
- `connectMs` covers both control registration and media connection. `controlMs` and `transportMs` overlap. A registered control session can be reused for 75 seconds, indicated by `controlReused`.
- `setupMs` measures voice call admission through the first successful frame send. `sendMs` measures the first through last clip frame sent. Compare it to `clipMs`, `speed`, `sentFrames` and `inputFrames`. These measure client sends. Muse does not acknowledge each frame individually.
- `afterSendMs` runs from the last sent frame to the first audible reply and includes endpoint detection, network and service time. A negative value indicates overlapping input and output.
- `receivingMs` spans first to last audible output. `cleanupMs` includes end-call and stream teardown and falls within `tailMs` on normal calls. `endAck` and `drained` describe call cleanup.
- `voiceMs` covers the whole call through cleanup. `encodeMs` and `disconnectMs` cover reply compression and transport shutdown. The Worker keeps the last timing summary in memory. Audio and transcripts are excluded from the measurements.

### Timing trials

The isolated 30-second replay sent 750 frames in order in 29.96, 14.98, 7.49, 3.75 and 1.87 seconds at 1×, 2×, 4×, 8× and 16× respectively. These are SDK send times without network or service delays.

Each live run used the same 2.02-second synthesised question. Time to first audible reply starts at voice setup after registration and media connection. Every run sent all 51 frames, received audible audio, drained the response and acknowledged end-call. The test measured audio length and timing only. It did not check what Muse understood.

| Speed | Send | Last send to first audible reply | Setup to first audible reply | Reply length | Voice call with cleanup |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1× | 2.000 s | 1.126 s | 4.227 s | 5.00 s | 10.349 s |
| 2× | 1.001 s | 1.213 s | 2.947 s | 4.08 s | 8.232 s |
| 4× | 0.502 s | 1.020 s | 2.491 s | 5.76 s | 9.439 s |
| 8× | 0.250 s | 1.273 s | 2.358 s | 3.36 s | 6.881 s |
| 16× | 0.124 s | 1.322 s | 2.338 s | 5.44 s | 8.813 s |

There was one observation per speed. Reply lengths varied, so total time is a poor way to rank the input speeds. Fresh media connections took 401–522 ms with warm control registration. For the 4× call the relay reused the 2× media connection after an acknowledged end-call, with a fresh SDK VoiceCall. Production retains separate media connections per question to avoid carrying an authenticated transport across requests and event loops. Those watch builds waited for the full reply. Test longer questions with natural pauses on the watch before assuming recognition quality or extrapolating these times.

### Longer listening trials

For four live listening tests, the relay sent a different 29-second synthetic sentence at each target rate. Each one included three distinct words near the beginning, middle and end. Muse returned exactly the three requested words in order on all four attempts. The check ran in memory and kept only match flags and performance data. The temporary diagnostic and transcript handling are excluded from production.

| Target | Clip | Frames sent | Send | Last send to first audible reply | Setup to first audible reply | Whole relay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 8× | 28.90 s | 723/723 | 3.612 s | 4.198 s | 8.827 s | 13.190 s |
| 16× | 29.08 s | 727/727 | 1.837 s | 6.968 s | 9.669 s | 14.803 s |
| 32× | 29.36 s | 734/734 | 1.492 s | 7.080 s | 9.507 s | 14.110 s |
| 64× | 29.40 s | 735/735 | 1.320 s | 6.484 s | 8.726 s | 13.863 s |

64× is the configured pacing target. The live relay achieved about 22× over the full recording. The fastest first audio and fastest send were at that setting. The 8× trial finished slightly sooner overall with a shorter reply. There was one trial per setting, so these results do not establish a consistent end-to-end winner. Test natural speech on the device. Those tests predate segmented playback.

## Interrupted reply diagnostics

The private metrics report includes counters when a stream is cancelled or fails before the engine finishes. Audio and Returned count milliseconds of audio received by the Worker and handed to phone HTTP responses. Parts and Sent count those batches. First, Last, LastOut, LastPoll and Cancel are elapsed milliseconds since the turn began. Empty counts completed polls that found no data. Head is the duration of a closed first playback file if Fast mode found a split. Fast records the mode requested for each stream.

Matching counts with repeated empty polls indicate the queue ran dry. More published than returned suggests a backlog at cancellation. The phone prefetches, so HTTP responses cannot prove Bluetooth delivery or playback. Earlier cancellations cannot be reconstructed. The timing-only history still expires after 30 days or 500 turns.

## Watch 0.4.28 upload measurements

The phone includes three optional numbers in the existing authenticated timing receipt. recordKbps measures Opus payload bits per millisecond across the original recording. questionBytes counts the trimmed question with Zepp headers. uploadBytes counts the question payload sent over Bluetooth after packing. The metrics script reports these separately from link speed and the reply target. Missing fields on earlier builds remain blank. The existing 500-turn and 30-day limits apply. See [upload format and measurements](streaming.md).

## Engine 24 and watch 0.4.27

The existing adaptive=true field indicates that the client accepts a relay-selected rate. The Worker sets replyKbps to 10 for those growing replies, regardless of previous transfer speed. Other clients keep the 18 kbps default. The phone cannot set a numeric bitrate. The engine reports the selected rate in timing history. The watch recorder and input pacing are unchanged.

Both authenticated streamTest probes should return replyKbps equal to 10 on engine 24. The Fast probe still expects two closed files with a 4740 ms first file and 8800 ms total. The probes use generated audio and skip Muse. See [the listening comparison](streaming.md).

## Engine 28 and watch 0.5.0

These conversation controls remain available to older clients. Starting with 0.7.6 the watch omits both chat and previous, even when the old preference was enabled.

The watch always requests Fast multipart playback. Conversation Mode also requests chat on the first turn. The linked phone maps the local turn number to an opaque job ID. The next request carries that ID as previous. A successful turn rotates the handle. The Worker verifies ownership and rejects a stale continuation. The pinned SDK keeps one admitted call alive in the container with paced silence between recordings. A fresh call never silently substitutes for a failed continuation.

The phone posts ready, speak and done to /conversation. After each reply the engine allows up to 75 seconds for playback, then 16 seconds from ready for a 12-second watch countdown and transport overhead. Speak reserves up to 60 seconds for recording and upload. A five-minute deadline covers the entire call. A lost watch, Worker eviction or a provider ending the call can interrupt Chat. No conversation ID or transcript goes into timing history.

The private motion sheet contains six working frames followed by six waiting frames. Identity checks surround the downloads of working and waiting_for_subagents. The relay discards the original movies after conversion. A separate derived key in the existing private bucket keeps the 224 px sheet isolated from the idle loop. An authenticated admin probe with motion=true checks and warms the paired cache, returning only status and size details. The streamTest probes use generated audio and never open a voice call.

## Engine 27 and watch 0.4.32

**Speak** after a reply starts a new recording on the same page. The relay can reuse control registration while it is warm (75 seconds), and the phone still runs its normal preflight on microphone start. The watch does not hold a live microphone or make background voice calls.

The private relay checks the pinned SDK's waiting state and the last approved assistant transcript event in memory. It keeps only a boolean for terminal question punctuation. The final audio frame or completion marker can carry a follow-up hint in flag 32. There is no transcript or prompt flag in timing history. Haptics run at most once after the last file completes. Earlier relays still support the new controls without the cue.

See [the SDK review](sdk-review.md) for the limits of cross-call context and alternatives.

## Engine 26 and watch 0.4.31

Fast replies using multi=true send up to four 800 ms batches at the start of the first response, keeping at least one 20 ms packet for the file seal. After 3200 ms or the first response boundary, the usual 1600 ms schedule resumes. Quiet joins, playback checks and the 350 ms response guard are unchanged. The authenticated synthetic probe with streamTest, early and multi enabled returns firstBatchMs=800, headMs=1200, closedFiles=3, totalMs=4600 and replyKbps=10. It does not contact Muse.

The private timing report includes firstBatchMs (duration of audio in the first streamed batch) and headReadyMs (elapsed Worker time until the first intermediate file is sealed). Compare firstClipMs with headReadyMs on the relay, and firstDataMs with audibleMs on the watch. The two clocks start at different points. All values use the existing timing retention policy.

## Earlier Fast mode releases

Engine 25 and 0.4.31 negotiate multi=true together with early=true. ResponseDone alone cannot end a file because PCM can arrive late. When Working remains true and the completed response matches the audio, wait 350 ms without further audio and check the pinned SDK queues. A change of the response ID on PCM being written also permits a boundary. Only audible files of at least 240 ms qualify. Keep the SDK in charge of ending the call. A response file carries flag 16 alongside the seal flag on the binary bridge. If no more audio follows, FINISH confirms the previously sealed file. No empty audio file is required. The numeric responseSplits metric counts these boundaries. The synthetic admin probe with streamTest=true, early=true and multi=true expects three files, a 1200 ms first file and 4600 ms total.

Fast off uses a single continuous Opus file. For the opt-in path the watch requests early delivery over the binary bridge and the phone passes early=true alongside the existing stream, continuous and growing fields. Engine 22 sends at most two file seals. Each carries the cumulative file length and CRC-32 over unpacked Opus records. A new optional eight-byte extension on DATA frames uses flag 8. The original 3456-byte audio payload still fits one ZML fragment. Existing clients never request the extension.

To verify a rollout without contacting Muse, send streamTest=true and early=true to the authenticated admin probe. The fixture should report two closed files, a 4740 ms head and 8800 ms total. A call with no qualifying quiet interval keeps one file. End-of-call waits and interruption handling are unchanged. Watch timing reports can include audibleMs, the elapsed time until the player confirms playback before the final save. The metrics command uses this field when present. It is a player event, not proof of audible output. The retention rules have not changed.

## Avatar relay

### Waking a suspended Muse for avatar sync

Deploy engine 31 with its Worker. A rejected lease lookup (HTTP 401) triggers one shared credential renewal for avatar, registration and voice paths. The room stores the encrypted replacement before one retry, even if the original request was cancelled. The renewal carries no audio and opens no call. A second rejection, other failed lookups and a mismatched VM cannot authorise cached artwork.

The private avatar probe distinguishes a missing idle clip, an invalid clip reference, a failed identity recheck and a changed revision. A missing clip gives no estimate of when Muse will publish it.  Foreground and scheduled avatar lookups share the same path. If the SDK reports an unreachable Muse transport, the relay verifies that the paired VM is still leased to this device, asks the Muse API to wake that VM and retries identity once after 3.5 seconds on acceptance. A failed lease lookup, an invalid identity or a missing animation does not trigger a wake. The relay never guesses a revision from the contents of R2. Voice requests are unchanged.

Concurrent lookups share the wake. The room persists a minimum 30-second interval, ten minutes after a refusal or a missing endpoint, and observes Retry-After or exponential backoff for 429 and 503. Regular hourly checks can therefore wake an idle Muse. For troubleshooting, the private admin avatar probe reports the wake outcome and any remaining transport failure. The storedOnly probe still validates identity but never requests a wake or renders an animation.

### Missing animations on a 224px watch

When a fresh paired identity has a still but no idle movie, the Worker requests the still from that same identity. The engine checks the revision and the image URL before and after download. It accepts bounded WebP, PNG or JPEG data, removes the connected white background or uses the original alpha channel, and renders twelve frames. A three-second breathing cycle keeps the hem in place and lifts the shoulders and head about three watch pixels. The full animation and the breathing sheet have different cache keys. Each live lookup checks for a real idle movie, even if the revision has not changed. The watch therefore upgrades on a later sync without a new Zepp package.

For a changed outfit the Worker can prepare the two action poses even while the still is transferring or if rendering fails. The linked phone must still present the matching parent revision to receive them. The private motion probe works without an idle sheet. Its motionMask reports 1 for working, 2 for waiting and 3 for both. When Muse publishes only one action, it fills both slots until the other is available. A change from one to both gives existing clients a new parent revision so they fetch both poses. Transient download failures cannot populate the complete pair cache with a partial result. Legacy 176px sheets remain unchanged.

### Last confirmed watch outfit

Both foreground and hourly checks try the live identity first. For the 224px watch format, the room saves the expected idle, breathing, motion and optional pack revision hashes with a hash of the paired node and VM. A newly confirmed outfit replaces these references together, even when a clip is still rendering. The room never lists the bucket to guess the latest outfit. Images remain subject to the private R2 lifecycle and checksum validation.

Only an unreachable Muse transport following a successful lease check allows the linked phone to retrieve these saved sheets. A missing lease, failed authentication, different pairing, incorrect motion parent or unavailable file leaves the installed animation in place. The storedOnly and fresh admin probes deliberately skip this fallback. An ordinary avatar or motion probe reports Last known when it succeeds this way.

For a pre-existing cache with no saved references, an authenticated administrator can initialise the pairing once via POST /admin/probe with a seedPortrait object containing idle and motion revision hashes. Verify both 224px sheets belong to this pairing and the same outfit before migration. Their original files have no pairing metadata. The relay validates each sheet and refuses to replace an existing record. Never put private revisions in source control.

### Rendering and storage

Deploy the Worker and current engine together. The linked phone asks for the 224-pixel format. The relay fits each of twelve poses into 212 pixels with a six-pixel black margin and tiles them into a 672 × 896 PNG. Older clients receive a 528 × 704 sheet. Each format has independent revision hashes for Muse originals and ESP32 fallbacks. The v4 revisions trigger a refresh without reinstalling the app.

The relay checks the paired identity first. It looks for the matching direct sheet in memory and then in private R2. On a miss it fetches the idle video from Muse, checks the revision again and converts the original at watch resolution. The MP4 stays in memory. The generated PNG, palette, dimensions, edge diagnostics and checksum are stored under `v1/idle/watch/v4/` in the private packs bucket. The existing 30-day lifecycle rule for `v1/idle/` covers these objects. There is no new public endpoint. Keep this bucket private and the deployment single-owner.

If Muse cannot supply a usable video, the relay can convert the exact matching 192-pixel ESP32 pack. It never saves a fallback in the direct cache. It tries Muse again on the next check. A revision change during download discards the result. An R2 write failure still allows the current transfer. Existing ESP32 assets and credentials are unaffected.

The 224-pixel format examines each border of all twelve poses after removing the background. Three or more pixels with a channel at least 45 on one border in any pose activate that edge for the whole loop. A smooth six-pixel fade softens contact at either side or the top. The bottom keeps a 14-pixel fade where the torso meets the frame. Clear borders keep full brightness up to the margin. The sideFrames counter excludes the bottom 20 rows, while the edge mask considers the entire border.

Only the fully linked phone may use POST /avatar. The container asks the paired VM for its identity over a temporary unregistered Gadget API connection. It does not start a voice call or refresh tokens. On expired credentials a normal voice request can perform rotation. The source key is SHA-256 of the canonical still path, a zero byte and the decimal revision. It matches the ESP32's avatar_clip_source_key. Never choose a bucket object by modification time or by a phone-supplied key.

The Worker reads the matching v2 clip-0.mav only when needed. The engine validates the idle pack and checksums, then samples the H.264 stream with the bundled FFmpeg executable into a PNG sheet. GET /portrait requires the linked bearer and the matching watch revision header. The Worker keeps the converted image in memory for up to five minutes. Watch refreshes can wake the container and incur usage. Device storage retains the last animation even if the Cloudflare object later expires.

To test a deployment without placing a voice call, run the following in the project root while the relay is idle.

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys;sys.path.insert(0,'voice');import authorise;print(authorise.admin('probe',{'avatar':True,'edge':224,'theme':True}))"
```

The authenticated check returns status and size. With edge 224 it includes a side contact count and, on direct conversion, the original video dimensions when available. Use storedOnly set to True to bypass memory and verify the private R2 copy without converting again. Use fresh set to True to bypass both caches and regenerate. The sides string lists the faded borders using L, R, T and B. Muse rendering means there is no usable idle path for that revision yet. The check does not download the portrait to the PC or change the approved phone. Watch transfer and display still require a physical test.

## Longer questions in 0.4.1

The watch stops capture after 30 seconds. The Worker permits up to 288 KiB of compressed question data before base64 encoding. The decoder accepts up to 31 seconds of PCM to allow the last packet to finish. The voice call deadline stays at 35 seconds for a short question and grows by the extra recording time beyond 10 seconds. The original protocol limits replies to 16 seconds and 96 KiB. Long pauses can still be interpreted as the end of a spoken turn.

The Worker includes relayMs with each successful result. For a single file the watch displays this alongside the total elapsed time after playback. This makes each reading independent of the lifetime of the Worker object.

## Historical engine 20 behaviour before v4 caching

On an R2 miss the relay opens a short unregistered connection to the paired VM, reads its identity again and checks the requested key. It accepts only the idle variant under the Gadget API avatar path. It reads at most 2 MiB within 15 seconds and checks that the path and identity revision still match after the transfer. The pinned SDK exposes the binary stream reader used in portrait.py. Recheck the gadget service routing and tests before switching SDK revisions.

The converter opens the MP4 through an anonymous memory descriptor with external references disabled. FFmpeg samples twelve poses at 4 fps. The matte helper built in the first Docker stage removes only white connected to the border and softens the silhouette. The large watch layout uses 212 pixels of artwork inside each 224-pixel cell. A five-minute memory cache holds the PNG. The relay does not store the source video or write the ESP32 bucket. Engine 20 gave the earlier pack path priority. Engine 21 prefers the original. A missing video, a changed revision or a conversion failure leaves the watch's installed loop in place.

Use the admin probe above with edge 224 and theme true to check the current watch format. After a deployment, adding reload true can restart a stale engine when idle. If the result is restarting, wait for the new container before checking again. Running Deploy.ps1 changes the PowerShell working directory to voice.

## Relay engine 19

This release adds numeric diagnostics for pauses. It leaves audio, timeouts, connection reuse and the watch protocol unchanged. No new network route is required. Old history rows simply have no per-gap details. The report prints per-turn details in milliseconds for recent instrumented replies.

| Field | Interpretation |
| --- | --- |
| InGap | Longest interval between accepted PCM chunks observed inside the SDK. This includes any delay upstream, in the network or in reading events locally. |
| Uncovered | Largest portion of a gap remaining after using all previously received audio at normal playback speed. This is a virtual playback calculation. The watch waits for the complete file. |
| After, NewResp | Audio duration received before the largest uncovered gap and a 0/1 flag for a new response opening between the two chunks. Ignore these if Uncovered is zero. |
| Hold | Longest wait from held audio to the SDK clearing its confirmation buffer. |
| Queue, Sink | Longest spacing at playback queue admission and at actual relay output writes. |
| Write, Emit | Slowest synchronous output write including encoding and publication, and slowest batch publication alone. |
| Lag | Peak lateness of a 100 ms event-loop timer. |

Compare large incoming gaps against Hold, Write, Emit and Lag. A high Lag may affect all other timings. Independent maxima need not coincide. These counters cannot distinguish Muse generation from network delays before SDK acceptance. They store no audio, identifiers, transcripts or individual event lists.

The instrumentation observes the pinned SDK's private hold and playback queue hooks. Check their call order before changing SDK revisions. Run `voice/test_delivery.py` with `voice/benchmark.py` in the local engine image. The synthetic tests exercise withheld chunks and a slow synchronous writer, require byte-identical output and do not open a Muse connection.

## Relay engine 18

An already linked phone's status check can wake the voice container in the background. This health request carries no user audio or device credentials and does not contact Muse. The Worker skips it while a job is active and limits it to once per 45 seconds per running room. The container still sleeps after 90 seconds of inactivity. A link check or cancelled recording can therefore incur extra container time.

After the SDK signals completion or settlement, a 120 ms timer can send any remaining complete packets covering at least 320 ms. One packet plus any partial frame stays pending until the end. Later audio goes through the same encoder. New activity resets the timer and the SDK keeps its 950 ms idle guard. Only the final response releases the watch for playback. A failed early delivery invalidates the turn.

Run the offline stream tests before deployment. The private `streamTest` probe uses one second of generated silence without a Muse session. It should report `firstMs` of 980, `finalMs` of 20 and a positive `leadMs`. These durations verify batch delivery and do not predict live performance.

## Transfer latency in 0.4.17

Starting with 0.4.27 the watch requests a status check as soon as Speak recording is confirmed. The phone can reuse a successful check once within 35 seconds for the same link. No audio leaves the watch during the check. The relay authenticates the submitted question as before. The watch starts polling as soon as the question is accepted. The phone keeps at most one result request in flight and queues up to three batches of the same continuous encoding. It combines only batches already available when the watch asks.

On negotiated binary links, compatible Opus records use one byte for their length during transfer. The receiver restores all four bytes. A two-byte original length guards against truncation. Records with larger lengths and uploads above 32 KiB retain the original format. Playback still requires the complete saved file.

Offline comparison with 0.4.16 used a 4.7-second synthetic question, five response schedules, 2.5, 4 and 8 kB/s links, 120 ms messaging overhead and a successful 180 ms status check during recording. Simulated time to the saved file improved by 0.28 to 2.58 seconds across 15 cases, with median savings of 0.51 seconds. These figures exclude device CPU and decoder startup. Response generation can dominate the wait. The actual watch needs a listening test. Run `npm test` for byte preservation, link expiry, ordering, cancellation and delayed playback checks.

## Complete downloads in 0.4.16

The watch keeps the binary transport, prefetch and engine 17 protocol. The growing flag selects one continuous encoding on the relay. The watch now waits for the final batch and checks the saved file length before opening the player. Playback and replay share the same file. On an older relay that returns independent clips, it waits until all clips are saved before starting them in sequence. The download timer renews with incoming data. Cancelling or failing a transfer discards partial files. No relay change is required.

## Binary Bluetooth audio in 0.4.15

The watch asks for `binary: 1` during the JSON start request. Only a matching confirmation enables binary audio for the turn. The phone handles the existing Base64 relay interface and prefetches the next batch. The Cloudflare Worker and engine 17 are unchanged. The watch never sends a second copy of a question to retry with a different transport.

The 32-byte header and up to 3456 audio bytes fit within ZML 0.0.50's 3518-byte fragment. Frames carry the turn ID, byte offset and batch number. The phone verifies the final upload length. The watch checks reply order, offsets and size before saving. Run `npm test` for legacy and binary prefetch comparisons, packet corruption tests and simulated end-to-end transfer. A simulated 20-second reply with 53,000 audio bytes took 25 data responses in binary mode and 38 in legacy mode. Actual Bluetooth throughput and speaker output require hardware testing.

## Buffered recovery in 0.4.14

This watch update uses the same engine 17 protocol. Playback starts at four batches (6.4 seconds of audio) or at the end of a shorter answer. The progress ring accumulates audio across batches. If the decoder stops at the file length it saw at open, recovery copies only unplayed whole batches to a temporary file and plays it after another four batches or at the end of the reply. The watch limits each copy to about 48 KiB or one larger batch. It reuses the temporary file after playback and retains the full original for local replay. If a file lock interrupts playback, recovery rounds down to the last played batch boundary and may repeat part of a batch. A restart can still introduce a pause. No new relay deployment is required.

## Single-file experiment in 0.4.13

Engine 17 accepts `growing: true` together with the two continuous playback flags below. It holds one Opus encoder per turn, publishes batches every 1.6 seconds on complete 20 ms packet boundaries and flushes once at the end. The Worker and phone preserve the negotiated mode and reject switches mid-reply. The watch writes the first batch to `muse-reply.opus` and verifies its length after each append. After two batches it tries playing while the file grows. Clients without this flag keep their existing behaviour.

If playback stops early, the watch waits for the final batch and attempts one percentage seek on the complete file. Elapsed playback time is an estimate and the seek deliberately overlaps a little. The user can replay from the beginning if seeking fails. Only hardware can confirm whether the player reads appended packets. To test without contacting Muse, run `voice/test_stream.py` inside the relay image and send `streamTest: True` to the authenticated admin probe. Look for both `stream` and `growing` and a positive lead time.

## Continuous replies in 0.4.12

Engine 16 supports the opt-in combination of `stream: true` and `continuous: true`. Both flags are required for extended replies, so earlier clients retain their original limits. The relay keeps an unsent PCM tail, encodes independent Opus files and releases the PCM as each file is sent. The first decision uses 4.4 seconds of audio. It searches for a pause between 3.2 and 4.2 seconds, preferring 3.8 seconds. A quiet window of 120 ms allows the join to omit 40 ms of silence. A continuous speech window is split at the quietest candidate without skipping samples. The final short tail is sent as soon as the turn closes.

The SDK deadline advances with audible speech. The Worker enforces limits per record, a 512 KiB queue of unsent base64 data and inactivity deadlines. Its final delivery timer renews for 45 seconds as the phone collects the remaining parts. The phone renews its local transfer timeout on progress. The watch keeps completed files for replay until cleanup. Stalled links, device storage and service limits still apply. The authenticated stream probe uses generated silence. No user call is needed to run it.

## Progressive delivery and avatar colours in 0.4.7

Version 0.4.7 clients set `stream:true` on a voice turn. The container emits newline-delimited JSON records over chunked HTTP. On each 2.58 seconds of available PCM it finds a quieter join between 1.9 and 2.4 seconds. Each file uses a fresh Opus encoder and one trailing 20 ms packet to flush lookahead. The Worker authenticates the phone and job, enforces sequential part numbers and wakes the next poll as soon as a clip is available. Only the final response carries the relay duration. Short answers, older clients and older servers retain single-file playback. Cancelling drops queued parts without resending the question. An admitted call can still finish on the service.

Version 0.4.7 keeps up to nine files for local replay. A slower Bluetooth link or player setup can introduce gaps. The SDK limits its own queued playback to five seconds. A synthetic instantaneous seven-second burst overflowed that limit. A paced 7.4-second mock reply including late speech passed. Run `voice/test_stream.py` in the same isolated image as the audio tests to check progressive HTTP delivery. An authenticated admin probe with `streamTest: true` sends generated silence through the internal container connection, pauses 500 ms and returns only a success flag and the measured lead time. It does not contact Muse.

The relay derives a palette from downsampled animation frames in memory. It weights the lower centre of the avatar, picks two distinct hues and falls back to the default theme for a neutral image. Palette lookup uses the same paired-phone check as the animation. No image data is included in the watch preview or the admin check.
