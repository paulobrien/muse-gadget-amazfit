# Hosting and recovery

Start with the [installation steps](../README.md#install-and-test). The [Deploy to Cloudflare button](https://developers.cloudflare.com/workers/platform/deploy-buttons/) copies the [voice directory](../voice/README.md) into a new Git repository. Keep the full watch checkout on the PC for Zepp previews. The button does not install a mini app, create a Zepp login or approve Muse on your behalf.

## Verify the deployment

- In Workers & Pages, open your new Worker. Check the production URL and the latest build. The Worker should have `ROOM` and `ENGINE` Durable Object bindings, a single `Voice` [container](https://developers.cloudflare.com/containers/guides/deploy/) and a private `PACKS` bucket. The defaults are `muse-watch-relay` and `muse-watch-relay-art`. Use fresh resources for a new owner.
- If you missed the secret prompt, go to **Settings → Variables and Secrets**, add a **Secret** named `RELAY_KEYS` with the original 128 characters from setup and deploy the change. Use a Worker runtime secret. Keep it out of Git, plain-text variables, build logs and Zepp.
- Open the production HTTPS `workers.dev` address in a browser. A 503 with **Relay setup incomplete** means the key or a binding is missing or invalid. A working landing page checks the configuration. The first voice request also tests the container and Muse connection.
- Set an [R2 lifecycle rule](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) on the private bucket for the prefix `v1/idle/` with deletion after 30 days. Check the prefix before saving. It applies to those objects only. Keep public access off.
- The wizard checks the public `/health` fingerprint against the saved key before sending an administrative request. This catches a mistyped address. Verify that you control the Worker in your own dashboard. Use the bare production URL without a path, query, credentials or redirect.

## Keys and data

| Value | Where it belongs |
| --- | --- |
| Relay setup key | Password manager, masked desktop tool and Cloudflare Worker secret. Its first half authorises administration. Its second half encrypts the device record. |
| Worker URL | Your own desktop tool and the model's Zepp settings. Anyone who knows the URL can reach the public health endpoint. |
| 12-character code | Compare on watch and PC only, during an owner-initiated five-minute window. |
| Muse SDK token | Masked Windows prompt during Bluetooth setup. The relay receives the resulting gadget credentials. |

The approved phone keeps a credential for that host. The relay stores its fingerprint and the encrypted Muse device record in the Room Durable Object. Audio and responses pass through the relay in memory. The relay retains numeric turn timing and avatar event summaries separately from artwork. See [timing fields](relay.md#private-timing-report). Cloudflare account administrators control the code and secrets. Treat access to the account and connected build repository as privileged. Protect the clipboard when copying the setup key.

## Resume, update or retire

Reopen `.\voice\Setup.cmd` with the **original** key and production URL to resume an interrupted setup. A phone approval survives a failed Bluetooth attempt. The [Bluetooth guide](windows-bluetooth.md) covers the Ubuntu fallback. If a phone already owns the link, the wizard will not silently replace it. There is no automatic key recovery or phone transfer.

For watch updates, use the same model and app ID and install a fresh preview over the existing app. For relay updates, review the changes in the project's `voice/` directory before bringing them into the root of your connected copy. Keep the Worker name, Durable Object migrations, bucket and secret intact. Deploy while idle. A new deployment can interrupt a call. Older `Deploy.ps1` installations should continue using the [manual profiles](setup.md).

If you lose a phone or suspect compromise, disable public access to the Worker, including any routes, and stop its automated deployments. Revoke the gadget from Muse where available. Removing the app alone leaves the relay active. If retiring the deployment, remove its dedicated Worker, container and stored objects after checking for shared resources. Review billing and remove any remaining private R2 artwork. A new key cannot decrypt an existing pairing. Use a fresh deployment and repeat both approvals if the key is lost.

## Test the template

Use Node 24, Git, PowerShell 7, Docker with Linux containers and Python 3.13. From the full project root, run the following with a clean checkout. The tests use synthetic data. Staging fetches the pinned SDK and Docker downloads build dependencies.

```powershell
npm ci --prefix voice
npm test
py -3.13 -m venv .local/pair-venv
.local/pair-venv/Scripts/python.exe -m pip install -r voice/requirements-win.txt
./voice/Stage.ps1
.local/pair-venv/Scripts/python.exe -B -m unittest discover -s voice -p test_relay_setup.py
.local/pair-venv/Scripts/python.exe -B -m unittest discover -s voice -p test_bip.py
.local/pair-venv/Scripts/python.exe -B -m unittest discover -s voice -p test_pair.py
Push-Location voice
try {
    ./node_modules/.bin/wrangler.cmd deploy --dry-run --outdir .local/dry-run
    docker build -t muse-watch-test:local .
    Get-Content -Raw test_audio.py | docker run --rm --network none -i muse-watch-test:local python -B -
    Get-Content -Raw test_portrait.py | docker run --rm --network none -i muse-watch-test:local python -B -
    Get-Content -Raw test_stream.py | docker run --rm --network none -i muse-watch-test:local python -B -
} finally {
    Pop-Location
}
```

For release testing, repeat the dry run using just the versioned contents of `voice/` in a new folder. Wrangler warns about the legacy container scheduling policy in this configuration. Recheck the supported migration before upgrading Wrangler. A local dry run verifies packaging only. The [release checklist](../BACKLOG.md) tracks the remaining hosted build, expiry, upgrade and independent pairing tests.
