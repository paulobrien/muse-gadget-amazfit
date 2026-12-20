# Manual relay profiles

**Using the Cloudflare button?** Follow [Install and test](../README.md#install-and-test) instead. This guide is for the existing Windows-managed profiles deployed with `Deploy.ps1`. Each requires its own original local keys.

This is a developer preview for one owner per relay. You need your own Cloudflare resources, Zepp preview and Muse account. You can set up either model without owning the other or an ESP32. Both watches have recorded a question and played a real reply. A fresh installation by an independent owner remains a [release test](../BACKLOG.md).

**Already have a deployment and your own preview?** Skip to [linking](#3-link-your-phone-and-muse). If the watch says **Phone linked**, keep that approval and continue with Muse.

## 1. Choose a target

| | Active 3 Premium | Bip Max |
| --- | --- | --- |
| Watch launcher | Muse 0.6.1 | Muse 0.6.1 |
| Worker name | `muse-watch-voice` | `muse-watch-bip-max` |
| Default private R2 bucket | `muse-avatar-packs` | `muse-watch-bip-max` |
| Local profile folder | `WatchVoice` | `WatchVoiceBip` |
| Zepp settings label | Active 3 Premium relay | Bip Max relay |
| Setup tool | `authorise.py` then `pair_watch.py` | `Bip Max Setup.cmd` |

Both targets use Muse app ID 1074936. Each has separate settings and link storage. A preview contains no preset Worker address. The [hosted setup](public-install.md) uses different keys and configuration. Existing Muse Lab testers should use the [additional link](bip-max.md#upgrade-from-muse-lab) instead of pairing again.

Use Windows 11, PowerShell 7, Git, Node 24, Python 3.13 with Tk, Docker Desktop running Linux containers and a Bluetooth adapter capable of BLE peripheral advertising. The phone needs Zepp connected to your watch and Muse signed in. Have your [Muse SDK token](https://gadgets.muse.ai/) available privately. You can use the same phone for both apps.

You need a [Workers Paid account for Containers](https://developers.cloudflare.com/containers/platform/pricing/) with R2 enabled. Check usage and billing before deploying. The relay can incur charges for voice, avatar conversion, storage and scheduled checks. An idle container sleeps after 90 seconds.

## 2. Deploy and install your own preview

Run PowerShell commands from the root of this watch repository. Stop on errors. Do not run both targets as a setup sequence.

1. Follow [Build and deploy](relay.md#build-and-deploy-from-the-project-root) for your chosen target. Keep its local key files for upgrades. Confirm the matching generated endpoint belongs to your Worker.
2. Install Zeus and sign into your own Zepp developer account. The preview tooling uses Sharp from the global Windows Zeus installation or a local installation.

```powershell
npm install -g @zeppos/zeus-cli@1.9.3
zeus login
```

3. Build, check and generate a preview for **one** model. The preview command uploads a fresh build including bundled source to Zepp. Keep the QR private. The development IDs are for testing. Check for an existing install before replacing it.

**Active 3 Premium**

```powershell
npm run build
npm run check:build
npm run preview
```

**Bip Max**

```powershell
npm run build:bip
npm run check:bip
npm run preview:bip
```

4. In Zepp, select the intended watch and scan the QR in [Developer Mode](https://docs.zepp.com/docs/guides/tools/zepp-app/). Open the launcher listed above. Keep Zepp connected and the phone online. The watch uses Zepp for everyday voice and avatar updates. The PC is needed for initial setup and administration.

## 3. Link your phone and Muse

Open **Muse** on your watch, then open the installed app's settings in Zepp on your phone. Check the model shown. Enter your own HTTPS `workers.dev` address from `host.txt`, without paths, tokens or query strings. Tap **Test connection** and **Use this relay**. This checks the public health response without sending a credential. Verify ownership of the address yourself. Keep the watch app open or tap **Check again** if Zepp suspends the check.

A phone credential locks to the saved host once generated. A different URL cannot use that credential. An upgrade from Active 0.5.12 may require approving a new phone code because the old token has no saved host. Keep the original Active install while testing on Bip Max.

There are two approvals. The first authorises the Zepp companion to use your relay. The second gives the relay a Muse gadget identity. The 12-character code identifies the phone requesting access. Keep your SDK token for the separate masked Bluetooth prompt.

### Bip Max

Follow the [Bip Max wizard](bip-max.md). It handles both approvals. Return here for the [first voice test](#4-test-a-real-reply). **Do not run the Active tools for Muse Lab.** They address a different relay.

### Active 3 Premium

1. Tap **Link phone** on the watch. In PowerShell run the command below. Type the 12 characters shown on your own watch into the local approval box. This can replace a previous phone's access to this relay.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/authorise.py
```

2. Tap **Link phone** again. **Pair Muse** means phone approval succeeded. **Muse ready** means both approvals are stored and you can skip to the voice test.
3. Turn on PC Bluetooth. Check advertising before entering your token. If the probe fails or the phone cannot find the broadcast, use the [Bluetooth guide](windows-bluetooth.md).

```powershell
.local/pair-venv/Scripts/python.exe -B voice/pair_watch.py --probe
```

4. Open Muse on your phone and enable **Settings → Devices → Developer mode → Allow community devices**. Start the Active pairing dialog.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/pair_watch.py
```

5. Use the [Muse approval steps](#approve-in-muse). Tap **Link phone** again to check for **Muse ready**.

### Approve in Muse

Use a trusted location. Enter the SDK token only in the masked PC dialog. Never put it in a command, QR, repository, chat or issue. The PC advertises a temporary gadget for up to ten minutes. On the phone open **Muse → Settings → Devices → +** and match the `MuseGadget` name to the PC window. Approve it and select **Already online** if asked for Wi-Fi. The relay already has internet access.

Wait for **Pairing saved** on the PC. If you used Ubuntu, [return Bluetooth to Windows](windows-bluetooth.md#restore-windows) even if you cancelled. The desktop tools are no longer needed for calls.

## 4. Test a real reply

End any other Muse call first. A test may replace it and appear in Muse history. Keep the phone online with Zepp connected. Open the watch app, tap **Speak**, ask a short question and tap **Stop & send**. You should hear the answer through the watch speaker. **Done** on the reply screen removes the local take and reply. Closing the PC wizard is safe.

An audible answer verifies recording, transfer, relay access and playback. The Devices list alone can be misleading. An Active test worked even when the gadget was absent from that list. Check [relay status](relay.md#first-use) before trying to pair again. For audio and avatar troubleshooting see [Install and test](../README.md#install-and-test).

## What to protect

- Keep the local `worker.json` and `host.txt` together in a secure backup. Cloudflare receives the relay secrets and stores the device credentials encrypted. The pairing helper uses the SDK token locally. The phone keeps its own access credential in Zepp settings.
- Voice passes through Zepp and Cloudflare to Muse. The relay processes audio in memory. Watch cleanup does not retract a submitted question. The private bucket caches artwork. See [timing retention](relay.md#private-timing-report).
- To retire an installation, revoke the matching gadget in Muse if listed. If you lose a phone or cannot identify the gadget, disable access to your own Worker while investigating. Uninstalling a watch app alone leaves the relay intact. Keep other devices and backups untouched. There is no general self-service reset yet.
- For help, report the watch model, app version, phone OS, Zepp version, last successful step and exact error. Leave out tokens, comparison codes, URLs, device IDs, logs containing identifiers, QR codes, recordings and artwork.
