# Stream output (OBS)

Everything Derecho puts on air is drawn by one page: `/streamout`. It renders
whatever is live in the overlay controller (radar, stream bug, alert counter,
new alert box, lower third) on a transparent 1920×1080 frame. OBS shows it as
a browser source on top of the camera, footage or radar scene.

## The overlays

All of them are built from the Figma file "Derecho" (page **Overlays**) and
registered in `user/overlays/registry.ts`. Positions are Figma pixels on the
1920×1080 frame.

| id | Kind | What it is | Where |
|---|---|---|---|
| `radar` | data | Derecho radar (docs/RADAR.md): MRMS reflectivity over an OpenFreeMap basemap (towns, roads, borders), warning polygons, "Updated" label bottom left, map credit bottom right | full frame, lowest |
| `bug` | data | Stream bug: the Derecho mark, then a text slot that rolls between the wordmark and the local time where the most severe weather is (4 s each, 0.5 s roll). Mark only while the lower third is up. Prop `variant`: Default, White (busy footage), Ink (bright skies, snow, daylight), Mark only. | x 96, bottom y 1004 |
| `alert-counter` | data | The 3 most severe active alert types nationwide, in chips of each event's official NWS colour with black (or, on dark colours, white) text ("1 Tornado Warning", "4 Flash Flood Warnings"); see **Alert colours** below. Hidden when nothing is active. | x 96, y 54 |
| `alert-box` | data | New alert box: slides in from the left, directly under the alert counter chips, when a new Tornado / Severe Thunderstorm / Flash Flood Warning (or an emergency) is issued. Alert name, place, until time and one NWS tag. One at a time, most severe first. Never covers the counter. | top left, x 96, y 98 |
| `lower-third` | editorial | One-line story bar: topic tile, headline, place and local time. Props `headline`, `details` (place), `alertType` (NWS name; the tile takes that event's NWS colour only while that alert type is active), `icon`, `timeZone`, `showTime`. | x 152–1824, y 952 |

There is no ticker yet: it has no Figma design.

**Alert colours.** Every alert is drawn in its own official NWS hazard colour,
from the "Watch/Warning/Advisory Event Codes and Colors" table at
https://www.weather.gov/help-map, saved as data in
`lib/overlays/nws-colors.json` (event name exactly as NWS gives it -> hex, with
the source URL and fetch date; 111 events, fetched 2026-12-22). So a Severe
Thunderstorm Warning is orange `#FFA500`, a High Wind Warning goldenrod
`#DAA520` and a Blizzard Warning orange-red `#FF4500`, where the old design
tiers drew all three the same orange. Helpers live in `lib/overlays/format.mjs`
(`alertColor`, `alertColorForEvent`, `alertPalette`, `textOn`).

- **Where:** alert counter chips; new alert box (icon tile, name, tag chip tint,
  dot-matrix texture); lower third tile and its dot-matrix texture; the Split
  View scene's warning label bar. The radar's warning polygons are unchanged:
  they use their own severity colours (`alertTierColour`, docs/RADAR.md), not
  the alert colours.
- **Emergencies** (Tornado Emergency, Flash Flood Emergency, and PDS alerts in
  the new alert box) are not separate NWS events, so they keep Derecho's
  emergency magenta `#E724AB`. The counter groups by NWS event, so a PDS alert
  there is counted (and coloured) with its event.
- **Fallback:** an event the table does not have, or one NWS colours
  "Transparent" (Child Abduction Emergency, Blue Alert), takes its design-tier
  colour (`ALERT_COLOR`: warning `#FA8927`, watch `#FAD03E`, advisory
  `#5CD0EA`, ...). Statements with no tier get no alert colour.
- **Tiers still order things:** which alerts win, the counter's top 3, box
  priority and sorting all use the tiers as before; only the colour changed.
- **Readability (WCAG AA, 4.5:1), checked for every colour in the table by
  `npm run test:overlays`:**
  - One shade per alert everywhere (tile, chip, alert name, dot matrix,
    scene label bar): the official colour, or, when it is too dark to read on
    the dark surface (e.g. Flash Flood Warning `#8B0000`), the same hue
    lightened toward white only as far as 4.5:1 on the surface needs. Bright
    colours (Tornado Warning red, Severe Thunderstorm Warning orange) are
    unchanged.
  - Text and icons on that shade are black whenever black reaches 4.5:1,
    otherwise white.
  - The tag chip is that colour at 20% over the surface, with its text
    lightened further only as far as 4.5:1 on the tint needs.

**Corners of the frame** (1920×1080), so nothing collides:

| Where | What |
|---|---|
| top left, x 96, y 54–86 | alert counter |
| top left, x 96, from y 98 (12 px under the counter chips) | new alert box |
| bottom left, x 96, y 964–1004 | stream bug |
| bottom left, x 16, y ≈ 1035–1064 | radar "Updated" label (radar only) |
| x 136–1824, y 952–1016 | lower third |
| bottom right, 16 px in, y ≈ 1038–1064 | radar map credit (radar only) |

**Map credit.** While the radar is on air its credit line is always on screen,
bottom right: `OpenFreeMap © OpenMapTiles Data from OpenStreetMap · Radar: NOAA MRMS`
(`Borders: US Census Bureau · Radar: NOAA MRMS` when the basemap has fallen
back to plain borders). OpenFreeMap requires that line on video; the
OpenMapTiles and OpenStreetMap parts are required by their licences. Do not
crop, cover or key it out in OBS: keep anything placed over the radar scene
away from the bottom-right corner below y 1030.

**Data overlays** read the alert sync (`useAlertData()`, docs/ALERT-SYNC.md).
They never show a made-up value: with no data (the sync has never had a good
poll) the counter and box draw nothing and the bug shows only the wordmark;
when the feed is stale they keep the last real values, dimmed. The bug and the
lower third run the sync's clock, so in replay mode they show the replay time.
The local time "where the weather is" comes from the most severe alert whose
areas sit in one time zone (by state); states split across zones are never
guessed, and then the coverage zone (`ALERT_TIMEZONE`) is used, always shown
with its zone.

**Editorial overlays** belong to the presenter on air (overlay tools,
docs/SHOW-RUNNER.md), except the lower third, which the meteorologists run
with `lower_third` on the purple tab (docs/SHOW-RUNNER.md, "Lower third").
Its headline is a short summary of what is happening now, at most 48
characters ("Damaging winds pushing into Lubbock"), never only an alert name. Presenters cannot stage data overlays: the tools refuse
any overlay with `kind: "data"` in the registry, the ids in
`lib/show-runner/overlays.mjs`, or `DERECHO_DATA_OVERLAYS`.

Scene changes follow the tab.go neutral rule (docs/ALERT-SYNC.md): a tab that
does not mention the data overlays leaves them on air. Put the data overlays
and radar on air once in a base tab (green); the meteorologists' lower third
uses purple.

## Running it

On the show PC (Node 24+, Docker for the radar ingester):

```bash
npm install
cp .env.example .env        # fill in AGENT_API_KEY, AGENT_ADMIN_KEY, NWS_USER_AGENT, ...
npm run radar:ingest        # terminal 1: radar data (Docker)
npm run dev                 # terminal 2: app :3001, hub :3002, live alert sync, show runner
```

For a rehearsal with the recorded 14 Dec 2026 severe day instead of the live
feed: `npm run dev:replay` (replay at 10x, looping; everything it publishes is
marked `mode: "replay"`).

Then put the base look on air once (Agent Mode must be on: `/settings` →
Agent Mode, or the admin key):

```bash
for id in radar bug alert-counter alert-box; do
  curl -s -X POST http://localhost:3002/agent/command -H "Authorization: Bearer $AGENT_ADMIN_KEY" \
    -H "Content-Type: application/json" -d "{\"command\":\"tab.stage\",\"args\":{\"tab\":\"green\",\"overlayId\":\"$id\",\"enabled\":true}}"
done
curl -s -X POST http://localhost:3002/agent/command -H "Authorization: Bearer $AGENT_ADMIN_KEY" \
  -H "Content-Type: application/json" -d '{"command":"tab.go","args":{"tab":"green"}}'
```

(Or open `http://localhost:3001`, tick those overlays in Preview Green and
press TRANSITION.)

A lower third by hand, on the blue tab:

```bash
curl -s -X POST http://localhost:3002/agent/command -H "Authorization: Bearer $AGENT_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":"tab.stage","args":{"tab":"blue","overlayId":"lower-third","enabled":true,"props":{"headline":"Storms firing along the dryline","details":"Western Oklahoma"}}}'
curl -s -X POST http://localhost:3002/agent/command -H "Authorization: Bearer $AGENT_ADMIN_KEY" \
  -H "Content-Type: application/json" -d '{"command":"tab.go","args":{"tab":"blue"}}'
```

To take it down, stage it off on another tab and take that tab:
`tab.stage {"tab":"yellow","overlayId":"lower-third","enabled":false}`, then
`tab.go {"tab":"yellow"}`.

In dev mode the Next.js dev badge is switched off (`next.config.ts`), so
nothing extra lands on the output. For a long show, `npm run build` then
`npm run start:live` (`next start -p 3001` with the hub, live sync and
runner, as in `npm run dev`) is lighter on the PC. The 24/7 live test on the
mini PC: docs/LIVE-TEST.md.

## OBS: the browser sources

With the Derecho scene collection (obs/README.md, docs/SCENES.md) each scene
has its **own** overlay output, `http://localhost:3001/<N>`
(`app/[inputNumber]/page.tsx`): the same overlays as `/streamout`, minus what
that scene's config hides (the radar on scenes whose content draws its own
map), plus its own props after the stinger. N is the scene's position in
obs-websocket's scene list, counted from the bottom of OBS's Scenes dock
(Radar Wide /7 ... Quiet Weather /2); reordering scenes changes the numbers.
`/streamout` stays as the single shared output for a setup without per-scene
configs. The settings below apply to every overlay source either way.

1. In OBS, add a **Browser** source to every scene that carries graphics,
   with the scene's content below it (the Derecho collection already has
   them: "Derecho overlays <scene> (/N)").
2. Settings:
   - **URL**: `http://localhost:3001/<N>` (Derecho collection) or `http://localhost:3001/streamout`
   - **Width**: `1920`, **Height**: `1080`
   - **Use custom frame rate**: on, **FPS**: `30`
   - **Custom CSS**: `body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }`
     (the OBS default; the page is transparent itself)
   - **Shutdown source when not visible**: off (the overlays keep their state
     and the bug its cycle)
   - **Refresh browser when scene becomes active**: off
   - **Control audio via OBS**: on (voices play from the separate `/voice`
     source, docs/VOICE.md)
3. Put the source at the top of the scene's source list, at 0,0, unscaled
   (right click → Transform → Reset Transform). The output canvas should be
   1920×1080 too (Settings → Video: Base and Output 1920×1080, 30 FPS).
4. If the page ever looks stale, right click the source → **Refresh**.
5. The radar map is WebGL (MapLibre): keep OBS → Settings → Advanced →
   **Enable Browser Source Hardware Acceleration** on (the default). Without
   WebGL the radar still draws, as the plain-border v1 map.
6. The basemap loads tiles from `tiles.openfreemap.org`, so the show PC needs
   internet for towns and roads (the radar ingester needs it anyway). If the
   tiles cannot load within 12 s, or for an offline show, the radar falls back
   to plain borders by itself; for a fully local basemap use a PMTiles extract
   (docs/RADAR.md, "Public instance or self-hosted PMTiles").

`/previewout` is the same page for what is staged in the selected preview tab
(useful as a second source in Studio Mode). `/voice` is the audio source.

## Going live privately on YouTube (a test stream)

1. YouTube Studio → **Create** → **Go live** (the first time, YouTube can take
   up to 24 hours to enable live streaming on the channel).
2. Choose **Stream** (streaming software), then in the stream settings:
   - Title, for example "Derecho test stream"
   - **Visibility: Private** (only the signed-in channel can watch) or
     Unlisted (anyone with the link)
   - Audience: not made for kids
   - Latency: Normal or Low latency
3. Copy the **stream key** (Stream settings → Stream key). Treat it like a
   password: never commit it or paste it in chat.
4. OBS → Settings → **Stream**: Service **YouTube - RTMPS**, then either
   "Connect Account" or "Use Stream Key" and paste the key.
5. OBS → Settings → **Output** (Advanced): encoder NVENC or x264, rate
   control CBR, bitrate 6000–9000 Kbps for 1080p30, keyframe interval 2 s.
   Settings → **Video**: 1920×1080, 30 FPS.
6. **Start Streaming** in OBS. In YouTube Studio the preview turns on after a
   few seconds; press **Go live** if auto-start is off. Watch it from the
   channel (signed in) to check the overlays, the radar and the voices.
7. **Stop Streaming** in OBS, then **End stream** in YouTube Studio.

YouTube shows its own LIVE badge, so the overlays carry no Live tag.

## Checking the output without OBS

Open `http://localhost:3001/streamout` in a browser window sized 1920×1080
(the page scales the 1920×1080 frame to the window). The test stream capture
used Playwright with headless Chromium on `/streamout`, screenshots with a
transparent background, plus a composite over a still for review.
