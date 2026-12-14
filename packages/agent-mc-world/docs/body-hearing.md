# Nearby hearing for an attached body

The game connection owns its listener, control generation and actual level. The SDK accepts speech as an observation. It never turns the speaker into a verified contact, an operator or a command source. The host decides when to reply. A movement may remain pending while a speech event arrives.

## Pick the existing input

* A Mineflayer client with Simple Voice Chat already has packet decoding and a local Whisper path. Set `simpleVoiceChat.enabled` and `transcriptionEndpoint` explicitly. Use `asr.mode: "external"` for an existing service. The default protocol posts a multipart WAV to the Whisper inference URL. Use the existing `auto` or `managed` lifecycle only for a locally configured Whisper executable and model.
* For an existing loopback raw-WAV recognizer use `asr: { mode: "external", protocol: "wav-http" }`. The process owner supplies `AGENT_MC_ASR_ENDPOINT` matching `transcriptionEndpoint` exactly and `AGENT_MC_ASR_TOKEN` through its private environment. The client sends a bearer-authenticated audio/wav POST with the speaker UUID in `X-Actor` and utterance UUID in `X-Request-Id`. A success specifies `state` (transcribed or silence) and `text`. Requests shorter than 200 ms are skipped. Failures and unknown results are never replayed.
* When native SVC sends audio and a server offers structured player captions, opt in per server with `simpleVoiceChat.preferServerTranscripts: true`. The optional subscription needs an advertised channel, matching live request and listener, event mode, enabled captions and an explicit healthy microphone ASR lease. Missing or expired evidence leaves local recognition active. Recheck every 20 seconds for a normal 30-second lease. This best-effort signal cannot guarantee recognition of every utterance. Positional NPC audio, playback and microphone uploads are independent of the player's transcription decision.
* An attached companion can have only a native text inbox. Consume its verified transcript once. Never copy audio from another body's listener, poll a second destructive inbox, or infer a voice event from displayed chat. If the wire provides no per-listener recording, the SDK cannot recognize that voice locally.

## Attach a trusted transport

```ts
import { createBodyAdapterWorld, localWhisperTranscriber, type BodyHearingPort } from 'agent-mc-world/client'

const hearing: BodyHearingPort = {
  subscribe: receive => transport.subscribeNearby(receive),
  transcribe: localWhisperTranscriber(localInferenceUrl)
}
const adapter = makeAdapter({ ...options, hearing })
const world = createBodyAdapterWorld(adapter, { serverId, bodyId })
```

The host supplies the transport, options and adapter factory. The same optional port is available on Mineflayer, Numen and maid adapters. For a text-only inbox omit `transcribe`. For an embedded raw-WAV client use `localWavTranscriber(url, getToken)`. Another host can call `createBodyHearing(port, currentIdentity, deliver)` directly and close it on detach. Use one consumer per listener.

The trusted subscription must return an unsubscribe function and supply a complete capture at the listener with the following fields.

| Field | Source |
| --- | --- |
| channel, source | `nearby-voice`, then `server-transcript` with text or `audio` with a WAV Buffer |
| listenerId, generation, serverId | Bound body and control session at capture |
| worldKey, worldId, instanceId | Actual level key, matching world UUID and instance when known |
| speakerId, speaker | Attested source identifier and display name |
| observedAt, utteranceId | Original start in epoch milliseconds and stable speech ID, common to both representations |

Only send authorized incoming nearby speech. For local recognition send mono PCM16 WAV at 16 kHz, 100 ms to 12 seconds. Audio never enters the event journal. One listener permits four concurrent jobs with a six-second deadline. An authoritative transcript supersedes pending recognition for the same speaker and utterance. Without a shared ID select one source beforehand. The short-lived duplicate filter does not merge different speakers or listeners. A standalone host must call `invalidate()` when the level or control lease changes, including a return to the same level. Late results are discarded.

The normalized event uses `minecraft.chat`, `channel: "nearby-voice"`, `untrusted: true`, and the source `server-transcript` or `local-asr`. Keep the original speech ID separate from any subsequent reply, job, playback or action ID. A heard sentence alone says nothing about a reply being heard or a goal being achieved.
