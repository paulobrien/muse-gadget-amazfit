# Muse for Amazfit relay

This directory is the self-contained source for a single-owner Cloudflare deployment. The [watch installer and full setup instructions](https://github.com/paulobrien/muse-gadget-amazfit#install-and-test) live in the main project. Cloudflare copies only the relay when you use the button.

**Status** · Community preview. A fresh deployment with the setup wizard still needs end-to-end testing. Hosting can incur charges. [Privacy and removal](https://github.com/paulobrien/muse-gadget-amazfit#privacy-and-data) cover the data you need to manage.

## Get started

1. Check that you have [Workers Paid](https://developers.cloudflare.com/containers/platform/pricing/), Containers and R2. Set up one new deployment per watch.
2. Run `Setup.cmd` here on Windows with Git, PowerShell 7 and Python 3.13 with Tk and the launcher. Generate one key, copy it to your password manager, then choose **Open Deploy to Cloudflare**.
3. Create a fresh private bucket and set the Worker secret `RELAY_KEYS` to that key. Never commit it. Use the original value on every update. Apply a 30-day expiry to `v1/idle/`.
4. Check that the production Worker URL shows **Your relay is running**. Paste the same address into the setup window and the Muse settings in Zepp. Complete the phone code comparison and Bluetooth approval in the [pairing guide](https://github.com/paulobrien/muse-gadget-amazfit#4-link-zepp-to-the-relay).

`wrangler.jsonc` deploys `hosted.js`. Wrangler stages the pinned SDK using `stage-sdk.mjs` before building the container. The other two configurations and `Deploy.ps1` are for existing manual deployments. Keep those separate.

[Hosting and recovery](https://github.com/paulobrien/muse-gadget-amazfit/blob/main/docs/public-install.md) · [Technical notes](https://github.com/paulobrien/muse-gadget-amazfit/blob/main/docs/relay.md) · [Apache-2.0](LICENSE) · [Attribution](NOTICE)
