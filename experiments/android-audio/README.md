# Muse Audio Lab

This independent Android 12+ experiment checks whether the Active 3 Premium can use its Bluetooth calling microphone and speaker while the Muse mini app stays visible. It does not connect to Muse, Zepp APIs or Cloudflare. The app requests microphone, nearby devices and audio routing permissions. It has no network permission.

Build locally from PowerShell 7 with the Android 36 platform, build tools 36.1.0 and Java 21 using `./Build.ps1`. The local debug APK and disposable development signing identity go under the ignored build directory. Use only for personal testing.

1. Enable Bluetooth calls in Zepp for the Active. Finish any current call and disconnect other headsets. Keep the phone in the foreground and open Muse on the watch.
2. In Audio Lab tap **Find Bluetooth devices**, grant access and select the watch. Check the name before starting. Set a comfortable voice volume on the phone.
3. Tap **Test watch audio**. Move the phone away and speak into the watch for three seconds when prompted. Keep the phone screen open. The app requests a communication route and verifies the active Bluetooth input and output. It keeps both audio streams open while playing the phrase back once. Stop or leaving the app cancels the test.
4. Check the phrase is audible on the watch, the phone speaker stays quiet and the Muse watch face stays visible. A system call screen taking over is an important result. If Android hides the input address, matching headset type alone cannot identify the physical microphone. Repeat with the phone across the room.

The result is a route test. It cannot establish simultaneous speech quality, echo suppression or wearable control. Only consider a live relay after the physical test succeeds.
