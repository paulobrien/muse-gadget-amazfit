# Muse Mic for Amazfit Active 3 Premium

This Zepp OS mini program checks whether the watch can record speech and play it back clearly. It uses one temporary Opus clip. The prototype contains no Muse connection, phone service, analytics, credentials or network calls.

![Illustration of the Record, Stop and Play controls on a round screen](docs/layout.png)

*Layout illustration based on the widget definitions. Actual watch fonts and audio behaviour need a hardware test.*

## Try it on the watch

1. Pair the Active 3 Premium with the Zepp phone app. In **Profile → Settings → About**, tap the Zepp logo seven times to enable [Developer Mode](https://docs.zepp.com/docs/guides/tools/zepp-app/).
2. Use **Scan** in the watch's Developer Mode screen to scan a fresh Zeus preview QR code. Confirm installation and open **Muse Mic** on the watch. See below to generate a QR code.
3. Disconnect Bluetooth headphones for the speaker test. Set a comfortable media volume. Tap **Record**, wait for **Recording**, say a few words, then tap **Stop**. Look for the elapsed time and a saved size above zero.
4. Tap **Play**. Check that you hear your own words from the watch and that neither end is clipped. Try **Stop** during playback and replay the same clip.
5. Tap **Delete**. Make a second recording and let the ten-second limit stop it. Play it back. Finally, leave the app while recording and reopen it. Expect **Record** and no previous clip.

The app never starts capturing automatically. It stores one file at `data://mic-check.opus` in the watch app's private data directory. It tries to delete the clip on page exit and checks for leftovers on next launch. A crash or interrupted write can leave a file until then. Use a non-sensitive test phrase.

The app declares only `device:os.mic`. A [Zepp developer report](https://github.com/orgs/zepp-health/discussions/556) notes that creating a recorder without this permission can throw even though the API example omits it. Allow the microphone if prompted. If **Mic denied** persists after updating from an older preview, uninstall Muse Mic and scan the new code again.

If you get **Start rejected** or **Mic start error**, close other audio apps and retry. For **Stop failed**, use **Retry stop**. If **Play** runs silently, check media volume and Bluetooth routing. For other failures, note the watch firmware version, displayed message, duration and saved size. There is no need to share the recording.

## Build from source

Tested on Windows with Node.js 24, PowerShell 7 and Zeus CLI 1.9.3. No project dependencies are required. On a fresh development machine, install the CLI and sign in via `zeus login` if prompted.

```powershell
npm install -g @zeppos/zeus-cli@1.9.3
npm test
npm run build
npm run check:build
```

The tests use simulated media events and a controllable clock. The build creates `dist/Muse-Mic.zab`. The PowerShell check verifies the Zeus checksum, device targets, compiled page, images and absence of phone-side code before extracting `dist/Muse-Mic-0.1.2.zpk`.

To make a **developer preview** run `npm run preview`. This sends a fresh build to Zepp's preview service and displays an installation QR code. Keep it private. The build and preview scripts stage an explicit list of files in a temporary directory because Zeus can bundle source files. Update `scripts/zeus.js` when adding modules or assets.

## Scope and structure

- `app.json` targets the four 466-pixel [Active 3 Premium device variants](https://docs.zepp.com/docs/v2/reference/related-resources/device-list/). The numeric app ID is a development placeholder. Use an assigned Zepp app ID before publishing.
- `page/index.js` connects the page lifecycle, media, temporary file and display APIs. It leaves the system volume unchanged.
- `lib/session.js` handles the [recorder](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/Recorder/) and [player](https://docs.zepp.com/docs/reference/device-app-api/newAPI/media/) events, waits for a stable file size and handles timeouts.
- `lib/view.js` draws native watch widgets and the progress ring.

This test exercises recording and playback in sequence. It does not establish simultaneous microphone and speaker access, streaming support or live Muse calling.
