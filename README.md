# Muse Mic for Amazfit Active 3 Premium

Version 0.2.0 tests a recording on the watch and a Bluetooth round trip through the Zepp phone app. Use a short, non-sensitive phrase for the first test.

![Layout illustration of the Phone test, transfer progress and verified playback](docs/layout.png)

*Illustration drawn from the widget definitions. The integration test simulates Zepp's Bluetooth transport. The actual watch and phone still need a test together.*

## Install and test

1. Keep the watch paired, Bluetooth enabled and Zepp open on the phone. Under **Profile → Settings → About**, tap the Zepp logo seven times if [Developer Mode](https://docs.zepp.com/docs/guides/tools/zepp-app/) is hidden.
2. Use Developer Mode's **Scan** option to install the new preview. Launch **Muse Mic** on the watch. Check for **v0.2.0** below Record and allow microphone access if prompted.
3. Tap **Record**, say a few words and tap **Stop**. **Play local** plays the original without sending audio.
4. Tap **Phone test**. Keep the app open for the connection and percentage display. The watch automatically plays the returned file at the current media volume. Expect **Reply verified** and a **Play reply** button when playback ends.
5. Tap **Delete** to remove both copies and start again. Try **Cancel** on a longer clip, then retry. Leaving the page stops active work and attempts cleanup. The next launch checks for leftover files too.

| Message | What to try |
| --- | --- |
| Open Zepp | Bring the paired Zepp app to the foreground and retry. If it persists, reopen Muse Mic and check the installed version. |
| Link lost or Link timed out | Keep the phone nearby, confirm Bluetooth and retry with a shorter clip. |
| Bad reply or File mismatch | The watch rejected the response. Check the preview version and try again. |
| Try shorter clip or Save failed | Use two seconds of speech and check watch storage. |
| Mic denied | Allow microphone access. If an older preview retained its permissions, uninstall Muse Mic and reinstall the new preview. |
| Cannot decode or Play failed | Check for an active call, then retry playback. For silent playback, check media volume and Bluetooth headphones. |

If a test fails, note the message and the last percentage shown. No need to share speech or recorded files.

## What crosses Bluetooth

The app uses [Zepp ZML](https://zepp-health.github.io/zml/api) for watch-to-phone requests. The watch first sends a ten-byte probe without audio. Only a successful response triggers reading the original Opus clip. Each subsequent request carries at most 3,072 bytes of audio and a header containing protocol version, direction, transfer ID and sequence. Only one request is outstanding per test.

The phone side service marks each response and echoes that block from memory. It does not write a file, send audio to a server or contact Muse. The watch checks the response header and every byte, saves the returned bytes as `mic-return.opus`, reads the file back and checks it against `mic-check.opus` before playing it. A failed transfer leaves the original available. Cancelling stops further sends and ignores outstanding replies. It cannot recall a block already sent. Clips are limited to ten seconds and the phone test accepts up to 96 KiB. This tests transport and sequential playback only.

## Development

This project uses Node.js 24, PowerShell 7 and Zeus CLI 1.9.3. Run these commands from the project directory.

```powershell
npm install -g @zeppos/zeus-cli@1.9.3
npm ci --ignore-scripts
npm test
npm run build
npm run check:build
```

The build uses esbuild to convert newer syntax in the staged ZML files to ES2019 for the preview compiler. The integration test uses the same conversion and Node's experimental VM modules to run the actual Zepp library in two isolated runtimes with mock hardware. The package checker validates both manifests, their matching versions, the permissions and phone service, the watch assets and all four Active 3 Premium targets. It extracts `dist/Muse-Mic-0.2.0.zpk` from `dist/Muse-Mic.zab`.

For a fresh QR code, sign in using `zeus login` if needed and run `npm run preview`. This uploads a fresh app build and bundled source to Zepp's developer preview service. Keep the QR private. `scripts/zeus.js` explicitly selects the app files and dependency entry points to package. The numeric app ID is a development placeholder.

- `lib/session.js` manages capture, transfer, playback and cleanup.
- `lib/bridge.js` runs the request sequence and verifies the saved reply.
- `lib/packet.js` defines the binary format shared with `app-side/index.js`.
- `page/index.js` connects Zepp media, local files and the display to `lib/view.js`.
