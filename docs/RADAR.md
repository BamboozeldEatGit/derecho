# Derecho Radar Engine v1

Derecho's own radar, rendered as a normal overlay on `/streamout`, driven through the overlay controller like every other overlay. v1 is national/regional reflectivity only — real NOAA MRMS data, always time-stamped, in the Derecho radar palette.

## Architecture

```
NOAA MRMS S3 (public)  →  radar ingester (Python, Docker, localhost:8077)
                                                     │
                                                     ▼
                                              /radar/latest.json
                                              /radar/frames/<key>.png
                                                     │
                                                     ▼
                                              Radar overlay (user/overlays/radar)
                                                     │
                                                     ▼
                                              /streamout (full 1920×1080)
                                                     │
                                                     ▼
                                              Hub snapshot (radar.snapshot)
                                                     │
                                                     ▼
                                              eve tools: view_radar / radar_status
```

## Data ingester (`radar/ingester/`)

- **Source:** NOAA MRMS, public S3 bucket `noaa-mrms-pds` (anonymous HTTPS).
- **Product:** `CONUS/MergedReflectivityQCComposite_00.50/YYYYMMDD/MRMS_MergedReflectivityQCComposite_00.50_YYYYMMDD-HHMMSS.grib2.gz`
- **Loop:** lists the last 30 min of keys in today's UTC folder (the bucket holds years, so it lists with `start-after`), keeps the newest 12, downloads, gunzips, decodes GRIB2 (eccodes/cfgrib), reads the valid time from the GRIB itself (not the clock).
- **Output per frame:** a PNG texture of dBZ quantized to 8 bits (0.5 dB steps, one reserved value for no-data) plus `meta.json`.
- **Rolling window:** newest 12 frames. Frames older than 30 minutes are deleted. No invention, interpolation, extrapolation or smoothing.
- **HTTP endpoint** (localhost only): `GET /radar/latest.json` (frame list + newest age in seconds) and `GET /radar/frames/<key>.png` (frame files). Replay mode adds `GET /radar/replay.json?at=<ISO>` and `GET /radar/replay/frames/<key>.png` (see [Replay mode](#replay-mode-archived-radar-for-rehearsals)).
- **Code:** `mrms.py` (list, download, decode, write a frame; shared by the live loop and the replay fetcher), `radar_core.py` (palette, valid time, grid, replay frame selection; no eccodes needed), `ingest.py` (live loop + HTTP), `fetch_replay.py` (archived frames for a replay window).
- **Dockerfile + npm script:** `npm run radar:ingest`

### Run the ingester

```bash
# from the repo root, so the shared lib/radar/palette.json is copied in
docker build -f radar/ingester/Dockerfile -t derecho-radar-ingester .
docker run --rm -p 127.0.0.1:8077:8077 derecho-radar-ingester
```

Or via npm:

```bash
npm run radar:ingest
```

## Replay mode: archived radar for rehearsals

`npm run dev:replay` plays real NWS alerts from 14 Dec 2026 21Z to 15 Dec 03Z
on the alert sync's replay clock (docs/ALERT-SYNC.md). The radar under them is
the archived radar for that same moment, never today's live radar.

**Data:** the same product as live, NOAA MRMS
`MergedReflectivityQCComposite_00.50` from the same public bucket
`noaa-mrms-pds`, which keeps the archive (checked 2026-12-20: 195 files every
~2 min from 14 Dec 20:30Z to 15 Dec 03:00Z, none missing). Decoded exactly
like a live frame (`mrms.py`): the GRIB's own valid time, the same palette, no
interpolation or smoothing. ecCodes reads MRMS valid times to the whole
minute (a `..._20261214-213237` file is valid 21:32Z), as live does.

**Licence / terms:** NOAA Open Data Dissemination (NODD) on the AWS Registry of
Open Data (https://registry.opendata.aws/noaa-mrms-pds/): "NOAA data
disseminated through NODD are open to the public and can be used as desired."
NOAA asks for attribution and no implied endorsement; Derecho shows the data
re-coloured into its palette, so it is "from NOAA MRMS", not unaltered NOAA
imagery. Anonymous HTTPS, no key, no account. Because the product is the same
as live, the radar's corner label is unchanged (`Updated <h:mm AM/PM> <zone>`
with the archived frame's real valid time).

**How it works:**

1. `npm run radar:fetch-replay` (once, ahead of time): `fetch_replay.py` in the
   ingester image lists the window in the bucket, downloads and decodes each
   file, and writes `<id>.png` + `<id>.meta.json` into the Docker volume
   `derecho-radar-replay` (about 160 MB for the default window, roughly 10 to 20
   minutes). A second run skips frames it already has. Other windows:
   `docker run --rm -v derecho-radar-replay:/app/replay derecho-radar-ingester python fetch_replay.py --start 2026-12-14T20:30:00Z --end 2026-12-15T03:00:00Z`
   (start 30 min before the alert replay's first snapshot so the loop has its
   history). Frames are never committed to git or baked into the image.
2. `npm run radar:ingest` mounts that volume at `/app/replay`. The ingester
   keeps its live loop, and also serves the archived frames on
   `GET /radar/replay.json?at=<ISO replay time>`: the frames valid at or
   before `at` and at most 30 min older, the newest 12, oldest first (exactly
   what live would have had at that moment, nothing from after it), with
   `ageSeconds` against `at`. No archived frame for that time: `404` with no
   frames. That route only reads the replay directory; the live frames are
   never served on it. `RADAR_LIVE=off` turns the live polling off for a
   replay-only run.
3. `npm run dev:replay` starts Next.js through `scripts/next-dev.mjs
   --radar-replay`, which sets `NEXT_PUBLIC_RADAR_MODE=replay` (the overlay)
   and `RADAR_MODE=replay` (the snapshot route). In replay mode the overlay:
   - reads the replay clock from the alert sync (`bug.time` run forward at
     `bug.rate`, the same clock as the bug and the warnings layer), and only
     when the sync itself is in replay; with no replay clock it asks for
     nothing and shows nothing;
   - asks `/radar/replay.json?at=<replay clock>` every 3 s and never
     `/radar/latest.json` (`lib/radar/replay.mjs`, `radarFramesUrl`);
   - accepts only frames under `/radar/replay/frames/` valid at or before the
     replay clock (`acceptReplayFrames`); anything else is refused;
   - ages frames against the replay clock, so Delayed / hidden behave as they
     would have live at that moment, and the label shows the newest archived
     frame's real valid time (e.g. `Updated 4:32 PM EST` at 21:32Z on the
     southeast view);
   - when there is no archived frame for the time, the ingester is not
     running, or it has no replay volume: the radar layer is cleared and the
     existing error chip shows the reason (`Radar: no archived radar frame for
     this replay time`). It never falls back to live.
   - The loop jumps back with the replay when it loops.
4. Snapshots carry `radarMode` (`live` | `replay`) and `replayClockUtc`. The
   snapshot route refuses (409) a snapshot from the other mode, so a live
   picture never reaches the agents during a rehearsal and a replay picture
   never reaches them as live. `view_radar` and `radar_status` add "REPLAY
   rehearsal: archived radar for replay time ..., not live." to their text.

`npm run dev` is unchanged (live).

### On Hussain's PC (Windows, Docker Desktop)

1. Start Docker Desktop and wait until it says "Engine running".
2. In the repo folder, once (and again only for a new replay window):
   `npm run radar:fetch-replay`. It builds the image, then prints one line per
   frame and ends with `done {"listed": 195, "framesInDir": 195, "failed": [] ...}`.
3. Terminal 1: `npm run radar:ingest` (leave it running; it should print
   `replay frames: 195 in /app/replay`). Check
   `http://localhost:8077/healthz` shows `"replayFrames": 195`.
4. Terminal 2 (and the agent terminals, docs/SHOW-RUNNER.md): `npm run dev:replay`.
   The Next.js log says `radar in REPLAY mode`.
5. Put the radar on air (southeast view for the Alabama / Florida storms). The
   first new warning (Coffee County, AL) comes about 3 real minutes in, with
   the archived 21:32Z radar under its polygon.

If the radar shows `Radar: ...` instead of echoes, the ingester is not
running, or the replay volume is empty (run step 2), or the replay time is
outside the fetched window.

## Palette and thresholds (`lib/radar/palette.ts`)

Single shared config file used by the renderer, the snapshot legend, and tests.

**Colours (Derecho radar palette):**

| Level | Colour | dBZ |
|-------|--------|-----|
| trace | #2C8977 | 5–15 |
| light | #4ADB94 | 15–25 |
| moderate | #76BC1F | 25–35 |
| heavy | #FADE4E | 35–45 |
| very-heavy | #FF9D36 | 45–50 |
| intense | #F84C41 | 50–55 |
| severe | #E8179B | 55–60 |
| extreme | #C48CFF | 60–65 |
| hail | #F4EFFF | 65+ |

Below 5 dBZ is transparent. Colours and breakpoints live in one file, `lib/radar/palette.json`, read by `lib/radar/palette.ts`, the ingester (`radar/ingester/radar_core.py`, copied into the image by the Dockerfile) and `scripts/test-radar.mjs`.

## Renderer (registered overlay)

- **Overlay id:** `radar`, priority `0` (lowest — bug, lower thirds and alerts sit on top).
- **Component:** `user/overlays/radar/RadarOverlay.tsx`.
- **Map:** MapLibre GL JS with an OpenFreeMap vector basemap (towns, roads, water, borders) in a dark Derecho style, Web Mercator. See [Basemap](#basemap-openfreemap). If the tiles fail, the radar keeps drawing over plain US Census borders; without WebGL the overlay draws the v1 2D radar (Census borders, plate carrée).
- **Radar layer:** the archived/live MRMS texture redrawn for the view in Web Mercator rows (`mercatorRowPlan`, nearest sampling, no blending between palette steps), shown as a MapLibre image layer with `raster-resampling: nearest` and no fade. Each loop frame is prepared once per view, so the loop only swaps images.
- **Warning polygons:** from the alert sync (`useAlertData()` / hub `data:update`, `warnings.items`, docs/ALERT-SYNC.md), the same source as the other data overlays. The browser never fetches api.weather.gov, so `npm run dev:replay` shows only the replay's warnings and `npm run dev` the sync's live ones. Outlined in alert-tier colour, most severe on top. Zone-based alerts without NWS geometry are not drawn. Data states as the other data overlays: no sync data yet, no polygons; stale sync data, the last real polygons dimmed; an alert past its "until" on the sync clock is dropped. Toggle with the `warnings` prop. Logic in `lib/radar/warnings.mjs`.
- **Loop:** 12 frames × 0.4 s each, hold the last frame 1.5 s, linear, no easing, no flashing.
- **Updated label:** always shows `Updated <local time> <zone>` using the newest frame's valid time and the time zone of the view's centre.
  - Exactly `Updated <h:mm AM/PM> <zone>` (e.g. `Updated 4:18 PM CST`), from `lib/radar/label.mjs`.
  - Newest frame over 10 min old → a "Delayed" chip beside the label.
  - Over 30 min old → radar layer hidden (map stays).
  - Never shows an old frame as current.
- **Props** (types the registry supports):
  - `view` (select): national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, austin
  - `loop` (boolean, default true)
  - `warnings` (boolean, default true)
  - `product` (select, only "reflectivity" for v1)
  - `focusAlert` (string): the warning Warning Focus zooms on, by event key, alert id or exact NWS event name; empty = the most severe
  - not in the registry (scene pages only, docs/SCENES.md): `focus` (`"most-severe"`, set by the Warning Focus scene's per-scene config: the radar fits the warning polygon's box instead of the preset), and the embed props `bounds`, `frameWidth`/`frameHeight`, `fixedScale`, `snapshots`, `timeZone` used by the Split View and Quiet Weather pages. A zoomed or embedded radar posts no snapshots.
- **Agent Mode:** works with `tab.stage`, `tab.go`, `live.patch` and `live.hide` unchanged. `"radar": ["view","loop","warnings","product"]` is in `AGENT_LIVE_PATCH_ALLOW`. `overlays.list` shows radar and its props.

### Presets (`lib/radar/presets.ts`)

Fixed bounds only — no free-form coordinates. Metro presets: `okc`, `dfw`, `austin`.
The map fits the whole preset on the 1920×1080 frame (Web Mercator keeps true
shapes, so one axis shows a little more than the preset, e.g. the southeast
view shows about 18° of longitude for its 12°×9° box). The snapshot `bounds`
stay the preset's bounds.

## Basemap (OpenFreeMap)

Under the radar: OpenFreeMap vector tiles (https://openfreemap.org), the
OpenMapTiles schema with OpenStreetMap data, drawn by MapLibre GL JS in a
Derecho style. The public instance is free, needs no key or account, allows
commercial use and has no request limits; it also has no SLA, so the radar
never depends on it (fallback below). Terms: https://openfreemap.org/tos/ (no
bulk/automated tile collection; the map only loads the tiles on screen).

**Code:** `lib/radar/basemap.mjs` (style, config, health/fallback, credit,
Mercator rows), `user/overlays/radar/RadarOverlay.tsx` (the map),
`app/api/radar/maplibre-worker/route.ts` (MapLibre's worker, served
same-origin from node_modules), `public/radar/glyphs/` (label font).

**Layer order, bottom to top:**

| Group | Layers | Notes |
|---|---|---|
| basemap | `land`, `water`, `waterway`, `road-minor`, `road-major` | land forest/950 `#011B16`, water neutral/950 `#080E0C`, interstates `#343D3A` from z4, trunk/primary `#1D2522` from z6 |
| radar | `radar` | MRMS reflectivity, the only colour on the map besides warnings |
| lines | `county-census` (below z9), `county-osm` (z9+), `state-osm`, `nation-osm` (+ `state-census`, `nation-census` in fallback) | counties neutral/800 `#262D2B` 0.6–0.9 px; states neutral/600 `#5A6360` 1–2.2 px; nation neutral/500 `#79837F`. Thin reference lines over the echoes, as v1 drew them. OpenMapTiles has county lines only from z9, so regional views use the Census counties |
| warnings | `warnings` | NWS polygons from the alert sync, tier colour from the data, most severe on top, dimmed when stale |
| labels | `label-state` (z3–6.5), `label-village` (z8.5+), `label-town` (z6+), `label-city-small` (z3+), `label-city` (z3+) | Geist; cities neutral/100 SemiBold 14–24 px, towns neutral/300 Regular 14–19 px, villages neutral/400 13–16 px, state names neutral/500 caps. 2 px neutral/950 halo on every label so it reads over any radar colour. Density by zoom: OpenMapTiles ranks, `symbol-sort-key` by rank, larger `text-padding` when zoomed out. Major cities always; towns, villages and smaller cities only under an echo or a warning (see [Place labels follow the echoes](#place-labels-follow-the-echoes)) |

**Colour rules:** forest/neutral only on the map. No mint, no radar colour and
no alert colour in the style (`test:radar` checks every colour, and that each
is a muted neutral with OKLCH chroma ≤ 0.06). Weather colours appear only in
the radar layer and the warning outlines.

**Font:** place names use Geist (Regular, SemiBold), self-hosted as MapLibre
SDF glyph ranges in `public/radar/glyphs/<Geist Regular|Geist SemiBold>/<start>-<end>.pbf`
(all 256 ranges; SIL OFL, licence in `public/radar/glyphs/OFL.txt`). They are
generated from the Geist TTFs by `scripts/radar-glyphs.py` (freetype-py,
numpy, scipy; see the script header). No font CDN.

**Credit on air:** bottom right, 16 px in (y ≈ 1038–1064 on the 1920×1080
frame), 13 px Geist in neutral/300 on an 85 % neutral/950 chip (map labels and echoes never show through it), always on screen while
the radar is up:

    OpenFreeMap © OpenMapTiles Data from OpenStreetMap · Radar: NOAA MRMS

(OpenFreeMap's required line for video; the OpenMapTiles and OpenStreetMap
parts are required by their licences, and NOAA asks for attribution for MRMS.)
In the fallback it reads `Borders: US Census Bureau · Radar: NOAA MRMS`. It
sits below the lower third (which ends at y 1016) and right of the bug and the
Updated label (bottom left); the counter and alert box are at the top.
MapLibre's own attribution button is off.

### Place labels follow the echoes

The map names only what matters on air: the big cities everywhere, for
orientation, and smaller places only where it is raining (or under a warning).
Code: `lib/radar/labels.mjs` (the rule, the echo mask, the fade), the label
layers in `lib/radar/basemap.mjs`, the wiring in `RadarOverlay.tsx`.

| Rule | Value |
|---|---|
| Major city (always labelled) | OpenMapTiles `place` class `city` with `rank` ≤ 6 (`MAJOR_CITY_MAX_RANK`). City ranks follow Natural Earth's scale rank: rank 6 still holds Birmingham, Charlotte, Mobile, Little Rock, Chattanooga and Huntsville; rank 7 is Dothan, Tupelo, Macon, Poplar Bluff and the like; OSM-only cities are 8+. Layer `label-city`, read straight from the tiles, never faded |
| Small place | class `town`, `village`, or `city` with rank > 6. Layers `label-town`, `label-village`, `label-city-small` (same styles as before; smaller cities keep the city style), fed by the `places` GeoJSON source the overlay fills |
| Echo | the radar frame has reflectivity ≥ 5 dBZ (the lowest drawn level) on at least 12 screen pixels (`ECHO_MIN_PIXELS`, about 4 %) of the 17×17 px box around the place's point (`ECHO_SAMPLE_RADIUS_PX` 8). The radius keeps a town on the edge of a cell from blinking; the minimum keeps a stray speck of clutter (1–6 px) from naming a dry town. Counted pixel by pixel in exactly that square: a first draft summed whole 4×4 blocks, which read a 20×20 box shifted up to 3 px off the place and named Gadsden, AL in the 14 Dec replay from rain that had already moved off |
| Warning | the place is inside a warning polygon drawn on the map (also when the alert sync is stale and the polygons are dimmed); shown with or without an echo |
| Hysteresis | a small place shows while any of the last 3 loop frames (`ECHO_HOLD_FRAMES`: the frame on screen and the two before it, in time order) had an echo at it. It appears with the first wet frame and leaves after 3 dry frames in a row (about 1.2 s of loop). With the loop off, the window is the newest 3 frames, so labels are steady |
| Fade | 250 ms (`LABEL_FADE_MS`), standard easing `cubic-bezier(0.4, 0, 0.2, 1)` (as the bug), in and out |
| Radar hidden (> 30 min old) or no frames | only major cities (and places in a warning while warnings are drawn) |

**How the echo is read:** each loop frame is already redrawn once per view
for MapLibre (Mercator rows, 1920×1080). Right after that frame's PNG encode,
in its own task, the overlay reads that canvas once (`getImageData`) and keeps
a 1-bit-per-pixel mask (259 KB at 1920×1080; set where a pixel is drawn:
the ingester writes everything below 5 dBZ and no-data as alpha 0). Each loop
step counts the 289 pixels around each place in the masks it already has: no
`readPixels`, no GPU read per frame. Places come from the loaded tiles
(`querySourceFeatures` on the `place` layer, read again when the map settles
after new tiles or a view change), projected to screen pixels once per view.

**Collision and density:** the label layers keep the style's collision rules
(`text-padding`, `symbol-sort-key` by rank, layer order cities over towns over
villages), so a town only takes space while it is shown. The fade runs on the
feature-state `o` (`text-opacity`); a place is added to the source before it
fades in and removed after it fades out, so a fading-out label never blocks a
new one for longer than the fade. The `places` source is only rewritten when
the set of shown places changes, not every loop step.

**Modes:** the same in live and replay. PMTiles: the same (same schema).
Fallback and `off`: no place names at all, as before (the label layers hide
with the basemap; `off` has no labels or places source). 2D renderer: no
labels, unchanged.

### Public instance or self-hosted PMTiles

Set in `.env` (read when Next.js starts):

| Variable | Values | Default |
|---|---|---|
| `NEXT_PUBLIC_RADAR_BASEMAP` | `openfreemap`, `pmtiles`, `off` | `openfreemap` |
| `NEXT_PUBLIC_RADAR_BASEMAP_URL` | openfreemap: a TileJSON URL; pmtiles: a `.pmtiles` URL or path | `https://tiles.openfreemap.org/planet`; `/radar/basemap/us.pmtiles` |

`off` draws no tiles at all: land, radar, Census borders, warnings, no place
names (the same as the fallback).

**Self-hosting a US extract** (OpenMapTiles schema, so the same style works;
Protomaps' own builds use a different schema and will not):

1. Get the `pmtiles` CLI (https://github.com/protomaps/go-pmtiles/releases,
   one file for Windows/macOS/Linux).
2. Pick the newest planet run from OpenFreeMap's weekly downloads
   (https://btrfs.openfreemap.com/dirs.txt lists `areas/planet/<version>`;
   e.g. `20261214_190122_pt`).
3. Extract the US straight from the planet file (only the needed byte ranges
   are downloaded; the planet is ~88 GB, the US to z14 is several GB, to z10
   a few hundred MB, which is plenty for the radar's views):

   ```bash
   pmtiles extract https://btrfs.openfreemap.com/areas/planet/20261214_190122_pt/tiles.pmtiles public/radar/basemap/us.pmtiles --bbox=-130,20,-60,55 --maxzoom=12
   ```

   (Alternative: Planetiler's default OpenMapTiles profile,
   `java -jar planetiler.jar --area=us --download --output=us.pmtiles`.)
4. Serve it. Simplest: leave it in `public/radar/basemap/us.pmtiles`; Next.js
   serves it with range requests at `/radar/basemap/us.pmtiles` (the folder is
   gitignored). Or any static server that answers `Range` requests with CORS,
   e.g. `npx http-server <folder> -p 8078 --cors` and
   `NEXT_PUBLIC_RADAR_BASEMAP_URL=http://localhost:8078/us.pmtiles`.
5. `.env`: `NEXT_PUBLIC_RADAR_BASEMAP=pmtiles`, restart `npm run dev` (or
   rebuild for `npm run start`).

Glyphs are always local, so a self-hosted PMTiles basemap works with no
internet at all. The tiles keep the OpenMapTiles/OpenStreetMap credit.

### When tiles fail

`basemapHealth` (lib/radar/basemap.mjs) watches the map's tile events. It
falls back to plain borders when the TileJSON/PMTiles header fails, when 4
tiles fail before any loads, or when no tile has loaded after 12 s. The
fallback hides every OpenFreeMap layer and shows the Census state, national and
county lines (the v1 borders); the radar, warnings, loop, label and snapshots
carry on. It stays on the fallback until the overlay is reloaded (no flapping
on air). A few failed tiles after others loaded keep the basemap. No WebGL (or
MapLibre fails to start): the overlay draws the v1 2D radar instead.

## Weather products

Besides the MRMS composite, the full-frame radar (Radar Wide, Warning Focus) can show a
weather product for a moment. The crew picks one with `radar_view` (`product`, `site`, `hour`)
or a line's `visual.radar` cue (`{"target":"warning:<id>","product":"velocity"}`). It goes back
to the composite by itself after `PRODUCT_HOLD_MS` (180 s). Split View panels always show the
composite.

**Catalogue:** `lib/radar/products.json`, shared by the ingester (`radar/ingester/products.py`)
and the app (`lib/radar/products.mjs`): ids, aliases, sources, credits, licences, colour scales.

| Product id (short names) | Data | Source (licence) |
| --- | --- | --- |
| `nexrad-reflectivity` (reflectivity), `nexrad-velocity` (velocity), `nexrad-srv` (srv), `nexrad-cc` (cc) | NEXRAD Level III N0B, N0G, N0S, N0C, 0.5°, the radar nearest the target (`lib/radar/nexrad-sites.json`, NCEI HOMR), last 45 min, up to 8 volumes | `unidata-nexrad-level3` (NOAA NODD) |
| `mrms-rotation`, `mrms-hail`, `mrms-echo-tops`, `mrms-vil`, `mrms-lightning`, `mrms-rain-1h`, `mrms-rain-24h`, `mrms-rain-72h` | MRMS RotationTrack60min, MESH_Max_60min, EchoTop_18, VIL, NLDN_CG_005min_AvgDensity, MultiSensor_QPE_01H/24H/72H_Pass2 | `noaa-mrms-pds` (NOAA NODD) |
| `goes-ir` (ir), `goes-visible` (visible, daytime), `goes-water-vapor` (water-vapor) | ABI L2 CMIPC bands 13, 2, 9; GOES-East (GOES-19) for most of the US, GOES-West (GOES-18) west of 105° W | `noaa-goes19`, `noaa-goes18` (NOAA NODD) |
| `hrrr-reflectivity`, `hrrr-temperature`, `hrrr-pressure`, `hrrr-rain` | HRRR wrfsfc REFC, TMP 2 m, MSLMA, APCP (run total), f01–f12 | `noaa-hrrr-bdp-pds` (NOAA NODD) |
| `gfs-temperature`, `gfs-pressure`, `gfs-rain` | GFS 0.25° TMP 2 m, PRMSL, APCP (run total), f006–f072 every 6 h | `noaa-gfs-bdp-pds` (NOAA NODD) |
| `ecmwf-temperature`, `ecmwf-pressure`, `ecmwf-rain` | ECMWF IFS open data 0.25° 2t, msl, tp, 6–72 h every 6 h | data.ecmwf.int, then the `ecmwf-forecasts` AWS mirror (CC BY 4.0, credit "ECMWF") |

**Licences.** NOAA's NODD data (NEXRAD, MRMS, GOES, HRRR, GFS) is US Government work in
the public domain; NOAA asks for attribution and no implied endorsement. ECMWF open data is
CC BY 4.0: the credit line says "Model: ECMWF (CC BY 4.0)". **CIRA GeoColor is not offered:** its
terms (CIRA/RAMMB SLIDER imagery) were not verified for broadcast use, so phase 1 uses only
NOAA's own ABI bands. The credit line (bottom right) names the product's source:
"Radar: NOAA NWS NEXRAD Level III KTLX", "Radar: NOAA MRMS", "Satellite: NOAA GOES-East",
"Model: NOAA HRRR", "Model: ECMWF (CC BY 4.0)".

**Ingester.** `GET /radar/product.json?product=<id>[&site=KTLX][&lon=<view centre>][&at=<ISO>]`
makes a product on demand (two at a time) and caches it (NEXRAD 90 s, MRMS 150 s, GOES 300 s,
models 20 min): `202 {status:"loading"}` while it works, `200 {status:"ok", meta, frames}`,
`502 {status:"error", error}` when the source fails (asked again after 90 s). Frames are
RGBA PNGs on a lat/lon grid with cell-edge bounds, served from `/radar/products/frames/`
(`RADAR_PRODUCTS_DIR`), drawn exactly like composite frames (Mercator rows, nearest neighbour).
In replay mode the overlay passes the replay clock as `at`: the archived files for that time.

- Level III decoding is our own (`radar/ingester/level3.py`, NWS ICD 2620001): packets 16 and
  AF1F, bzip2 symbology, the product's own thresholds (153/154 min + increment, 161 float
  scale/offset, 56 16-level knots); range-folded bins are drawn purple. Polar to lat/lon:
  great-circle range and bearing, nearest radial and bin, slant range taken as ground range.
- MRMS 0.005° grids (rotation tracks) are halved by keeping each 2×2 block's peak.
- GOES: the fixed-grid scan angles (GOES-R PUG vol. 3) to lat/lon, 2 km (1.2 km visible).
- HRRR: Lambert conformal from the GRIB's own keys to a 0.03° grid. GFS/ECMWF: cropped to
  the US and shown at 0.0625° by nearest neighbour; isobars only are drawn from a bilinear
  field (contouring interpolates anyway).
- Valid times come only from the files (Level III volume time, GRIB valid time, the ABI scan
  start); a model frame whose valid time is not run + forecast hour is refused.

**Fallback.** The overlay keeps the composite while a product loads, when it fails, or when its
newest frame is too old (NEXRAD 45 min, MRMS 40 min, QPE 5 h, GOES 75 min), and reports what it
drew to the hub (`radar:rendered`). `on_air_state` `radar.product` gives `requested`, `shown`,
`fallback` (the reason), site / model, run and valid time, and how long until it goes back.

**On screen.** Bottom left (the "Updated" label's zone): the product label with its local time
and zone, a legend strip (the scale's colours and end words), and for models a "Model forecast"
kicker, the model, run and valid time and a forecast-hour track (12 ticks, the current one
white). Small place labels follow echoes only on radar-like products; satellite and model fills
show the major cities only.

**Tests:** `npm run test:wx-products` (fixtures `test/fixtures/wx-products/`: four real KTLX
Level III files, 2026-12-27 23:59 UTC).

## The AI can see the radar

**Snapshot flow:** every 30 s, and right after each view change or new frame, the radar overlay captures its canvas and posts a PNG plus metadata to the server-side route `POST /api/radar/snapshot`, which adds `AGENT_API_KEY` and `args.view` and forwards `radar.snapshot` to the hub (the browser never holds the key). Metadata: `{ view, bounds, product, newestValidTimeUtc, ageSeconds, stale, warningsShown, warningsMode, warningsStale, frameCount, radarMode, replayClockUtc, capturedAt }` (`warningsShown` is false while the alert sync has no data; `warningsMode` is the sync's `live` / `replay`; `radarMode` is the radar's own mode and `replayClockUtc` the replay time its frames were picked for; in replay `ageSeconds` is against the replay clock). The route refuses (409) a snapshot whose `radarMode` is not the server's (`RADAR_MODE`). The hub keeps only the latest snapshot in memory.

**Agent Mode commands** (agent key, read-only, not admin):

| Command | Returns | Status codes |
|---------|---------|--------------|
| `radar.status` | metadata only | 200 on success; 503 if no snapshot or over 2 min old; 401 without key; 403 if Agent Mode off |
| `radar.snapshot` | write: stores `{ view, meta, image }` from the overlay route | 200 on success; 400 without view/meta; 401 without key; 403 if Agent Mode off |

The snapshot image URL is served by the hub at `GET /agent/radar/snapshot/:view` with the same auth.

**Eve tools:**

| Agent | Tool | What it does |
|-------|------|--------------|
| cheif-meteorologist | `view_radar` | Calls `radar.status`, fetches the PNG from `/agent/radar/snapshot/:view`, returns it inline as an image file part plus metadata as text |
| gale-meteorologist | `view_radar` | Same as above |
| cheif-presenter | `radar_status` | Calls `radar.status`, returns metadata as text (Lightning is text-only) |
| gale-presenter | `radar_status` | Same as above |

Both read the hub URL and `AGENT_API_KEY` from env (`RADAR_HUB_URL`, `AGENT_API_KEY`). Never log the key. Shared code in `lib/radar/hub-client.ts`.

## Tests

`npm run test:radar` — new script that:
- Downloads/decodes one real MRMS file (or uses a checked-in fixture), checks valid time matches the file name and no-data stays transparent.
- Checks every palette breakpoint maps to the right colour, below 5 dBZ is transparent.
- Checks staleness: 9 min normal, 11 min delayed, 31 min hidden.
- Starts the hub with `AGENT_API_KEY=k AGENT_ADMIN_KEY=a` and Agent Mode on, posts a fake snapshot, checks `radar.status`/`radar.snapshot` return 200/503/401 as expected.
- Checks `overlays.list` includes radar with its props, and `live.patch view` is accepted when allowed and refused (403) when not.
- Basemap: the OpenFreeMap/PMTiles/off style passes MapLibre style-spec validation; the credit line is exact, always rendered and placed clear of the lower third, bug and Updated label; layer order basemap < radar < lines < warnings < labels; no mint, radar or alert colour (and nothing vivid) in the style; Geist glyph ranges present; the fallback (TileJSON error, tile errors, timeout) hides the OpenFreeMap layers and shows the Census borders while the radar and warnings stay; Mercator row plan.
- Label declutter (`lib/radar/labels.mjs`): a city of rank ≤ 6 is always shown; a town under an echo is shown and one without is hidden; a town inside a warning polygon is shown with no echo; the echo is counted pixel by pixel in the 17×17 px square (edge of a cell within 8 px counts, beyond does not; rain 1–3 px outside the square does not count, the Gadsden case) and a 2 px speck is not rain; hold over the last 3 frames (a town leaves after 3 dry frames, fewer label changes than echo changes; a mask not ready keeps the label as it was); 250 ms standard-eased fade; the label layers' sources, filters, styles and fallback/off behaviour; the overlay reads masks from prepared frames, never `readPixels`.
- Replay mode: frame selection by the replay clock (JS and `radar_core.select_replay_frames` agree), no live fetch in replay (`radarFramesUrl`, live answers and live frame URLs refused), the label is the frame's valid time and its age is on the replay clock, a missing archived frame gives the unavailable state, the real ingester's `/radar/replay.json` (Flask test client, needs `pip install -r radar/ingester/requirements.txt` or `RADAR_PYTHON`) never serves a live frame, and the snapshot route refuses the other mode's snapshot.

## .gitignore

`.env`, downloaded MRMS data, frame files (live and `radar/ingester/replay/`), self-hosted basemap tiles (`public/radar/basemap/*.pmtiles`) and eve build artifacts (`.eve/`, `.output/`) are gitignored.

## Out of scope (v1)

Precip type, Alaska/Hawaii/PR composites (single-site products work for any WSR-88D in the site list), CIRA GeoColor, hosting changes. Single-site NEXRAD, MESH and the other products: see "Weather products" above. `tab.go` behavior is unchanged.
