# Muse Audio Lab

This independent Android 12+ experiment checks whether the Active 3 Premium can use its Bluetooth calling microphone and speaker while the Muse mini app stays visible. It does not connect to Muse, Zepp APIs or Cloudflare. The app requests microphone, nearby devices and audio routing permissions. It has no network permission.

Build locally from PowerShell 7 with the Android 36 platform, build tools 36.1.0 and Java 21 using `./Build.ps1`. The local debug APK and disposable development signing identity go under the ignored build directory. Use only for personal testing.

1. Enable Bluetooth calls in Zepp for the Active. Finish any calls, set a comfortable voice volume and open Muse on the watch.
2. Tap **Find Bluetooth devices**, grant both permissions and wait for the headset profile line. Refresh itself never records.
3. Tap **Test Active 3 voice** even if selectable routes is zero. Keep the phone app visible. Leave **Use recognition mic preset** checked. Listen for the watch beep, then speak for three seconds when prompted even if the beep was inaudible. Keep the phone away from the watch. Stop or leaving the app cancels the test.
4. Check whether you hear the full phrase on the watch, whether the phone stays quiet and whether Muse stays visible. A system call screen taking over is useful evidence. Note the final message before refreshing.

## Interpreting Audio Lab 0.4

The speaker test plays a brief tone before opening the recorder. "Beep processed" means the Android playback head advanced. Only the listener can confirm physical sound. If capture fails, repeat with **Use recognition mic preset** unchecked to compare the original communication preset. No speech recognition service is involved.

The live level is the largest absolute sample in the latest interval. The last result shows total samples (48,000 for three seconds), peak, nonzero count and whether the system reported mute or capture silencing at any check. Zero samples means no data arrived. A full buffer of zeros means the audio path delivered digital silence. Incomplete recordings, muted or silenced input and peaks below 32 skip replay. A nonzero signal alone cannot identify speech. The route counts refresh after the temporary voice channel closes.

## Understanding the test

A connected headset can still have no selectable call route. Classic/dual describes the radio type. LE Audio can remain disconnected for a classic hands-free connection. Neither phone-wide profile status nor the Bluetooth port count identifies a particular watch.

The targeted test requires exactly one connected headset with Active 3 in its Bluetooth name. It checks Android's communication routes, tries communication mode briefly and, if necessary and advertised, requests the headset voice channel using [BluetoothHeadset.startVoiceRecognition](https://developer.android.com/reference/android/bluetooth/BluetoothHeadset#startVoiceRecognition(android.bluetooth.BluetoothDevice)). Audio Lab runs no speech recognizer. It waits up to nine seconds for both the physical audio channel and an identifiable route. A successful request alone does not establish either. The app requests release after every accepted attempt, including cancellation and timeouts.

The targeted test checks route addresses locally, using the Active 3 name if Android hides the address. It declines ambiguous outputs and verifies both actual audio paths before replay. A renamed device or anonymous port may prevent the test. If necessary, temporarily disconnect other headsets without unpairing and repeat. **Test selected route** runs the older manual test on an already selectable device. In that test, matching headset types alone cannot identify the physical microphone if Android hides the address.

The result is a route test. It cannot establish simultaneous speech quality, echo suppression or wearable control. Only consider a live relay after the physical test succeeds.
