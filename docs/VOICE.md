# Voice (Kokoro or ElevenLabs)

Cheif and Gale speak through one speech service started by the hub (`socket-server.mjs`, code in `lib/voice/`). Audio plays in an OBS browser source at `/voice`.

## Engines

`VOICE_ENGINE=kokoro|elevenlabs` (default `kokoro`).

- **kokoro** (default): Kokoro-82M on the local CPU, free, no API key, no GPU. The hub calls a small local service (`voice/kokoro/server.py`, kokoro-onnx 0.6.1 with the Kokoro v1.0 ONNX weights; espeak-ng is bundled) at `KOKORO_URL` (default `http://127.0.0.1:8880`). Run it in Docker: `npm run kokoro:up` (compose service `kokoro`, published on 127.0.0.1 only, `restart: unless-stopped`); `npm run kokoro:logs` shows each line's synth time and real-time factor. `ELEVENLABS_API_KEY` is never needed or read. There is no character limit: usage is counted for `voice.status` but never warns or switches to dry-run. Each sentence is a WAV; while one sentence plays the next is already being made (prefetch), so a line has no gaps between sentences. The first sentence of each line still waits for its synthesis (about 0.6 × its length on a small CPU).
  - Cheif: `am_michael`, speed 1.25, `en-us`. Gale: `am_puck`, speed 0.95, `en-us` (American; replaced `bm_fable`). Set in `KOKORO_VOICES`, `lib/voice/voices.mjs`.
  - Without Docker: a Python 3.12 venv with `pip install -r voice/kokoro/requirements.txt`, the two model files in `voice/kokoro/models/` (`kokoro-v1.0.onnx`, `voices-v1.0.bin` from the kokoro-onnx release `model-files-v1.0`), then `python voice/kokoro/server.py`.
  - Licences: Kokoro-82M weights Apache-2.0, kokoro-onnx MIT.
- **elevenlabs**: as before. `ELEVENLABS_API_KEY` (never committed, never logged), `ELEVENLABS_MONTHLY_CHAR_LIMIT` (default 10000). Voices: Cheif `TYucshyLklU84kAI7dX5`, Gale `I4Pai6dY4ob1YdhWpAac`, model `eleven_flash_v2_5` (override with `ELEVENLABS_MODEL_ID`), output `mp3_44100_128`. No prefetch, so ElevenLabs never bills a sentence a cut drops.

## Setup

`.env`:

- `VOICE_ENGINE`, `KOKORO_URL` (above).
- `VOICE_MODE=off|dry-run|live` (default `dry-run`). Dry-run does everything except make speech: it logs the text and character count and plays a short silent clip, and `/voice` sends a speech-like level so the ring still moves.
- `VOICE_ON_AIR=cheif|gale` (default `cheif`): who is on air when the hub starts.

Add a Browser source in OBS pointing at `http://localhost:3001/voice` with "Control audio via OBS" on.

## How a line is spoken

1. A presenter calls its `speak { text, priority? }` tool. The speaker is fixed by which agent calls it. The tool sends the hub `voice.speak` with the agent key.
2. The hub checks the on-air rule: only the presenter on air may speak, otherwise `409`. An urgent line from Gale is refused with `403` ("Only Cheif reads warnings"). Then the speak guard checks the line against the NWS fact sheets on the sync clock (places, zones, times, detection, counts, and geography: a county given the wrong state, a warning read without its county's state when that is ambiguous); a blocked line is `422` with the reasons and nothing is spoken (docs/SHOW-RUNNER.md, "Speak guard").
3. The text is normalised for speech (units-and-times skill): "4:45 PM CST" → "four forty-five PM Central", "mph" → "miles per hour", "55°F" → "fifty-five degrees", "Ferris Co." → "Ferris County". "Cheif" is sent to the engine as "Chief" (both engines read "Cheif" as "chafe"); the on-screen spelling stays "Cheif". Both versions are logged.
4. One FIFO queue, one speaker at a time, so Cheif and Gale never talk over each other. An urgent line (Cheif only) cuts the current line at its next sentence end and goes first; the rest of the cut line is dropped and reported as `voice.cut`. Urgent lines are ordered by the severity of their alert (`alertId` gives the fact sheet's rank: tornado emergency, tornado warning, severe thunderstorm warning...), then by arrival. A newer line about the same alert replaces an older one that has not started (`voice.dropped`). A handoff line from the show runner (admin) goes to the front. Just before a line about an alert plays, the guard checks it again on the sync clock and the safe template replaces it if it no longer passes (`voice.replaced`).
5. Each sentence is made by the engine (Kokoro: `POST {KOKORO_URL}/synthesize`, WAV; ElevenLabs: `POST /v1/text-to-speech/{voice_id}/stream`, MP3) and sent to `/voice` as `voice:audio`. `/voice` plays it, runs a Web Audio analyser and sends `voice:level` (0-1, about 30 a second) with the speaker; the hub rebroadcasts it as `voice.level`. When a clip ends, `/voice` sends `voice:played` and the next one starts.

## Who is on air

Agent Mode had no on-air flag, so the hub now keeps one. The local operator sets it with `voice:set-on-air` on the default Socket.io namespace (`"cheif"`, `"gale"` or `null`), or an admin sends `voice.onAir { speaker }`. Changes broadcast `voice.onAir`. The Agent Mode freeze switch (`423`) also stops `voice.speak`, like every agent command.

## Usage guard (ElevenLabs only)

Characters are counted per calendar month (UTC) in `.voice-usage.json` (git-ignored). At 90% of `ELEVENLABS_MONTHLY_CHAR_LIMIT` the hub logs and emits `voice.warning`. At 100% it switches to dry-run and emits `voice.mode` with the reason. In live mode it also reads the real usage from `GET /v1/user/subscription` at startup and goes to dry-run if the subscription is used up.

## Errors

When the Kokoro service is down the hub says so at startup (live mode) and each line fails fast with `voice.error` status 503 ("Start it: docker compose up -d kokoro"); the next line tries again. On 401, 429 or 5xx from ElevenLabs (or an error from Kokoro) the hub logs, emits `voice.error { id, speaker, status, error }` and drops that line. It never retries in a loop or switches voices.

## Commands and events

| Command | Who | What |
|---|---|---|
| `voice.speak { speaker, text, priority?, id?, alertId?, takeTab? }` | agent key | Queue a line after the speak guard (200, 400, 403, 409, 422). `takeTab` takes that tab live when the line starts |
| `voice.template { alertId, speaker? }` | agent key | Read the safe template built from an alert's fact sheet |
| `voice.status` | agent key | `{ mode, modeReason, engine, onAir, current, queue, usage }` |
| `voice.stop` | admin key | Stop now and clear the queue |
| `voice.onAir { speaker }` | admin key | Set who is on air |

The local operator page (`/controls`) uses the hub's default namespace, like
Agent Mode and the freeze switch: `voice:get-status`, `voice:set-on-air`
(`null` = nobody on air, which mutes the presenters) and `voice:stop-all`
(same as `voice.stop`: stop now and clear the queue).

Events (default namespace and `/agent` as `agent.event`): `voice.queued`, `voice.started`, `voice.done`, `voice.cut`, `voice.error`, `voice.warning`, `voice.mode`, `voice.stopped`, `voice.onAir`; `voice.level` on both namespaces. `voice.queued` carries `words` and `estMs` (a speech-length estimate), and `voice.sentence` (`id`, `index`, `of`, `durationMs` of the sentence about to play, `restEstMs` for the rest of the line) feeds the show runner's look-ahead buffer (docs/SHOW-RUNNER.md, "Continuous talk"). Two `handoff` (front) lines keep their order: Gale's handoff line, then Cheif's bridge.

## Ring

`useVoiceLevel(speaker)` in `lib/voice/useVoiceLevel.ts` returns the live level (0-1) for Cheif or Gale, for the crew overlay's outline ring. The crew overlay isn't in this repo yet; this hook is the stub it will use.

## Tests

- `npm run test:voice`: no ElevenLabs calls (fetch to elevenlabs.io throws). Section 13 covers the Kokoro engine against a mocked service (request shape, voices, "Chief", WAV clips, prefetch, cut and stop, a live hub with no ElevenLabs key) and runs one real Kokoro synth per voice when a service answers at `KOKORO_URL` (`KOKORO_SMOKE=1` makes a missing service a failure). Queue order, no overlap, urgent pre-emption at a sentence end, Gale urgent refused, normalising, usage guard at 90%/100%, on-air 409, error path, `voice.level` events, and the speak guard's rules (docs/SHOW-RUNNER.md, "Speak guard"), including the geography rules (`state`, `no-state` block; `md-area`, `watch-subset` flag) on every line of rehearsal v2.
- `npm run voice:say -- --speaker cheif "Testing one two three"`: a manual live call on your own PC with the engine in `VOICE_ENGINE`. Kokoro saves `logs/voice-say-cheif.wav` and prints the synth time and real-time factor (under 1.0 keeps up live); ElevenLabs saves `logs/voice-say-cheif.mp3` and prints the latency and usage. Not for CI.
