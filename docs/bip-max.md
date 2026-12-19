# Muse Lab on Bip Max

The test app has a separate launcher entry, app ID, phone authorisation, Worker, Durable Objects, container, private bucket and local keys. Use the lab QR only on the Bip Max. Keep the Active 3 Premium app installed. No step requires copying a working relay credential.

## First run on this PC

1. Select the Bip Max in Zepp and install the **Muse Lab** preview in Developer Mode. Open it on the watch. You should see **Muse Lab** and **Checking link** immediately, followed by **Link your phone** on a fresh install with Zepp connected.
2. Launch **Bip Max Setup.cmd** from the root of this project. Press **Start phone link**, then tap **Link phone** on the watch. The window lasts five minutes.
3. Compare all 12 characters on the watch and PC. Click **Yes** only on an exact match. A mismatch, cancellation or expiry leaves the phone unapproved. A fresh test window requires another explicit click.
4. Wait for **Phone linked**. This is a safe stopping point. Reopening the wizard resumes at the saved step. Reopen the watch app or tap **Check again** if necessary.
5. Before **Start Bluetooth setup**, open the Muse phone app and enable community devices. The wizard checks Bluetooth before it requests your SDK token. If it reports a failed broadcast, the phone link is saved and you can resume later. Enter the SDK token only in the masked PC prompt. Approve the matching advertised device in Muse and choose **Already online** if offered. The watch will check progress automatically while the page remains open. After a longer wait use **Check again**.

Windows can report successful Bluetooth advertising while the Muse app finds nothing. Do not remove the existing Active gadget. Close the Bluetooth window and keep the linked phone. When a compatible BlueZ peripheral is already available in Ubuntu, launch the same wizard with the following command from the project root.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/bip_setup.py --wsl
```

The wizard does not configure WSL, change adapter ownership or install drivers. See [Bluetooth notes](../voice/README.md#first-use) before using the alternative transport.

## Rebuild and verify

Use a dedicated test account or isolated resources. The lab profile binds a private bucket named muse-watch-bip-max. Create it before the first deployment and apply a 30-day expiry to v1/idle/. Use the pinned SDK and local development environment from [relay setup](../voice/README.md). The approved account on this PC already has the lab deployment.

```powershell
./voice/Deploy.ps1 -BipMax -Email (Read-Host 'Test Cloudflare account email')
npm test
npm run build:bip
npm run check:bip
npm run preview:bip
```

The command without -BipMax targets the original relay. The lab deployment creates the ignored app-side/endpoint.bip.js and its own local WatchVoiceBip profile. Never put the SDK token, admin key or vault key in either endpoint file. Keep the test deployment single-owner. The comparison server refuses to replace an approved phone.

The setup page is built only for device source 11206915. The package checker verifies both app IDs, page order, screen width, phone endpoint and assets. Use the private metrics report with --bip to inspect the lab. The existing report without this flag reads the Active environment. The lab remains a hardware test until the microphone, playback, touch, avatar and alarms have been checked on the watch.
