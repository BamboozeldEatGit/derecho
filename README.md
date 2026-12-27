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

A complete, YouTube-style daily forecast (about 3-5 minutes) for a calendar date:

```bash
npm run forecast:video -- --date 2026-12-28
npm run forecast:video -- --date 2026-12-28 --edition east-coast-flooding
```

It writes to `out/forecast-<date>[-<edition>]/` and is fully pre-recorded: it never touches the live stream, OBS scenes, `camera-sources.json` or YouTube.

**Outputs**: `forecast.mp4` (1920x1080, 30 fps, H.264/AAC, about -15 LUFS), `thumbnail.png` (1280x720, the standard design: background in the official NWS colour of the story's top alert by NWS priority, forest text, date tag, 1-2 word headline from the real headline, the story's alert map from the video with a legend of only the alert types it shows, and the presenting crew orb; forest with white text and a mint tag when there are no alerts), `youtube.txt` (short title such as "Nor'easter + Monday forecast (Dec 28)", description, chapters, sources), `script.md` (every line with the facts it cites) and `sources.json` (every number, category, time and place spoken or drawn, with the official URL and field it came from). `--until script` stops after the script and sources; `--until stills` also voices it and renders review stills (every 10 s, every segment change, every city and gauge) into `stills/`; `--until thumbnail` rewrites only `thumbnail.png` and `youtube.txt`. `--reuse` keeps the cached source responses and voice clips.

**The show** (national edition): sting with the logo drop on the hit, cold open on the day's WPC headline over the alert map, national highs map (NWS point forecasts only, colour-blind temperature scale), SPC outlook with the exact category names and official colours, the big picture from the WPC Short Range Forecast Discussion (camera follows the story; WPC Excessive Rainfall Outlook and NWS alerts in official colours), city cards with fly-to for `FORECAST_CITIES` (default Dallas, Oklahoma City, Kansas City, Nashville, Atlanta, Chicago, Austin), a 5-day board, lower thirds naming the segment and speaker, and a subscribe end card. The **East Coast flooding** edition covers active NWS Flood Warnings / Flash Flood Warnings / Flood Watches / Coastal Flood Watches from Georgia to Maine with their exact NWS names, areas and end times in local time, river gauges quoted from the warnings, the WPC Excessive Rainfall Outlook, city cards from Raleigh to Portland, ME, and the NWS "Turn Around Don't Drown" message.

**Rules it enforces** (`lib/forecast/show/check.mjs`, `npm run test:forecast`): every digit in a line must belong to a fact that line cites; places must come from the sources; clock times are said with the place's zone and match the cited fact; every number drawn on screen is a registered fact; the live voice guard (`lib/voice/guard.mjs`) passes; Gale presents forecasts, watches and counts while Cheif reads individual warnings and severe-risk parts only; no gendered pronouns. Any failure stops the run before audio. A failed source drops its section (listed in `script.md` and `sources.json`), never filled in. Voice lines are placed on a 30 fps timeline with no overlap and every gap under 400 ms.

**How it renders**: Kokoro voices each line (Gale `am_puck`, Cheif `am_michael`; the local service, or a local install via `KOKORO_PYTHON` / `KOKORO_MODEL` / `KOKORO_VOICES`). Maps are pre-projected in Node (Albers, US Census borders from `us-atlas`) and drawn as SVG, so nothing needs WebGL or tiles. The show page (`lib/forecast/show/web`) is a pure function of the frame number; headless Chrome captures every frame in parallel workers and ffmpeg encodes them, then mixes the official sting (`assets/derecho-sting.wav`, hit at 2.5 s) under the voice.

Requirements: Node 22+, Chrome or chrome-headless-shell (or `CHROME_PATH`), `ffmpeg`/`ffprobe`, `NWS_USER_AGENT`, and Kokoro.

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Start Next.js (3001) + Socket hub (3002) concurrently |
| `npm run forecast:video -- --date YYYY-MM-DD [--edition east-coast-flooding]` | Render the pre-recorded forecast video and deliverables |
| `npm run test:forecast` | Forecast show traceability, voice guard, timeline, fail-soft, zone and crew-rule tests |
| `npm run socket` | Start only the Socket.io hub |
| `npm run build` | Production build |
| `npm run start` | Start production server |
| `npm run lint` | Run ESLint |

## License

MIT
