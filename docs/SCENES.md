# Scenes (OBS)

The seven OBS scenes of the Figma page **Scenes** (file `g8XfnnEMf3jwJkGEzMCWJm`,
page 99:1273), as code: what each scene shows, where it comes from, and how
the overlays sit on top. The OBS collection is `obs/Derecho.json`
(install: obs/README.md).

## How a scene is built

Every scene except Standby has two browser sources, bottom to top:

1. **content** (Split View, Multi-Cam, Outlook, Quiet Weather only): a
   `/scene/*` page, forest `#011B16` 1920×1080, that draws the scene's own
   picture (radar zooms, cameras, the SPC map);
2. **overlays**: the scene's own overlay output `http://localhost:3001/<N>`
   (`app/[inputNumber]/page.tsx`). It draws whatever is live in the overlay
   controller (radar, bug, alert counter, alert box, lower third, camera),
   minus what that scene's config switches off, with the stinger sync below.

Plus the shared **Derecho voice** source (`/voice`, audio), parked below the
canvas.

### The overlay outputs: `/N`

`/N` is the OBS scene at position N of obs-websocket's `GetSceneList`, which
lists scenes **bottom-first** (obs-websocket reverses OBS's own order; the
`/inputs` page shows the same numbers). With Radar Wide at the top of OBS's
scene list and Standby at the bottom:

| Scene (OBS list, top to bottom) | Overlay output | Content page | Hidden on this output |
|---|---|---|---|
| Radar Wide | `/7` | – (the output's radar is the picture) | – |
| Warning Focus | `/6` | – (the output's radar, zoomed) | – (radar gets `focus: most-severe`) |
| Split View | `/5` | `/scene/split` | radar, camera |
| Multi-Cam | `/4` | `/scene/multicam` | radar, camera |
| Outlook | `/3` | `/scene/outlook` | radar, camera |
| Quiet Weather | `/2` | `/scene/quiet` | radar |
| Standby | `/1` (no source) | – (the "Be right back" image) | everything (no overlay source) |

**Adding, removing or reordering scenes in OBS changes these numbers** (every
scene below the change moves). Keep the order; `npm run scenes:setup` checks
it and refuses to write configs when it does not match.

The per-scene behaviour is the existing `[inputNumber]` semantics (built for
the basketball streams), unchanged:

- An overlay live on the master output is drawn on scene N's output unless
  the scene's `inputOverlayConfigs` entry says `enabled: false`. Hiding is
  immediate and does not depend on the transition.
- A scene's own props (`enabled: true` with `props`) apply while that scene is
  on program, after the transition's video has ended (OBS mode: the first
  activation after the page loads, then each `SceneTransitionVideoEnded`). The
  master's live props win on any key they both have, and the master holds
  every registry prop with its default, so a per-scene prop works only for a
  key that is **not** in the overlay registry. That is why the radar's
  `focus` is not a registry prop.
- The configs are keyed by OBS scene UUID and never auto-apply
  (`autoApply: false`): auto-apply would run `applyInputOverlayConfig`, which
  takes the preview tab to live on every scene change. Here each scene only
  filters its own output; the tabs and the presenters' overlays stay as they
  are.

### Setup: `npm run scenes:setup`

`scripts/scene-setup.mjs` writes those configs and sets `broadcastMode` to
`"obs"`, through the hub like a browser does (it reads `state:update` and
`obs:state`, merges, sends `state:update`). Run it once after installing the
collection, with OBS, the hub and the app running and the operator UI
(`http://localhost:3001`) opened once since the hub started. `-- --dry-run`
prints what it would write. The same entries can be edited by hand on
`/inputs` (Scenes).

Requirement of the existing `/N` page: it finds its scene by connecting to
OBS from the browser source **without a password** (`ObsWebSocketClient(obsUrl, "")`).
With OBS WebSocket authentication on, `/N` cannot find its scene and draws
nothing. Either turn authentication off in OBS (Tools → WebSocket Server
Settings; the hub still connects), or see "Open points" below.

### The stinger and the per-scene props

The collection's default transition is **Derecho stinger**
(`obs/stinger/derecho-stinger.webm`, 1000 ms, cut at 500 ms, crossfade audio,
no track matte). OBS emits `SceneTransitionVideoEnded` when the stinger video
has finished; the hub forwards OBS events to every page (`obs:event`),
`useBroadcastAutoApply` (in the root layout, so on every page) records it as
`sceneTransitionVideoEndedAt`, and the `/N` page of the scene on program then
switches its per-scene props on. The hub now subscribes to OBS's Transitions
events (`eventSubscriptions` bit `1 << 4`); before this change it did not, so
the event never reached the app. With a transition that has no video (Cut,
Fade), per-scene props apply only on a scene's first activation after its
page loads.

For Warning Focus this means: the zoom applies when the stinger has finished
(at 1000 ms); between the cut (500 ms) and the end of the video the output
shows the master radar view under the stinger's last frames.

## The scenes

**Radar Wide** — the regional radar exactly as staged (the master `radar`
overlay, its `view` preset), with every data overlay.

**Warning Focus** — the same radar, zoomed on the most severe active warning
polygon (`focus: "most-severe"` from the scene's config), or on the warning
named in the master prop `focusAlert` (its event key, alert id or exact NWS
event name; a presenter or the operator sets it with `live.patch` when it is
in `AGENT_LIVE_PATCH_ALLOW`). The box is the polygon's extent plus 35 % on each
side, at least 0.9° tall and wide. No warning with a polygon: the view preset.
A zoomed radar posts no hub snapshots (they carry the preset's view id; Radar
Wide's output keeps posting them).

**Split View** (`/scene/split`) — layouts and panels come from
`lib/scenes/split-layout.mjs` (shared by the page, the crew overlay and the
tests), Figma `g8XfnnEMf3jwJkGEzMCWJm` page "Scenes" and Hussain's drafts of
2026-12-22:

| Layout | Geometry | When |
|---|---|---|
| `two-panel` | A and B 856×640 at x 96 / x 968, y 118; counter chips top left (the overlay); Cheif's orb at home bottom right, over panel B's corner | 2+ warnings, or a presenter's choice |
| `radar-cam` | one radar panel x 96–1392, y 118–910; right column x 1416–1824 with the crew orb at its top and the camera 408×230 bottom-aligned with the radar (fully off the map) | auto when one warning is in focus and one approved live camera is up |
| `single` | one full-width zoom | auto only: one warning, no camera |
| `empty` | an empty state saying there is nothing to show | auto only |

What is in each panel is the hub's view state (`lib/scenes/view-hub.mjs`,
hub commands `split.view` / `split.state`), so every `/N` page and
`/streamout` agree and a page opened later gets the current state on
connect. Sources, first match wins: a presenter's `split_view`, the runner's
shot plans and map-follow (two warnings named in one line put one in each
panel; a camera reaction puts the camera in B), then the automatic choice
(the two most severe warnings; or one warning plus an approved live public
camera near it, under camera-scout's rules: `allowed` /
`allowed_with_attribution` only, terms re-checked, `CAMERAS_AUTO=off`
respected, credit always shown, LIVE only on a fresh frame).

`split_view` (both presenters): `action set|swap|reset`, `panel a|b`,
`target` one of `warning:<id>`, `place:<town>`, `county:<name, ST>`,
`state:<name>`, `md:<n>`, `watch:<n>`, `outlook:day1|day2|day3`,
`camera:<id>` (approved and LIVE in the camera queue only) or `auto`, and
`layout two-panel|radar-cam|auto`. Refused, with "keep talking, don't
retry": expired warnings, unknown places, cameras not approved or not live,
MDs / watches not in effect, and live data during a replay. A presenter's
choice holds for `SCENE_MIN_SECONDS` against the runner; a new warning always
wins. A panel whose target goes stale (warning ended, camera left the queue,
MD / watch expired) falls back to auto by itself.

Each radar panel is the radar component itself (MapLibre, OpenFreeMap
basemap, MRMS loop, warning outlines, the Updated label and the map credit
inside the panel). Labels sit small, bottom left inside each panel: the
alert colour, the event name exactly as NWS gives it, the areas as NWS lists
them ("Jackson, AL"), and "Until 7:00 PM CT" in the counties' own zone (left
out when the zone is not certain rather than guessed); a camera's credit; "MD
1234" / the watch number with SPC's wording. Panels are `#0F1513` cards with
a 1 px neutral/800 border, no shadow. Empty background areas of Split View,
Multi-Cam, Outlook and Quiet Weather carry a very subtle, slowly turning
dot-matrix grid (`DotGridBackground` in `components/scenes/SceneKit.tsx`),
never over radar or a camera.

**Multi-Cam** (`/scene/multicam`) — up to four approved live camera feeds
(856×316 at x 96 / 968, y 118 / 450) near the most severe warning, each with
its credit and LIVE tag. Only with **2 or more** live approved feeds; otherwise
a clear fallback state ("Live cameras unavailable", why, and which scene to
use). The hub enforces the same rule: `obs.scene` with `Multi-Cam` is refused
(409) with `fallback` (`Split View` when there is a warning, `Warning Focus`
otherwise) and `liveFeeds`, and nothing is switched. In a replay, with the
cameras switched off, with no warning, or when the check does not answer in
12 s, it is refused as well. `SCENE_MULTICAM_GUARD=off` turns the hub's check
off (the page still shows its fallback).

**Outlook** (`/scene/outlook`) — SPC's Day 1 categorical convective outlook
from SPC's official non-layered GeoJSON
(`https://www.spc.noaa.gov/products/outlook/day1otlk_cat.nolyr.geojson`, as
listed on https://www.spc.noaa.gov/gis/; the non-layered file has no
overlapping polygons, so each area is filled once), drawn on the radar's
OpenFreeMap basemap in SPC's own category colours (each feature's `fill` and
`stroke`, at 62 % fill opacity). Legend top right with SPC's labels and the
issued time in the coverage zone (the alert sync's zone, `ALERT_TIMEZONE`).
Credit bottom right: `Outlook: NOAA SPC · OpenFreeMap © OpenMapTiles Data from OpenStreetMap`
(`Borders: US Census Bureau` in the basemap fallback). In a replay: SPC's
archived Day 1 issuance current at the replay clock
(`products/outlook/archive/<year>/day1otlk_<stamp>_cat.nolyr.geojson`),
never today's; with no replay clock, nothing. If SPC cannot be read: "SPC
outlook unavailable" and the reason.

Outlook layers (`lib/scenes/spc-layers.mjs`, `components/scenes/OutlookScene.tsx`),
set by `spc_view` (hub `spc.view`) or the runner's SPC shot plan:

- `day1` (default), `day2`, `day3`: SPC's categorical outlooks (live, or
  SPC's archive for the replay time);
- `mds`: active mesoscale discussions, SPC's own `LAT...LON` polygon as a
  neutral outline with an "MD 1234" label. Live from SPC's MD RSS feed and MD
  pages (`https://www.spc.noaa.gov/products/spcmdrss.xml`,
  `.../products/md/mdNNNN.html`, polled every few minutes with
  `NWS_USER_AGENT`); in a replay only the MDs in effect at the replay clock,
  from a recorded copy in `test/fixtures/spc` or SPC's MD archive for that
  year, never today's;
- `watches`: the NWS Tornado / Severe Thunderstorm Watch messages the alert
  sync holds (the replay's in a replay), grouped by watch number (VTEC ETN),
  drawn from their counties' Census shapes in the official NWS watch colours
  with the number.

`spc_view action focus focus md:<n>|watch:<n>` flies the map to it and opens
a small card with SPC's exact wording: number, "Concerning", areas affected,
probability of watch issuance, valid until in the counties' local zone.
`action clear` closes it. The scene credits "SPC". Mint is never on the map.
If the program is not on Outlook, `spc_view` asks for it through the scene
policy.

**Radar moves (`radar_view`).** Both presenters' `radar_view` (hub
`radar.view`) targets `warning:<id>` (its polygon with padding),
`place:<town the radar labels>`, `county:<name, ST>`, `state:<name>`,
`md:<n>`, `watch:<n>`, a preset or `auto`, on Radar Wide, Warning Focus and
Split View panels only (refused clearly elsewhere). The state lives in the
hub's view state, not in per-scene registry props, so it reaches the `/N`
pages. Every move is a fly-to of 900 ms, ease standard (0.4, 0, 0.2, 1), no
bounce (`lib/scenes/fly.mjs`), on the radar and the Outlook map alike.
Places come from `lib/scenes/geo-index.mjs` (Census counties and states, the
radar's own place labels); nothing is geocoded or guessed.

**Quiet Weather** (`/scene/quiet`) — the national radar loop with no warning
outlines, and a **Next risk day** card (x 96, y 118): the first of SPC's Day 2
and Day 3 categorical outlooks with a Slight risk or higher, its level and the
weekday of its valid date in the coverage zone ("Slight Risk · Monday", "SPC
Day 3 outlook, level 2 of 5"). If neither has one: "No Slight risk or higher
in SPC's Day 2 and Day 3 outlooks". If an outlook cannot be read, or in a
replay, the card is not drawn. No current conditions: the repo has an NWS
observations tool, but no configured station for the show's area, so nothing
is shown rather than a guessed place.

**Standby** — the "Be right back" image only, no overlays.

## Scene rules: required and forbidden components

Scenes are not neutral: each scene's config (`lib/scenes/obs-scenes.mjs`
`DERECHO_SCENES`) carries `required` (overlays forced on while the scene is on
program, with any props they need) and `forbidden` (forced off). The hub
(`socket-server.mjs`, logic in `lib/scenes/scene-rules.mjs`) applies them in
the same state change as the scene on every path: `obs_scene`, a line's visual
cue, the show runner, `/controls`' TRANSITION, and a switch made in OBS itself
(reported back as CurrentProgramSceneChanged).

| Scene | Required | Forbidden |
|---|---|---|
| Radar Wide | bug, alert-counter | |
| Warning Focus | bug, alert-counter, alert-box (alertId = the focused warning), lower-third (the warning's exact NWS name and county-local end time, its county, alert colour; locked) | |
| Split View | bug, lower-third (fills from the focused warning only when the meteorologists have none up), crew | |
| Multi-Cam | bug, lower-third (same fill as Split View) | |
| Outlook | bug | |
| Quiet Weather | bug, crew | |
| Standby | | every overlay (`["*"]`); radar, bug, counter, alert box (unpinned), crew and graphics come back when Standby ends; the lower third and camera do not (their words age) |

Not overlays, so not in the rules: Multi-Cam's LIVE / credit labels (drawn on
every tile by `/scene/multicam`; the camera overlay is hidden on that output)
and Outlook's legend and SPC credit (drawn by `/scene/outlook`).

- Props are literals (checked against `user/overlays/registry.ts`) or bindings
  to the focused warning: `$focus.alertId`, `$focus.name`, `$focus.nameUntil`
  ("Tornado Warning until 7:15 PM CT"), `$focus.place`, `$focus.alertType`,
  `$focus.timeZone`, `$focus.until`. The focused warning is the radar's hub
  target when it is a warning, else the one Warning Focus zooms on
  (`pickFocus`). Bindings fill from the alert sync's data only: with no
  warning (or a warning whose counties span time zones, so no county-local end
  time) the component is reported as required-but-empty in `on_air_state` and
  is not invented; a fill the hub made earlier comes off when its warning ends.
- `fill: "always"` (default) locks the filled props while the scene is up;
  `fill: "if-empty"` fills only when the overlay has nothing of its own.
- Refusals: a cue part, `live.hide`, `live.patch`, a `tab.go` take or an
  operator's toggle that would turn a required component off, a forbidden one
  on, or change a locked prop is refused with the reason. The line still airs;
  cue refusals land in the speaker's `refusedCues`, the others in
  `on_air_state.sceneRules.refused` (and the operator's On air panel). A
  meteorologist's warning lower third for the focused warning on Warning Focus
  is "kept" (not a refusal): the scene already shows it.
- `on_air_state`: every overlay has `rule` (required / forbidden / free) and,
  when it applies, `requiredEmpty`; `sceneRules` lists the program scene's
  required ids (with locked props), forbidden ids, required-but-empty and
  recent refusals.
- Editing: `/controls` shows each scene's required components as locked chips
  under its button; the lock button opens the editor (Free / Required /
  Forbidden per overlay, props with bindings, fill). The hub checks the rule
  and refuses a bad one with the reason. Saved rules live in the show state
  (`state.sceneRules`, by scene name), stored with the rest of the state like
  the per-scene overlay configs; Reset goes back to the default. Hub commands:
  `scene.rules` (read) and `scene.rules.set` (admin key).

## Auto Standby: `npm run standby:watchdog`

`scripts/standby-watchdog.mjs`, its own process. Every 2 s it asks the app
(`GET /api/health`) and the hub (its Socket.io handshake). If either has not
answered for 15 s it switches OBS to Standby; when both answer again for 5 s
it switches back to the scene it left. It talks to OBS itself
(`OBS_URL`, `OBS_PASSWORD`), so it works while the hub is down.

It never fights people or presenters (`lib/scenes/watchdog.mjs`):

- one switch to Standby per outage, never from Standby;
- it switches back only if it put Standby on air and Standby is still on
  program: anyone who moved to another scene during the outage wins;
- a Standby someone else chose is never undone;
- with OBS unreachable it does nothing.

| Variable | Default |
|---|---|
| `STANDBY_WATCHDOG` | on (`off` idles) |
| `STANDBY_APP_URL` / `STANDBY_HUB_URL` | `http://localhost:3001` / `http://localhost:$SOCKET_PORT` |
| `STANDBY_SCENE` | `Standby` |
| `STANDBY_DOWN_SECONDS` / `STANDBY_UP_SECONDS` / `STANDBY_CHECK_MS` | 15 / 5 / 2000 |

## Presenters and the show runner

`obs.scene` (Agent Mode) reaches every scene in `AGENT_ALLOWED_SCENES`
(`.env.example` lists all seven). Multi-Cam is refused with a fallback as
above. The presenters switch scenes with their `obs_scene` tool
(`agents/<presenter>/agent/tools/obs_scene.ts`, `lib/show-runner/scenes-tool.mjs`):
on air only, the seven scenes, Standby only with a reason, the scene already
on program is not switched again, and every refusal (403, 409 with the
Multi-Cam fallback, 502, 503) says to keep talking and not retry. Without a
scene it reads the program scene (hub `obs.program`). The Derecho stinger is
the default transition, so it plays on every switch; there is no separate
transition command. Besides `obs_scene`, both presenters have `radar_view`,
`spc_view`, `split_view` and `crew_point` (above, and docs/CREW.md); their
"You run the broadcast" instructions and the `scenes-and-tabs` /
`overlays-on-air` skills (approved by Hussain) say when to use each.

### Scene policy (show runner)

The show runner also moves the program scene with the alerts
(`lib/show-runner/scene-policy.mjs`), through the same `obs.scene` with the
agent key, so `AGENT_ALLOWED_SCENES` and the operator's freeze still decide.
First match wins: Cheif starts reading a new warning -> Warning Focus (at
once, skipping the rate limit); Cheif has warning work -> no change; two or
more warnings -> Split View; one warning -> Warning Focus; Gale on the SPC
outlook / discussions segment -> Outlook; no watches or warnings -> Quiet
Weather; watches only -> Radar Wide. Never Multi-Cam or Standby.

- At most one switch per `SCENE_MIN_SECONDS` (20); a refused switch counts,
  so a 403 is not retried every tick. It looks every 2 s (hub `alerts.recap`,
  then `obs.program` / `obs.scene` only when a scene is called for).
- It does not fight the presenters or the operator: when the program scene is
  not the one it last put up, it holds that scene until the alerts change (a
  new warning read by Cheif is the exception). The same holds for the scene on
  program when the runner starts.
- Nothing while the operator has Agent Mode frozen. `SCENE_POLICY=off` turns it off.

The runner's director (`lib/show-runner/director.mjs`, docs/SHOW-RUNNER.md
"Shot plans, map-follow and the visual cadence") also asks for scenes and
moves the maps per spoken line. It goes through the same hold (no switch
within `SCENE_MIN_SECONDS` of the last unless a warning starts), never
Standby, Multi-Cam checked by the hub; `SHOT_PLANS=off` turns it off.

## Data rules

- Nothing on these pages is made up: no data, nothing drawn or an honest
  empty state; stale alert data is drawn dimmed, as the other data overlays.
- Alert names exactly as NWS gives them; times in the counties' own zone.
- Replay (`npm run dev:replay`): alerts are the replay's (from the alert
  sync), the radar is archived MRMS on the replay clock, the outlook is SPC's
  archive for the replay time; cameras and the next-risk card are not shown.
- Palette: Forest canvas, Mint the only UI accent (never on a map), alert
  colours from the overlay tokens, Geist.

## Code

| Path | What |
|---|---|
| `lib/scenes/obs-scenes.mjs` | the scenes, their `/N`, the per-scene configs, the order check |
| `lib/scenes/warnings.mjs` | warnings for Split View / Warning Focus: order, labels, zoom boxes, layouts |
| `lib/scenes/multicam.mjs`, `multicam-server.mjs` | live feed rules, the 2-feed decision, the hub gate |
| `lib/scenes/outlook.mjs` | SPC categorical parsing, URLs (live / archive), next risk day |
| `lib/scenes/view-state.mjs`, `view-hub.mjs`, `useViewState.ts` | the hub's view state (radar view, Split View panels, Outlook layer / focus), target parsing, line matching, holds and stale fallback |
| `lib/scenes/split-layout.mjs` | Split View layouts, geometry and panel resolution |
| `lib/scenes/spc-layers.mjs`, `geo-index.mjs`, `fly.mjs` | MDs and watches, counties / states / places, the fly-to |
| `lib/scenes/watchdog.mjs`, `obs-ws.mjs` | Auto Standby state machine, a small obs-websocket client |
| `components/scenes/*`, `app/scene/*` | the content pages |
| `app/api/scenes/{outlook,next-risk,cameras}`, `app/api/health` | server routes |
| `scripts/scene-setup.mjs`, `scripts/standby-watchdog.mjs` | setup, watchdog |
| `npm run test:scenes` | tests (no network, no OBS) |

## Open points

- **`/N` with OBS authentication**: the `/N` page connects to OBS without a
  password. Proposed (not done, to keep the page as it is): fall back to the
  hub's `obs:state` scene list (same order) when its own connection fails.
- **County time zones** in split states (Florida, Tennessee, ...): MD and
  watch cards read the county's zone from `geo-index.mjs`; warning labels
  still leave the time out when the areas' zone is not certain.
