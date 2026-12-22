# Alert sync

The alert sync drives the data overlays (alert counter, ticker, new-alert box,
bug time) from code, straight from the NWS feed. No presenter is involved:
presenters drive editorial overlays only; the sync feeds data.

```
api.weather.gov/alerts/active  (or a recorded replay set)
      │ poll ~45 s, If-None-Match / If-Modified-Since, honours Cache-Control
      ▼
scripts/alert-sync.mjs  (lib/alerts/*)
      │ diff by alert id → new / updated / cancelled / expired
      │ build overlay data (counter, ticker, box queue, bug time, status)
      ▼ socket.io /data namespace
Hub (socket-server.mjs)
      ├─ data:update  → browsers (overlays: lib/alerts/useAlertData.ts)
      ├─ alert.new    → browsers, /agent (agent.event), AGENT_CALLBACK_URL
      ├─ alert.update, alert.end → /agent (agent.event), for the show runner
      └─ alerts.get   → Agent Mode command (read-only)
```

The sync never touches what is on air. Which overlays are visible stays with
the scene (tab) or the operator; the sync only supplies their data, so a scene
change never resets it.

## Running it

| Command | What it does |
|---|---|
| `npm run dev` | Next.js + hub + live alert sync (third `concurrently` process, `alerts`) |
| `npm run dev:replay` | Next.js + hub + the bundled replay at 10x, looping (no live polling); the radar shows the archived MRMS radar on the replay clock, never live (docs/RADAR.md, "Replay mode") |
| `npm run alerts:sync` | the live sync on its own |
| `npm run alerts:replay` | the bundled replay at 10x on its own (stop the live sync first) |
| `npm run alerts:record -- --out recordings/<name> [--minutes 180]` | record live snapshots into a replay folder |
| `npm run alerts:build-replay -- --start ISO --end ISO --out DIR` | build a replay set from archived NWS alerts |
| `npm run test:alerts` | fixtures test (no network) |

Only run one sync against a hub at a time: the hub keeps whatever was
published last.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `NWS_USER_AGENT` | (required for live) | api.weather.gov User-Agent with contact details, shared with the weather tools. Without it the sync keeps running and publishes `status.state: "error"`. |
| `ALERT_AREA` | `CONUS` | `CONUS` (48 states + DC), `ALL`, or a comma list of state codes (`OK,TX`). Asked of the API (`?area=`) and re-checked per alert by its UGC codes, so marine zones drop out. |
| `ALERT_POLL_SECONDS` | `45` | poll interval (30 s minimum; a longer `Cache-Control: max-age` wins) |
| `ALERT_BOX_SECONDS` | `5` | how long a new warning stays in the new-alert box; the sync republishes when it is up, without waiting for the next poll (`0` = the old 10-minute window) |
| `ALERT_TIMEZONE` | `America/Chicago` | zone for the bug time and for "until" labels when NWS gives no zone |
| `ALERT_SYNC_HUB_URL` | `http://localhost:$SOCKET_PORT` | hub address |
| `ALERT_SYNC_KEY` | (unset) | shared token for the hub's `/data` namespace. Unset: the hub only accepts `/data` from this machine. |
| `ALERT_SYNC` | (on) | `off` stops `npm run dev` from starting the live sync |
| `ALERT_REPLAY_SPEED` | `1` | replay speed when `--speed` is not given |

## Polling and failure

- Conditional GETs through the shared weather client (`lib/weather/http.mjs`
  `getConditional`): same User-Agent, 10 s timeout, one retry on 5xx, timeouts
  and network errors, none on 4xx. A 304 means "no change": only the clock
  runs (alerts whose time passed expire).
- Next poll: `max(ALERT_POLL_SECONDS, 30 s, Cache-Control max-age)`.
- After a failed poll: backoff 45 s, 90 s, then every 120 s.
- A failure never produces values. The last real data stays published with
  `status.stale: true` and `status.state: "stale"` (overlays show a stale
  indicator). Before the first good poll, counts are `null` (unknown), not 0.
  An empty feed is a good poll: counts are 0 and the ticker is empty.
- `status.stale` is also set when the last good poll is over 3 minutes old.

## Diffing

By alert id (`lib/alerts/diff.mjs`). Only `status: "Actual"` messages count.

- **new**: an `Alert` message with no known references.
- **updated**: an `Update` message (or one that references an alert we hold);
  it replaces the alerts it references.
- **cancelled**: a `Cancel` message, or one whose VTEC actions are all
  `CAN`/`EXP` (NWS sends expirations as `Alert`/`Update` with `EXP`).
- **expired**: its "until" time passed (`ends`, then VTEC end, then
  `expires`), or it left the feed without a cancel.
- The first good snapshot is the baseline: nothing in it is announced, so a
  restart never re-announces alerts already in effect.

## The data (`data:update`, `alerts.get`)

Typed in `lib/alerts/types.ts` (`AlertOverlayData`). Built in
`lib/alerts/overlay-data.mjs`.

- `counter`: counts by NWS event name, one per real event (the zone segments
  of one warning, or one watch number across offices, count once). A Tornado /
  Flash Flood Emergency counts under its own name (`emergencyLabel`), so it
  never hides inside the warnings count. `items` is
  the 3 most severe types through advisories; `label` is the NWS name, plural
  when the count is not 1 ("Tornado Warnings"). `visible: false` when nothing
  is active. `totals` by tier.
- `ticker.items`: one per event through watches, most severe first, with
  `event`, `areas`, `place`, `untilLabel` ("Until 7:00 PM CST", in the zone
  NWS used in the headline) and a ready `text`.
- `box.queue`: new Tornado / Severe Thunderstorm / Flash Flood Warnings (and
  Tornado / Flash Flood Emergencies, including an update that upgrades to one)
  from the last `ALERT_BOX_SECONDS` (5 s; `0` = 10 minutes) that are still in effect, most severe first, with
  the NWS chips (Observed, Radar indicated, 70 mph wind, 1.75 in hail, PDS,
  damage threat).
- `bug`: the sync's clock (`time`, `label`, `zone`, `rate`). In replay it is
  the replayed time, running at the replay speed. `bug.focus` is where the
  most severe weather is: the most severe active event whose areas all sit in
  one time zone by state (`timeZone`, `label`, `zone`, `event`, `place`);
  states split across zones are never guessed, and the NWS headline zone is
  not used (it is the issuing office's zone). `null` when none qualifies; the
  bug then uses the coverage zone.
- `warnings.items`: the radar's warnings layer. Every active alert that
  carries NWS polygon `geometry` (`id`, `key`, `event`, `severity`, `tier`,
  `until`, `polygons`: outer rings as `[lon, lat]`, exactly as NWS sent them).
  Zone-based alerts without geometry are left out (no zone shapes are looked
  up or guessed). Empty before the first good poll. In replay these are the
  replay's alerts only; the browser never asks api.weather.gov itself.
- `status`: `state` (`starting` | `ok` | `stale` | `error`), `stale`,
  `mode` (`live` | `replay`), `lastSuccessAt`, `feedUpdated`, `error`,
  `lastChanges`, `activeCount`.

Alert names are the NWS `event` strings exactly as given.

## `alert.new`

One event per real new event (segments merged), after the baseline:

- `/agent` namespace: `agent.event` with `type: "alert.new"`
- default namespace: `alert.new`
- webhook: `AGENT_CALLBACK_URL` gets `{ type: "alert.new", ... }`

Fields: `kind` (`new` | `upgrade`), `id`, `event`, `emergencyLabel`, `tier`,
`box` (raises the new-alert box), `areas`, `place`, `until`, `untilLabel`,
`chips`, `severity`, `urgency`, `certainty`, `senderName`, `headline`, `sent`,
`url`, `mode` (`replay` events must never be read as live), `at`.

Each event also carries `key`: one key per real event (VTEC
`office.phenomenon.significance.etn`; watches share one number across
offices), stable across updates.

## Events issued in parts

A watch is issued in parts: each office whose counties it covers sends its own
message with the same watch number (Tornado Watch 728 on Dec 14: NWS Melbourne
at 5:44 PM CST for Brevard, Lake, Orange, Osceola, Seminole and Volusia; NWS
Tampa Bay at 5:46 PM for Hardee, Hillsborough, Manatee, Pasco, Pinellas, Polk,
DeSoto and Sarasota). A warning can come in zone segments the same way. They
share one event `key`, but each office updates and cancels only its own part.

The event is the union of every part still in effect
(`lib/alerts/segments.mjs`):

- every `alert.new` / `alert.update` fact sheet for the event lists the
  counties (and the NWS place lists) of all its active parts, with
  `segments` (each part's id, office, status and counties). The message that
  changed leads: its id, status, times and text. Another part's marine zones
  are not added as counties;
- a part that arrives after the event is on air (Tampa Bay's, two minutes
  after Melbourne's) is sent as an `alert.update` with `segmentAdded: true`
  and the union sheet, so the hub holds every county. It raises no box and
  the show runner does not re-read it;
- one office's update replaces only that office's part (Melbourne's 8:00 PM
  update: Brevard, Orange, Osceola, Seminole), so the event keeps the other
  offices' counties;
- one part's cancel or expiry while others stay in effect is an `alert.end`
  with `partial: true`, `remainingAreas` and `remainingIds`; the hub's
  registry then removes only that part's counties (Melbourne's cancel of
  Lake and Volusia leaves the watch active for the other 12).

Before this, the sync dropped a part added later (Tampa Bay's) and the hub's
registry replaced the event's sheet with whichever office's message came last,
so after Melbourne's 8:00 PM update the hub held only Melbourne's four counties
(rehearsal v2, L80). The ticker and counter always grouped every part.

## `alert.update`

One event for every update (NWS `Update` message, or one that references an
alert in effect) after the baseline, with the same fields as `alert.new`
plus `kind: "update"`, `replaces` (the ids it replaced) and
`upgradedToEmergency`, and `segmentAdded: true` for another part of an event
already on air (above). It goes to the `/agent` namespace only (`agent.event`
with `type: "alert.update"`); browsers and the webhook are unchanged. The show
runner uses it to re-announce an update only when severity rises or the NWS
tags change.

## `alert.end`

One event for every alert in effect that ends after the baseline, `/agent`
only (`agent.event` with `type: "alert.end"`):

- `kind: "cancel"`: an NWS `Cancel` message or VTEC `CAN` (`reason: "cancelled"`);
- `kind: "expire"`: an NWS VTEC `EXP` message ("will be allowed to expire",
  `reason: "cancelled"`), or its time passed (`reason: "ended"`);
- `reason: "dropped"`: it left the feed without either (the runner ignores it).

Fields: `id` (the alert that ended), `endedBy` (the NWS message that ended
it), `key`, `event`, `emergencyLabel`, `tier`, `areas`, `endedAreas` (the
counties the cancel names; a cancel for some counties leaves the rest in
effect), `until`, `sent`, `senderName`, `mode`, `at`, `factSheet`, and
`partial`, `remainingAreas`, `remainingIds` (other parts of the event still in
effect; `partial: false` when nothing remains).

## Fact sheets

`alert.new`, `alert.update` and `alert.end` carry `factSheet`
(`lib/alerts/fact-sheet.mjs`), built in code from the NWS message on the
sync clock: `event`, `status` (`new` | `update` | `cancel` | `expire`),
`state`, `counties` (with state), `areaText`, `places` (the exact list from
the alert text, in order: "Locations impacted include", the "will be near"
lines, "Other locations"; for a watch, its "THIS INCLUDES THE CITIES OF"
list), `timeZone` (the county's local zone: the state table, else the zone
NWS wrote in the text times; never the headline's office zone), `expires`
(`local` "4:15 PM CST", `spoken` "4:15 PM Central"), `hazard`, `source`,
`impact`, `location` and `motion` as NWS states them, `detection` (observed
or radar indicated, this message), `willBeNear` (passed times removed),
`instruction`, `rank` (severity order) and, for an end, `end` (the ending
message's counties and text).

The hub keeps the latest sheet per event (`lib/alerts/registry.mjs`) for
Agent Mode `alerts.fact` (by any id), `alerts.recap` (the counter's counts,
active and recently ended alerts, each with its event `key`, and `inEffect`:
every alert the sync has in effect, from its ticker, with its `key`) and `alerts.clock` (the sync clock and mode), all
read-only, and for the speak guard. `alerts.synced` (optionally with a radar
view's `bounds`) returns the sync's alerts in effect from its own published
data, with those whose polygon is in the view marked (`lib/alerts/in-view.mjs`).

The show runner (docs/SHOW-RUNNER.md) wakes the presenters from these events.
There is no presenter logic in the sync.

## tab.go rule

Hussain's rule (2026-12-19): when `tab.go` switches scenes, any overlay the
target tab does not mention stays on air exactly as it is (props included).
Only overlays the tab explicitly sets on or off change:

- **on**: enabled in the tab (as before);
- **off**: staged with `tab.stage { enabled: false }` (the hub remembers it per
  tab; `state.get` shows it as `explicitOff`; `tab.clear` forgets it).

So data overlays survive scene changes unless a scene turns them off. A tab
that only turns something off is a valid `tab.go`; a tab that mentions
nothing is still a 400. `tab.go` now also returns `kept` and `off`.

This applies to Agent Mode `tab.go` only. The operator UI's own TRANSITION
button and input auto-apply are unchanged and still replace the live set.

## Replay

A replay set is a folder:

- `manifest.json`: `format: "derecho-alert-replay/1"`, `title`, `source`,
  `notes`, `area`, `end`, and `snapshots: [{ t, ids }]`;
- `alerts.json.gz`: every feature once, by id.

Each snapshot is the `/alerts/active` body at time `t` (the features with
those ids). The replay clock starts at the first snapshot and runs at
`--speed`; every poll returns the latest snapshot at or before the clock (a
304 when it has not changed). Polls are scaled by the speed too. With
`--loop` it restarts and re-baselines at the end; without it the last data
stays published. Everything published in replay carries `mode: "replay"`.

Bundled set: `test/fixtures/alerts/replay-2026-12-14-southeast` (about 60 KB),
14 Dec 2026 21Z to 15 Dec 03Z: tornado warnings in Alabama, Tennessee and the
Tampa Bay area, a Florida tornado watch, severe thunderstorm and flash flood
warnings. Every feature is a real NWS message from api.weather.gov's alert
archive, verbatim. The snapshots are reconstructed (a message is in the
snapshot at T when it was sent at or before T, has not expired, and no message
sent by T references it), every 2 minutes, so they approximate what
`/alerts/active` returned. Only convective events were fetched (tornado,
severe thunderstorm and flash flood warnings and watches), so winter, marine
and advisory products are absent from that set. api.weather.gov only keeps recent
alerts (on 2026-12-19 the oldest it returned were from 2026-12-12), so build or
record a severe day within a few days of it.

`npm run alerts:record` writes live polls in the same format, byte-for-byte.
`recordings/` is gitignored.
