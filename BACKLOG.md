# Muse watch backlog

## Test baseline • 0.5.12

Freeze new user-facing features on the Active 3 Premium while testing. Prioritise reproducible failures, pairing and release preparation. Record the app version, watch model, Zepp version, phone OS, steps, expected result and actual result. Keep recordings, artwork, credentials and pairing codes out of issues.

- [ ] Start a timed avatar check and close Muse. Change to an unseen outfit, leave the phone connected and wait 12 minutes. Capture timerSet, timerFired, retry and lookup events. Check that delayed timers trigger one request, later retries retain their deadlines and completed files stay cached.
- [ ] Open Muse within an hour. Compare preview send time with the previous 991 ms result. Check the watch receipt and the later full animation. Repeat while a breathing portrait upgrades to a full animation.
- [ ] Test a single turn, a long multipart answer, replay, follow-up, interruption and Bluetooth loss. Verify microphone release and that the next turn works.
- [ ] Check battery use overnight with hourly checks enabled. Record background retry counts and paid container time before changing the schedule.

## Pairing and Bip Max

- [x] Establish an isolated test installation with its own Zepp app ID, relay, storage and authorisation. Ensure an unsuccessful test cannot revoke or replace the working phone or gadget identity.
- [x] Add a separate Bip Max target. [Zepp lists](https://docs.zepp.com/docs/reference/related-resources/device-list/) device source 11206915, API level 4.4 and a 432 × 514 screen.
- [ ] Verify layout, microphone, playback, transfer and alarm behaviour on hardware before promising compatibility.
- [x] Document the [two approvals](docs/bip-max.md) separately. Link the Zepp phone to its relay, then register the relay as a Muse gadget.
- [ ] Test the two-step wizard on the physical Bip Max and refine any unclear recovery steps.
- [ ] Investigate an officially supported one-phone registration path. Keep the current desktop method available during evaluation. Test with a fresh account and no previously paired gadget.
- [ ] Cover expired codes, missing Bluetooth permissions, interrupted registration, reinstall, phone replacement, disconnect and revocation. Confirm the user can recover without revealing a token or overwriting an active pairing.

## Before a public release

- [ ] Run a clean install from the watch repo alone. Exercise pinned SDK staging, tests, private R2 setup, relay deployment, endpoint generation and QR packaging with a separate test account.
- [ ] Provide a safe configuration example for an independent Worker, private bucket, expiry policy, app ID and vendor. Check ownership before a deployment can replace an existing installation.
- [ ] Review the licence, upstream SDK attribution, name, icon and bundled artwork. Replace any asset lacking distribution permission.
- [ ] Explain what crosses the watch, phone, Cloudflare and Muse. Cover recording deletion, cache expiry, diagnostic retention, paid services and how to revoke access.
- [ ] Audit the final Git history, build outputs, screenshots and source bundled with a preview. Exclude private endpoints, credentials, personal media, local settings and QR links.
- [ ] Test onboarding from the published instructions with a new user. Verify that no step requires the maintainer's account or infrastructure.

## Parked until testing provides a reason

- [ ] Consider watch-side retry alarms only if phone timing reports show repeated missed checks. Measure battery impact first.
- [ ] Revisit voice notes, automatic speech detection and direct Bluetooth transport when platform support is established.
