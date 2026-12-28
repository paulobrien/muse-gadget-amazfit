# Muse watch backlog

## Active 3 Premium 0.7.0

- [x] Document [native voice trade-offs and offline studies](docs/native-voice-study.md).
- [ ] Compare count-to-ten controls with long uploads and lookup handoffs separately. Measure Stop to playback and time waiting for the next closed file.
- [x] Prototype post-Stop lookup overlap and adaptive playback in [0.7.1](docs/streaming.md).
- [ ] Verify lookup reuse, test cancelling during upload and compare playback gaps on Active hardware.
- [ ] Probe consecutive player preparation with two generated files on the Active.

- [ ] Complete the [voice acceptance checks](docs/streaming.md) on the Active first. Compare heard gaps and the final word with 0.6.1.
- [ ] Verify repeated live microphone prefix matches before prototyping in-memory phone staging.
- [x] Park [Android Audio Lab](experiments/android-audio/README.md) after the 0.8 route loss. Keep the native Zepp path as the priority.
- [ ] Repeat the audio checks on Bip Max after the Active trial.

## Earlier test baseline 0.5.12

Freeze new user-facing features on the Active 3 Premium while testing. Prioritise reproducible failures, pairing and release preparation. Record the app version, watch model, Zepp version, phone OS, steps, expected result and actual result. Keep recordings, artwork, credentials and pairing codes out of issues.

- [ ] Start a timed avatar check and close Muse. Change to an unseen outfit, leave the phone connected and wait 12 minutes. Capture timerSet, timerFired, retry and lookup events. Check that delayed timers trigger one request, later retries retain their deadlines and completed files stay cached.
- [ ] Open Muse within an hour. Compare preview send time with the previous 991 ms result. Check the watch receipt and the later full animation. Repeat while a breathing portrait upgrades to a full animation.
- [ ] Test a single turn, a long multipart answer, replay, follow-up, interruption and Bluetooth loss. Verify microphone release and that the next turn works.
- [ ] Check battery use overnight with hourly checks enabled. Record background retry counts and paid container time before changing the schedule.

## Pairing and Bip Max

- [x] Establish an isolated test installation with its own Zepp app ID, relay, storage and authorisation. Ensure an unsuccessful test cannot revoke or replace the working phone or gadget identity.
- [x] Add a separate Bip Max target. [Zepp lists](https://docs.zepp.com/docs/reference/related-resources/device-list/) device source 11206915, API level 4.4 and a 432 × 514 screen.
- [x] On Bip Max 0.5.13, verify the microphone, transfer to the phone and relay, and audible reply on the watch.
- [ ] Check all screen states, touch, replay, follow-up, avatar downloads, hourly alarms and interrupted transfers on Bip Max.
- [x] Document the [two approvals](docs/bip-max.md) separately. Link the Zepp phone to its relay, then register the relay as a Muse gadget.
- [x] Complete both approvals with the physical Bip Max. Confirm the relay saved both, hear a reply and restore Windows Bluetooth. Document the [BlueZ fallback and HONOR recovery](docs/windows-bluetooth.md).
- [ ] Replace the generic Check setup error with separate connection, advertising and registration guidance. Offer an explicit BlueZ option with a preflight and cleanup reminder.
- [ ] Investigate an officially supported one-phone registration path. Keep the current desktop method available during evaluation. Test with a fresh account and no previously paired gadget.
- [ ] Cover expired codes, missing Bluetooth permissions, interrupted registration, reinstall, phone replacement, disconnect and revocation. Confirm the user can recover without revealing a token or overwriting an active pairing.

## One Muse app and self-hosted setup

Follow the [hosted installation guide](docs/public-install.md). Keep both working previews until migration has passed on hardware.

- [x] Build Muse 0.6.0 with both device targets, the original Active app ID and separate companion/settings profiles.
- [ ] Confirm the native Bip avatar crop and volume gesture on hardware. Explore larger individually rendered frames without scaling the entire sheet. Check that the original Active and Lab installs still work.
- [x] Add Zepp relay settings, a credential-free health check and explicit approval of a second Bip companion.
- [ ] Test the phone settings lifecycle on both watches. Investigate safe relay changes after linking, including credentials, cached avatars and in-flight audio.
- [ ] Investigate missing Muse Devices entries while registered and after idle. Both relays currently report the same Active model label and hold registration for around 75 seconds. Check model metadata and compare against an officially listed gadget before changing identities.
- [x] Package the isolated voice template, pinned SDK staging and Windows setup. Check the container and Wrangler dry run in a clean directory.
- [ ] Verify Workers Builds, Durable Objects, private R2 expiry and upgrades on a fresh paid account. Migrate the legacy container scheduling mode once validated.
- [x] Match the deployment key and compare phone codes for either model. Exercise the setup routes offline.
- [ ] Test phone replacement and design recovery for a lost key without weakening owner approval.

## Before a public release

- [x] Run the watch tests and package checks from a clean Git export with cached dependencies and dummy endpoint modules. Both Active 0.5.12 and Bip Max 0.5.13 passed.
- [ ] Test a first-time owner installation. Exercise pinned SDK staging, private R2 setup, relay deployment, endpoint generation, preview upload and pairing with a separate account.
- [ ] Provide a safe configuration example for an independent Worker, private bucket, expiry policy, app ID and vendor. Check ownership before a deployment can replace an existing installation.
- [ ] Review the licence, upstream SDK attribution, name, icon and bundled artwork. Replace any asset lacking distribution permission.
- [ ] Explain what crosses the watch, phone, Cloudflare and Muse. Cover recording deletion, cache expiry, diagnostic retention, paid services and how to revoke access.
- [ ] Audit the final Git history, build outputs, screenshots and source bundled with a preview. Exclude private endpoints, credentials, personal media, local settings and QR links.
- [ ] Test onboarding from the published instructions with a new user. Verify that no step requires the maintainer's account or infrastructure.

## Parked until testing provides a reason

- [ ] Consider watch-side retry alarms only if phone timing reports show repeated missed checks. Measure battery impact first.
- [ ] Revisit voice notes, automatic speech detection and direct Bluetooth transport when platform support is established.
