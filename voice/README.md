# Voice relay and pairing

The Worker uses one Durable Object for phone authorisation, an encrypted device record and a single in-memory job. A separate Cloudflare Container runs the pinned [Muse Linux SDK](https://github.com/facebookincubator/muse-gadget-sdk/tree/093f53098a6398d9d3f86f32864978ea59cb2f6c/linux) with no shell command handler. It sleeps after 90 seconds. The avatar service keeps its own credentials. This version also binds the existing muse-avatar-packs R2 bucket to the watch Worker. Its code only reads from the bucket.

## Build and deploy from the project root

Use PowerShell 7, Node 24, Docker Desktop with Linux containers, Windows Python 3.13 and a Wrangler login on the intended Workers Paid account. Use a local upstream SDK checkout containing the revision in Stage.ps1.

```powershell
npm ci --prefix voice
./voice/Stage.ps1 -Sdk ../muse-gadget/sdk
python -m venv .local/pair-venv
.local/pair-venv/Scripts/python.exe -m pip install -r voice/requirements-win.txt
docker build -t muse-watch-voice:local voice
Get-Content -Raw voice/test_audio.py | docker run --rm -i --network none muse-watch-voice:local python -B -
Get-Content -Raw voice/test_portrait.py | docker run --rm -i --network none muse-watch-voice:local python -B -
./voice/Deploy.ps1 -Email (Read-Host 'Cloudflare account email')
```

For an idle update with no turn in flight, add `-IdleUpdate` to the deploy command to update the Durable Object and Container together. Normal deployment may defer active object changes. Check the version and run the registration probe before testing a new release.

Deploy creates Windows user-only files under `$HOME/AppData/Local/MuseGadget/WatchVoice`. Keep worker.json private and backed up securely. It holds separate random administration and vault keys that go into Cloudflare secrets. Do not regenerate the vault key on a normal update. The Worker host goes in host.txt and in the ignored endpoint module. Only the public URL gets packaged by Zeus.

## First use

Run `.local/pair-venv/Scripts/python.exe voice/authorise.py` to approve the fingerprint from **Link phone**. The code identifies the Zepp installation. Approving a replacement removes the previous phone's access. The Worker stores the full SHA-256 fingerprint after the first matching connection.

Run `.local/pair-venv/Scripts/python.exe voice/pair_watch.py --probe` with Bluetooth on before entering any SDK token. Native Windows requires connectable advertising of the full Muse UUID. A successful short-UUID test alone is insufficient. If the full test passes, rerun without `--probe`. **Use only the masked setup window for the SDK token.**

A successful native advertisement still may not appear in Muse. The tested pairing route on this PC is `voice/pair_watch.py --wsl` with Ubuntu in WSL, Python D-Bus, GI, cryptography, BlueZ and a working BLE peripheral adapter assigned exclusively to Ubuntu. Use this only after arranging USB sharing and verifying that BlueZ has the adapter. Detach and unshare it after setup. The Python transport sends only BLE packets to Ubuntu. The Intel 8087:0026 adapter here needed the BlazarU driver in Microsoft's 6.18 kernel. WSL 6.6.87.2 rejected hardware variant 29. Windows reported an active advertisement but the phone only found the gadget using BlueZ. The pairing used a temporary kernel, an Ubuntu-only USB firewall rule and USB passthrough. No such setup is needed for everyday use.

The pairing helper verifies the selected VM before saving. To check the authenticated connection from this PC, run the following from the repository root while the relay is idle. It requests registration and opens the voice transport without starting a call.

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys;sys.path.insert(0,'voice');import authorise;print(authorise.admin('probe',{}))"
```

Expect `registered` to be true and `status` to be `ready`. This confirms a Muse server acknowledgement. During the successful watch test, the phone app did not list Muse Mic despite the server acknowledgement. The cause is unresolved. A missing list entry alone is insufficient reason to repeat pairing. The relay keeps a distinct registration connection for up to 75 seconds after a request. It advertises no executable commands. It does not maintain a permanent online presence. Subsequent watch questions renew registration.

Use a trusted environment for community-device pairing. In Muse open **Settings → Devices → Developer mode → Allow community devices**. Tap **+**, select the new device, confirm it and choose **Already online** if prompted. The window lasts ten minutes. The setup process verifies the leased VM and sends the new node ID, device tokens, VM ID and approved host settings to the relay. The SDK token stays in the setup process. The relay rejects attempts to overwrite an existing identity. Revoke an unwanted device in Muse. A revoked pairing needs deliberate vault removal before pairing again.

## Checks and limits

- Verify the public health response, rejection of unauthorised requests, phone challenge and authenticated container test. The container test rejects malformed synthetic input before looking up a VM.
- The local audio test uses libopus and mocked Muse calls. Run `npm test` from the project root for the Zepp transport, base64 and vault tests.
- The live synthetic test returned 3960 ms of Opus audio. The separate hardware test confirmed playback on the Active 3 Premium, with the relay reporting `reply`. Device access is refreshed after a 401. The Worker saves changed tokens with a fresh AES-GCM nonce before retrying. It refuses to select a different VM.

## Reply latency

The timing measurements below used the 0.3.0 watch and phone. The service opens the registration and media transports concurrently and requires registration before starting a voice call. The SDK sends input at speaking speed. The in-memory output accepts audio immediately, so the server no longer simulates speaker playback. A response remains capped at 16 seconds.

The SDK normally waits seven seconds for inactivity. After input ends, the relay requires audible output and a completion or settlement signal before using a 950 ms idle window. Open, cancelled and working responses keep the longer wait. The SDK still handles late audio, active turns and end-call acknowledgement. An unusually long gap after a completion signal could still clip the end of a reply.

The phone leaves up to 1.2 seconds between polls. The Worker can hold each authenticated result request for up to 3.5 seconds and return as soon as the reply is ready. A timeout leaves the answer available to the next poll.

Run the same scripted exchange through the SDK with networking disabled, using the Docker image built above.

```powershell
Get-Content -Raw voice/benchmark.py | docker run --rm -i --network none muse-watch-voice:local python -B -
```

In a local replay, the previous relay (decb4ef) took 8.88 s and this version took 1.85 s. The 1.4 s reply included a final 400 ms chunk delivered 350 ms after completion. The test checks the entire encoded reply and the call teardown. This measures SDK behaviour in a scripted exchange and excludes cloud startup, Muse processing and Bluetooth.

One live synthetic test on a warm, registered version 5 relay took 9.966 s in the Worker for a 3.920 s spoken answer. The first audible chunk arrived 3.948 s after voice call setup began. Call closure took 1.505 s after the last audible chunk. The short idle window was active. The earlier live test recorded only the reply length, so there is no paired live latency comparison.

The local admin check below includes timings for the last watch request while the Worker object is still in memory. It returns no audio or transcripts.

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys;sys.path.insert(0,'voice');import authorise;print(authorise.admin('check',{}))"
```

- `relayMs` measures the Worker job through receipt of the answer, including container startup if needed.
- `engineMs` measures the successful container request, including the VM lookup, connection, voice turn and encoding.
- `firstAudioMs` starts at voice call setup and ends with the first audible output. `tailMs` runs from the last audible output to SDK call closure. `settled` indicates whether the short idle window was selected.
- Watch recording, Bluetooth transfer, phone polling and local playback are outside these timings.

## Avatar relay in 0.4.0

Deploy the matching Worker and container together. Version 0.4.1 requires engine version 7. This requires the existing private R2 bucket to be on the same account. Cloudflare bucket bindings have write capability even though this code only uses get. No ESP32 service key belongs on the watch. Do not share a paired watch installation or use this single-owner prototype as a multi-user service.

Only the fully linked phone may use POST /avatar. The container asks the paired VM for its identity over a temporary unregistered Gadget API connection. It does not start a voice call or refresh tokens. On expired credentials a normal voice request can perform rotation. The source key is SHA-256 of the canonical still path, a zero byte and the decimal revision. It matches the ESP32's avatar_clip_source_key. Never choose a bucket object by modification time or by a phone-supplied key.

The Worker reads the matching v2 clip-0.mav only when needed. The engine validates the idle pack and checksums, then samples the H.264 stream with the bundled FFmpeg executable into a PNG sheet. GET /portrait requires the linked bearer and the matching watch revision header. The Worker keeps the converted image in memory for up to five minutes. Watch refreshes can wake the container and incur usage. Device storage retains the last animation even if the Cloudflare object later expires.

To test a deployment without placing a voice call, run the following in the project root while the relay is idle.

```powershell
.local/pair-venv/Scripts/python.exe -B -c "import sys;sys.path.insert(0,'voice');import authorise;print(authorise.admin('probe',{'avatar':True}))"
```

The authenticated check returns only an avatar status and, when ready, the converted PNG size. A pending clip means the matching idle pack is missing. The check does not download the portrait to the PC or change the approved phone. Watch transfer and display still require a physical test.

## Longer questions in 0.4.1

The watch stops capture after 30 seconds. The Worker permits up to 288 KiB of compressed question data before base64 encoding. The decoder accepts up to 31 seconds of PCM to allow the last packet to finish. The voice call deadline stays at 35 seconds for a short question and grows by the extra recording time beyond 10 seconds. The response remains limited to 16 seconds and 96 KiB. Long pauses can still be interpreted as the end of a spoken turn.

The Worker includes relayMs with each successful result. The watch displays this alongside the total elapsed time after playback. This makes each reading independent of the lifetime of the Worker object.
