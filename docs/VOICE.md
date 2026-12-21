# Voice (ElevenLabs)

Cheif and Gale speak through one speech service started by the hub (`socket-server.mjs`, code in `lib/voice/`). Audio plays in an OBS browser source at `/voice`.

## Setup

`.env`:

- `ELEVENLABS_API_KEY`: never committed, never logged.
- `VOICE_MODE=off|dry-run|live` (default `dry-run`). Dry-run does everything except call ElevenLabs: it logs the text and character count and plays a short silent clip, and `/voice` sends a speech-like level so the ring still moves.
- `ELEVENLABS_MONTHLY_CHAR_LIMIT` (default 10000).
- `VOICE_ON_AIR=cheif|gale` (default `cheif`): who is on air when the hub starts.

Voices, model and voice settings live in `lib/voice/voices.mjs`: Cheif `TYucshyLklU84kAI7dX5`, Gale `I4Pai6dY4ob1YdhWpAac`, model `eleven_flash_v2_5` (ElevenLabs' lowest-latency model; override with `ELEVENLABS_MODEL_ID`), output `mp3_44100_128`.

Add a Browser source in OBS pointing at `http://localhost:3001/voice` with "Control audio via OBS" on.

## How a line is spoken

1. A presenter calls its `speak { text, priority? }` tool. The speaker is fixed by which agent calls it. The tool sends the hub `voice.speak` with the agent key.
2. The hub checks the on-air rule: only the presenter on air may speak, otherwise `409`. An urgent line from Gale is refused with `403` ("Only Cheif reads warnings"). Then the speak guard checks the line against the NWS fact sheets on the sync clock (places, zones, times, detection, counts, and geography: a county given the wrong state, a warning read without its county's state when that is ambiguous); a blocked line is `422` with the reasons and nothing is spoken (docs/SHOW-RUNNER.md, "Speak guard").
3. The text is normalised for speech (units-and-times skill): "4:45 PM CST" → "four forty-five PM Central", "mph" → "miles per hour", "55°F" → "fifty-five degrees", "Ferris Co." → "Ferris County". Both versions are logged.
4. One FIFO queue, one speaker at a time, so Cheif and Gale never talk over each other. An urgent line (Cheif only) cuts the current line at its next sentence end and goes first; the rest of the cut line is dropped and reported as `voice.cut`. Urgent lines are ordered by the severity of their alert (`alertId` gives the fact sheet's rank: tornado emergency, tornado warning, severe thunderstorm warning...), then by arrival. A newer line about the same alert replaces an older one that has not started (`voice.dropped`). A handoff line from the show runner (admin) goes to the front. Just before a line about an alert plays, the guard checks it again on the sync clock and the safe template replaces it if it no longer passes (`voice.replaced`).
5. Each sentence is streamed from ElevenLabs (`POST /v1/text-to-speech/{voice_id}/stream`) and sent to `/voice` as `voice:audio`. `/voice` plays it, runs a Web Audio analyser and sends `voice:level` (0-1, about 30 a second) with the speaker; the hub rebroadcasts it as `voice.level`. When a clip ends, `/voice` sends `voice:played` and the next one starts.

## Who is on air

Agent Mode had no on-air flag, so the hub now keeps one. The local operator sets it with `voice:set-on-air` on the default Socket.io namespace (`"cheif"`, `"gale"` or `null`), or an admin sends `voice.onAir { speaker }`. Changes broadcast `voice.onAir`. The Agent Mode freeze switch (`423`) also stops `voice.speak`, like every agent command.

## Usage guard

Characters are counted per calendar month (UTC) in `.voice-usage.json` (git-ignored). At 90% of `ELEVENLABS_MONTHLY_CHAR_LIMIT` the hub logs and emits `voice.warning`. At 100% it switches to dry-run and emits `voice.mode` with the reason. In live mode it also reads the real usage from `GET /v1/user/subscription` at startup and goes to dry-run if the subscription is used up.

## Errors

On 401, 429 or 5xx from ElevenLabs the hub logs, emits `voice.error { id, speaker, status, error }` and drops that line. It never retries in a loop or switches voices.

## Commands and events

| Command | Who | What |
|---|---|---|
| `voice.speak { speaker, text, priority?, id?, alertId?, takeTab? }` | agent key | Queue a line after the speak guard (200, 400, 403, 409, 422). `takeTab` takes that tab live when the line starts |
| `voice.template { alertId, speaker? }` | agent key | Read the safe template built from an alert's fact sheet |
| `voice.status` | agent key | `{ mode, modeReason, onAir, current, queue, usage }` |
| `voice.stop` | admin key | Stop now and clear the queue |
| `voice.onAir { speaker }` | admin key | Set who is on air |

Events (default namespace and `/agent` as `agent.event`): `voice.queued`, `voice.started`, `voice.done`, `voice.cut`, `voice.error`, `voice.warning`, `voice.mode`, `voice.stopped`, `voice.onAir`; `voice.level` on both namespaces.

## Ring

`useVoiceLevel(speaker)` in `lib/voice/useVoiceLevel.ts` returns the live level (0-1) for Cheif or Gale, for the crew overlay's outline ring. The crew overlay isn't in this repo yet; this hook is the stub it will use.

## Tests

- `npm run test:voice`: dry-run only, no ElevenLabs calls (fetch to elevenlabs.io throws). Queue order, no overlap, urgent pre-emption at a sentence end, Gale urgent refused, normalising, usage guard at 90%/100%, on-air 409, error path, `voice.level` events, and the speak guard's rules (docs/SHOW-RUNNER.md, "Speak guard"), including the geography rules (`state`, `no-state` block; `md-area`, `watch-subset` flag) on every line of rehearsal v2.
- `npm run voice:say -- --speaker cheif "Testing one two three"`: a manual live call on your own PC. Saves `logs/voice-say-cheif.mp3` and prints the latency and usage. Not for CI.
