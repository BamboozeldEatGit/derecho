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

**Split View** (`/scene/split`) — two panels 856×640 at x 96 and x 968, y 118,
radius 12:

- 2+ warnings with a polygon: the two most severe, a radar zoom on each;
- 1 warning: the zoom, and in panel B an approved live public camera near it
  (camera-scout's rules: `allowed` / `allowed_with_attribution` only, terms
  re-checked, `CAMERAS_AUTO=off` respected, the credit always shown, LIVE only
  on a fresh frame), else one full-width zoom;
- no warning: an empty state saying so.

Each radar panel is the radar component itself (MapLibre, OpenFreeMap
basemap, MRMS loop, warning outlines, the Updated label bottom left and the
map credit bottom right inside the panel). Its label, top left: the alert
colour, the event name exactly as NWS gives it, the areas as NWS lists them
("Jackson, AL"), and "Until 7:00 PM CT" in the counties' own zone. When the
areas' zone is not certain (a state split across zones, such as Florida or
Tennessee, or areas in two zones), the time is left out rather than guessed.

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

The watch-map toggle is **not built** (see Open points).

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
transition command. The presenters' instructions and skills are not changed in this PR;
the proposed text is in the PR description.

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
| `lib/scenes/watchdog.mjs`, `obs-ws.mjs` | Auto Standby state machine, a small obs-websocket client |
| `components/scenes/*`, `app/scene/*` | the content pages |
| `app/api/scenes/{outlook,next-risk,cameras}`, `app/api/health` | server routes |
| `scripts/scene-setup.mjs`, `scripts/standby-watchdog.mjs` | setup, watchdog |
| `npm run test:scenes` | tests (no network, no OBS) |

## Open points

- **Watch map** on the Outlook scene: not built. SPC publishes active watches
  as KMZ parallelograms (`products/watch/ActiveWW.kmz`), and SPC notes that
  the official watch is its county list; the alert sync carries watches
  without geometry. Drawing them needs county shapes joined to the watch's
  county codes.
- **`/N` with OBS authentication**: the `/N` page connects to OBS without a
  password. Proposed (not done, to keep the page as it is): fall back to the
  hub's `obs:state` scene list (same order) when its own connection fails.
- **County time zones** in split states (Florida, Tennessee, ...): labels
  leave the time out there; a county-level zone table would allow it.
