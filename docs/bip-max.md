# Pair Muse on Bip Max

**Hardware result** — Muse Lab 0.5.13 on a real Bip Max linked to Zepp, completed Bluetooth approval through Ubuntu on Windows and played a spoken Muse reply. The Active 3 Premium installation stayed separate. This confirms a single voice turn. Background alarms, more extensive layout checks and migration to a common app still need testing.

Start with [your own relay and Bip Max QR](setup.md) unless you have already installed them. Use **Muse** on the Bip Max for 0.6.0. An unrelated launcher can show a Zepp login message. Check the app name before changing any account settings.

## Upgrade from Muse Lab

Keep Muse Lab installed. Install the **Muse** 0.6.0 Bip Max preview alongside it. Select the Bip Max in Zepp before scanning. The new app uses the original Active app ID, with a separate Bip settings profile. Do not install the Bip preview on your Active.

On the PC with the existing Bip deployment, run this from the project root after updating the **Bip** Worker.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/bip_setup.py --add-companion
```

Open Muse on the watch. In Zepp's settings for Muse, look for **Bip Max relay**. Enter the URL shown on the PC. Choose **Test connection** and **Use this relay**. Click **Start phone link** on the PC, then **Link phone** on the watch. If **Link in use** appears, open the PC link window and tap **Check again**. Compare all 12 characters before approving. The companion slot reuses the existing Muse identity. No SDK token or Bluetooth handoff is required. Keep one app active at a time since both use the same call session.

If you need to revoke only this second approval, close both apps, wait until idle and run the following command. The original Muse Lab phone and Muse pairing stay in place.

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys; sys.path.insert(0,'voice'); from bip_setup import lab; print(lab('setup',{'step':'removeCompanion'}).get('ok',False))"
```

## Step 1 · Link the phone

For fresh deployments, [save the relay URL in Zepp](setup.md#3-link-your-phone-and-muse) first.

1. Keep Zepp connected to the Bip Max. Open **Muse**. On a fresh install, **Checking link** changes to **Link your phone**.
2. On the PC that deployed the Bip Max relay, double-click [Bip Max Setup.cmd](../Bip%20Max%20Setup.cmd) in the project root. Click **Start phone link** on the PC, then **Link phone** on the watch. The PC opens a five-minute approval window.
3. Compare all 12 characters on both screens. Approve only an exact match. If the codes differ, cancel on the PC and start a fresh window. The first candidate stays pinned until that window closes.
4. Wait for **Phone linked**. You can stop here and return later. The wizard reads the saved state on startup. An existing phone approval is protected.

## Step 2 · Connect Muse

1. In the Muse phone app, enable **Settings → Devices → Developer mode → Allow community devices**. Keep your SDK token private.
2. Click **Start Bluetooth setup** on the PC. The wizard checks the radio before requesting the token. If Windows cannot advertise or Muse finds nothing, close the pairing window and follow [Windows Bluetooth and the Ubuntu fallback](windows-bluetooth.md). Your phone link survives this switch.
3. [Approve in Muse](setup.md#approve-in-muse). The PC should show **Pairing saved**, then **Setup complete**. Click **Done** on the PC. If the watch still shows **Phone linked**, tap **Check again** or reopen Muse. The watch checks every five seconds for up to five minutes during setup.
4. The watch should open **Speak**. [Test a real reply](setup.md#4-test-a-real-reply). The watch can now work with Zepp and the phone's internet connection even with the PC off.

## Recovery

| What you see | What to do |
| --- | --- |
| Local pairing environment missing | Finish [relay setup](../voice/README.md#build-and-deploy-from-the-project-root) on the deployment PC. |
| **Check connection** on the watch | Bring Zepp to the foreground, confirm the selected watch is connected and check phone internet. Tap **Retry**. |
| No comparison code | Open the PC window first. Tap **Link phone** during the five-minute window. If it expired, start again. |
| **Link in use** | Check that this is the right phone, preview and Worker. Close a stale comparison window. The wizard cannot replace an approved phone. Do not erase the original profile. |
| **Check setup** on the PC | This is a generic failure. [Read the saved state](../voice/README.md#first-use) before retrying. Check PC connectivity, the Bip Max profile and the radio. A failed broadcast does not establish that the SDK token is wrong. |
| Muse goes back to the device list after Wi-Fi | Wait for the PC receipt and check relay status. If both approvals are saved, test **Speak** before repeating setup. |
| An outfit takes time to arrive | Leave Muse on **Speak** with Zepp connected. Avatar downloads and voice registration are separate. |

Use the [private timing report](../voice/README.md#private-timing-report) with `--bip` for this watch. Omitting it reads the Active profile.
