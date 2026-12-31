# Muse for Amazfit

Ask your Muse a question on an **Amazfit Active 3 Premium** or **Bip Max** and hear the reply through the watch speaker. Your avatar and outfits sync from Muse. One phone running Zepp and Muse is enough. You can turn the PC off after pairing.

**Status** · Developer preview 0.7.6. Earlier builds played replies on both watches. The Active 3 Premium is the primary [audio test device](docs/streaming.md). A full installation using the Cloudflare button and desktop wizard together on a fresh account still needs testing.

**Unofficial.** This app is independent of Meta, Amazfit, Zepp Health and Cloudflare. You need a Windows PC for setup and your own paid Cloudflare relay. No ESP32 is required. For the separate Waveshare firmware see [Muse Gadget](https://github.com/paulobrien/muse-gadget#get-started).

![Simulated Active 3 Premium setup showing Set up your relay, Link your phone and Phone linked](docs/setup-preview.png)

[Install and test](#install-and-test) · [Use](#use) · [How it works](#how-it-works) · [Privacy](#privacy-and-data) · [Troubleshooting](#troubleshooting) · [Develop](#develop) · [Deploy](#deploy) · [Known limits](#known-limits) · [Contribute](#contribute) · [Add another watch](#add-another-watch) · [Licence](#licence)

## What it does

- Record a question on your watch and hear Muse through the watch speaker.
- Replay the last reply or start a fresh call for a follow-up.
- Show your Muse’s portrait and cache available animations.
- Check for outfit changes while the app is closed, subject to Zepp’s background limits.

## Install and test

Start here for a new installation. If you already run a relay from `Deploy.ps1`, keep your original keys and use the [existing deployment guide](docs/setup.md). Upgrading from Muse Lab on Bip Max? [Add the new app to the existing link](docs/bip-max.md#upgrade-from-muse-lab).

### 1. Get ready

- **Phone** with your watch connected in Zepp, a Zepp developer account, Muse signed in and a [Muse SDK token](https://gadgets.muse.ai/). Keep the token private until step 5.
- **Windows 11 PC** with Bluetooth LE peripheral support. Install [Git](https://git-scm.com/downloads/win), [PowerShell 7](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows), [Node.js 24](https://nodejs.org/en/download) and [Python 3.13](https://www.python.org/downloads/windows/) including Tk and the `py` launcher.
- **Cloudflare** with [Workers Paid and Containers](https://developers.cloudflare.com/containers/platform/pricing/), R2 enabled and a GitHub account to connect to Workers Builds. Voice, scheduled avatar checks, conversion and storage can incur charges. The button deploys the relay. You still install the watch app and approve pairing yourself.

Open PowerShell 7 in a folder where you keep projects. Run these commands once and keep this window open.

```powershell
git clone https://github.com/paulobrien/muse-gadget-amazfit.git
cd muse-gadget-amazfit
npm ci --ignore-scripts
npm install -g @zeppos/zeus-cli@1.9.3
zeus login
```

Sign in with the Zepp account used by the phone. Run all remaining commands from the `muse-gadget-amazfit` folder.

### 2. Install Muse on the watch

Run **one** preview command for your watch. Zeus uploads the app and bundled source to Zepp and displays a private installation QR. The preview contains no relay address, pairing credentials or personal avatar.

| Watch | PowerShell command |
| --- | --- |
| Active 3 Premium | `npm run preview` |
| Bip Max | `npm run preview:bip` |

In Zepp, open **Profile → Settings → About** and tap the Zepp icon seven times. Select the correct watch, open [Developer Mode](https://docs.zepp.com/docs/guides/tools/zepp-app/) and use **Scan** to install the QR. Open **Muse** on the watch. A request to set the relay in Zepp is expected. If the QR expires, repeat the same command.

### 3. Deploy your own relay

Start the Windows setup tool. The first launch installs its Python dependencies and downloads a pinned copy of the [Muse Gadget SDK](https://github.com/meta/muse-gadget-sdk).

```powershell
.\voice\Setup.cmd
```

1. Click **Generate a new key**, then **Copy key**. Save the full 128 characters in your password manager. Keep the window open. This key protects your relay and its stored pairing. You need the original key again for updates or recovery.
2. Choose **Open Deploy to Cloudflare** or use the same button below. Sign in, connect GitHub and create a new project for this watch. Pick unused names and a new **private** R2 bucket for `PACKS`. Check the destination account before deploying.
3. Paste the generated key into the **secret** `RELAY_KEYS`. Keep the Muse SDK token out of Cloudflare. Deploy and wait for the container build to finish. If the prompt is missing, follow [relay setup and recovery](docs/public-install.md#verify-the-deployment).
4. Open the deployed Worker's HTTPS `workers.dev` URL. Look for **Your relay is running**. Copy just the URL, without a path. Add a [30-day R2 lifecycle rule](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) for objects under `v1/idle/`. Leave public access disabled.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/paulobrien/muse-gadget-amazfit/tree/main/voice)

### 4. Link Zepp to the relay

1. **On the PC**, paste the Worker URL into the setup window and click **Verify and link watch**. The wizard checks that the URL matches your saved key.
2. **On the phone**, open the installed Muse mini app's settings in Zepp. Check the model, paste the same URL and tap **Test connection**, then **Use this relay**. This is the only value you enter in Zepp. The phone link locks to that address.
3. **On the PC**, click **Start phone link**. Within five minutes, open Muse on the watch, tap **Check again** if needed, then **Link phone**.
4. Approve only when **all 12 characters match** on the PC and watch. If they differ, cancel and retry. **Phone linked** means you can continue to Muse approval.

### 5. Approve the gadget in Muse

1. In **Muse on the phone**, enable **Settings → Devices → Developer mode → Allow community devices**.
2. Click **Start Bluetooth setup** on the PC. Enter your **Muse SDK token** only in the masked desktop prompt. Keep the phone nearby. The PC advertises a temporary gadget for up to ten minutes.
3. In **Muse → Settings → Devices → +**, select the `MuseGadget` name matching the PC window. Approve it. If asked for Wi-Fi, choose **Already online**.
4. Wait for **Setup complete** on the PC and click **Done**. On the watch, tap **Check again** or reopen Muse. You should see **Speak**.

### 6. Hear the first reply

End any active Muse call. Tap **Speak**, ask a short question and tap **Stop & send**. The watch automatically sends at 30 seconds. A reply through the speaker confirms the whole link, even if the phone's Devices list is empty. This is a real Muse request and may appear in your history.

## Use

Tap **Replay** to hear it again or **Done** to clear it. Tap **Speak** again for a follow-up. From 0.7.6 each question starts a fresh voice call. Keep Zepp connected and the phone online for calls and outfit changes.

## How it works

`Watch ↔ Bluetooth ↔ Zepp companion ↔ HTTPS ↔ your Cloudflare Worker ↔ Muse SDK container ↔ Muse`

- **Watch** records Opus audio. The companion sends the finished question and buffers reply files while the watch plays earlier ones. The relay looks for pauses between parts. Playback can wait for the full response when there is no suitable break. See [controls and transfers](docs/watch.md) and [streaming experiments](docs/streaming.md).
- **Relay** runs one owner per deployment. A Durable Object checks the approved phone and stores encrypted Muse device credentials. A separate container runs the Linux SDK and sleeps after 90 seconds of inactivity. The Windows Bluetooth step gives this relay its own gadget identity.
- **Avatar**. The phone can fetch a still before the full animation arrives. The watch crops one frame at a time and keeps the last working outfit. On Bip Max, 0.6.1 uses native 224-pixel frames to keep neighbouring arms out of view. See [known limitations and planned work](BACKLOG.md).

## Privacy and data

The watch requests microphone access to record a question, device information for the model and layout, and alarms for scheduled avatar checks. The PC uses Bluetooth to advertise the temporary gadget during setup.

The phone and relay process speech, and Muse receives it. The relay keeps timing summaries for up to 500 turns or 30 days. It does not archive recordings or transcripts. The watch retains replay audio until cleared or replaced. Artwork is cached separately on the watch, phone and in private R2. See [hosting and recovery](docs/public-install.md).

Use **Done** to clear a reply. Removing the mini app in Zepp leaves your relay and any Cloudflare charges in place. Follow the [retirement steps](docs/public-install.md) to revoke access and remove the dedicated resources. Your Muse history is separate.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| No QR or wrong watch | Verify the Zepp account and selected device. Run the preview command for that exact model. |
| Relay unavailable or key mismatch | Check the production Worker URL and original key. [Check the deployment](docs/public-install.md#verify-the-deployment) before trying to pair. |
| Link expired or **Phone linked** | Reopen `.\voice\Setup.cmd` with the original key and URL. Saved approvals are checked again. **Phone linked** needs step 5 only. |
| Muse cannot find the PC | Check Windows Bluetooth and community devices. Use the [Bluetooth guide](docs/windows-bluetooth.md) if the adapter cannot advertise. |
| Old outfit or failed hourly check | Leave the app open on **Speak** near the phone. Background sync can cache files on the phone while the watch is asleep. The last scheduled result appears below the buttons. |

## Develop

Use the tools in step 1. The app targets Zepp OS API 4.2.0 with a minimum of 3.0.0 and uses ZML 0.0.50. The watch and companion run on Zepp. The relay uses the Linux Muse SDK. Run the offline tests and check both packages from the repository root.

```powershell
npm ci --ignore-scripts
npm test
npm run build
npm run check:build
npm run build:bip
npm run check:bip
```

## Deploy

Follow [step 3](#3-deploy-your-own-relay) for a new relay. Keep the original key for [updates and recovery](docs/public-install.md). Generate a fresh [watch preview](#2-install-muse-on-the-watch) for the model you’re testing. Deploying the relay alone leaves the installed app unchanged.

## Known limits

Recordings stop at 30 seconds. Longer replies can pause between files. Background checks can be delayed, and an outfit cached on the phone may appear only after opening the watch app. The desktop pairing step needs a Bluetooth adapter that can advertise. See the [backlog](BACKLOG.md).

## Contribute

Fork [the watch repository](https://github.com/paulobrien/muse-gadget-amazfit), branch from `main` and keep each PR focused on one change. For relay changes, run the [additional checks](docs/public-install.md#test-the-template). Open a pull request against `paulobrien/muse-gadget-amazfit:main`. Explain how to reproduce the problem, what changed, the commands you ran and which models and firmware you tested. Include a cropped or synthetic screenshot for UI changes. Identify anything you could only simulate.

Keep relay addresses, tokens, QR codes, link codes, account details, personal artwork, recordings and build outputs out of commits, logs and screenshots. You can run the automated tests without a Muse call.

## Add another watch

1. Find the exact regional `deviceSource` values, screen dimensions and API level in the [Zepp device list](https://docs.zepp.com/docs/reference/related-resources/device-list/). Check that your firmware supports recording, speaker playback, Bluetooth messaging and the APIs used by the app.
2. Copy the nearest [app.json target](app.json) using the [manifest guide](https://docs.zepp.com/docs/reference/app-json/). Use the actual `designWidth` and platform IDs. Preserve the existing targets. Add model-specific settings and companion entry points under `setting/` and `app-side/` with separate storage keys. Update the model checks in `app-side/endpoint-config.js` and `lib/relay-settings.js`.
3. Fit the setup and main screens in `page/setup.js` and `lib/view.js`. Check safe margins, font sizes, the status bar, touch targets, volume gestures and all 12 avatar frames. Copy the closest asset layout, add your preview label and assets to `scripts/zeus.js`, then extend `scripts/check-build.ps1`, the npm scripts and tests.
4. Install a preview on real hardware. Test a cold launch, both approvals, a short question, a multi-part reply, replay, a follow-up question, a reopened avatar and an hourly check. Report the exact model, firmware and which steps passed in your PR. Keep untested variants marked experimental.

## Licence

Original project code is licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for attribution. Third-party code, the [Muse logo](https://muse.ai/images/favicon/app-squiggle.svg) and artwork remain subject to their owners' terms. This independent project has no official affiliation with Meta, Amazfit, Zepp Health or Cloudflare.
