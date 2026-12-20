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
- **HTTP endpoint** (localhost only): `GET /radar/latest.json` (frame list + newest age in seconds) and `GET /radar/frames/<key>.png` (frame files).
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
- **Map:** dark style built from radar tokens — background `#080E0C`, state lines `#1D2522`, county lines fainter, labels `#9EA7A4`. Public-domain boundaries only: US Census cartographic boundary state and county lines via the `us-atlas` package (counties drawn on regional and metro views). No third-party tile service, no API keys.
- **Radar layer:** WebGL/canvas layer sampling the dBZ texture through the palette lookup (no colour blending between steps).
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
- **Agent Mode:** works with `tab.stage`, `tab.go`, `live.patch` and `live.hide` unchanged. `"radar": ["view","loop","warnings","product"]` is in `AGENT_LIVE_PATCH_ALLOW`. `overlays.list` shows radar and its props.

### Presets (`lib/radar/presets.ts`)

Fixed bounds only — no free-form coordinates. Metro presets: `okc`, `dfw`, `austin`.

## The AI can see the radar

**Snapshot flow:** every 30 s, and right after each view change or new frame, the radar overlay captures its canvas and posts a PNG plus metadata to the server-side route `POST /api/radar/snapshot`, which adds `AGENT_API_KEY` and `args.view` and forwards `radar.snapshot` to the hub (the browser never holds the key). Metadata: `{ view, bounds, product, newestValidTimeUtc, ageSeconds, stale, warningsShown, warningsMode, warningsStale, frameCount, capturedAt }` (`warningsShown` is false while the alert sync has no data; `warningsMode` is the sync's `live` / `replay`). The hub keeps only the latest snapshot in memory.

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

## .gitignore

`.env`, downloaded MRMS data, frame files and eve build artifacts (`.eve/`, `.output/`) are gitignored.

## Out of scope (v1)

Single-site NEXRAD (velocity, CC), precip type, hail (MESH), Alaska/Hawaii/PR, hosting changes. `tab.go` behavior is unchanged.
