# Muse for Amazfit Active 3 Premium

Muse 0.4.30 puts an animated character above the voice controls. Tap the character for sparkles. The side lights indicate listening, thinking and playback. They are status indicators and do not measure microphone levels or lip movements. The app shows transfer speeds and reply timings on the watch. Version 0.3.0 introduced single-turn voice through the paired Zepp phone, a private Cloudflare relay and your own Muse. The watch records for up to thirty seconds and defaults to Fast playback when a reply has a suitable pause, with no fixed reply duration cutoff. It needs the phone nearby and internet on the phone. The earlier 0.2.0 phone loopback was confirmed on hardware. On 17 December 2026, the Active 3 Premium completed a spoken question and played the Muse reply through Zepp. The reply was slow. The Muse phone app did not list the watch under Devices even though the relay confirmed registration.

## Voice controls in 0.4.30

Tap **Speak** to record and **Stop & send** when you finish. **Cancel** discards the take. The existing 30-second limit still ends and submits a question. **Test mic** records locally for playback. It sends nothing until you select a phone or Muse action. No live recording reads or diagnostic overlays run.

Before asking Muse, the watch looks at activity flags in complete mono SILK or hybrid Opus packets. It keeps at least 360 ms before the first active packet and 480 ms after the last where available. It only removes a quiet edge if doing so saves at least 300 ms. It preserves every pause between active packets and keeps the original file for local playback. If the recording has under 320 ms of flagged activity, an unsupported packet mode or inconsistent framing, the whole recording is used. Quiet speech can be misclassified. The upload is a range of the original bytes with no re-encoding.

The linked phone starts its status check when recording begins. Audio stays on the watch until recording ends. For longer questions, the watch can send a second block while it waits for the first acknowledgement. Both ends must support this. The final block waits for all earlier confirmations.

Version 0.4.28 reduces question upload size by removing packet metadata that the relay ignores. The original recording stays on the watch for local playback. With compatible recordings the private timing report shows the microphone's average Opus bitrate and the Bluetooth payload size. See [question packing](docs/streaming.md) for the measurements.

Engine 24 sends replies at 10 kbps Opus to 0.4.27 and later in standard and Fast mode. The target stays fixed even on slow links. Earlier apps keep 18 kbps. See [delivery measurements](docs/streaming.md) for the listening comparison and test conditions.

## Trying earlier playback

**Fast on** is the default from 0.4.30. Tap the bright Fast button on the idle screen to switch to **Fast off** for single-file playback. Tap again to enable Fast. The watch saves your choice immediately in a one-byte local preference, separate from recordings and avatar files. It survives Done, avatar updates and closing and reopening the app. Earlier versions did not store the setting, so the first launch after upgrading starts with Fast on.

If the watch displays **Setting not saved**, the choice still applies to the current session. With no readable preference the app starts with Fast on.

With Fast on and a compatible relay, a reply may have one join after at least four seconds. The relay looks for at least 320 ms of quiet before speech resumes. Each file has an independent encoder and a verified length and checksum. The watch waits for at least 1.6 seconds of the next file before opening the first. The second file stays closed to playback until the complete ending arrives. If the first file finishes before that happens, **Buffering** appears. A small gap is possible as the player switches files. Without a suitable pause the reply stays in one file.

For a hardware comparison try a multi-sentence reply with a recognisable last word, then use **Play reply** and listen for that word again. **Started** shows when playback was confirmed from the start of sending. **Saved** shows when the whole answer arrived. A one-file answer shows the original timing fields. The [delivery notes](docs/streaming.md) cover the experiment.

## Downloading and playing replies

Ask for several sentences with an obvious last word. During **Downloading**, Muse 0.4.30 shows the estimated seconds of audio received and the transfer speed. The relay supplies audio in batches and the watch checks the saved length after each one. With Fast off the watch opens the finished Opus file only once the last batch arrives. Longer replies take longer to start.

**Muse speaking** appears after the player confirms playback. **Play reply** plays the complete local reply from the beginning without contacting Muse. If a reply goes silent, compare the time it goes silent on the first play and on replay. The watch can detect some stalled player events but cannot tell whether its speaker is producing sound.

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
4. Keep both apps open. The reply plays automatically. **Play reply** replays the local file. **Resend** makes a new request using the same question. **Cancel** stops further watch transfers and playback. It cannot recall an uploaded question.
5. Tap **Done** to erase the local question and reply and return to Speak. You can start another question without reopening Muse. Closing the app and opening it also attempt cleanup.

During **Sending** and **Receiving**, the watch shows progress, the average audio transfer rate for that direction in decimal kB/s and the elapsed time since the saved question started connecting to the phone. **Asking Muse** shows elapsed time while the reply is pending. After single-file playback the watch keeps the total time to save the reply, the relay time and the two rates until you start another transfer or delete the clip. The total includes setup, phone requests, Muse processing and transfer. It excludes recording, player startup and playback. **Relay** is the portion of the total spent on the Worker and Muse, including container startup, sending the recorded question at the [configured relay speed](voice/README.md) and collecting the response. Subtract it from the total to estimate time spent on the phone, watch and transfers.

Rates count Opus payload bytes and exclude the phone's measured waits for the relay. They include app overhead and Bluetooth acknowledgements. A dash means there is no measurable interval yet. **Echo** uses verified bytes returned over the round trip. The watch keeps measurements in memory. The authenticated relay also holds timing counters for the most recent request in memory.

For a recording that stays on the watch, tap **Test mic**, then **Stop** and **Play local**. You can choose **Ask Muse** to submit it or **Phone test** for a local check. It sends only to the paired phone, verifies the returned bytes and plays that copy. **Reply verified** confirms the local echo. **Muse reply** identifies the separate online path.

| Message | What to try |
| --- | --- |
| Open Zepp | Bring the paired Zepp app to the foreground and retry. If it persists, reopen Muse and check the installed version. |
| Link lost or Link timed out | Keep the phone nearby, confirm Bluetooth and retry with a shorter clip. |
| Bad reply or File mismatch | The watch rejected the response. Check the preview version and try again. |
| Try shorter clip or Save failed | Use two seconds of speech and check watch storage. |
| Mic denied | Allow microphone access. If an older preview retained its permissions, uninstall Muse and reinstall the new preview. |
| Cannot decode or Play failed | Check for an active call, then retry playback. For silent playback, check media volume and Bluetooth headphones. |

The app reuses the stopped recorder and player between turns on the same page. A new recording starts only after tapping Speak or Test mic. If a test fails, note the message and the last percentage shown. No need to share speech or recorded files.

## Avatar and outfit updates

In 0.4.10 the phone uses separate paths for the raw PNG and the converted file. The filenames on both devices include the requested frame size and alternate between two slots. The watch accepts the original 528 × 704 and larger 672 × 896 sheets. If Zepp reports a valid smaller image during a large download, **Small avatar** means the app is displaying a centred 176-pixel preview. It keeps the update pending, retries after 30 seconds at idle and returns to 15-minute checks after repeated failures. **Avatar updated** confirms the reported dimensions matched the requested size when image information was available.

In 0.4.9 the watch checks the incoming image against its expected byte count. It accepts the split directory and filename form, uses the [Zepp transfer progress](https://docs.zepp.com/docs/reference/device-app-api/newAPI/transfer-file/TransferFile/) total if both other size fields are missing, and retries a delayed file locally every half second for up to four seconds. **Checking file** indicates this local wait. **Size 800/1176K** means the file on the watch is about 800 KiB and the expected size is 1176 KiB. **Image 528x704** indicates that the device reported dimensions that differ from those requested. Please record the exact label if an update fails. Reopen the app offline after **Avatar updated** to verify that the same avatar appears.

The shareable build starts with an original animated character. The personal local build starts with your own exported five-second loop. Both use [Zepp's native frame animation](https://docs.zepp.com/docs/reference/device-app-api/newAPI/ui/widget/IMG_ANIM/). Only **Speak** enables automatic sending. **Test mic** requires a separate tap to send.

The watch now saves a verified copy of the selected slot and the matching colour pair. The next launch restores them before the first phone check, even with the inbox unavailable. The app reads and writes the small JSON record using Zepp’s nested [file encoding options](https://docs.zepp.com/docs/reference/device-app-api/newAPI/fs/readFileSync/). To test, wait for **Avatar updated**, leave the app and reopen it. If an old download has no saved colours, one online check can refresh the theme without sending the same picture again.

**Downloading avatar** indicates the phone-to-watch transfer. Cloudflare samples the matching idle animation for two accent colours. Dark and near-grey pixels receive little or no weight. The watch uses lighter shades for text and buttons, keeps the background black and reserves coral for recording.

The update prototype requires the matching [relay](voice/README.md) and an authorised phone. While the watch app is open it checks after five seconds at idle and then every 15 minutes after a successful check. On failure it can retry twice at 30-second intervals before returning to the 15-minute interval. Leave the app on its Speak screen with the phone nearby. During the initial check and transfer the app renews its page display timeout for up to four minutes. Voice controls take priority. The status line reports the stage and, where available, the percentage sent. The phone waits up to ten minutes for a large file, with a 90-second stall limit once progress events start. The phone must already be linked. The relay looks up the current Muse revision. It prefers a watch animation made from the original Muse video and reuses the private Cloudflare copy for up to 30 days. A matching ESP32 pack is a fallback if the original is unavailable. The watch can upgrade automatically on the next successful check. The large format only fades edges that the artwork reaches, using one consistent mask across all poses. The ESP32 can stay offline. An unpublished animation, unrefreshed credentials or an interrupted transfer leaves the last working loop in place. This version has no background service when the watch app is closed.

The phone uses the [path returned by the downloader](https://docs.zepp.com/docs/reference/side-service-api/download-file/) and first attempts conversion into a separate destination. A rejected conversion gets one retry in place with a fresh download when the resolved filename matches. A timeout ends the attempt so the two conversions cannot overlap. If the converter omits the file size, the watch compares the inbox transfer size with the saved file. Both checks enforce the same 1,600,000 byte limit.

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

The build uses esbuild to convert newer syntax in the staged ZML files to ES2019 for the preview compiler. The integration test uses the same conversion and Node's experimental VM modules to run the actual Zepp library in two isolated runtimes with mock hardware. The package checker validates both manifests, their matching versions, the permissions and phone service, the watch assets and all four Active 3 Premium targets. It extracts `dist/Muse-0.4.30.zpk` from `dist/Muse.zab`.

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
