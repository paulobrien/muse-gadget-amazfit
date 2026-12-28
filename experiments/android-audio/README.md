# Muse Audio Lab

This independent Android 12+ experiment checks whether the Active 3 Premium can use its Bluetooth calling microphone and speaker while the Muse mini app stays visible. It does not connect to Muse, Zepp APIs or Cloudflare. The app requests microphone, nearby devices and audio routing permissions. It has no network permission.

Build locally from PowerShell 7 with the Android 36 platform, build tools 36.1.0 and Java 21 using `./Build.ps1`. The local debug APK and disposable development signing identity go under the ignored build directory. Use only for personal testing.

## Android 14 and newer - local Telecom test

1. Enable Bluetooth calls in Zepp for the Active 3 Premium. Disconnect other call headsets, including any second watch. Finish all calls and set a comfortable call volume. Open Muse on the watch.
2. In Audio Lab, grant microphone and nearby device access via **Find Bluetooth devices** if needed. Wait for the Active 3 headset profile to show up. Zero idle routes is normal on some phones.
3. Leave **Request watch route after 3 seconds** unchecked. Tap **Test Active 3 via Telecom**. Allow notifications for the hang-up control, then tap the test again. This registers an app-owned local outgoing call with Android. The phone and watch may show a call screen or local call history. No number is dialled. Audio Lab has no phone dialling or Internet permission.
4. Keep Audio Lab visible. Listen for the beep on the watch. When the phone says **Speak now**, talk into the watch for three seconds even if the beep was inaudible. Check for replay on the watch, whether Muse stays visible and the final sample counts.
5. The test hangs up automatically. Stop, leaving the activity, or the notification hang-up button cancels it. If call release is unconfirmed, check the notification and hang up. A 35-second watchdog also requests disconnect.

Version 0.8 leaves routing entirely to Telecom by default for up to 12 seconds of setup. If Android stays on the phone, no sound or recording is attempted there. The optional checkbox allows one delayed switch request if the watch is still uniquely available. If the watch loses its call connection, stop testing and tap the paired Active in Android Bluetooth settings to reconnect. Avoid unpairing.

The result includes a short in-memory timeline, in seconds. HFP is the watch's call connection. "HFP only" means it is connected without an open voice channel. "BT" is a Telecom selection callback. "watch" means it matched the available Active endpoint. "audio up" means the headset voice channel was observed. "hold" starts a two-second stability check with no player or recorder. If the route leaves while the same watch remains available, the app waits up to three seconds for an automatic return. It never requests a second switch. A return requires another full two seconds of stability. "build" and "play" mark player creation and startup. "tone queued" records a write, with no guarantee the tone was audible. "mic" marks the recording request. Route loss after startup stops the test. "end" marks the start of teardown. The last sixteen events are retained on screen. Sampling and callback times indicate observation order only. Brief changes can be missed. Refresh Bluetooth status reads the current connection without placing a call or clearing the result.

Audio Lab posts its ongoing call notification through a private [phone call foreground service](https://developer.android.com/develop/background-work/services/fgs/service-types#phone-call). It starts after Telecom accepts the local call and requests activation only after posting the notification. The service has no microphone or network code. The visible activity still cancels audio on pause. If setup fails, report the stage shown on screen. A notification error occurs before any watch audio test.

The experiment uses the Android 14 [TelecomManager.addCall API](https://developer.android.com/reference/android/telecom/TelecomManager#addCall(android.telecom.CallAttributes,%20java.util.concurrent.Executor,%20android.os.OutcomeReceiver,%20android.telecom.CallControlCallback,%20android.telecom.CallEventCallback)) with a self-managed account. Telecom manages endpoint selection. The app waits for one matching Bluetooth endpoint, Active headset audio and a verified watch output before the tone. It checks both actual ports during capture and replay. Endpoint or port changes abort the test. Only a communication microphone preset is used here. This test cannot establish voice quality over a network.

## Earlier headset experiment (Android 12 and newer)

Tap **Older headset test** to repeat the 0.4 experiment without registering a Telecom call. The recognition checkbox applies only to that test and the manual selection test. The Android 14 Telecom control is hidden on older phones.

## Reading the results

The speaker test plays a brief tone before opening the recorder. "Beep processed" means the Android playback head advanced. Only the listener can confirm physical sound. For the earlier test, clear **Recognition mic preset** to compare the communication preset. No speech recognition service is involved.

The live level is the largest absolute sample in the latest interval. The last result shows total samples (48,000 for three seconds), peak, nonzero count and whether the system reported mute or capture silencing at any check. Zero samples means no data arrived. A full buffer of zeros means the audio path delivered digital silence. Incomplete recordings, muted or silenced input and peaks below 32 skip replay. A nonzero signal alone cannot identify speech. The route counts refresh after the temporary voice channel closes.

## How the earlier headset test works

A connected headset can still have no selectable call route. Classic/dual describes the radio type. LE Audio can remain disconnected for a classic hands-free connection. Neither phone-wide profile status nor the Bluetooth port count identifies a particular watch.

The targeted test requires exactly one connected headset with Active 3 in its Bluetooth name. It checks Android's communication routes, tries communication mode briefly and, if necessary and advertised, requests the headset voice channel using [BluetoothHeadset.startVoiceRecognition](https://developer.android.com/reference/android/bluetooth/BluetoothHeadset#startVoiceRecognition(android.bluetooth.BluetoothDevice)). Audio Lab runs no speech recognizer. It waits up to nine seconds for both the physical audio channel and an identifiable route. A successful request alone does not establish either. The app requests release after every accepted attempt, including cancellation and timeouts.

The targeted test checks route addresses locally, using the Active 3 name if Android hides the address. It declines ambiguous outputs and verifies both actual audio paths before replay. A renamed device or anonymous port may prevent the test. If necessary, temporarily disconnect other headsets without unpairing and repeat. **Test selected route** runs the older manual test on an already selectable device. In that test, matching headset types alone cannot identify the physical microphone if Android hides the address.

The result is a route test. It cannot establish simultaneous speech quality, echo suppression or wearable control. Only consider a live relay after the physical test succeeds.
