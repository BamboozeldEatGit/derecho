# VMix / OBS Overlay Controller

A React + Next.js overlay controller for live broadcast production. It wraps OBS Studio and vMix browser sources so a single operator (or an AI broadcast team) can stage graphics, lower thirds, timers, and scoreboards **offline in preview** and transition them to the live feed cleanly — without dedicated hardware switchers.

## Headline Feature: Five Preview Tabs (Independent M/E Staging Buses)

Standard OBS Studio Mode gives you **one Preview window and one Program (Live) window**. If you are halfway through building a complex scene or typing a lower third and breaking action happens (a fast break in basketball, a sudden Tornado Warning), you either lose your unfinished work or rush an incomplete graphic live.

This controller solves that with **five independent, color-coded preview tabs** — Green, Yellow, Blue, Purple, Red — each a fully stateful staging bus (the software equivalent of M/E buses or preset banks on a Ross Carbonite / Grass Valley switcher):

- **Zero-loss context switching** — each tab preserves its own scene selection, component tree, video-slot assignments, and prop values. Switch to Preview Green to fire an urgent layout while Preview Yellow stays untouched where you left it.
- **Staged prop isolation (anti-typo buffer)** — prop changes are held inside the active tab's state. Nothing reaches the live output until you explicitly trigger that tab's transition.
- **Code-defined transitions & stitching** — transitioning a tab to live executes the entrance, exit, and morph animations defined for every overlay and video slot in that tab, cleanly stitching the new state onto the broadcast.
- **Parallel production** — one operator (or an AI team) can prepare up to five simultaneous looks without hardware switchers.

See [`docs/PREVIEW-TABS.md`](docs/PREVIEW-TABS.md) for the full feature guide.

## Project Structure

```
vmixoverlaycontroller/
├── app/                          # Next.js App Router pages & API routes
│   ├── page.tsx                  # Landing: select vMix or OBS mode
│   ├── controls/page.tsx         # Operator desk: live status, PREVIEW / PROGRAM, scenes, preview buses, voice, emergency
│   ├── previewout/page.tsx       # Transparent preview output (OBS/vMix browser source)
│   ├── settings/page.tsx         # OBS/vMix connection settings
│   ├── streamout/page.tsx        # Live output monitor
│   ├── inputs/page.tsx           # vMix inputs / OBS scenes
│   ├── [inputNumber]/page.tsx    # Per-input controls
│   ├── replay/                   # Replay mode (project picker, editor, export)
│   ├── user/                     # User game-control API routes
│   └── api/                      # API routes (vmix, overlays, replay, export)
├── components/
│   ├── preview-tabs/             # Five preview tabs (TabBar, StagingPanel)
│   │   ├── TabBar.tsx
│   │   ├── StagingPanel.tsx
│   │   └── index.tsx
│   ├── ui/                       # shadcn/ui primitives
│   ├── BroadcastAutoApplyProvider.tsx
│   ├── BrowserAddDialog.tsx
│   ├── HubConnectionGuard.tsx
│   ├── ReplayExportDialog.tsx
│   ├── ReplayProjectPicker.tsx
│   └── SceneConfigDialog.tsx
├── lib/
│   ├── store.ts                  # Central state incl. previewTabs (M/E buses)
│   ├── obs.ts                    # OBS WebSocket client
│   ├── vmix.ts                   # vMix HTTP API client
│   ├── realtime.ts               # Socket.io hub client
│   ├── replay.ts                 # Replay timeline engine
│   └── useBroadcastAutoApply.ts
├── remotion/                     # Remotion video compositions (replay export)
├── user/                         # User content: overlays, game state, replay projects
│   ├── overlays/
│   │   ├── registry.ts           # Overlay definitions (id, props, animation, import)
│   │   ├── StartingSoon.tsx
│   │   ├── GameTimer.tsx
│   │   ├── ScoreBoard.tsx
│   │   ├── PlayerNameCard.tsx
│   │   └── registry.ts
│   ├── lib/gameState.ts
│   └── replay-projects/
├── docs/
│   ├── PREVIEW-TABS.md           # Detailed 5-preview-tabs feature guide
│   └── STREAM-OUTPUT.md          # Derecho overlays on /streamout, OBS setup, going live on YouTube
├── socket-server.mjs             # Socket.io hub: OBS/vMix relay + state sync
├── next.config.ts
├── package.json
├── tsconfig.json
└── README.md
```

## Getting Started

### Prerequisites

- Node.js 20+
- OBS Studio (with obs-websocket plugin) **or** vMix
- The Socket.io hub running alongside the Next.js app

### Install

```bash
npm install
```

### Run in development

The dev script starts both the Next.js app (port 3001) and the Socket.io hub (port 3002):

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), select vMix or OBS mode, and continue to the Controls console.

### Run the hub alone

```bash
npm run socket
```

### Build for production

```bash
npm run build
npm run start
```

## Architecture Overview

### Central store (`lib/store.ts`)

A single `AppState` holds overlays, live/preview buses, keybinds, input overlay configs, OBS/vMix connection state, and — new — the five `previewTabs`. State is persisted to `localStorage` (`vmix-ov-state-v2`) and synced across browser tabs via the Socket.io hub.

### Preview tabs (`components/preview-tabs/`)

- `TabBar.tsx` — color-coded tab bar; clicking switches the active staging bus.
- `StagingPanel.tsx` — per-tab overlay staging: toggles, props, offsets, next-source target, per-tab TRANSITION button.
- `index.tsx` — combines both; SSR-safe via `getServerSnapshot`.

### Broadcast backends

- **vMix**: polled HTTP API (`/api/vmix`), `PreviewInput` → `Cut` transitions, Browser input reload.
- **OBS**: obs-websocket v5, event-driven scene/program/preview tracking, `TriggerStudioModeTransition`, browser-source creation.

### Real-time hub (`socket-server.mjs`)

Socket.io server on port 3002 relays:
- OBS/vMix state to clients
- Overlay state between browser tabs
- Transition commands (`transition:preview-select`, `transition:go`)
- Browser-source add/refresh flows

## Using the Preview Tabs

1. Open **Controls** (`/controls`). The top bar shows what is live: the program scene, who is speaking, Agent Mode (switch), and the alert sync (live/replay, active count, last good poll, stale).
2. Under PREVIEW / TRANSITION / PROGRAM are the seven scenes in OBS order. Click one to make it the **next** scene.
3. The **Preview bus** row holds the tabs (Green / Yellow / Blue / Purple / Red). Pick a tab and switch overlays on in it; **Props** opens each overlay's props, offsets and keyboard shortcuts. Everything is staged in that tab only.
4. Click **TRANSITION** (or its key) to cut to the next scene, if one is set, and take the active tab's overlays live. Other tabs are untouched.
5. The right column has **Emergency** (Cut to Standby, Stop voice now, Freeze agents), **Voice** (who is on air, mute) and the overlays on air.

For the complete guide, see [`docs/PREVIEW-TABS.md`](docs/PREVIEW-TABS.md).

## Overlays

Overlays are defined in `user/overlays/registry.ts`. Each overlay has an id, name, position, priority, animation timings, and prop definitions. Built-in overlays:

- **Starting Soon** — fullscreen intro with logo and sponsor footer
- **Game Timer** — quarter and clock (top-left)
- **Score Board** — team names, scores, clock, colors (center)
- **Player Name Card** — player name, number, team logo (bottom-left)

Add your own overlays by registering them in the registry and creating a React component under `user/overlays/`.

## Pre-recorded forecast video

Generate a complete 3–5 minute forecast video for a calendar date:

```bash
npm run forecast:video -- --date 2026-12-27
```

The default run writes to `out/forecast-<date>/` and is fully pre-recorded; it never touches the live stream, OBS scenes, `camera-sources.json`, or YouTube.

**Outputs**

- `forecast.mp4` — 1920×1080, fixed 30 fps H.264/AAC, 3–5 minutes
- `thumbnail.png` — 1280×720 title card
- `youtube.txt` — title, description, chapters, sources and attribution
- `script.md` — Gale presenter lines by section
- `sources.json` — every number, temperature, percentage, place, condition, risk category and timing used on screen or in speech (plus the observed radar frame metadata)

Intermediate files (`brief.json`, `render-data.json`, `radar.json`, `timeline.json`, `audio/`, `shots/`, `capture/`) stay inside the ignored output directory.

**How it works**

1. **Data** — NWS point forecasts for the seven default cities (Dallas, Oklahoma City, Kansas City, Nashville, Atlanta, Chicago, Austin) × 3 days, each day named in that city's own time zone, plus the SPC Day 1/Day 2 outlook and fetchable NWS/WPC/AFD text for the big picture. `FORECAST_CITIES` in `.env` can choose a comma- or semicolon-separated subset of the catalog in `lib/forecast/cities.mjs`; unknown names are reported and dropped, never guessed.
2. **Agents** — Gale (meteorologist) builds the structured brief with exact SPC categories, highest risk area and timing; Gale (presenter) writes the script. Cheif is used only for Enhanced or higher severe risk. Personas and voices are unchanged.
3. **Trace + guard** — every line is checked against `sources.json` and `lib/voice/guard.mjs`. An invented temperature, percentage, number, place or timing fails the run before audio is synthesized; source outages drop the affected section and are reported rather than filled in.
4. **Voice** — Kokoro synthesizes each line into `audio/cache/` (Gale `am_puck`, Cheif `am_michael`), and the lines are placed on a frame-aligned, non-overlapping timeline. If the local Kokoro service is not running, the CLI tries the ignored local `voice/kokoro/.venv` + models; otherwise start it with `npm run kokoro:up`.
5. **Visuals** — the existing Derecho scenes are reused through an isolated route (`app/forecast/[date]/[shot]`): title card, SPC outlook wide → risk zoom, National Radar (real observed NOAA MRMS), Split View, Quiet Weather, seven city forecast cards, and an end card. Gale's crew orb stays on screen with the voice ring and no other glow. Attribution (`NWS / SPC / NOAA MRMS / US Census Bureau`) is always visible. Shots are held to 30 seconds or less and map moves to one per 6 seconds with 4-second holds.
6. **Radar** — the latest observed MRMS base-reflectivity frame is fetched from NOAA/NWS at render time and labeled with its valid time. Forecast radar is never substituted; if MRMS is unavailable the big-picture section uses a labeled fallback and reports the dropped visual.
7. **Capture + encode** — headless Chrome with GPU/WebGL captures each shot at 1920×1080, ffmpeg muxes the fixed 30 fps video with the voice track (optionally mixing the first audio file found in `assets/` at -24 dB), and the title card is re-captured at 1280×720 for the thumbnail.

Requirements: Node 22+, Chrome/Chromium (or `CHROME_PATH`), `ffmpeg`/`ffprobe` on `PATH`, and Kokoro running or locally installed. `--until script` stops after the files; `--until stills` renders four review PNGs into `stills/`; `--reuse` keeps the existing script/sources.

Run the forecast safety tests with:

```bash
npm run test:forecast
```

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Start Next.js (3001) + Socket hub (3002) concurrently |
| `npm run forecast:video -- --date YYYY-MM-DD` | Render the pre-recorded forecast video and deliverables |
| `npm run test:forecast` | Forecast traceability, voice guard, timeline, fail-soft and date tests |
| `npm run socket` | Start only the Socket.io hub |
| `npm run build` | Production build |
| `npm run start` | Start production server |
| `npm run lint` | Run ESLint |

## License

MIT
