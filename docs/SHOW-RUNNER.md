# Show runner

The show runner wakes the presenter on air when the NWS issues a new alert,
hands the air to Cheif for warnings and back to Gale between them, and
carries the meteorologists' briefings to the presenters. It is a thin
process beside the hub and the operator UI. It never drives overlays and
never writes alert data. It only:

1. sends a structured message into a presenter's eve session;
2. switches the voice on-air state (Agent Mode `voice.onAir`, admin key): to
   Cheif for a warning, back to Gale when Cheif's queue is empty;
3. at a handoff, says one short fixed line in the outgoing presenter's voice
   ("Cheif has a new warning.", "Gale, back to you."), through the speak guard;
4. when Cheif's turn for a warning ended with no line for it, even after one
   reminder, asks the hub for the safe template read built from the NWS fact
   sheet (`voice.template`).

The operator's kill switch (frozen) stops all of it.

```
alert sync ──/data──▶ hub ──/agent agent.event (alert.new, alert.update, alert.end, voice.onAir, voice.queued)──▶ show runner
                       ▲                                                                   │
                       └── voice.onAir, handoff lines, voice.template, alerts.fact ◀────────┤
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

- `alert.new` (new alerts and upgrades to an emergency),
- `alert.update` (every update to an alert in effect; added beside
  `alert.new` for the runner, see docs/ALERT-SYNC.md), and
- `alert.end` (an alert NWS cancelled or that expired, with its fact sheet).

Every one carries a **fact sheet** (`factSheet`, `lib/alerts/fact-sheet.mjs`),
built in code from the NWS message, never by a model: event name, status
(`new`, `update`, `cancel`, `expire`), counties with state, the exact place
list from the alert text in order, `expires` in the county's local zone
(never the issuing office's headline zone: NWS Tallahassee writes 5:15 PM EST
for Coffee County, AL, which is 4:15 PM Central), hazard, source, impact and
motion as NWS states them, `detection` (observed / radar indicated, per this
message), and the "will be near" times. On the sync clock, `willBeNear` drops
the times that have passed and `state` says active, cancelled or expired.

Rules:

- **Warnings and emergencies are read only by Cheif.** Warning class = the
  sync's tiers `emergency`, `short-fused-warning`, `life-threatening-warning`,
  `warning`, or an emergency label.
- **Cheif's queue.** Warnings, their cancellations and expiries, and urgent
  warning briefings wait in Cheif's queue, most severe first (tornado
  emergency > tornado warning > severe thunderstorm warning and so on, by the
  fact sheet's `rank`; ends after new warnings), and go out **one per
  message, one at a time**: the next is sent when Cheif's turn for the last
  one has ended. Alerts that arrive within `SHOW_RUNNER_MERGE_MS` (1.5 s) are
  sorted before the first goes. A newer update replaces an undelivered
  message for the same warning; a warning that ended before Cheif read it is
  announced as ended, never as active.
- **Every new warning gets its own line.** The hub reports each queued line
  with its alert id (`voice.queued`). If Cheif's turn ends with no line for
  the warning, the runner sends one reminder; if there is still none, it asks
  the hub for the template read (`voice.template`).
- **Spoken handoff.** If Gale is on air when a warning arrives, the runner
  says Gale's handoff line ("Cheif has a new warning.") through the hub (a
  `handoff` line goes to the front of the voice queue), switches on-air to
  Cheif (`voice.onAir`, needs `AGENT_ADMIN_KEY`), wakes Cheif (the message
  says `handoff: { from: "gale", to: "cheif" }`), and sends Gale a short
  note (`steer`) that the line is on air and Gale is off air.
- **Handback.** When Cheif's queue is empty, Cheif's turn has ended and
  `SHOW_RUNNER_HANDBACK_SECONDS` (3; was 20) have passed, the runner says
  Cheif's line ("Gale, back to you."), switches on-air to Gale, says Gale's
  bridge ("Thanks, Cheif.") and cues Gale with a recap (`segment`, counts
  from the alert sync). With continuous talk on, it does not wait for Cheif's
  read to finish playing: the voice gate is at queue time, so Cheif's queued
  read still plays, then the handback line, while Gale's model already writes.
  (With `SHOW_RUNNER_LOOKAHEAD=off` it waits until no Cheif line is playing.)
- **Bridges.** At every handoff the incoming presenter's short bridge is
  said by the runner right behind the outgoing line, so the air never waits
  on a model: Cheif "Thanks, Gale. Here's the latest warning." (update/end:
  "Here's an update on a warning."), Gale "Thanks, Cheif." No facts in them;
  the wake message carries `handoff.bridge` / `handback.bridge` and says not
  to repeat it. `SHOW_RUNNER_BRIDGES=off` turns them off.
- **Warnings steer in.** A warning goes to Cheif at once with `steer` even
  while Cheif's model is in another (non-warning) turn; one warning is in
  flight at a time as before. A stalled warning turn (no line
  `SHOW_RUNNER_STALL_SECONDS`, 25, after the message) gets the hub's NWS
  template read at once and Cheif is told (`steer`) not to read it again;
  the next warning then goes straight away. A turn that never settles is
  given up on after `SHOW_RUNNER_TURN_TIMEOUT_SECONDS` (45; was 120):
  reminded once, then the template.
- **Gale between warnings.** While Gale is on air and free, the runner cues a
  segment every `SHOW_RUNNER_GALE_SEGMENT_SECONDS` (60): recap, SPC outlook,
  the watch in effect, a radar walk-through, mesoscale discussions. For the
  radar it asks gale-meteorologist (`SHOW_RUNNER_GALE_MET_URL`, 2104) for a
  queued radar briefing, at most every 10 minutes.
- **Lower-priority alerts** (watches, advisories, statements) and their ends
  go to whoever is on air when the presenter is free (`queue`, through the
  same FIFO as queued briefings), after Cheif's warning work.
- **Merging** applies to routine alerts only: alerts that arrive within the
  merge window with the same event, emergency label, until time and tags that
  share an area or an event key become one entry. Warnings are never merged.
- **De-duplication**: an alert id, or the same content under a new id, is
  never announced twice (for `SHOW_RUNNER_DEDUPE_HOURS`, 12 h); the same end
  is never forwarded twice. This survives a restart (see Restarts below).
  With `dev:replay --loop`, the second pass is therefore quiet; a replay that
  is started over from its first snapshot (a new `dev:replay`) is read again,
  because the runner sees the sync clock went back.
- **Parts of one event**: a watch issued in parts by several offices (or a
  warning in zone segments) is one event. A part another office adds later
  comes as an `alert.update` marked `segmentAdded`; the runner never re-reads
  it. One part's cancel or expiry while others stay in effect is an end with
  `partial: true`: the end message names only that part's counties and says
  the rest remains in effect (`end.remainingAreas`).
- **Updates** are re-announced only when severity rises (tier, NWS severity,
  or an emergency label appears) or the NWS tags change (for example
  `Radar indicated` to `Observed`, or `PDS`). The entry says what changed
  (`changes.tagsAdded`, `tagsRemoved`, `severity`, `emergencyLabel`).
- **Frozen**: while the operator's kill switch is on, the runner wakes nobody
  and switches nothing. An alert that arrives then is not replayed later.

### Restarts

The runner keeps what it announced and which ends it handled in a small state
file, so a restart (the process, the machine) neither re-reads a warning Cheif
already read nor skips the end of one it read before the restart. In rehearsal
v2 the sandbox restarted at replay 7:33 PM; the new runner's log of what it had
announced was empty (it lived only in memory), so it dropped as "not
announced" the ends of the Marion, TN Severe Thunderstorm and Tornado
Warnings, the Van Buren, TN cancel and the Cumberland/White, TN expiry. Only
Bledsoe's end, a warning issued after the restart, was read.

- **What is kept**: the announcement log (alert ids, content signatures, and
  per event key the tier, severity, emergency label and tags last announced)
  and the ends already handled, each with the time it was recorded, plus the
  latest sync clock seen. Kept separately for `live` and `replay`, so a
  rehearsal never mutes (or unlocks) a live alert and the other way round.
- **Where**: `.show-runner-state.json` in the repo root (gitignored),
  `SHOW_RUNNER_STATE_FILE` to move it, `SHOW_RUNNER_STATE=off` to keep it in
  memory only (the old behaviour). `lib/show-runner/state-store.mjs`.
- **How**: written after every change, atomically (a temp file in the same
  folder, fsync, rename), so a crash mid-write leaves the previous file whole.
  Entries older than `SHOW_RUNNER_DEDUPE_HOURS` are pruned on load and save.
  A file that does not parse is moved aside to `.show-runner-state.json.bad`
  and the runner starts without it (logged).
- **Reconcile**: on every (re)connect to the hub the runner asks
  `alerts.recap` for the hub's mode, sync clock and the alerts it holds (each
  with its event `key`), then:
  - a warning **active on the hub that the state shows as announced** stays
    announced: its updates and its end reach Cheif as usual, and it is never
    read again as new;
  - a warning active on the hub that the state does **not** show is **not**
    treated as read (nothing proves it was). It is not read as new either:
    the alert sync sends no `alert.new` for alerts already in effect when it
    starts. Its end is skipped as before. Both lists are logged and recorded
    (`history` entry `reconciled`). This is the safe side: Cheif never
    announces the end of a warning viewers may not have heard, and never
    reads a warning twice;
  - a **replay that started over** (the hub's sync clock more than 10 minutes
    behind the latest replay time in the state) drops the saved replay state,
    so a new rehearsal pass is read in full. Live state is never dropped here;
  - the hub unreachable: the saved state stands as loaded.
- Not kept: Cheif's queue and the turn in flight. A warning still waiting in
  Cheif's queue when the runner died is counted as announced and is not sent
  again after the restart (known gap: it stays on the ticker and in Gale's
  recaps, but Cheif does not read it). A warning sent to Cheif but not yet
  read gets no reminder or template after the restart.

### The message

A header line, then JSON. NWS facts copied from the sync's event: event
name, emergency label, areas, `until` exactly as given, `untilLabel` in the
county's local zone (from the fact sheet), `sent`, the NWS tags (chips), the
ids and the issuing office; plus the fact sheet (as of delivery, from the
hub's `alerts.fact`), the `alertId` to pass to `speak`, and a one-line read
instruction. Nothing is added, rounded or reworded.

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
      "areas": ["Coffee, AL"],
      "until": "<ISO time from NWS>",
      "untilLabel": "Until 4:15 PM CST",
      "sent": "<ISO time from NWS>",
      "tags": ["Radar indicated"],
      "senderName": "NWS Tallahassee FL"
    }
  ],
  "factSheet": { "event": "Tornado Warning", "status": "new", "state": "active", "counties": ["Coffee County, Alabama"], "places": ["New Brockton", "..."], "expires": { "local": "4:15 PM CST", "spoken": "4:15 PM Central" }, "hazard": "Tornado.", "source": "Radar indicated rotation.", "motion": "moving east at 10 mph", "detection": "radar indicated", "willBeNear": [], "instruction": "..." },
  "alertId": "urn:oid:2.49.0.1.840.0....",
  "read": "Read this one warning now in one speak call with priority \"urgent\" and alertId ...",
  "details": "Facts as issued by NWS, in the factSheet built in code from the NWS message. alert_facts gives the current state by id."
}
```

Other messages: `nws-alert-end` (a cancellation or expiry, with its fact
sheet), `segment` (a cue for Gale: `topic` recap, outlook, watches, radar,
discussions or ended, with the sync's recap), `handoff` (the off-air note),
`briefing`. `priority` is `warning` or `routine`. `mode: "replay"` messages
are marked in the header and must never be read as live.

## Speak guard

Every `voice.speak` passes the guard in the hub (`lib/voice/guard.mjs`,
`lib/voice/speak-desk.mjs`) before any audio is made, on the sync clock (the
replay clock in a replay). A line is **blocked** when it:

- names a place that is not in the alert's text or fact sheet (for a watch:
  only the counties and places NWS lists; for a line about no alert: not in
  any fact sheet or in what the presenter was given, such as a briefing or an
  SPC summary, which the tools register with `guard.context`);
- gives a time zone other than the county's local zone;
- calls an active alert expired, cancelled or over, or reads an ended alert
  as if it were in effect;
- gives a "will be near" time that has already passed;
- says observed / on the ground when the current update says radar indicated;
- uses text from a different alert;
- is Gale reading a warning (an end time or an action with a warning name).

It is also **blocked** when it gets the geography wrong:

- `state`: it gives a county a state the county does not have in the fact
  sheets ("Severe Thunderstorm Warnings for Hillsborough and Marion Counties
  Tennessee", v2 L64: Hillsborough is in Florida). Only county lists that end
  in a state name are read ("X County, State", "X and Y Counties State",
  "X Counties in State", "X, State"), only counties the alerts name are
  judged, and a county named with that state in what the presenter was given
  (a briefing about a county no alert covers) passes;
- `no-state`: it reads a warning (a line with `alertId` / `alertIds` naming a
  warning or emergency) and names the warning's county without its state
  anywhere in the line, while the alerts in effect span more than one state
  or the county name is in more than one state ("Severe Thunderstorm Warning
  for Bledsoe County." with alerts in Tennessee and Florida, v2 L70 and L77).
  With every alert in one state and one county of that name it passes; lines
  that read no warning (no `alertId`) are not held to it.

It is **flagged** (logged, not blocked) when it gives a time that is in no
fact sheet or repeats a place, and when:

- `md-area`: a line about SPC mesoscale discussions describes an MD's area
  but leaves out a region the MD names ("southern Middle Tennessee" for MD
  2544's "southern Middle into southeast TN", v2 L22/L26/L35). The MD's
  areas come from `spc_discussions_summary`, which registers each MD's
  "Areas affected..." with `guard.context`; with no MD areas known nothing is
  judged. The sentence is matched to the MD it shares most states and
  direction words with; "peninsula" and "coastal" are not required;
- `watch-subset`: a sentence about a watch names some of its counties (two or
  more) but not all, as if complete ("The active Tornado Watch covers Brevard,
  Orange, Osceola and Seminole Counties in Florida", v2 L80, 4 of watch 728's
  12). Sentences that say "includes", "such as", "among" or "parts of" pass. On a block the presenter gets `422` with the
reasons and the fact sheet, and may say it again once. If the retry is
blocked too, the hub reads a safe template built from the fact sheet
(`templateRead`), or, for Gale or a line about no single alert, airs nothing.
A queued line about an alert is checked again when it is about to air, and
replaced by the fresh template if it no longer passes. Every block is logged
to `logs/guard.log` and sent as `agent.event` `voice.blocked`.

The `speak` tool takes `alertId` (the alert the line reads; urgent lines are
then ordered by its severity, and a newer line about the same alert replaces
an older one that has not started), `alertIds` (every alert a line covers
when it is about more than one, such as a wrap-up: the guard checks its places
and times against their combined fact sheets, each sentence against the alerts
it mentions; the line is ordered by the most severe one, counts as a read of
each, and replaces no single alert's read) and `takeTab` (a staged tab that
goes live when this line starts, not before).

The guard also blocks a line that says there are no alerts (no warnings, no
watches, "nothing to report", "all clear") while the alert sync has any in
effect, in the radar view or nationally. It reads the sync's own published
data (the counter and ticker), not only the registry, which misses alerts that
were in effect before the hub saw them announced. It ends the presenter's turn, so there is
no unheard text reply.

## Continuous talk (at most 5 s of silence)

Hussain (2026-12-22, live): "tons of silence on handoffs, like 2 minutes
plus", then: continuous talk with at most 5 seconds of silence anywhere. A
model turn takes ~30 s (rehearsal median 32 s), so the runner works ahead of
the model instead of reacting to silence. Code: `lib/show-runner/fillers.mjs`
(`createAudioBuffer`, `bridgePool`, `pickBridge`) and the runner's
`maybeLookahead()`, `maybeBridge()`, `maybeStall()`, `watchSilence()`.

- **Look-ahead buffer.** The hub's `voice.queued` now carries `words` and
  `estMs` (400 ms a word), and the voice service emits `voice.sentence` with
  each sentence's real length and an estimate for the rest of the line. The
  runner adds up the speech still ahead (the rest of the line playing plus
  every queued line).
- **Next lines, cued early.** When less than `SHOW_RUNNER_LOOKAHEAD_SECONDS`
  (40) of speech is ahead (or the model's measured answer time + 10 s, if
  longer) and the presenter on air has no cue outstanding, the runner cues it
  for its next lines (`type: "filler"`, `lookahead: true`, `turnPolicy:
  queue`): one speak call with 3 or 4 short sentences, about 30 s of air,
  more when the model is slower (`wantSeconds`, 30-60, from the measured
  cue-to-line time). Grounding and the rotation are the fillers' (below). A
  cue unanswered for `SHOW_RUNNER_CUE_TIMEOUT_SECONDS` (60) no longer holds
  the next one back. This replaces the segment timer and the silence fillers
  while it is on.
- **Instant bridge pool.** When `SHOW_RUNNER_BRIDGE_AT_SECONDS` (3) or less of
  speech is ahead and nothing else is queued, the runner says one line itself
  in the on-air presenter's voice (`voice.speak`, TTS only, no model, through
  the speak guard). Lines are templates filled only from hub data: the alert
  counter's counts, watch numbers, NWS end times and counties (with
  "includes"), other alerts in effect by NWS name, NWS safety wording, SPC's
  next risk day (live only), the credit of the camera on air, what the stream
  is. Never a warning's text (warnings appear only as counter numbers) and
  never a warning's safety action in Gale's voice. No line is said twice
  within `SHOW_RUNNER_BRIDGE_NO_REPEAT_MINUTES` (5); when every line was said
  lately it logs "bridge pool exhausted" and waits on the presenter.
- **Warnings first.** No look-ahead cue while Cheif has warning work or the
  merge window is open; Cheif's warning read is urgent and goes ahead of
  every queued normal line; while Cheif's model writes the read the pool
  bridges in Cheif's voice; the template comes at 25 s.
- **Silence monitor.** Every silence longer than
  `SHOW_RUNNER_SILENCE_LOG_SECONDS` (5) is logged once while it lasts
  (`[runner] silence 6 s so far: <cause>`) and when it ends (`[runner]
  silence gap 9 s ended by gale; cause: ...`, history `silence-gap`). Causes
  name what held the air: a model turn cued N s ago with no line (turn open
  or ended), a warning turn in flight, the handback hold, the operator's
  stop, VOICE_MODE off, the kill switch, nobody on air. `/status` has
  `talk` (speech ahead, model answer time) and `stall` (last cue per
  presenter, answered or not).
- **Measured.** `npm run test:runner` section 12 simulates a 20-minute show
  on a fake clock: 30 s model turns (and again with 45 s), speech at 400 ms a
  word +/-15 %, 1.5 s of Kokoro synthesis before each line, two warnings and
  four handoffs. Worst gap: 1.5 s (the synthesis before a line) in both.
- **Outside code.** The model's speed sets how much the pool must carry
  (45 s turns used about 3x the bridges of 30 s turns). ElevenLabs makes each
  sentence before it plays (no prefetch), adding its own synthesis time
  between sentences. Lines of the off-air presenter already in the voice
  queue at a handoff still play.

## Locked sequences

Hussain (2026-12-22): lines that only make sense together, in order, must
never have anything land between them. Code: `lib/voice/service.mjs`
(`speakSequence`), hub command `voice.sequence`, the presenters' `speak`
tool (`lines[]`, `sequenceKind`, `lib/presenters/speak.mjs`) and the
runner's `speakSeq()`.

- **What is one.** An ordered list of up to 12 lines, one or more speakers,
  written together in one generation: handoffs (toss + greeting), handbacks,
  lists, Q&A, a warning and its safety action, recaps, re-entries, banked
  segments. Kinds: `handoff`, `handback`, `list`, `qa`, `warning`, `recap`,
  `reentry`, `bank`, `custom`.
- **Speakers.** A presenter's `speak` call names no speaker: the first line
  (`text`) is always the calling agent. Each `lines[]` entry may name a
  speaker, but only exactly `cheif` or `gale` (anything else is refused with
  a 400 before the hub is called; left out = the caller). The hub refuses
  any other speaker too, and an urgent line from anyone but Cheif (403). An
  agent may queue a sequence only when its first speaker is on air; the
  runner (admin key) may queue any.
- **Voiced first.** A sequence starts only when every line is synthesized
  (at most 2 synth jobs at once; banked lines are pre-voiced), so locking
  never adds silence; while it waits, continuous talk keeps the air full. Not
  voiced in 30 s, over the 90 s cap, or citing an alert that ended or
  changed: dropped and logged.
- **Back to back.** While it plays nothing is inserted between its lines: no
  bridges, fillers, look-ahead lines, other presenter lines or camera
  reactions. A runner sequence can also gate later lines: `gate "all"` (the
  handoff before a warning read: Cheif's read waits for the toss and the
  answer) or `gate "normal"` (the handback: Gale's next lines wait behind it).
- **Only a warning cuts it.** A new urgent line stops it at the end of the
  current sentence; the rest is dropped (`voice.seq` `cut-by-warning` with
  `playedLines`, `droppedLines`, `lineSpeakers`) and never resumed.
- **Re-entry.** After a cut (anything dropped, and not itself a re-entry),
  once Cheif's warning work is done and his read has played, the presenter on
  air is cued once (turnPolicy `queue`) to write a short re-entry as ONE
  speak call with `lines[]` and `sequenceKind "reentry"`, with a tool list.
  If no line from that presenter is queued within
  `SHOW_RUNNER_REENTRY_SECONDS` (12), the runner says a short one itself in
  that voice (`kind reentry`, nothing about the warning).
- **Handoffs and handbacks** are runner sequences: Gale's toss and Cheif's
  answer (`gate "all"`) before the air switches to Cheif; Cheif's "Gale, back
  to you." and Gale's "Thanks, Cheif." (`gate "normal"`) before the air goes
  back. The wake / cue messages say the bridge is already on air. If the hub
  refuses the sequence, the old front lines carry the handoff.
  `SHOW_RUNNER_SEQUENCES=off` goes back to the front lines.
- **The segment bank** airs each banked segment as ONE `voice.sequence`
  (`kind bank`, id `bank-<segment>`, pre-voiced audio, no TTS again) instead
  of timed single lines; a warning cuts it like any other.
- **Log and status.** Hub: `sequence <id> kind=<kind> lines=<n> queued`,
  `voice.seq` events `queued`, `ready`, `start`, `end`, `cut-by-warning`,
  `dropped(<reason>)`; `voice.started` carries `seqId`, `seqIndex`,
  `seqKind`. Runner: `[runner] seq <id> kind=<kind> ...`, `re-entry: ...`;
  `GET /status` shows `sequences.depth`, the queue and `reentryPending`.

## Shot plans, map-follow and the visual cadence

Code: `lib/show-runner/director.mjs` (in the runner), the hub's view state
(`lib/scenes/view-hub.mjs`) and the presenter tools in
`lib/show-runner/view-tools.mjs`. `SHOT_PLANS=off` turns it off.

- **Shot plan per line** (run when the line starts playing, hub
  `voice.started`), so the picture changes with the words even when a model
  forgets its tools:

  | Kind | Plan |
  |---|---|
  | warning read (Cheif, a warning's alertId) | Warning Focus, the radar flies to it, Cheif points at it |
  | recap (2+ alertIds, a recap sequence, 2+ warnings named) | Split View with one warning per panel and a point at A; else Radar Wide fitted to the warnings |
  | radar walk-through | Radar Wide, fly to what the line names (or the most severe warning), point at it |
  | SPC (outlook, MD, watch, next risk) | Outlook with the matching layer; an MD / watch named by number is focused (card) and pointed at |
  | camera reaction | Split View `radar-cam` with the camera in B, or Multi-Cam with 2+ live feeds |
  | quiet | Quiet Weather |
  | handoff / handback | nothing moves: the incoming character enters and greets |
  | talk | map-follow only |

- **Map-follow.** Every line on a map scene is matched against real data
  only (active warnings by NWS name + county, the radar's towns, counties,
  states, MD and watch numbers; `matchLineTargets` in
  `lib/scenes/view-state.mjs`); never geocoded or guessed, ambiguous towns
  ignored. A match flies the map there (900 ms, ease standard, no bounce);
  several targets: fit them all; the speaker points at a warning, town, MD or
  watch (not a whole state). At most one move every 6 s, each view held at
  least 4 s, a presenter's own `radar_view` / `split_view` / `spc_view`
  respected for `SCENE_MIN_SECONDS` (the hub refuses the runner while it
  holds), a new warning always wins. After ~20 s with nothing named it eases
  back to the scene's default. Replay lines use replay data only.
- **Cadence.** While someone talks and nothing visual changed for 25 s, one
  gentle change (a zoom, a panel swap, a point, a layer), never flashing.
  Scenes go through the scene policy's hold, never Standby; Multi-Cam is
  checked by the hub.
- **Log and status.** `[runner] shot <kind> -> <what> (<result>)`,
  `[runner] follow "<text>" -> <target> (zoom/point/skip <why>)`;
  `GET /status` `visuals` has `visualsLastMinute`, `visualsPerMinute10`, the
  last visual and the last five shots.

## Tool lists in every cue

Every message that asks a presenter to speak lists the tools that fit that
moment with a ready example (`toolHints` in `lib/show-runner/policy.mjs`,
`body.tools` in the structured cues; a "Tools that fit:" line in the plain
re-entry cue). Ids come from the message itself; values the runner does not
hold are named by the tool that gives them. Examples: a warning cue lists
`obs_scene Warning Focus`, `radar_view target warning:<id>` and
`crew_point target alert:<id>`; a recap lists `split_view` panels A and B
with the two warnings; a camera reaction lists
`split_view action set panel b target camera:<id> layout radar-cam`. The
off-air handoff note asks for no speech and carries none.

## No dead air (fillers)

With continuous talk on (the default), `maybeFiller()` and the Gale segment
timer are off; the look-ahead cues use the same filler kinds and grounding.
With `SHOW_RUNNER_LOOKAHEAD=off` they work as below.

Hussain (2026-12-22): "presenters too quiet when quiet, never big silence
gap, use appropriate fillers". Code: `lib/show-runner/fillers.mjs`, the
runner's `maybeFiller()`.

- **Silence timer.** The runner folds the hub's voice events (`voice.queued`,
  `voice.started`, `voice.done`, `voice.cut`, `voice.dropped`,
  `voice.replaced`, `voice.error`, `voice.stopped`, `voice.mode` on `/agent`)
  into the time since the last line ended. A line that is queued or playing is
  never silence. Before cueing, it also asks `voice.status`: nothing current,
  nothing queued.
- **Thresholds.** `SHOW_RUNNER_FILLER_SEVERE_SECONDS` (20) while any warning or
  emergency is in effect (from `alerts.recap`), `SHOW_RUNNER_FILLER_QUIET_SECONDS`
  (45) otherwise. The presenter on air must also have had no runner message for
  that long.
- **Warnings first.** No filler while Cheif has warning work (queue or in
  flight), the merge batch is open, or the presenter has anything waiting in the
  FIFO (a routine alert, a briefing, a camera reaction). Fillers use
  `turnPolicy: "queue"` and `priority: "normal"` lines, so a new warning
  steers in and its urgent line cuts ahead in the voice queue.
- **Voice.** No filler while `voice.status` says mode `off` (logged once), and
  none for `SHOW_RUNNER_FILLER_STOP_HOLD_SECONDS` (300) after the operator's
  `voice.stop` (`voice.stopped`), or until a line plays again. Frozen: none.
- **Kinds**, rotated (never the same twice in a row; nothing repeated within
  the last 4 when another fits), each only when its data exists:

  | Kind | Who | Grounded in |
  |---|---|---|
  | `recap` | both | `alerts.recap` counts, totals, active list, in-effect list |
  | `radar` | both | `radar_walkthrough` (Gale) / `radar_status` (Cheif) |
  | `safety` | both | NWS national safety lines matched to the events in effect (`SAFETY_LINES`, the presenters' safety-actions skill); the alert's own NWS instruction wins |
  | `next-hour` | both | alerts whose fact-sheet end time is within the hour, and future "will be near" times, on the sync clock (`alerts.recap` now carries `expiresAt` and `willBeNear`) |
  | `watches` | Gale | the watch in effect (`alert_facts`) |
  | `outlook`, `discussions` | Gale | `spc_outlook_summary`, `spc_discussions_summary` (replay: SPC's archive) |
  | `next-risk` | Gale | SPC's Day 2/3 next risk day from the app's `/api/scenes/next-risk` (`SHOW_RUNNER_APP_URL`, read at most every 30 min); live only, quiet only |
  | `handoff` | Cheif | Cheif's line "Gale, back to you.", the air to Gale and Gale's recap cue (only with `SHOW_RUNNER_HANDBACK` on) |
  | `about` | Gale | what the stream is (fixed text); says REPLAY in a replay; quiet only |

  While a warning is in effect Gale gets no `about` or `next-risk`. Cheif's
  kinds are `recap`, `safety`, `next-hour`, `handoff`. Gale's cues say not to
  read a warning (no end times, no actions).
- **The message** (`type: "filler"`): the kind, the silence and threshold, the
  `data` copied from the hub (nothing computed into new numbers), and a cue:
  facts only from the data and the presenter's tools, one speak call under 40
  words. In a replay it is marked REPLAY, and only replay data is used.
- **Log:** every cue is logged (`[runner] filler <kind> -> <presenter> after N s
  of silence (threshold T s, live|replay)`) and recorded (`history` kind
  `filler`); `GET /status` shows `fillers` (silence now, thresholds, last 5).
- `SHOW_RUNNER_FILLERS=off` turns them off. Gale's 60-second segments still run
  as before; a segment counts as a cue for the silence rule.

## Camera cut queue

Hussain (2026-12-22): "if scout finds camera showing what is happening, add to
queue so presenters can cut to camera and react". Code:
`lib/cameras/camera-queue.mjs`, the hub (`socket-server.mjs`), the runner.

```
camera-scout camera_recommend ──POST /brief (from camera-scout, cameras: [{sourceId, cameraId, shows?, frameTime?}], alertId?)──▶ runner
runner ──cameras.enqueue──▶ hub: re-checks each camera ──▶ camera queue ──cameras:queue / agent.event camera.queue──▶ pages, runner
presenter overlay_take (camera overlay of a queued camera) or obs.scene Split View / Multi-Cam ──▶ hub agent.event camera.cut ──▶ runner ──▶ reaction cue
```

- **Who gets in.** The hub checks every camera itself, never on the caller's
  word: not in a replay; cameras on (`CAMERAS_AUTO`, Settings); the camera
  overlay's own gate (`onAirCheck`: an `allowed` / `allowed_with_attribution`
  verdict with a verified quote, terms re-checked, the camera in its source's
  current list, a still image); a credit; a **LIVE** frame probed now; and a
  warning in effect (Split View's `sceneWarnings`) with the camera inside its
  polygon or within 40 mi (Multi-Cam's reach). The runner passes the warning it
  last asked the scout about as a hint.
- **Entry:** id (`sourceId/cameraId`, de-duplicated: a repeat refreshes it),
  place, source, credit, the warning (key, id, NWS name, areas, until), inside
  or distance to the polygon and bearing from its centre, frame time, label,
  expiry. camera-scout's vision note (`shows`) is kept only with the frame
  time it describes. Cap 8, nearest first.
- **Expiry:** the warning ends (gone from the sync's warnings, or its until
  time passes on the sync clock), the frame goes stale (frame time + the
  source's stale window), cameras switched off, or a replay. Every
  `CAMERA_QUEUE_PRUNE_SECONDS` (60) the hub re-checks each entry (licence, list,
  a fresh frame) and drops what fails.
- **Commands:** `cameras.queue` (read: `entries`, `auto`, `mode`, a note on how
  to cut), `cameras.enqueue { cameras, alertId? }` (agent key; returns
  `added` and `refused` with reasons), `cameras.dismiss { id }` (admin).
  Events: `cameras:queue` on the default namespace (for /controls), and
  `agent.event` `camera.queue` / `camera.cut`.
- **Presenters** see the queue in `overlay_list` (`cameraQueue`) and cut with
  the existing tools: `overlay_stage` the `camera` overlay with only
  `sourceId` and `cameraId`, then `overlay_take`. Split View's panel B and
  Multi-Cam show queued cameras first (`/api/scenes/cameras` reads
  `cameras.queue`). Multi-Cam still needs 2+ live approved feeds.
- **Reaction.** When the hub sees a queued camera go on air (a `tab.go` whose
  `camera` overlay props name a queued camera, or `obs.scene` to Split View /
  Multi-Cam with queued cameras near the top warning) it emits `camera.cut`.
  The runner queues a `camera-cut` message for the presenter on air, held
  while any warning is waiting or in flight, dropped after 2 minutes: the
  place, credit, warning (NWS name, areas, until as given), where the camera
  sits, frame time and LIVE label; no description of the picture unless a
  vision note is attached (then only that, with its frame time). The camera's
  place and credit are registered with the speak guard (`guard.context`).
  Never in a replay.
- `/controls` shows nothing yet: a redesign is in progress on another branch.
  It can subscribe to `cameras:queue` (or call `cameras.queue`) and offer
  `cameras.dismiss`.

## Presenter read-only tools

| Tool | Who | Reads |
|---|---|---|
| `alert_facts` | both | one alert's fact sheet and state by any id (hub `alerts.fact`) |
| `active_recap` | both | counts exactly as the alert sync publishes them, what is active (fact sheets), every alert the sync has in effect (`inEffect`, the ticker's list) and what ended lately (hub `alerts.recap`) |
| `nws_alert`, `nws_active_alerts` | both (and the meteorologists, camera-scout) | as before, measured on the sync clock; in a replay, the replay's alerts and state, never today's |
| `spc_outlook_summary` | Gale | the SPC Day 1 outlook headline and summary as SPC wrote them; in a replay, SPC's archive for the replay time |
| `spc_discussions_summary` | Gale | SPC mesoscale discussions in effect (in a replay, the ones around the replay time) |
| `radar_walkthrough` | Gale | the radar view on air, the alert sync's alerts in effect (hub `alerts.synced`: those with a polygon in the view's bounds, zone-based ones such as watches apart, the counts) and gale-meteorologist's latest briefing (runner `GET /briefings/latest`) |

## Briefings: `brief_presenter`

A tool in both meteorologists' tool folders. The sender and its presenter are
fixed by the agent (cheif-meteorologist briefs Cheif, gale-meteorologist
briefs Gale). Input: `text`, `priority` (`urgent` | `queued`), optional
`warning` and `alertIds`. It posts to the runner's `POST /brief`
(`SHOW_RUNNER_URL`, default `http://127.0.0.1:3003`, agent key).

| Priority | warning | Goes to | How |
|---|---|---|---|
| `urgent` | false | the presenter on air | `steer`: interrupts at the next safe point |
| `urgent` | true | Cheif (handoff from Gale first, as for alerts) | Cheif's queue, after the warnings themselves |
| `queued` | false | the meteorologist's own presenter | FIFO, delivered when that presenter is idle, with `queue` |
| `queued` | true | Cheif | FIFO, as above |

The FIFO holds routine alerts and queued briefings together, in arrival
order per presenter, one delivery per presenter at a time. Cap
`SHOW_RUNNER_QUEUE_CAP` (20): a full queue refuses the briefing (`429`, the
meteorologist is told); nothing older is dropped. Expiry
`SHOW_RUNNER_QUEUE_TTL_SECONDS` (600): an item not delivered by then is
dropped and logged, never delivered late. The text is passed on word for word.

`GET /status` (agent key) shows who is on air, Cheif's queue, the FIFO and
each presenter's session. `GET /briefings/latest?presenter=gale` returns the
latest briefing for a presenter (the radar walk-through reads it). Every
briefing's text is also registered with the speak guard (`guard.context`).

## Presenter overlay tools

In both presenters' tool folders. Thin wrappers over Agent Mode; the
speaker is fixed by the agent.

| Tool | Agent Mode | Does |
|---|---|---|
| `overlay_list` | `overlays.list`, `state.get` | read-only: editorial overlays (ids, props, animation), data overlay ids, what is live, what each tab holds |
| `overlay_stage` | `tab.stage` | stage an editorial overlay into a tab |
| `overlay_take` | `tab.go` | take a tab live, when the presenter's latest line starts (`afterLine`) |
| `obs_scene` | `obs.scene`, `obs.program` | switch the OBS program scene (the seven Derecho scenes; the stinger plays automatically), or read it; docs/SCENES.md |

- **On air only.** Each call first reads `voice.status`; the presenter who is
  not on air gets a refusal ("gale is not on air (on air: cheif). Only the
  presenter on air may use the overlay tools.") and nothing is sent.
- **Not the lower third.** The meteorologists run it (below). `overlay_list`
  lists it under `meteorologistOverlays` (read-only), `overlay_stage` refuses
  it ("The meteorologists run the lower third; presenters don't stage, change
  or hide it."), and `overlay_take` (and `speak`'s `takeTab`) refuses a tab
  that would put it on or off air or change its props.
- **Editorial only.** Data overlays are `radar`, `alert-counter`,
  `alert-ticker`, `alert-box`, `new-alert-box`, `bug`, `bug-time`, any id
  that looks like radar, alert, ticker, counter or bug data (when unsure it
  is data), and the ids in `DERECHO_DATA_OVERLAYS`. `overlay_stage` refuses
  them. `overlay_take` refuses a tab that would put a data overlay on or off
  air or change its live props (Hussain's `tab.go` rule keeps everything the
  tab does not mention).
- Every other registered overlay counts as editorial (today: `camera`). No
  `live.patch`, `live.hide` or `tab.clear` wrapper for presenters, and no
  pinned-overlays wrapper (waiting on Hussain).

## Lower third: the meteorologists' `lower_third`

Hussain, 2026-12-22: the lower third summarizes what is happening right now
("Damaging winds pushing into Lubbock"), not the bare alert name, and the
background meteorologists own it, not the presenters. Both meteorologists have
`lower_third` (`agents/<met>/agent/tools/lower_third.ts`, logic in
`lib/show-runner/lower-third.mjs`), through the hub with the agent key.

- `action: "set"` puts it on air or updates it: `tab.clear` + `tab.stage`
  (the lower third only) + `tab.go` on the meteorologists' own tab
  (`LOWER_THIRD_TAB`, default `purple`; presenters never use it), so nothing
  else in any tab moves. Props: `headline`, `details` (the place), `alertType`
  (tile colour and icon, the NWS colours), `showTime`; `alertIds` cites the
  alerts it is about. `action: "clear"` is `live.hide lower-third`.
- **Who edits when** (one owner at a time): warnings and emergencies are
  Cheif's meteorologist's, the same split as briefings. A lower third whose
  `alertType` is a Warning or Emergency, and anything while one is on air,
  can only be set, changed or cleared by `cheif-meteorologist`. Otherwise
  the meteorologist whose presenter is on air (`voice.status`) runs it. The
  other gets a 409 refusal naming the owner, and nothing is sent.
- **Pace:** one change per 20 s across both meteorologists
  (`LOWER_THIRD_MIN_INTERVAL_MS`, shared through `.lower-third-state.json`,
  `LOWER_THIRD_STATE_FILE`, `off` for memory only), unless the change is a new
  warning (a Warning or Emergency `alertType` citing an alert id the last
  change did not). A refusal is a 429 with `retryAfterMs`. An update identical
  to what is live is skipped (`unchanged: true`, nothing sent). A clear is
  never held back.
- **Headline rule** (`headlineProblem` in `lib/show-runner/overlays.mjs`, plus
  grounding in `lowerThirdProblem`):
  - a short present-tense summary, at most 48 characters (`HEADLINE_MAX_CHARS`:
    one line at Geist Medium 30 beside the place and time chips; the bar drops
    the time, then the place, before it would ever cut the headline), one line;
  - never only an alert name: with the alert names taken out, at least two
    words of its own remain ("Wind Advisory", "Wind Advisory for Lubbock"
    are refused);
  - an alert name in it is the exact NWS name (the 111 NWS events in
    `lib/overlays/nws-colors.json`, plus Tornado / Flash Flood Emergency), with
    nothing added: brackets and status words ("Updated", "Expired",
    "Cancelled", "Extended"...) are refused anywhere in a headline that names
    an alert, and "New", "Now", "Continues", hazard words ("Severe Storm
    Warning") right next to the name are refused; a lower-case or mangled name
    ("wind advisory", "Severe T-storm Warning") is refused;
  - grounded: every cited alert must be in effect in the alert sync
    (`alerts.fact`, else the sync's in-effect list); an alert name in the
    headline, and a set `alertType`, need a cited alert of that name; numbers
    are allowed only when they appear in a cited alert (digits compared with
    separators dropped, so "4:45" matches "445"); radar and SPC numbers stay
    in the spoken briefing;
  - the place goes in `details` (at most 40 characters).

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
| `SHOW_RUNNER_DEDUPE_HOURS` | `12` | how long an announced alert stays announced (in memory and in the state file) |
| `SHOW_RUNNER_STATE_FILE` | `.show-runner-state.json` (repo root, gitignored) | what was announced and which ends were handled, across restarts |
| `SHOW_RUNNER_STATE` | `on` | `off` keeps that state in memory only |
| `SHOW_RUNNER_POLL_MS` | `500` | session poll and tick (the bridge pool must see the speech run low within a second) |
| `SHOW_RUNNER_HANDBACK` / `SHOW_RUNNER_HANDBACK_SECONDS` | `on` / `3` | the air back to Gale when Cheif's queue is empty (was 20) |
| `SHOW_RUNNER_BRIDGES` | `on` | the incoming presenter's bridge line at every handoff |
| `SHOW_RUNNER_SEQUENCES` | `on` | handoffs and handbacks as locked sequences; `off` = the old front lines |
| `SHOW_RUNNER_REENTRY_SECONDS` | `12` | after a sequence cut by a warning: how long the presenter on air has to write the re-entry before the runner says one |
| `SHOT_PLANS` | `on` | `off` turns shot plans, map-follow and the cadence off |
| `RUNNER_POINT_TAB` | `red` | the preview tab the runner's crew points are staged in |
| `SCENE_POLICY` / `SCENE_MIN_SECONDS` | `on` / `20` | the scene policy and the hold (scenes, and a presenter's view choice against the runner) |
| `SEGMENT_BANK` / `SEGMENT_BANK_FILE` | `on` / `.segment-bank.json` | the segment bank (docs/SEGMENT-BANK.md) |
| `SHOW_RUNNER_STALL_SECONDS` | `25` | a cue on air unanswered this long: template read (warning), or a grounded runner line (pool off) |
| `SHOW_RUNNER_TURN_TIMEOUT_SECONDS` | `45` | a Cheif warning turn that never settles: reminded once, then the template (was 120) |
| `SHOW_RUNNER_SILENCE_LOG_SECONDS` | `5` | every silence longer than this is logged with its cause |
| `SHOW_RUNNER_LOOKAHEAD` / `SHOW_RUNNER_LOOKAHEAD_SECONDS` | `on` / `40` | cue the next lines when less speech than this is ahead (at least the model's answer time + 10 s) |
| `SHOW_RUNNER_CUE_TIMEOUT_SECONDS` | `60` | an unanswered cue stops holding back the next one |
| `SHOW_RUNNER_BRIDGE_POOL` / `SHOW_RUNNER_BRIDGE_AT_SECONDS` | `on` / `3` | instant runner lines when this little speech is left and nothing is queued |
| `SHOW_RUNNER_BRIDGE_NO_REPEAT_MINUTES` | `5` | a bridge line is never said twice within this |
| `SHOW_RUNNER_MS_PER_WORD` | `400` | speech-length estimate (the hub's `voice.queued` estMs uses the voice service's own) |
| `SHOW_RUNNER_GALE_SEGMENTS` / `SHOW_RUNNER_GALE_SEGMENT_SECONDS` | `on` / `60` | Gale's segment cues between warnings |
| `SHOW_RUNNER_ASK_METEOROLOGIST` / `SHOW_RUNNER_GALE_MET_URL` | `on` / `http://127.0.0.1:2104` | ask gale-meteorologist for radar briefings |
| `SHOW_RUNNER_ASK_CAMERA_SCOUT` / `SHOW_RUNNER_CAMERA_SCOUT_URL` | `on` / `http://127.0.0.1:2105` | ask camera-scout for cameras once per warning (skipped while `CAMERAS_AUTO=off` or the Settings toggle is off; docs/CAMERA-SCOUT.md) |
| `SHOW_RUNNER_FILLERS` | `on` | `off` turns the no-dead-air fillers off |
| `SHOW_RUNNER_FILLER_SEVERE_SECONDS` / `SHOW_RUNNER_FILLER_QUIET_SECONDS` | `20` / `45` | silence before a filler, with / without a warning in effect |
| `SHOW_RUNNER_FILLER_STOP_HOLD_SECONDS` | `300` | no filler this long after the operator's `voice.stop` |
| `SHOW_RUNNER_APP_URL` | `http://localhost:3001` | the app, for SPC's next risk day (`/api/scenes/next-risk`) |
| `CAMERA_QUEUE_PRUNE_SECONDS` | `60` | (hub) how often queued cameras are re-checked |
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
   ask Cheif to show it; `overlay_list` shows what Cheif may use. Gale's calls
   are refused while Cheif has the air.

8. **Kill switch**: the operator freeze in the UI stops the runner from
   waking anyone and refuses every agent command (423).

9. **Another pass**: the replay loops, but the runner remembers what it
   announced for 12 h. Stop and restart `npm run dev:replay` (or only the
   runner) for a fresh pass, and set Gale on air again if you want the
   handoff again.

10. **Guard log**: `logs/guard.log` has every blocked line, its reasons and
    every template read, with the sync clock.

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
  overlays exactly as they were; a presenter's lower third refused; the
  meteorologists' `lower_third` set and clear through the hub;
- Cheif's queue: severity order (a Tornado Warning before a Severe
  Thunderstorm Warning that arrived first), one warning per message, one at a
  time, a reminder then the template when no line came, ends forwarded (an
  unread warning that ended goes out as ended), Gale's spoken handoff before
  the switch, the handback with Cheif's line, Gale's rotating segments and the
  meteorologist ask, a newer update replacing a queued one;
- agent folders: presenter tools present (speak ends the turn; Gale has no
  urgent priority), meteorologists have `lower_third` and presenters do not,
  no meteorologist `instructions.md` or skill changed beyond the approved
  lower-third lines (2026-12-22);
- restarts, on the real replay split at the v2 restart point (7:33:30 PM):
  without the state file only Bledsoe's end reaches Cheif (the v2 bug); with
  it the four lost ends do, nothing read before is read again as new, an end
  already handled is not handled again, replay and live state stay apart, a
  replay started over is read again, reconcile with no state marks nothing as
  read, TTL pruning, and the file store (atomic write, reload in a new
  runner, a broken file set aside).

Section 12 covers continuous talk; section 13 locked sequences in the runner:
re-entry after a cut (the presenter on air cued once, the runner's own
reentry sequence after 12 s and not before, nothing when the presenter
writes it, none for a cut re-entry or while Cheif's read still plays), a
banked segment as one `voice.sequence` with its pre-voiced audio, handoff
(`gate all`, toss then answer, before the switch, front-line fallback when
refused) and handback (`gate normal`) as sequences, and a tool list in every
cue (warning, handback, look-ahead, filler, re-entry). `npm run test:scenes`
section 8 covers the director (shot plans per kind, map-follow matching,
rate limit and hold, overrides, return to default, replay isolation, the
cadence in a simulated show).

`npm run test:voice` covers the guard on the first rehearsal's errors (each is
blocked), the geography rules on all 80 v2 lines
(`test/fixtures/voice/rehearsal-v2-lines.json`, checked against the registry
built from the replay at each line's replay time: only L64, L70 and L77 are
blocked; L22/L26/L35 get `md-area`, L80 `watch-subset`) and on the same lines
said correctly (each passes), the templates (each passes), the speak desk (block, one retry,
template, logging, air-time replacement), the voice queue (severity order,
superseded lines, handoff lines first) and locked sequences (section 14:
voiced first, nothing inserted, gates, cut at a sentence end and never
resumed, limits; section 7: the speak tools fix the main speaker and allow
only `cheif` / `gale` in `lines[]`). `npm run test:alerts` covers the fact
sheets, `alert.end` and the hub's `alerts.fact` / `alerts.recap` /
`alerts.clock` / `alerts.synced` / `guard.context` and a blocked `voice.speak`;
`npm run test:weather` covers `nws_alert` on the sync clock and SPC products
for the replay time; `npm run test:agent` covers takes tied to their line;
`npm run test:overlays` the headline rule (summary accepted, bare and mangled
alert names refused, invented numbers refused), presenters refused on the
lower third, and `lower_third`'s owner, rate limit, dedupe and grounding.
