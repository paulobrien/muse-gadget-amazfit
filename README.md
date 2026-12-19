# Muse for Amazfit Active 3 Premium

The separate [Bip Max test build and setup wizard](docs/bip-max.md) use their own phone link and Cloudflare resources.

This standalone project contains the watch app, Zepp phone service and private Cloudflare relay. The relay uses the upstream Muse Linux SDK. No ESP32 checkout or hardware is required. See [relay setup](voice/README.md), [pairing and release backlog](BACKLOG.md) and [test instructions](#install-and-test).

The current build is a single-owner test release. Use a separate relay and phone link for an independent installation. Approving a replacement phone on a shared relay can disconnect the existing one.

Muse 0.5.12 puts an animated character above the voice controls. Tap the character for sparkles. The side lights indicate listening, thinking and playback. They are status indicators and do not measure microphone levels or lip movements. The app shows transfer speeds and reply timings on the watch. Version 0.3.0 introduced single-turn voice through the paired Zepp phone, a private Cloudflare relay and your own Muse. The watch records for up to thirty seconds and uses Fast playback when a reply has a suitable pause, with no fixed reply duration cutoff. It needs the phone nearby and internet on the phone. The earlier 0.2.0 phone loopback was confirmed on hardware. On 17 December 2026, the Active 3 Premium completed a spoken question and played the Muse reply through Zepp. The reply was slow. The Muse phone app did not list the watch under Devices even though the relay confirmed registration.

## Voice controls in 0.5.12

Tap **Speak** to record and **Stop & send** when you finish. **Cancel** discards the take. After 30 seconds the watch stops recording and sends the question. After playback, **Speak** starts another recording immediately and removes the previous question and reply. **Replay** plays the saved answer from the start. **Done** discards it and returns to the home screen.

With a relay supporting follow-up cues, **Your turn** and a short vibration can indicate an invitation to respond. This is a hint. The microphone stays off until you tap **Speak**. With **Chat off**, each recording starts a new call.

### Conversation Mode

On the home screen, look below **Speak**, to the right of **Link phone**. Tap **Chat off** to switch to **Chat on**. The watch remembers your choice. With no saved setting, Chat starts off. **Setting not saved** means the change only applies until the app closes.

After playback, **Chat open** or **Your turn** counts down from 12 seconds. Tap **Speak** during the countdown to record a follow-up on the same call, then tap **Stop & send**. The microphone stays off between questions. **Replay**, **Done**, expiry or leaving the page ends the conversation. A later **Speak** starts a new call. A dropped or expired session can show **Chat ended**. The app never resubmits that question automatically. Chat can use more container time. The relay limits one conversation to five minutes.

To check continuity, ask Muse to remember a made-up colour for this call and ask which colour you chose during the countdown. Then let the next countdown end. Check that no recording starts and **Replay** still plays the last reply.

Before asking Muse, the watch looks at activity flags in complete mono SILK or hybrid Opus packets. It keeps at least 360 ms before the first active packet and 480 ms after the last where available. It only removes a quiet edge if doing so saves at least 300 ms. It preserves every pause between active packets and keeps the original file for local playback. If the recording has under 320 ms of flagged activity, an unsupported packet mode or inconsistent framing, the whole recording is used. Quiet speech can be misclassified. The upload is a range of the original bytes with no re-encoding.

The linked phone starts its status check when recording begins. Audio stays on the watch until recording ends. For longer questions, the watch can send a second block while it waits for the first acknowledgement. Both ends must support this. The final block waits for all earlier confirmations.

Version 0.4.28 reduces question upload size by removing packet metadata that the relay ignores. The original recording stays on the watch for local playback. With compatible recordings the private timing report shows the microphone's average Opus bitrate and the Bluetooth payload size. See [question packing](docs/streaming.md) for the measurements.

Engine 26 sends replies at 10 kbps Opus to 0.4.27 and later in standard and Fast mode. The target stays fixed even on slow links. Earlier apps keep 18 kbps. See [delivery measurements](docs/streaming.md) for the listening comparison and test conditions.

## Fast playback

Fast playback is always enabled in 0.5.0. The watch ignores the earlier Fast preference. It can play a short acknowledgement while Muse works on a follow-up. A verified response plays as soon as it arrives. **Muse working** means the watch has played everything ready so far and is still waiting. The watch keeps collecting responses in order. **Replay** replays all of them. Muse may send a single response even for a search.

Within a long response the relay can still split after four seconds with at least 320 ms of quiet before speech resumes. For this type of join the watch waits for 1.6 seconds of the next file or a completed file before starting. Each file has an independent encoder, length check and checksum. **Buffering** can appear at a quiet join. A small gap is possible as the player switches files.

For a hardware comparison try a multi-sentence reply with a recognisable last word, then use **Replay** and listen for that word again. **Started** shows when playback was confirmed from the start of sending. **Saved** shows when the whole answer arrived. A one-file answer shows the original timing fields. The [delivery notes](docs/streaming.md) cover the experiment.

## Downloading and playing replies

Ask for several sentences with an obvious last word. During **Downloading**, Muse shows the estimated seconds of audio received and the transfer speed. The relay supplies audio in batches and the watch checks the saved length after each one. When there is no suitable split, playback starts after the file is complete. Longer replies take longer to start.

**Muse speaking** appears after the player confirms playback. **Replay** plays the complete local reply from the beginning without contacting Muse. If a reply goes silent, compare the time it goes silent on the first play and on replay. The watch can detect some stalled player events but cannot tell whether its speaker is producing sound.

Cancelling the download discards partial audio. **Done** removes the local recording and reply. Watch storage, stalled transfers, a full relay queue or an upstream disconnect can still prevent a reply from finishing.

Internet requests use the Zepp phone Side Service. Zepp documents [Bluetooth communication between the watch and phone](https://docs.zepp.com/docs/guides/architecture/arc/). Keep the phone nearby and online even if the watch has Wi-Fi.

Version 0.4.17 checks the link to Cloudflare while you record a Muse question. This check sends no audio. It can wake the voice container even if you cancel the recording, which can use a little extra paid container time. The local microphone test skips it. The phone can combine up to three batches that are already available and shorten redundant length fields for Bluetooth. The receiver restores the original bytes before submitting a question or saving the reply. Long uploads and unfamiliar formats use the existing transfer format.

**Total** measures the time from the start of sending until the complete file is ready to play. **Relay** measures the service turn. Some of the download overlaps with the relay processing the reply.

## Volume

Drag up or down on the avatar to adjust the [watch’s system volume](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/) in five percentage point steps. This also affects other apps. The current percentage appears briefly below the avatar. A tap still triggers sparkles. The gesture works on both the bundled and downloaded avatars, including during playback. The app leaves the volume unchanged on launch and keeps your adjustment when you exit.

If the watch reports **Volume unavailable**, try dragging during playback. Firmware that cannot access the system volume through the player can still use the watch’s own controls.

## Install and test

1. Keep Zepp open with the watch connected. In [Developer Mode](https://docs.zepp.com/docs/guides/tools/zepp-app/), scan the preview QR and open Muse.
2. Tap **Link phone**. Enter the displayed 12-character fingerprint in the local Windows approval tool. Approve only the code on your own watch. Tap **Link phone** again. **Pair Muse** means the phone is approved but the relay needs its own Muse identity. **Muse ready** means the relay has both the approved phone and the device pairing. Sending a clip opens a temporary connection. The phone app may show the device offline between uses.
3. Before trying voice, end other Muse calls. A new voice session can replace an existing call. Tap **Speak** and speak. **Stop & send** sends your question immediately after the recording is saved. At 30 seconds the watch stops and sends automatically. **Cancel** during recording discards the clip without sending it.
4. Keep both apps open. The reply plays automatically. Tap **Speak** to respond, or **Replay** to listen again. **Cancel** stops further watch transfers and playback. It cannot recall an uploaded question.
5. Tap **Done** to erase the local question and reply and return to Speak. You can start another question without reopening Muse. Closing the app and opening it also attempt cleanup.

During **Sending** and **Receiving**, the watch shows progress, the average audio transfer rate for that direction in decimal kB/s and the elapsed time since the saved question started connecting to the phone. **Asking Muse** shows elapsed time while the reply is pending. After single-file playback the watch keeps the total time to save the reply, the relay time and the two rates until you start another transfer or delete the clip. The total includes setup, phone requests, Muse processing and transfer. It excludes recording, player startup and playback. **Relay** is the portion of the total spent on the Worker and Muse, including container startup, sending the recorded question at the [configured relay speed](voice/README.md) and collecting the response. Subtract it from the total to estimate time spent on the phone, watch and transfers.

Rates count Opus payload bytes and exclude the phone's measured waits for the relay. They include app overhead and Bluetooth acknowledgements. A dash means there is no measurable interval yet. **Echo** uses verified bytes returned over the round trip. The watch keeps measurements in memory. The authenticated relay also holds timing counters for the most recent request in memory.

If sending fails, **Play local** lets you check your recording. Use **Ask Muse** to try sending again. **Phone test** sends the recorded audio to your linked phone for a round-trip check. **Reply verified** confirms the local echo.

| Message | What to try |
| --- | --- |
| Open Zepp | Bring the paired Zepp app to the foreground and retry. If it persists, reopen Muse and check the installed version. |
| Link lost or Link timed out | Keep the phone nearby, confirm Bluetooth and retry with a shorter clip. |
| Bad reply or File mismatch | The watch rejected the response. Check the preview version and try again. |
| Try shorter clip or Save failed | Use two seconds of speech and check watch storage. |
| Mic denied | Allow microphone access. If an older preview retained its permissions, uninstall Muse and reinstall the new preview. |
| Cannot decode or Play failed | Check for an active call, then retry playback. For silent playback, check media volume and Bluetooth headphones. |

The app reuses the stopped recorder and player between turns on the same page. A new recording starts only after tapping Speak. If a test fails, note the message and the last percentage shown. No need to share speech or recorded files.

## Avatar and outfit updates

In 0.4.10 the phone uses separate paths for the raw PNG and the converted file. The filenames on both devices include the requested frame size and alternate between two slots. The watch accepts the original 528 × 704 and larger 672 × 896 sheets. If Zepp reports a valid smaller image during a large download, **Small avatar** means the app is displaying a centred 176-pixel preview. It keeps the update pending, retries after 30 seconds at idle and returns to 15-minute checks after repeated failures. **Avatar updated** confirms the reported dimensions matched the requested size when image information was available.

In 0.4.9 the watch checks the incoming image against its expected byte count. It accepts the split directory and filename form, uses the [Zepp transfer progress](https://docs.zepp.com/docs/reference/device-app-api/newAPI/transfer-file/TransferFile/) total if both other size fields are missing, and retries a delayed file locally every half second for up to four seconds. **Checking file** indicates this local wait. **Size 800/1176K** means the file on the watch is about 800 KiB and the expected size is 1176 KiB. **Image 528x704** indicates that the device reported dimensions that differ from those requested. Please record the exact label if an update fails. Reopen the app offline after **Avatar updated** to verify that the same avatar appears.

The shareable build starts with an original animated character. The personal local build starts with your own exported five-second loop. Both use [Zepp's native frame animation](https://docs.zepp.com/docs/reference/device-app-api/newAPI/ui/widget/IMG_ANIM/). The watch records only after you tap **Speak**.

The watch now saves a verified copy of the selected slot and the matching colour pair. The next launch restores them before the first phone check, even with the inbox unavailable. The app reads and writes the small JSON record using Zepp’s nested [file encoding options](https://docs.zepp.com/docs/reference/device-app-api/newAPI/fs/readFileSync/). To test, wait for **Avatar updated**, leave the app and reopen it. If an old download has no saved colours, one online check can refresh the theme without sending the same picture again.

**Downloading avatar** indicates the phone-to-watch transfer. Cloudflare samples the matching idle animation for two accent colours. Dark and near-grey pixels receive little or no weight. The watch uses lighter shades for text and buttons, keeps the background black and reserves coral for recording.

Version 0.5.0 adds working and waiting poses. Leave the app on **Speak** after the full-size idle avatar loads. The watch checks for a second file after about ten seconds. **Animations ready** confirms the transfer. The working pose appears during transfers and the waiting pose during recording or a reply invitation. A missing or outdated sheet leaves the idle loop intact. The watch stores both files locally for the next launch.

The update prototype requires the matching [relay](voice/README.md) and an authorised phone. With a saved avatar the app checks on opening. Otherwise it checks after five seconds at idle and then every 15 minutes after a successful check. On failure it can retry twice at 30-second intervals before returning to the 15-minute interval. Leave the app on its Speak screen with the phone nearby. During the initial check and transfer the app renews its page display timeout for up to four minutes. Voice controls take priority. The status line reports the stage and, where available, the percentage sent. The phone waits up to ten minutes for a large file, with a 90-second stall limit once progress events start. The phone must already be linked. The relay looks up the current Muse revision. It prefers a watch animation made from the original Muse video and reuses the private Cloudflare copy for up to 30 days. A matching ESP32 pack is a fallback if the original is unavailable. The watch can upgrade automatically on the next successful check. The large format only fades edges that the artwork reaches, using one consistent mask across all poses. The ESP32 can stay offline. If there is no idle animation, the 224px watch shows the current still with a subtle breathing effect. It switches to the real idle clip on a successful sync once available. Working and waiting poses download independently of idle availability. Failed authentication or an interrupted transfer leaves the installed outfit in place. These foreground checks still run independently of the hourly experiment. If the paired Muse is unreachable after a successful lease check, both paths can download the last confirmed 224px outfit and matching extra poses from the private relay cache. Discovering a new outfit still requires a reachable Muse.

### Reactions in 0.5.5

Version 0.5.5 with relay engine 32 keeps the working and waiting sheet and adds a third, independently cached sheet. Each new action has four frames. A matching sheet plays waking once on restore or installation and celebration once on an idle tap, with the usual sparkles. During a transfer, working gives way to making at three seconds and waiting at seven. These are local elapsed-time cues. The app does not claim to know what tools Muse is using. A volume drag does not trigger the tap action.

Leave **Speak** open with the phone connected until **Reactions ready**. Reopen the app to see the wake sequence. Allow a few minutes on a slow Bluetooth link. Pose and reaction files can be prepared on the phone while the watch app is closed. A missing animation falls back to an available pose. The new sheet uses the existing frame dimensions and has a separate file name. Old app versions continue requesting only the first two sheets.

### Hourly sync in 0.5.12

Open Muse once and leave it on Speak with Zepp connected until the initial avatar loads. The first [alarm](https://docs.zepp.com/docs/reference/device-app-api/newAPI/alarm/set/) is scheduled two minutes after registration and repeats hourly. Reopening the app preserves the alarm. Foreground sync takes priority when the page is open.

Zepp limits a [single execution](https://docs.zepp.com/docs/guides/framework/device/app-service/) to 600 ms. It permits Bluetooth messaging and reading [screen status](https://docs.zepp.com/docs/reference/device-app-api/newAPI/display/getSettings/). The service checks whether the page is closed, takes a screen snapshot and sends one message to the phone. Zepp must remain available on the phone. No microphone, health data, continuous service or new permission is used. The [file transfer API](https://docs.zepp.com/docs/reference/side-service-api/transfer-file/) reports phone-side completion. Actual installation is validated on the watch when the inbox is read.

When the outfit changes, Zepp prepares up to four files on the phone. The first is a 224 × 224 still. The others contain the idle loop, working and waiting, and three reactions. The watch sends a small wake message. File transfers to the watch wait for the page to open. The phone prepares missing files independently, checks for voice activity between files and yields to a foreground request. The next hourly check can reuse entries for up to 24 hours. Cache availability depends on the Zepp app retaining those files.

When a scheduled or manual background check finds a changed outfit and caches its still, the next launch can send that still while checking Cloudflare. The phone uses this shortcut once, within an hour of the check, and only when the saved watch outfit, slot and cached file match. If the outfit changed twice, you may briefly see the intermediate outfit. A failed check or a different outfit restores the saved animation until an updated file arrives. When a breathing portrait gains its real animation, the phone keeps the matching still visible during transfer. The outfit identity comes from the paired Muse image source and its update timestamp. A new source or timestamp counts as a new outfit even when the clothes look identical. Closing during the preview leaves the last complete animation on disk.

Without a recent match, the phone waits for Cloudflare and can still reuse a confirmed preview and animation. A cache hit avoids another download and conversion. Bluetooth transfer to the watch is still needed. For a timing test, complete a new background check after installing 0.5.12. In the private activity report, look for the foreground preview **sending** elapsed time near zero, followed by **sent** and a watch receipt. The preview receipt confirms display only. Check the main animation receipt for the lasting update.

The line under the buttons shows the previous scheduled check. **Cached 4/4** means the phone prepared all four files. A smaller total is normal when only some files are needed. **Current** means the outfit and available poses already match. **Watch sent** confirms the initial handoff to Bluetooth only. The line above Speak tracks the foreground download. The [private activity report](voice/README.md#avatar-activity) distinguishes the alarm, preparation, delivery and watch installation.

If Cloudflare reports that the main outfit is pending, the phone checks again at 1, 3, 5 and 10 minutes from the initial lookup. This applies to hourly checks and the one-minute test. The phone also rechecks a breathing portrait, missing or partial sets of poses, and failed animation downloads. A manual test rechecks if the first lookup still sees the watch's original revision. The phone reuses completed files and stops when the new outfit is complete. Automatic bursts for the same incomplete outfit have a six-hour cooldown to limit container time. Hourly checks and deliberate manual tests still run. The bottom line can show **Pending 2/4** after two completed retries, with the age measured from the original alarm.

Only one phone timer waits at a time. An active foreground check, voice request, changed phone link or newer alarm takes priority. A suspended Zepp app can miss deadlines. In 0.5.12 the phone makes a single catch-up request when a delayed timer resumes. It combines elapsed deadlines and any deadline within the next 30 seconds. Later retries stay anchored to the first lookup. The last target is ten minutes with 30 seconds of scheduling tolerance. A later callback expires without a lookup. Terminating the companion loses its in-memory timer. The next scheduled alarm can check again. No extra watch alarm, microphone access or continuous service is used.

For a controlled test, let an initial sync finish, tap the small status line and close Muse at **Exit now - 60s**. Change the outfit before the alarm fires, leave the watch screen off with Zepp connected and allow two to three minutes for a ready outfit. To exercise the whole retry window, keep Muse closed for about 12 minutes from tapping the line, including the initial 60-second delay. The test asks for every available file even for the same outfit. A changed outfit lets you see the preview handoff. For a natural test close Muse, change outfits and wait for the next hourly check. An outfit that has never been used before can take longer while Cloudflare creates the sheets. If Muse has not yet published idle, the relay can use a breathing portrait.

### Continuous service investigation

The [service guide](https://docs.zepp.com/docs/guides/framework/device/app-service/) documents a foreground start with user permission, one continuous service at a time and no ordinary JS timers inside the service. The [start API](https://docs.zepp.com/docs/reference/device-app-api/newAPI/app-service/start/) offers reload set to false at API level 4.0 and later. A future opt-in test could ask the user to start it from the page, keep an inbox listener alive, and [exit](https://docs.zepp.com/docs/reference/device-app-api/newAPI/app-service/exit/) on receipt or a deadline checked via [Time.onPerMinute](https://docs.zepp.com/docs/reference/device-app-api/newAPI/sensor/Time/). Provide a manual stop as well. The documentation does not guarantee that a sleeping watch will accept a file this way or that the hourly single-execution alarm can automatically promote itself. Test both on hardware before enabling it. This version requests no continuous service permission.

The background service uses the existing ZML 0.0.50 transport directly. Its normal call method starts a handshake timer, which throws in our simulation with no watch timer APIs. The service sends one notification after a matching handshake and releases the listener on teardown. Retest this when updating ZML. **No handshake** means there was no recorded confirmation before teardown. **No bridge** means the messaging transport was unavailable. **Start failed** or **Packet failed** distinguishes an initial Bluetooth failure from a failed data send. **No wake seen** means neither device left a newer receipt.

The phone uses the [path returned by the downloader](https://docs.zepp.com/docs/reference/side-service-api/download-file/) and first attempts conversion into a separate destination. A rejected conversion gets one retry in place with a fresh download when the resolved filename matches. A timeout ends the attempt so the two conversions cannot overlap. If the converter omits the file size, the watch compares the inbox transfer size with the saved file. The phone and watch cap the still at 262,144 bytes, the 224px sheet at 2,457,600 bytes and the legacy 176px sheet at 1,600,000 bytes.

**Zepp convert failed** means both attempts failed. **Conversion timed out** means the converter took longer than 45 seconds. **Phone queue failed** indicates a problem handing the prepared file to the watch transfer service. Note the exact message if an update fails.

The phone [converts the image](https://docs.zepp.com/docs/reference/side-service-api/image-convert/) and [sends one file](https://docs.zepp.com/docs/reference/side-service-api/transfer-file/) holding twelve frames. The watch switches between two file slots after checking the incoming revision, path, slot and size. The relay verifies the PNG dimensions. The watch also checks dimensions when [getImageInfo](https://docs.zepp.com/docs/reference/device-app-api/newAPI/ui/getImageInfo/) can read a downloaded file. The synced loop uses a black background and plays at four frames per second. It replaces the bundled loop while keeping the watch controls and activity effects. The avatar cache persists independently of audio cleanup. Removing a recording does not delete the avatar. Treat the phone and watch as personal devices.

In 0.4.8 the idle heading gives way to a 224 × 224 avatar. Each pose keeps its full aspect ratio and has a six-pixel black margin. Both sparkle widgets sit behind the avatar and leave another six pixels clear on either side. Speak sits 14 pixels above the lower controls. The watch can keep showing its previous 176-pixel animation until it receives the larger one.

Before wider use, verify on hardware that Zepp can convert the 672 × 896 sheet, that the transferred file is readable via `data://`, and that the image widget crops each frame correctly. Test a second launch offline, an interrupted update and a new outfit. Local tests simulate these platform APIs.

## What crosses Bluetooth

The watch uses [Zepp ZML](https://zepp-health.github.io/zml/api). The diagnostic echo uses binary chunks of up to 3072 bytes. Muse negotiates binary transfers before sending audio. Uploads and replies carry up to 3456 raw Opus bytes per message, plus a 32-byte header. The phone converts to and from Base64 for the existing HTTPS relay. Older clients continue using 1950-byte Base64 chunks. A failed transfer never resubmits the question automatically. Voice questions can be up to 288 KiB. For recordings above 96 KiB the watch uses [positioned file reads](https://docs.zepp.com/docs/reference/device-app-api/newAPI/fs/readSync/) to bound memory consumption. Each reply batch and the optional diagnostic echo are limited to 96 KiB. There is no fixed duration cap on streamed replies. The phone stores only its revocable bearer in Zepp settings. Treat the paired phone as trusted.

The [relay](voice/README.md) holds one Muse pairing encrypted at rest. Cloudflare processes audio in memory. The relay writes no audio or transcripts to durable storage. The watch stores the question and any reply until cleanup. Muse processes the recording under its own policies. Keep the preview QR private.

Since 0.4.18, once playback starts, the watch sends its transfer rates and wait times through the linked phone. This is best effort and does not hold up playback. The private [timing report](voice/README.md#private-timing-report) includes up to 500 turns or 30 days of relay measurements, whichever is less. It excludes audio, transcripts, credentials and identifiers. Only the relay administrator can read it.

## Development

This project uses Node.js 24, PowerShell 7 and Zeus CLI 1.9.3. Run these commands from the project directory. For a new checkout, follow [relay setup](voice/README.md) before building. Deployment creates the ignored public URL module `app-side/endpoint.js`.

```powershell
npm install -g @zeppos/zeus-cli@1.9.3
npm ci --ignore-scripts
npm test
npm run build
npm run check:build
```

The 124 × 124 launcher icon uses [Muse’s web logo](https://muse.ai/images/favicon/app-squiggle.svg) on a white disc. This is an independent watch app. Edit `scripts/icon.svg` and run `npm run icon` to regenerate it. Keep the app ID unchanged when upgrading from Muse Mic.

The build uses esbuild to convert newer syntax in the staged ZML files to ES2019 for the preview compiler. The integration test uses the same conversion and Node's experimental VM modules to run the actual Zepp library in two isolated runtimes with mock hardware. The package checker validates both manifests, their matching versions, the permissions and phone service, the watch assets and all four Active 3 Premium targets. It extracts `dist/Muse-0.5.12.zpk` from `dist/Muse.zab`.

Artwork generation uses the Sharp dependency included with the global Windows Zeus installation, or a local installation of Sharp. For a personal build on Windows, put FFmpeg on PATH or set the FFMPEG environment variable to its full path. Use a white-background exported idle MP4 of at least five seconds.

```powershell
npm run build -- "C:\private\idle.mp4"
./scripts/check-build.ps1 -Personal
```

The private result has a separate `-personal` suffix under the ignored dist folder. Keep this bundle private. The preview command always uses the original character and rejects a clip argument. It never needs a personal animation to exercise Cloudflare sync.

For a fresh QR code, sign in using `zeus login` if needed and run `npm run preview`. This uploads a fresh app build and bundled source to Zepp's developer preview service. Keep the QR private. `scripts/zeus.js` explicitly selects the app files and dependency entry points to package. The numeric app ID is a development placeholder.

- `lib/session.js` manages capture, transfer, playback and cleanup.
- `lib/bridge.js` runs the request sequence and verifies the saved reply.
- `lib/packet.js` defines diagnostic echo packets. `lib/audio-wire.js` defines the binary voice messages shared with the phone.
- `page/index.js` connects Zepp media, local files and the display to `lib/view.js`.
- `lib/voice.js` and `app-side/relay.js` transfer questions and replies.
