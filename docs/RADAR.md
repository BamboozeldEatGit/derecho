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
- **Loop:** lists the newest key, downloads, gunzips, decodes GRIB2 (eccodes/cfgrib), reads the valid time from the GRIB itself (not the clock).
- **Output per frame:** a PNG texture of dBZ quantized to 8 bits (0.5 dB steps, one reserved value for no-data) plus `meta.json`.
- **Rolling window:** newest 12 frames. Frames older than 30 minutes are deleted. No invention, interpolation, extrapolation or smoothing.
- **HTTP endpoint** (localhost only): `GET /radar/latest.json` (frame list + newest age in seconds) and `GET /radar/frames/<key>.png` (frame files).
- **Dockerfile + npm script:** `npm run radar:ingest`

### Run the ingester

```bash
cd radar/ingester
docker build -t derecho-radar-ingester .
docker run -p 8077:8077 -e RADAR_PORT=8077 derecho-radar-ingester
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

Below 5 dBZ is transparent. Breakpoints are editable in `lib/radar/palette.ts` and shared across renderer, snapshot and tests.

## Renderer (registered overlay)

- **Overlay id:** `radar`, priority `0` (lowest — bug, lower thirds and alerts sit on top).
- **Component:** `user/overlays/radar/RadarOverlay.tsx`.
- **Map:** dark style built from radar tokens — background `#080E0C`, state lines `#1D2522`, county lines fainter, labels `#9EA7A4`. Public-domain boundaries only (US Census cartographic boundary files, Natural Earth populated places). No third-party tile service, no API keys.
- **Radar layer:** WebGL/canvas layer sampling the dBZ texture through the palette lookup (no colour blending between steps).
- **Warning polygons:** from `api.weather.gov/alerts/active` (with `User-Agent` header), outlined in alert-tier colour, most severe on top. Toggle with the `warnings` prop.
- **Loop:** 12 frames × 0.4 s each, hold the last frame 1.5 s, linear, no easing, no flashing.
- **Updated label:** always shows `Updated <local time> <zone>` using the newest frame's valid time and the time zone of the view's centre.
  - Newest frame over 10 min old → "Radar delayed" label.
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

**Snapshot flow:** every 30 s, and right after each view change or new frame, the radar overlay captures its canvas and posts a JPEG/PNG plus metadata to the hub. Metadata: `{ view, bounds, product, newestValidTimeUtc, ageSeconds, stale, warningsShown, frameCount, capturedAt }`. The hub keeps only the latest snapshot in memory.

**Agent Mode commands** (agent key, read-only, not admin):

| Command | Returns | Status codes |
|---------|---------|--------------|
| `radar.status` | metadata only | 200 on success; 503 if no snapshot or over 2 min old; 401 without key; 403 if Agent Mode off |
| `radar.snapshot` | metadata + image URL | 200 on success; 503 if no snapshot or over 2 min old; 401 without key; 403 if Agent Mode off |

The snapshot image URL is served by the hub at `GET /agent/radar/snapshot/:view` with the same auth.

**Eve tools:**

| Agent | Tool | What it does |
|-------|------|--------------|
| cheif-meteorologist | `view_radar` | Calls `radar.snapshot`, returns the image as a file part (Super VL has vision) plus metadata as text |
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
