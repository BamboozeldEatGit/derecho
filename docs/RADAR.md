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
- Replay mode: frame selection by the replay clock (JS and `radar_core.select_replay_frames` agree), no live fetch in replay (`radarFramesUrl`, live answers and live frame URLs refused), the label is the frame's valid time and its age is on the replay clock, a missing archived frame gives the unavailable state, the real ingester's `/radar/replay.json` (Flask test client, needs `pip install -r radar/ingester/requirements.txt` or `RADAR_PYTHON`) never serves a live frame, and the snapshot route refuses the other mode's snapshot.

## .gitignore

`.env`, downloaded MRMS data, frame files (live and `radar/ingester/replay/`) and eve build artifacts (`.eve/`, `.output/`) are gitignored.

## Out of scope (v1)

Single-site NEXRAD (velocity, CC), precip type, hail (MESH), Alaska/Hawaii/PR, hosting changes. `tab.go` behavior is unchanged.
