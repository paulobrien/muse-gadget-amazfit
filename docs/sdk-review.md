# Muse SDK review for the Amazfit watch

Reviewed 17 December 2026 against [upstream 69613351](https://github.com/facebookincubator/muse-gadget-sdk/commit/696133513f438cd70c69a8676af26d0de65d5845). The staged Linux voice_call.py matches that revision byte for byte. The relay still uses its original pinned SDK. The comparisons below use synthetic input, with no live Muse traffic.

## Conversation continuity

Through 0.4.32 the voice relay admits one call per recording. It can reuse the registered control connection. It still pays for a new media connection and a new voice admission on every question. **Speak** after an answer is a shortcut for making the next recording. The app cannot promise that Muse remembers the previous answer.

The [Linux voice guide](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/README.md#realtime-voice-wav-first) distinguishes a conversation thread from a live session. An admitted thread ID can be supplied to a fresh call. A session ID cannot resume the old call. The offline test in [test_delivery.py](../voice/test_delivery.py) checks that two different calls can target the same synthetic thread and that both close cleanly. An [upstream hardware report](https://github.com/facebookincubator/muse-gadget-sdk/issues/598#issuecomment-7720098848) describes a routed call that never received an answer. Do not silently retry a submitted question on a different thread.

### Conversation Mode in 0.5.0

Engine 28 implements a short opt-in conversation, with one tap per new recording. In the second offline test, the SDK accepted two synthetic questions on one admission, delivered two replies and acknowledged one end-call. The simulated provider chose the turn boundaries. Real Muse behaviour, interruptions, timing savings and cost still need validation.

1. Give the authenticated phone an opaque, short-lived conversation handle. Keep call state in the relay process and tie the handle to the linked phone. Keep it out of logs, storage and timing reports.
2. Run a single [VoiceCall](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/voice_call.py#L319-L350) with a bounded input queue. Keep its input iterator alive. After EOF, the SDK [supplies silence permanently](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/voice_call.py#L935-L968). While waiting, provide paced silence or suspend the source when appropriate. Keep the SDK's input gating and automatic endpointing.
3. Finish each reply file independently of ending the entire call. Wait for a watch playback-complete message before starting an initial 12-second answer window. BLE delivery and playback may outlast the relay audio by many seconds. Keep the microphone off unless the wearer taps **Speak**.
4. On **Speak**, reserve the session for the recording and upload. Start a fresh turn sequence and preserve the currently verified file ordering. If the call has already ended, tell the user before sending a context-dependent reply. Never auto-resubmit.
5. Close on **Done**, app exit, expiry, interruption or loss of the linked phone. Enforce an independent overall deadline that works even when the watch disappears. Keep the current single-turn flow available.
6. Measure the second turn's start delay, interruptions, successful answers, extra paid container seconds and whether Muse retains a synthetic fact. No real approvals, side effects or account changes in a context test.

## Other opportunities

| Priority | Watch experience | SDK support and next check |
| --- | --- | --- |
| High | Tap Speak while Muse is still talking | [Barge-in](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/voice_call.py#L819-L844) fences further audio and requests cancellation. The watch must also discard buffered files and ignore late packets. Never imply a remote action was undone. |
| High | Explain a rejected utterance | [InputSuppressed](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/README.md#L216-L219) is an explicit signal. Offer a fresh recording when it occurs. A timeout alone does not establish suppression. |
| Deferred for screen size | Silent replies and captions | [Transcript events](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/voice_call.py#L147-L190) could support an opt-in text view. Send only the current response, clear on interruption or exit and avoid displaying private text automatically. Audio offsets do not provide word-by-word timestamps. |
| Medium | A waiting pose while Muse invites a reply | The [ESP32 pack](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/esp32/components/muse/muse_avatar_pack.h) includes waiting, working, making, waking, idle and celebration. Version 0.5.0 adds a separately cached working and waiting sheet when both clips are available. |
| Medium | Short answers in a dedicated watch conversation | [Voice notes](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/link_client.py#L453-L473) support session targeting and the wearable hint. Compare response quality and latency with the live voice path. Do not add that hint to [realtime admission](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/voice_call.py#L419-L437), where it can suppress speech. |
| Before wider rollout | Avoid re-pairing after an interrupted token refresh | [PR 832](https://github.com/facebookincubator/muse-gadget-sdk/pull/832) describes the lost-response case. Test the watch relay's separate encrypted rotation flow with synthetic credentials and an interrupted write. |
| Monitor | Watch commands during voice calls | [PR 812](https://github.com/facebookincubator/muse-gadget-sdk/pull/812) proposes registering commands on the voice connection. The current relay separates control and media and declines remote commands. Evaluate only with a narrow allowlist and explicit wearer consent. |

The [Linux pairing service](https://github.com/facebookincubator/muse-gadget-sdk/blob/69613351/linux/src/musegadget/ble_server.py) advertises a GATT peripheral. The [Zepp BLE central API](https://docs.zepp.com/docs/guides/framework/device/ble-central/) covers the other role. I found no documented replacement in this review that would let the watch take over that pairing flow directly.
