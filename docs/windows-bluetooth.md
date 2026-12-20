# Windows Bluetooth and the Ubuntu fallback

Use this guide only for initial Muse approval. The PC briefly acts as the gadget that the Muse phone app discovers. Once paired, voice goes through Zepp and the relay. Keep your existing phone approval if you change Bluetooth transport.

## Try Windows first

Turn Bluetooth on and close other pairing windows. For a button deployment use `.\voice\Setup.cmd` for either watch. For manual installations use [the Bip Max wizard](bip-max.md) or [the Active probe](setup.md#active-3-premium). Allow community devices in Muse and scan from **Devices → +** while the PC displays its temporary gadget name. A broadcast showing up in the phone's Bluetooth settings does not prove Muse can see the complete service. A successful local advertising test alone cannot guarantee discovery either.

If discovery fails, check the selected device and app, Bluetooth permissions and the ten-minute pairing window. Close the native wizard before switching. A spare USB BLE adapter with Linux peripheral support can avoid interrupting the PC's built-in radio.

## Advanced option · Ubuntu in WSL 2

The following route worked with one Intel adapter. Driver support varies. The wizard does not install drivers, configure WSL or transfer adapter ownership. Review Microsoft's [USB passthrough instructions](https://learn.microsoft.com/en-us/windows/wsl/connect-usb) and [usbipd-win](https://github.com/dorssel/usbipd-win) before changing anything.

- Use the WSL 2 distribution named `Ubuntu`. It needs a kernel with USB/IP and Bluetooth support, matching adapter firmware, a running BlueZ service, system D-Bus and Python 3 with D-Bus, GI and cryptography. Keep the Windows pairing environment and staged SDK created by the wizard or [manual relay setup](relay.md#build-and-deploy-from-the-project-root).
- Record existing USB shares, firewall settings, WSL configuration and running services. Keep a wired or built-in keyboard and pointer available. Windows loses use of the adapter while attached. All running WSL 2 distributions can access an attached device. Kernel changes affect other WSL workloads including Docker.
- Use only the intended Bluetooth adapter. Restrict any temporary USB/IP firewall access to the WSL guest on TCP 3240. Check its address again after restarting WSL. Avoid exposing USB/IP to the LAN. Leave Ubuntu running while you pair.

### Hand off the radio

In an administrator PowerShell window, inspect the list and identify the hardware by description and VID/PID. Use the bus ID from your own PC. Skip binding if the device was already shared.

```powershell
usbipd list
$bus = Read-Host 'Verified Bluetooth bus ID'
usbipd bind --busid $bus
usbipd attach --wsl --busid $bus
usbipd list
```

Continue only if the correct adapter says `Attached`. In Ubuntu check the controller.

```bash
sudo systemctl start bluetooth
bluetoothctl power on
bluetoothctl show | grep -E 'Powered|SupportedInstances|ActiveInstances'
python3 -c "import dbus, gi, cryptography"
```

Look for power on and at least one supported advertising instance. If no controller appears, check Ubuntu's kernel messages for missing drivers or firmware before entering the token.

### Run one wizard

Back in a normal PowerShell window at the watch project root, choose the command for your deployment.

**Cloudflare button, either model**. Restore the original key and URL in the wizard, then click **Start Bluetooth setup**.

```powershell
.\voice\Setup.cmd --wsl
```

**Manual profiles only**. Choose one of the following two commands if you deployed with `Deploy.ps1`.

**Bip Max** — resume the saved phone link and click **Start Bluetooth setup**.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/bip_setup.py --wsl
```

**Active 3 Premium** — after approving the phone with `authorise.py`.

```powershell
.local/pair-venv/Scripts/python.exe -B voice/pair_watch.py --wsl
```

[Approve in Muse](setup.md#approve-in-muse). The SDK token goes in the masked Windows prompt. The Ubuntu helper transports Bluetooth packets. Close the pairing window before detaching.

## Restore Windows

Do this after success, failure or cancellation. In the same administrator shell, verify the ID again. Detach if attached. Unbind only if this setup created the share.

```powershell
usbipd list
usbipd detach --busid $bus
usbipd unbind --busid $bus
usbipd list
```

Restore any firewall changes and resume paused services. Verify Windows has the original Bluetooth driver, the radio is on and accessories can reconnect. Remove temporary packages, kernel overrides and the USB bridge only if added for this session. Preserve pre-existing shares and configuration. Save work before any WSL shutdown or manual Windows restart.

## Tested Intel and HONOR configuration

These observations apply to one Windows 11 laptop. Other adapters may work with their stock drivers.

| Symptom | What helped |
| --- | --- |
| Intel `8087:0026` attached but no controller | WSL 6.6.87.2 rejected hardware variant 29. A temporary Microsoft 6.18.64.2 kernel with its matching modules, `vhci_hcd`, `btusb` and Intel wireless firmware exposed `hci0`. |
| `Device busy (exported)` or a Windows removal veto | Check the usbipd-win Application events and Windows Plug and Play logs. On this laptop we paused HONOR PC Manager, its watcher, TrustCircle **and Message Center** for the handoff, then restored them. Avoid stopping unrelated services. |
| Forced binding appeared to work but Windows still held the radio | The configured service was VBoxUSB while the running stack still showed BTHUSB and ibtusb. After reboot, Windows' `setupapi.dev.log` showed `MBAMessageCenter.exe` removing the USB device. Windows loaded the Intel driver again. A normal shared attach then succeeded while HONOR was paused. Forced binding and repeated reboots are not the recommended first step. |

We verified an active advertisement with a disposable name, completed both approvals and heard a real reply on Bip Max. After cleanup, the Intel driver and radio were active, HONOR was running, and the temporary firewall rule, bridge, Ubuntu packages and WSL override were gone.
