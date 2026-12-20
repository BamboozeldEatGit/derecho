# Show runner

The show runner wakes the presenter on air when the NWS issues a new alert,
hands the air to Cheif for warnings, and carries the meteorologists'
briefings to the presenters. It is a thin process beside the hub and the
operator UI. It never speaks, never drives overlays and never writes alert
data. It only does two things:

1. sends a structured message into a presenter's eve session, and
2. switches the voice on-air state to Cheif for a warning (Agent Mode
   `voice.onAir`, admin key).

The operator's kill switch (frozen) stops both.

```
alert sync ──/data──▶ hub ──/agent agent.event (alert.new, alert.update, voice.onAir)──▶ show runner
                       ▲                                                                   │
                       └──────── voice.onAir (admin key, warnings only) ◀───────────────────┤
                                                                                           │ eve session API
meteorologist ── brief_presenter ──▶ POST 127.0.0.1:3003/brief ──▶ show runner ──────────▶ cheif-presenter / gale-presenter
presenter ── overlay_list / overlay_stage / overlay_take ──▶ hub /agent/command (editorial overlays only)
```

## Running it

| Command | What it does |
|---|---|
| `npm run dev` | Next.js + hub + live alert sync + show runner (fourth `concurrently` process, `runner`) |
| `npm run dev:replay` | the same with the bundled replay at 10x instead of the live sync |
| `npm run runner` | the show runner on its own |
| `npm run test:runner` | tests (stub eve endpoints, no LLM, no ElevenLabs, no network) |

`SHOW_RUNNER=off` keeps `npm run dev` from starting it. Without
`AGENT_API_KEY` it does not start (it says so and idles).

## How it wakes a presenter (eve's invocation API)

The presenters run as `eve dev` servers. The runner uses eve's own HTTP
session API, the eve channel at `/eve/v1` (`node_modules/eve/docs/channels/eve.mdx`
and `docs/concepts/sessions-runs-and-streaming.md`; checked against
`dist/src/eve-channel/request.js` and a live `eve dev` server):

- `POST /eve/v1/session { message }` creates the presenter's show session
  and starts its first turn. The runner keeps one session per presenter and
  logs its id with an `eve remote connect --url ... --session <id>` line so
  you can watch it.
- `POST /eve/v1/session/:id { message, turnPolicy, idempotencyKey }` sends
  the next message. eve's own turn policies do the interrupting:
  - `turnPolicy: "steer"` (warnings, urgent briefings, the handoff note)
    joins the running turn at its next safe point: eve stops pending
    generation before any output, or applies the message at the next step
    boundary. A running tool (a `speak` call) finishes first.
  - `turnPolicy: "queue"` (routine alerts, queued briefings) waits until the
    running turn ends.
- `GET /eve/v1/session/:id/stream?startIndex=N&follow=false` is a bounded
  read of the recorded events. The runner polls it (every
  `SHOW_RUNNER_POLL_MS`, 1 s) and folds `turn.started`, `turn.settled`,
  `delivery.settled` and `session.ended` to know whether a presenter is idle.
- A `409 session_not_active` (eve dev restarted) starts a new session with
  the same message.

`eve dev` admits loopback callers with `localDev()`, so no key is sent. The
runner is the session's creator, so its steer messages may join its turns.

## Alerts

From the hub's `/agent` namespace (`agent.event`):

- `alert.new` (new alerts and upgrades to an emergency) and
- `alert.update` (every update to an alert in effect; added beside
  `alert.new` for the runner, see docs/ALERT-SYNC.md).

Rules:

- **Warnings and emergencies are read only by Cheif.** Warning class = the
  sync's tiers `emergency`, `short-fused-warning`, `life-threatening-warning`,
  `warning`, or an emergency label. The runner sends them to Cheif with
  `steer`. If Gale is on air, the runner first switches on-air to Cheif
  (`voice.onAir`, needs `AGENT_ADMIN_KEY`), then wakes Cheif (the message says
  `handoff: { from: "gale", to: "cheif" }`), then sends Gale a short handoff
  note (`steer`) saying she is off air. On-air stays with Cheif afterwards;
  the operator hands it back.
- **Lower-priority alerts** (watches, advisories, statements) go to whoever is
  on air when the presenter is free (`queue`, through the same FIFO as queued
  briefings).
- **Merging**: alerts that arrive within `SHOW_RUNNER_MERGE_MS` (1.5 s) go out
  as one message. Within it, alerts with the same event, emergency label,
  until time and tags that share an area or an event key become one entry
  (areas unioned, every id kept). Different until times are never merged.
- **De-duplication**: an alert id, or the same content under a new id, is
  never announced twice (for `SHOW_RUNNER_DEDUPE_HOURS`, 12 h). With
  `dev:replay --loop`, the second pass is therefore quiet: restart the runner
  for another pass.
- **Updates** are re-announced only when severity rises (tier, NWS severity,
  or an emergency label appears) or the NWS tags change (for example
  `Radar indicated` to `Observed`, or `PDS`). The entry says what changed
  (`changes.tagsAdded`, `tagsRemoved`, `severity`, `emergencyLabel`).
- **Frozen**: while the operator's kill switch is on, the runner wakes nobody
  and switches nothing. An alert that arrives then is not replayed later.

### The message

A header line, then JSON. Only NWS facts copied from the sync's event: event
name, emergency label, areas, `until` and `untilLabel` exactly as given,
`sent`, the NWS tags (chips), the ids and the issuing office. Nothing is
added, rounded or reworded; the presenter gets the text and instruction with
`nws_alert` and radar with `radar_status`.

```
[Show runner] New NWS warning (REPLAY rehearsal).
{
  "from": "show-runner",
  "type": "nws-alert",
  "priority": "warning",
  "mode": "replay",
  "onAir": "cheif",
  "replay": "Replayed NWS messages for a rehearsal. Not live.",
  "handoff": { "from": "gale", "to": "cheif" },
  "alerts": [
    {
      "kind": "new",
      "ids": ["urn:oid:2.49.0.1.840.0...."],
      "event": "Tornado Warning",
      "areas": ["Jackson, AL"],
      "until": "<ISO time from NWS>",
      "untilLabel": "Until 7:00 PM CST",
      "sent": "<ISO time from NWS>",
      "tags": ["Observed"],
      "senderName": "NWS Huntsville AL"
    }
  ],
  "details": "Facts as issued by NWS. Use nws_alert with an id for the text and instruction, and radar_status for radar."
}
```

`priority` is `warning` or `routine`. `mode: "replay"` messages are marked in
the header and must never be read as live.

## Briefings: `brief_presenter`

A tool in both meteorologists' tool folders. The sender and its presenter are
fixed by the agent (cheif-meteorologist briefs Cheif, gale-meteorologist
briefs Gale). Input: `text`, `priority` (`urgent` | `queued`), optional
`warning` and `alertIds`. It posts to the runner's `POST /brief`
(`SHOW_RUNNER_URL`, default `http://127.0.0.1:3003`, agent key).

| Priority | warning | Goes to | How |
|---|---|---|---|
| `urgent` | false | the presenter on air | `steer`: interrupts at the next safe point |
| `urgent` | true | Cheif (handoff from Gale first, as for alerts) | `steer` |
| `queued` | false | the meteorologist's own presenter | FIFO, delivered when that presenter is idle, with `queue` |
| `queued` | true | Cheif | FIFO, as above |

The FIFO holds routine alerts and queued briefings together, in arrival
order per presenter, one delivery per presenter at a time. Cap
`SHOW_RUNNER_QUEUE_CAP` (20): a full queue refuses the briefing (`429`, the
meteorologist is told); nothing older is dropped. Expiry
`SHOW_RUNNER_QUEUE_TTL_SECONDS` (600): an item not delivered by then is
dropped and logged, never delivered late. The text is passed on word for word.

`GET /status` (agent key) shows who is on air, the queue and each
presenter's session.

## Presenter overlay tools

In both presenters' tool folders. Thin wrappers over Agent Mode; the
speaker is fixed by the agent.

| Tool | Agent Mode | Does |
|---|---|---|
| `overlay_list` | `overlays.list`, `state.get` | read-only: editorial overlays (ids, props, animation), data overlay ids, what is live, what each tab holds |
| `overlay_stage` | `tab.stage` | stage an editorial overlay into a tab |
| `overlay_take` | `tab.go` | take a tab live |

- **On air only.** Each call first reads `voice.status`; the presenter who is
  not on air gets a refusal ("gale is not on air (on air: cheif). Only the
  presenter on air may use the overlay tools.") and nothing is sent.
- **Editorial only.** Data overlays are `radar`, `alert-counter`,
  `alert-ticker`, `alert-box`, `new-alert-box`, `bug`, `bug-time`, any id
  that looks like radar, alert, ticker, counter or bug data (when unsure it
  is data), and the ids in `DERECHO_DATA_OVERLAYS`. `overlay_stage` refuses
  them. `overlay_take` refuses a tab that would put a data overlay on or off
  air or change its live props (Hussain's `tab.go` rule keeps everything the
  tab does not mention).
- There are no designed editorial overlays yet, so every other registered
  overlay counts as editorial. No `live.patch`, `live.hide` or `tab.clear`
  wrapper yet, and no pinned-overlays wrapper (waiting on Hussain).

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `AGENT_API_KEY` | (required) | hub `/agent` namespace and commands; `/brief` auth |
| `AGENT_ADMIN_KEY` | (needed for handoffs) | `voice.onAir` to hand Cheif the air |
| `SHOW_RUNNER` | (on) | `off` disables it in `npm run dev` |
| `SHOW_RUNNER_HUB_URL` | `http://localhost:$SOCKET_PORT` | hub |
| `SHOW_RUNNER_CHEIF_URL` | `http://127.0.0.1:2101` | cheif-presenter's `eve dev` |
| `SHOW_RUNNER_GALE_URL` | `http://127.0.0.1:2102` | gale-presenter's `eve dev` |
| `SHOW_RUNNER_HOST` / `SHOW_RUNNER_PORT` | `127.0.0.1` / `3003` | the runner's `/brief` and `/status` |
| `SHOW_RUNNER_URL` | `http://127.0.0.1:3003` | where `brief_presenter` sends briefings |
| `SHOW_RUNNER_MERGE_MS` | `1500` | merge window |
| `SHOW_RUNNER_QUEUE_CAP` | `20` | FIFO cap |
| `SHOW_RUNNER_QUEUE_TTL_SECONDS` | `600` | FIFO expiry |
| `SHOW_RUNNER_DEDUPE_HOURS` | `12` | how long an announced alert stays announced |
| `SHOW_RUNNER_POLL_MS` | `1000` | session poll |
| `DERECHO_DATA_OVERLAYS` | (empty) | extra data overlay ids for the overlay tools |

## Full dry rehearsal on Hussain's PC (replay)

Everything runs locally. The presenters and meteorologists call NVIDIA
(`NVIDIA_API_KEY`); voice stays in dry-run, so no ElevenLabs characters are
used. Nothing is live: the alerts are the bundled 14 Dec 2026 replay and every
message says REPLAY.

1. **`.env`** at the repo root (the agents read the same file). On top of
   what you already have (`NVIDIA_API_KEY`, `NWS_USER_AGENT`):

   ```
   AGENT_API_KEY=<any long random string>
   AGENT_ADMIN_KEY=<another long random string>
   VOICE_MODE=dry-run
   VOICE_ON_AIR=gale
   RADAR_HUB_URL=http://localhost:3002
   SHOW_RUNNER_CHEIF_URL=http://127.0.0.1:2101
   SHOW_RUNNER_GALE_URL=http://127.0.0.1:2102
   SHOW_RUNNER_URL=http://127.0.0.1:3003
   ```

   `VOICE_ON_AIR=gale` starts the hub with Gale on air, so the first warning
   exercises the handoff.

   **Radar** (optional, for the radar overlay): start Docker Desktop, run
   `npm run radar:fetch-replay` once (archived NOAA MRMS frames for the
   replay window, about 160 MB), then keep `npm run radar:ingest` running in
   its own terminal. `npm run dev:replay` puts the radar in replay mode, so it
   shows the archived radar on the replay clock and never live radar
   (docs/RADAR.md, "Replay mode"). Without the ingester the radar shows its
   unavailable chip.

2. **Start the four agents first**, one terminal each:

   ```
   npm run dev:cheif-presenter -- --port 2101 --no-ui
   npm run dev:gale-presenter -- --port 2102 --no-ui
   npm run dev:cheif-meteorologist -- --port 2103
   npm run dev:gale-meteorologist -- --port 2104
   ```

   Wait for `[DEV] ready at ...` on the presenters. The meteorologists keep
   their terminal UI so you can ask them for briefings.

3. **Start the show**: `npm run dev:replay` (Next.js on 3001, hub on 3002,
   the replay at 10x, looping, and the runner on 3003). The runner logs
   `connected to hub` and `show runner on http://127.0.0.1:3003`.

4. **Turn Agent Mode on** right away: open `http://localhost:3001/settings`
   and switch Agent Mode on (the runner's handoff and the presenters' tools
   need it). If it is still off when the first warning lands, the runner
   logs that the handoff failed and Cheif is told Gale is still on air.
   Optional: add `http://localhost:3001/voice` as a browser source to watch
   the dry-run ring.

5. **Watch**. The replay starts at 21Z on 14 Dec. The first new warning (a
   Tornado Warning for Coffee County, AL) comes 32 replay minutes in, about
   3 real minutes at 10x; the next ones follow over the 36-minute pass. In the `runner` log you will see
   `handoff: on-air gale -> cheif for Tornado Warning` and a
   `show session ... (watch it: eve remote connect --url http://127.0.0.1:2101 --session ...)`
   line. Run that `eve remote connect` command in another terminal to watch
   Cheif's turns; the hub log shows each `voice.speak` in dry-run.

6. **Briefings**: in the cheif-meteorologist UI, ask for something like
   "Check the Jackson County, AL warning with nws_alert and send Cheif an
   urgent briefing (warning: true)". Queued briefings land when the presenter
   finishes a turn. `curl -H "Authorization: Bearer $AGENT_API_KEY"
   http://127.0.0.1:3003/status` shows the queue and who is on air.

7. **Overlays**: register at least one editorial overlay in
   `user/overlays/registry.ts` (only `radar`, a data overlay, ships here) and
   ask Cheif to show it; `overlay_list` shows what he may use. Gale's calls
   are refused while Cheif has the air.

8. **Kill switch**: the operator freeze in the UI stops the runner from
   waking anyone and refuses every agent command (423).

9. **Another pass**: the replay loops, but the runner remembers what it
   announced for 12 h. Stop and restart `npm run dev:replay` (or only the
   runner) for a fresh pass, and set Gale on air again if you want the
   handoff again.

To stop: Ctrl+C in each terminal. For a live day, use `npm run dev` instead
of `npm run dev:replay` and set `VOICE_MODE` as you like.

## Tests

`npm run test:runner` (no network, no LLM, no ElevenLabs):

- policy: warning class, merging overlapping segments, never merging
  different until times, de-duplication (ids and content), updates
  re-announced only on tag change or severity rise (checked against the real
  replay: KHUN Tornado Warning 22 `Radar indicated` to `Observed`), FIFO cap,
  order and expiry;
- the runner on every event of the Dec 14 replay, with stub eve endpoints
  that accept only eve 1.21's request fields: warnings to Cheif only, one
  handoff from Gale through the on-air state before Cheif's first warning,
  Gale's handoff note, routine alerts to whoever is on air, nothing invented
  (every field equals the NWS event), each new alert announced once, replay
  loop silent, frozen wakes nobody, a lost session restarts;
- briefings: urgent `steer` mid-turn before queued ones, queued FIFO
  delivered one at a time when idle, warning-class to Cheif with a handoff,
  cap (429) and expiry;
- end to end: real hub + `alert-sync.mjs --replay` + `show-runner.mjs` +
  stub presenters, `/brief` auth, the on-air switch through the hub;
- overlay tools against the real hub: refusal off air, data overlays refused
  on stage and on take (on, off, or props changed), editorial take keeps data
  overlays exactly as they were;
- agent folders: tools present, no `instructions.md` or skill changed.
