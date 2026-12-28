# Derecho design system (DESIGN.md)

The rules every Derecho graphic follows: live-stream overlays, scene content, forecast-video
scenes and thumbnails. Written for the AI crew (meteorologists and presenters) and for anyone
adding a graphic in code. Every value here comes from the brand guidelines (Figma file
`g8XfnnEMf3jwJkGEzMCWJm`, Hussain's decisions) or from the code that already ships them.
Use these values exactly. Do not invent new colours, sizes or positions. When something you
need is not here, use the closest existing component and say what is missing.

Code sources of truth:

| What | File |
| --- | --- |
| Overlay colour tokens, alert colours, contrast helpers, time formats | `lib/overlays/format.mjs` |
| Official NWS alert colours (111 events, weather.gov/help-map) | `lib/overlays/nws-colors.json` |
| Radar palette and dBZ breakpoints | `lib/radar/palette.json` |
| Overlay motion (bug roll, lower third, shimmer) | `user/overlays/shared/overlays.css` |
| 1920x1080 stage | `user/overlays/shared/Stage1080.tsx` |
| Dot-matrix texture | `user/overlays/shared/DotMatrix.tsx` |
| Crew art, positions, motion | `lib/overlays/crew-art.json`, `lib/overlays/crew.mjs`, `docs/CREW.md` |
| Overlay registry (ids, props, data vs editorial) | `user/overlays/registry.ts` |
| Scene panels, panel labels, rotating dot grid | `components/scenes/SceneKit.tsx` |
| On-air graphics: tokens, slots, zones, layout, grounding (§12) | `lib/graphics/view.mjs`, `lib/graphics/spec.mjs`, `lib/graphics/trace.mjs` |
| Forecast-video scenes and thumbnail (branch `feature/forecast-video`) | `lib/forecast/show/web/show.js`, `show.css`, `lib/forecast/show/thumbnail.mjs` |

---

## 1. Brand essence and voice

**What Derecho is:** "Free, beautiful, live weather coverage that happens to have an AI
meteorologist." Calm, trustworthy coverage for weather fans. The design should feel like a
quiet, premium broadcast: dark, spacious, one green accent, and colour that only appears when
the weather earns it.

**Voice: Calm, Clear, A little fun.**

- Plain words, local time with its zone, talk to "you", no guesses.
- PR-style for non-technical weather fans: say what Derecho does for them. No tech talk on
  screen or in public copy (no "overlay", "agent", "model", "pipeline", "AI-generated").
- Never call the crew "the AI". They are Cheif and Gale.
- No fake urgency and no hype words ("monster", "nightmare", "historic" unless NWS says it,
  "confirmed" unless NWS says observed or confirmed). Reports are "reported", not "confirmed".
- **No false statement, ever, even a slight one, to get attention.** Every title, thumbnail,
  number and image must be true and match the actual data.
- Units: °F, mph, inches, miles. Spell numbers as digits on screen.
- Sentence case everywhere except labels (Label style, caps) and official NWS names, which
  keep their own capitals ("Tornado Warning").
- Alert copy formula: **What** (exact NWS name), **Where**, **Until** (local time + zone),
  **Do** (one NWS action, verb first). Always say when it ends.
- Titles: place, then what is happening; sentence case; digits; under 60 characters.

---

## 2. Colour

### 2.1 Core tokens

Two primaries, Forest and Mint, plus a forest-tinted neutral scale
(`/workspace/work/derecho/palette/scales.json`, Figma collection "Derecho / Palette").

| Token | Hex | Use |
| --- | --- | --- |
| `forest/950` (Forest) | `#011B16` | Brand moments: intro, end card, Standby, section covers, the crew disc, map land, thumbnail fallback |
| `mint/400` (Mint) | `#4ADB94` | **The only UI accent.** The bug mark, one kicker or highlight per view, the active-row bar |
| `neutral/950` (background) | `#080E0C` | Default background behind everything (product black) |
| `neutral/925` (surface) | `#0F1513` | Cards, bars, the alert box, the lower third |
| `neutral/900` (surface-raised) | `#151C1A` | Chips and tiles inside a card, the active row highlight |
| `neutral/850` (border) | `#1D2522` | The 1 px card border, dividers, state and county lines |
| `neutral/800` | `#262D2B` | Hairline dividers in forecast-video cards (see note) |
| `neutral/50` (text/primary) | `#F6F9F8` | Primary text and icons on dark |
| `neutral/400` (text/secondary = text/muted) | `#9EA7A4` | Secondary text, meta chips, sources (7.9:1 on background) |
| `neutral/500` | `#79837F` | Lowest colour allowed for text (5.0:1). `neutral/600` and darker are never text |
| `neutral/300` | `#C5CCCA` | Radar map credit text only |
| black | `#000000` | Text and icons on alert colours |

Full neutral scale: 50 `#F6F9F8`, 100 `#EDF1F0`, 200 `#DDE3E1`, 300 `#C5CCCA`, 400 `#9EA7A4`,
500 `#79837F`, 600 `#5A6360`, 700 `#3C4542`, 800 `#262D2B`, 850 `#1D2522`, 900 `#151C1A`,
925 `#0F1513`, 950 `#080E0C`. Forest 50–950: `#EBF9F5` `#D8F2EB` `#B5E3D7` `#89CABA` `#58AA98`
`#2C8977` `#066A5B` `#035144` `#033C32` `#012B23` `#011B16`. Mint 50–950: `#EAFCF0` `#D8FAE5`
`#B5F6CF` `#86ECB3` `#4ADB94` `#34C17C` `#229E66` `#177C52` `#115B3E` `#09402C` `#07281D`.

**Cards:** fill `#0F1513`, 1 px border, no shadow. Radius 12 on air (alert box, legend and SPC
cards), full pill for the lower third, 16 in forecast-video cards.

> Note on the border: the brief and the forecast-video CSS use `neutral/800 #262D2B` for the
> card border. The newest brand decision (Hussain, 2026-12-18, "Borders") darkened it to
> `neutral/850 #1D2522`, and every live overlay and the semantic `border` token use 850.
> **New work uses `#1D2522`.** The forecast-video CSS still has 800; align it when that branch
> is next touched.

**Balance per frame:** 70% black (`#080E0C`) / 20% neutral / 7% forest / 3% mint.
One accent per view. Mint never fills large areas.

No hover, focus or disabled states exist: it is a live stream.

### 2.2 Weather colours

Weather colours **only mean weather**. Never use them for decoration, branding, UI states or
emphasis. Never put mint UI on the map (mint inside the radar scale is weather, see below).

**Alerts: the official NWS colour for each event, by exact NWS event name**
(`lib/overlays/nws-colors.json`, from weather.gov/help-map; look up with `nwsColor(event)` /
`alertColorForEvent(event)`). The five tier colours only decide order and are the fallback for
events NWS does not colour. Common events:

| NWS event | Hex | | NWS event | Hex |
| --- | --- | --- | --- | --- |
| Tornado Emergency, Flash Flood Emergency, any PDS alert | `#E724AB` | | Tornado Watch | `#FFFF00` |
| Tornado Warning | `#FF0000` | | Severe Thunderstorm Watch | `#DB7093` |
| Extreme Wind Warning | `#FF8C00` | | Flash Flood Watch / Flood Watch | `#2E8B57` |
| Severe Thunderstorm Warning | `#FFA500` | | Hurricane Watch | `#FF00FF` |
| Flash Flood Warning | `#8B0000` | | Tropical Storm Watch | `#F08080` |
| Flood Warning | `#00FF00` | | Winter Storm Watch | `#4682B4` |
| Hurricane Warning | `#DC143C` | | Winter Weather Advisory | `#7B68EE` |
| Storm Surge Warning | `#B524F7` | | Flood Advisory | `#00FF7F` |
| Tropical Storm Warning | `#B22222` | | Heat Advisory | `#FF7F50` |
| Blizzard Warning | `#FF4500` | | Wind Advisory | `#D2B48C` |
| Ice Storm Warning | `#8B008B` | | Dense Fog Advisory | `#708090` |
| Winter Storm Warning | `#FF69B4` | | Cold Weather Advisory | `#AFEEEE` |
| Extreme Heat Warning | `#C71585` | | Red Flag Warning | `#FF1493` |
| Extreme Cold Warning | `#0000FF` | | Special Weather Statement | `#FFE4B5` |
| High Wind Warning | `#DAA520` | | Tsunami Warning | `#FD6347` |

Tier fallback colours (`ALERT_COLOR`): emergency `#E724AB`, severe-warning `#F54842`,
warning `#FA8927`, watch `#FAD03E`, advisory `#5CD0EA`. Order by tier, most severe first.

Rules for alert colours:

- **Dark text on alert colours:** text and icons on a solid alert fill are black. Only when
  black fails 4.5:1 (dark NWS colours such as Flash Flood Warning `#8B0000`, Ice Storm Warning
  `#8B008B`, Extreme Cold Warning `#0000FF`) they turn white. Use `textOn(fill)`; never pick by eye.
- Alert colour used as **text or texture on the dark surface** (alert name, dot-matrix texture)
  uses `alertPalette(hex).ink`: the official colour, lightened toward white only as far as
  4.5:1 on `#0F1513` needs. One shade per alert everywhere.
- Tag chip on dark: the ink at 20% over the surface (`tagBg`) with `tagText`.
- An alert colour always appears **with the exact NWS name** beside it (or a legend row).

**Radar reflectivity** (`lib/radar/palette.json`, dBZ breakpoints in brackets):
trace `#2C8977` [5–15], light `#4ADB94` [15–25], moderate `#76BC1F` [25–35],
heavy `#FADE4E` [35–45], very heavy `#FF9D36` [45–50], intense `#F84C41` [50–55],
severe `#E8179B` [55–60], extreme `#C48CFF` [60–65], hail `#F4EFFF` [65+].
Light rain is mint on purpose: that is weather colour, not UI.

**Weather products on the radar** (`lib/radar/products.json`, docs/RADAR.md "Weather products"):
official scales only, never re-tinted. Velocity and storm-relative velocity use the NWS table
(toward the radar green `#02FC02`…`#047A02`, near zero `#7C977B` / `#987777`, away red
`#890000`…`#FE0000`, range folded `#77007D`); rainfall (MRMS QPE, model QPF) the NWS
precipitation scale (0.01 in `#04E9E7` to 10 in `#FDFDFD`); model temperature the Derecho
temperature scale (below); simulated radar the Derecho reflectivity palette. CC, MESH, rotation,
echo tops, VIL, lightning, IR and water vapor scales are in the catalogue. No product scale
uses mint. Every product shows a legend strip with its end words and unit, its source in the
credit line, and a local time with zone. A model always carries the **"Model forecast"**
kicker with the model, its run and valid time ("HRRR simulated radar · Run Sun 6:00 PM CST ·
Valid Sun 9:00 PM CST (+3 h)").

**Temperature (°F, step at each stop):** -20 `#6B50C2`, 0 `#507ADF`, 20 `#55AEE8`,
40 `#6DD6E8`, 60 `#60E7B4`, 70 `#85B72E`, 80 `#FFE38D`, 90 `#FD9320`, 100 `#F84E3A`,
110 `#E5259A`. Numbers on a temperature chip are `#080E0C`.

**Precipitation type:** rain `#4ADB94`, snow `#B2DEFE`, sleet `#C1A9EE`,
freezing rain `#E977BB`, mix `#C480D4`.

**Outlooks use their issuer's own category colours** (SPC convective outlook ladder from the
SPC data; WPC Excessive Rainfall: Marginal `#38A800`, Slight `#FFFE00`, Moderate `#F50000`,
High `#FF69C5`). Always draw the category name next to the colour.

### 2.3 Colour-blind and contrast rules

- **Never colour alone.** Every colour that carries meaning has a word, a number, an icon or a
  legend row with it.
- Adjacent steps of the radar and temperature scales are separated by lightness (all adjacent
  pairs ΔE ≥ 10.9 in deutan and protan simulation). Do not "tweak" a scale colour.
- Text contrast: 4.5:1 minimum for text and icons (`contrastRatio()` in `format.mjs`);
  `#9EA7A4` on `#080E0C` is 7.9:1; `#79837F` (5.0:1) is the floor.
- Large thumbnail type (44 px and up) on an alert colour may use 3:1 (see §10).

---

## 3. Typography

Geist for everything; Geist Mono only for readings. Fonts: `lib/forecast/show/web/fonts/`
(Light 300, Regular 400, Medium 500, Mono 400) and the app's `--font-geist-sans`.

| Style | Font, weight | Size / line | Tracking | Use |
| --- | --- | --- | --- | --- |
| Display XL | Geist Light | 160 | -3% | Covers only |
| Display | Geist Light | 96 / 104 | -2% | One big headline or a big number per frame |
| H1 | Geist Regular | 48 / 56 | -2% | Place names (alert box place), card titles |
| H2 | Geist Regular | 32 / 40 | -1% | Card subtitles, city names in lists |
| H3 | Geist Medium | 20 / 28 | 0 | Row labels, list items, alert names |
| Body L | Geist Regular | 18 | 0 | Longer copy in videos |
| Body | Geist Regular | 16 / 24 | 0 | Source lines and notes (videos, docs) |
| Body S | Geist Regular | 14 | 0 | Docs and web only |
| Label | Geist Medium | 12 / 16, CAPS | +4% (videos use 8%) | Kickers ("NWS POINT FORECASTS") |
| Data | Geist Mono Regular | 13 | 0 | **Only** readings: gauge stages, counts, hex values |

- Light is for big display only (the wordmark is Geist Light). Do not use Light for body text.
- Tabular figures for numbers that change or line up.
- **On the live stream at 1080p, information text is 20 px or larger.** The as-built
  exceptions are the 18 px chip labels (alert counter, alert box chips); do not go smaller.
  Built on-air sizes to reuse: bug wordmark Light 32 / 40; lower-third headline Medium 30;
  lower-third chips Regular 22; alert-box place Regular 48 (-0.96 px); alert-box name Medium 20.
- Use Light, Regular and Medium for new work. (SemiBold 600 appears in a few scene cards and the
  counter count; do not add more.)

---

## 4. Layout

**Frame:** 1920x1080, laid out in Figma pixel coordinates inside `Stage1080`.

| Token | Value |
| --- | --- |
| Title safe (everything that must be read) | 96 px left/right, 54 px top/bottom: x 96–1824, y 54–1026 |
| Action safe | 67 px left/right, 38 px top/bottom |
| Grid | 12 columns of 122 px, 24 px gutters |
| Spacing scale (4 px base) | 4, 8, 12, 16, 24, 32, 48, 64, 96, 160 |
| Radius | sm 6, md 8, lg 12, xl 16, full |
| Nested radius | inner = outer − padding |

**Fixed zones on air** (`docs/STREAM-OUTPUT.md`):

| Where | What |
| --- | --- |
| Top left, x 96, y 54–86 | Alert counter chips |
| Top left, x 96, from y 98 (12 px under the chips) | New alert box (min 560, max 1120 wide) |
| Top right, x 1328, y 48, 544 wide | Camera (frame 528x297 plus its credit) |
| Right column, right edge x 1824, from y 118, 380–460 wide | SPC outlook legend, mesoscale discussion and watch cards (Outlook scene) |
| Bottom right, x 1624, y 784, 200x200 (y 736 with the lower third up) | Cheif at home; Gale 24 px left at x 1400 |
| Bottom left, x 96, y 964–1004 | Stream bug |
| x 136–1824, y 952–1016 | Lower third |
| Bottom left, x 16, y ≈ 1035–1064 | Radar "Updated" label (radar scenes) |
| Bottom right, 16 px in, y ≈ 1038–1064 | Map credit (always on air while a map shows) |

**Never cover:** the alert counter, the alert box, the bug, the lower third, the radar
"Updated" label, any credit line (map, camera, SPC), a Split View panel's warning label or
credit chips, an active warning polygon being talked about, and the crew at home. Keep
anything over a map clear of the bottom-right corner below y 1030.

The bug is always **bottom left**. The alert box is **top left under the counter chips**.
The credit is **bottom right**.

> Note: `user/overlays/registry.ts` (alert-box description) and `docs/CREW.md` (alert box at
> x 400–1520) still say "top centre". The alert box moved top left under the counter
> (Hussain, 2026-12-22); the component code and `docs/STREAM-OUTPUT.md` are current.

**Forecast video frame:** same 1920x1080 frame. Cards sit on the left at x 96, top 88, 600 wide
(the 5-day board is 1464 wide); a date tag sits top right (right 96, top 56); the credit is a
Label line at right 96, y 1036; the crew is bottom right.

---

## 5. Components

Build new graphics from these. Never restyle one.

### Card
Fill `#0F1513`, 1 px `#1D2522` border, radius 12 (16 in videos), padding 24 (28–32 in large
video cards), no shadow, no gradient. Content order: Label kicker (mint for the one accent, or
`#9EA7A4`), title (H1/H2), body rows, source line (Body, `#9EA7A4`) last.

### Chip
Height 32, radius 6 (lower-third chips are full pills), padding 0 12, Medium 18 on air.
Meta chip: `#151C1A` fill, `#9EA7A4` text, optional 20 px muted icon with an 8 px gap.
Alert chip (counter): the alert's NWS colour, `textOn()` text, count then the NWS name
(singular for 1, NWS plural otherwise), at most 3, most severe first.

### Tag
The alert box's NWS tag (Observed, PDS, 70 mph wind): `alertPalette().tagBg` fill and
`tagText` text, 32 high, radius 6. Tags are copied from the NWS alert, never written.

### Lower third (`lower-third`, editorial)
- **The meteorologists own it** (`lower_third` tool). Presenters never change it. Warnings and
  emergencies belong to Cheif's meteorologist; otherwise the meteorologist whose presenter is
  on air.
- 64 px full pill from x 152 to 1824 at y 952 (box x 136–1824), right of the bug mark:
  40 px round topic tile, headline (Medium 30, one line), then place and local-time chips
  (Regular 22, `#9EA7A4`, 20 px icons). The bug drops to Mark only while it is up.
- **Headline:** a present-tense summary of what is happening now, **at most 48 characters**,
  one line ("Damaging winds pushing into Lubbock"). Never only an alert name. An alert name in it
  is the **exact NWS name with nothing added** (no "(Updated)", "Expired", "new") and needs that
  alert cited in `alertIds`. Numbers only if they are in a cited alert.
- **Details:** the place, at most 40 characters ("Lubbock County, TX").
- Tile: `alertType` colours it with the NWS colour only while an alert of that type is active;
  otherwise `#151C1A` with a white icon.
- One change per 20 s unless it is a new warning. Clear it the moment it is no longer true.
- Motion: mask opens from the mark 0.75 s (enter ease) after 0.25 s, text fades in 0.35 s;
  exit is the reverse. Idle shimmer: 300 px white band at 7.5%, 22 px blur, 2.4 s, every 8 s
  (the only idle motion allowed).

### Alert box (`alert-box`, data, code-driven)
Top left x 96, y 98, under the counter. Card `#0F1513` / `#1D2522`, radius 12, padding 24,
gap 10. 36 px icon tile (radius 8) in the alert colour with a `textOn()` icon, the NWS name in
the alert ink (Medium 20), the place in white (Regular 48, one line, longest list that fits,
then "+N more"), then an "Until <time> <zone>" chip and one NWS tag. Alert-colour dot-matrix
texture bottom right, fading diagonally. Slides in from the left with a fade; slides back out.
Most severe first, one at a time. Never covers the counter.

### Forecast card (city)
Video card, x 96, 560 wide, padding 36: Label (`<office> · <zone>`, muted), city (H1), day and
date (Body, muted), 112 px condition icon (1.25 stroke) + high (Display, °) + low (H1, muted,
"Low <day> night"), condition (H2, one line), 1 px divider, readings rows (Body label muted left,
Mono 20 value right: "Chance of precipitation", "Wind"), source line
"Source: NWS <office> point forecast · times in <zone>".

### 5-day board
One card, 1464 wide at x 96, top 80, **no side or bottom padding** so rows bleed to the edges;
`overflow: hidden` keeps the radius. Header row 56 high: Label in mint ("5-day forecast"),
"High / low °F · local days" muted, day names H3 muted. City rows 96 high, 1 px top border:
city (H2) + "<state> · <zone>" (Label, muted), per day a 36 px icon in `#C5CCCA`, high (H2) and
low (H3 muted). **The active row (the city being spoken) gets a full-bleed `#151C1A` highlight
and a 4 px mint bar flush on its left edge;** other rows dim to 50% while one is active.

### Legend
A card row per item: 14–18 px square swatch (radius 3), the exact name, optional count (Mono)
right-aligned. Only list what is actually visible in the frame. Temperature legend: 12 px bar
of the 10 stops with -20 / 20 / 60 / 80 / 110 under it (Mono 13). A map with alert colours
always has a legend or a named label.

### Number backdrop (dot matrix)
For one large number (Display, 88–96 px): a dot-matrix field behind it, tinted Forest, Neutral
(neutral/400 tint) or the alert colour (dots at 45%). Figma component "Dot matrix / Number
backdrop" (Tint = Forest / Neutral / Alert). One per frame.

### Panel label (Split View, maps)
Bottom left inside the panel: optional 8 px alert-colour tab (never mint on a map), surface chip
with border, title (22, one line) and one muted detail line (16).

---

## 6. Crew: Cheif and Gale

- **Cheif:** mint orb, radial gradient `#B6EDD4` → `#64D9A5` (0.442) → `#3DCF8D`.
  **Gale:** the same art in blue, `#B6D4ED` → `#64A5D9` → `#3D8DCF`. Both sit on a Forest disc
  (`#011B16`, r 128 in the 256 frame), shown at 200 px. Angry is the only red face
  (`#F6B3AC` → `#E5534B` → `#C2403A`). Art: Figma states 6:21 / 6:22 / 6:26 and the Crew set
  46:15203, via `lib/overlays/crew-art.json`. Never redraw or recolour them.
- **Same size, always** (200 px on stream, equal in videos and thumbnails).
- **The rim glow is the voice and nothing else.** It pulses with speech (radius r 95–101,
  level-driven). **The dark disc never scales.** No other glow anywhere.
- No mouths, no bounce, no flashing. Blink 100 ms every 3–6 s; breathing 2 px over 4 s.
- Pointing: the disc fades, a soft rim comes up, the small mint tail pointer (white stroke)
  comes out and turns to aim. No long arrows, halos or shadows.
- **Only Cheif reads warnings.** Gale never reads a warning; Gale has watches, outlooks,
  discussions, recaps, and presents the forecast videos.
- **No gendered pronouns** for either character in any copy. Use their names.
- Spelling: always "Cheif" on screen (TTS gets "Chief").
- Live: Cheif at home bottom right, Gale enters 24 px to the left. Forecast video: Gale at home,
  Cheif enters to the left for the warning and severe parts.

---

## 7. Imagery and texture

- **Dot-matrix is the only art style**: square, single-size cells on a fixed pitch, mint on
  forest, like the cover art. It is art, never an infographic or a chart.
- Approved dot-matrix uses: intro and end card art, the 1.0 s stinger wipe, Standby and section
  covers, the number backdrop, and the static alert-colour texture inside the alert box and
  lower third (`DotMatrix.tsx`, 10 px pitch, 8 px cells).
- **Subtle rotating dot grid** on empty background only: neutral dots, radial fade, very slow
  (live scenes: one turn per 720 s; videos: 2 px `#3C4542` dots at 36 px pitch, ≤34% opacity).
  Never behind text that must be read closely, never over a map.
- Icons: the Derecho set (`lib/overlays/icons.json`, Lucide-based, 24 grid, 1.5 px round
  stroke). Neutral by default; black on alert colours. Draw new icons on the grid; never
  download icons from elsewhere.
- **No** stock gradients, drop shadows, glows (except the crew voice rim), bevels, 3D, emoji,
  stock weather photos or generated imagery on a data graphic. (The bug's soft shadow
  `0 2px 12px rgba(1,27,22,0.45)` is the one built exception, for legibility over footage.)
- Camera feeds: only licence-checked feeds from camera-scout, with their credit, and LIVE only
  on a fresh probed frame.

---

## 8. Motion

| Token | Value |
| --- | --- |
| instant / fast / base / slow | 100 / 200 / 400 / 600 ms |
| travel (fly-to, crew travel) | 600–1200 ms (map fly-to is built at 900 ms) |
| ease/standard | cubic-bezier(0.4, 0, 0.2, 1) |
| ease/enter | cubic-bezier(0, 0, 0.2, 1) |
| ease/exit | cubic-bezier(0.4, 0, 1, 1) |
| linear | only the ticker and the radar loop |
| radar loop | 12 frames × 0.4 s, hold the last 1.5 s |
| bug cycle | wordmark 4 s → 0.5 s roll → time 4 s → roll (9 s loop) |
| cards in | fade + 18 px rise, ~420 ms enter; out ~320 ms exit, one after the other (never two headings at once) |
| logo sting | 1.6 s; stinger wipe 1.0 s (cut at 500 ms) |

- **Camera grammar:** at most one map move per 6 s; every move settles and holds at least 4 s.
- **No flashing** (never more than 3 changes a second; alerts never flash), no bounce, no
  shake. Idle screens stay still (exceptions: lower-third shimmer, rotating dot grid, crew
  blink and breathing).
- Never fake radar motion or animate data that did not change.
- Respect reduced motion where the overlay supports it (see `overlays.css`).

> Note: the forecast-video planner uses `MOVE_MS = 1300` for map moves, just over the
> 600–1200 ms travel rule. Use ≤ 1200 ms for new work.

---

## 9. Data integrity

- **Every number, place, time and category comes from a source you read this session**
  (NWS, SPC, WPC, NHC, USGS, MRMS). Your own knowledge is never a source for a number.
- Alert names are the exact NWS `event` text. SPC/WPC category names and quotes are their exact
  wording ("Slight Risk", "Marginal (At Least 5%)").
- **Times are local to the place, with the zone**: "Until 4:45 PM CT". Use the county's own
  zone (`boxUntil` / `areasTimeZone`), not the issuing office's; never guess a zone for a state
  split across zones; fall back to the coverage zone and still show it.
- Label observed vs forecast. Reports are preliminary.
- **The credit is always visible**: map credit while a map shows, camera credit with a camera,
  "Source: …" on every custom card.
- Missing data shows nothing, never a placeholder number. Stale data stays, dimmed
  (opacity 0.55, saturate 0.35). Replay shows replay time.
- **Sample or fictional data is labelled "Sample"** in any mock, preview or test render, and
  never goes on air.
- Clear a graphic as soon as it stops being true (an alert ended, a number changed).

---

## 10. Thumbnails (YouTube, 1280x720)

The standard thumbnail (`lib/forecast/show/thumbnail.mjs`):

- **Background:** full bleed in the **official NWS colour of the story's top alert** (by NWS
  priority), so it stands out in YouTube dark and light mode.
- **Text in Forest `#011B16`** on that colour (large type, 3:1 minimum). Only when Forest fails
  3:1 on a very dark alert colour does the text go white.
- Date tag: Forest fill, white text ("<WEEKDAY> · <MON> <D>"). Headline: 1–2 words from the
  real story, caps (three words max), 164 px (100 px for the two-line flood edition), then a
  subline ("+ your <weekday> forecast", or a data-true count and extent).
- **The story's alert map in a Forest card, with a legend of only the alert types visible in
  that crop**, NWS colours with names.
- The orb of whoever presents the story (Gale, plus Cheif when Cheif presents part), same size.
- **No alerts:** Forest background, white text, mint tag.
- No glow, no drop shadow, no stock photo, no claim the data does not support.

---

## 11. Do / don't checklist

Do:

- [ ] Use only tokens from this file (`COLOR`, `nwsColor`, `alertPalette`, `textOn`).
- [ ] Use the exact NWS/SPC/WPC name next to every weather colour.
- [ ] Put a source line and local time with zone on every data graphic.
- [ ] Keep text ≥ 20 px on stream (18 px chip labels only), inside title safe.
- [ ] Use one accent (mint) per view, and cards with a 1 px border.
- [ ] Leave the counter, alert box, bug, lower third, credits and crew uncovered.
- [ ] Hold a graphic at least 4 s; clear it when it is no longer true.

Don't:

- [ ] Mint on the map, mint as a weather meaning, or weather colours as decoration.
- [ ] White text on a light alert colour, or colour without a label.
- [ ] Shadows, glows, gradients, stock art, dot-matrix charts.
- [ ] A number, place or time you did not read from a source this session.
- [ ] Status words added to an NWS name ("Updated Tornado Warning").
- [ ] Flashing, bounce, more than one map move per 6 s.
- [ ] Gendered pronouns for Cheif or Gale, "the AI", tech talk, hype.

---

## 12. Making a custom graphic on air

### Who puts what on screen

| Who | Tools that put something on screen | Can they make a new graphic? |
| --- | --- | --- |
| Meteorologists (`cheif-meteorologist`, `gale-meteorologist`) | `lower_third` (set / clear); **`graphic`** (set / update / clear / list); `brief_presenter` (its `OVERLAY HINT:` line suggests a scene or map view to the presenter) | **Yes**, with `graphic`, from the components below only. |
| Presenters (`cheif-presenter`, `gale-presenter`) | `overlay_list` (also lists the graphics on air), `overlay_stage`, `overlay_take` (editorial overlays only: `camera`, `crew`), `obs_scene`, `radar_view`, `spc_view`, `split_view`, `crew_point` (also `graphic:<slot>`) | **No.** They point at a graphic with `crew_point graphic:<slot>`; they never stage, change or hide it. |
| Forecast video | Code: segment types in `lib/forecast/show/web/show.js` (branch `feature/forecast-video`), written by a deterministic planner | Only by adding a segment type in code (see "Forecast video" below). |

### The graphic tool (built)

Code: `lib/graphics/` (`spec.mjs` schema and layout, `view.mjs` tokens, zones and slots, `measure.mjs` Geist metrics,
`trace.mjs` grounding, `desk.mjs` the hub's record, `tool.mjs` the tool, `scene-hold.mjs` the runner's hold),
overlay `user/overlays/graphics/GraphicsOverlay.tsx` (registry id `graphics`), tools
`agents/*-meteorologist/agent/tools/graphic.ts`, tests `npm run test:graphics`.

A graphic is a typed spec: `slot`, `kicker`, `title`, `blocks`, `source`, `asOf`, `timeZone`, `durationSeconds`. The
model writes words and numbers only; no HTML, CSS, colours, sizes, positions or images. The hub lays it out with the
values in this file and every output (each `/N` page and `/streamout`) draws that same layout from the hub's record
(`graphics:update`).

**Components** (blocks): `stat` (Display Light 96, or 88, on the dot-matrix number backdrop: Forest, Neutral, or the
alert's ink while that alert is in effect), `list` (ordered or not, up to 6 one-line rows, optional Derecho icon and an
8 px NWS-colour tab with the exact name), `table` (up to 6 rows by 5 columns; numbers in Mono 20, right-aligned),
`bars` (ranked totals, highest first, neutral bars, the value in Mono), `kv` (label muted left, Mono value right),
`legend` (NWS colours by exact name, or SPC categories in SPC's own fills), `chips` (meta chips, Medium 18), `alert`
(pill in the official NWS colour with `textOn()` text and the exact NWS name), `timeline` (2 to 5 local times, the zone
added), `map` (mini map: `radar` = Derecho's MRMS frame plus warning outlines, `warnings` = outlines only, `outlook` =
SPC categorical; Forest land, Census borders, no mint, a legend of only what is visible, and its credit). Every card ends
with the footer "Source: … · as of 4:15 PM CT" (Body 20, muted).

**Type on air:** kicker Label Medium 20 caps +4% (mint for the one accent per view: the oldest graphic on screen; any
other is muted); title H1 48 one line, else H2 32 up to two lines; rows H3 20; values Mono 20; chips Medium 18. Text
that does not fit is refused, never shrunk below these.

**Slots** (all inside title safe, clear of the fixed zones in §4):

| Slot | Where | Scenes |
| --- | --- | --- |
| `right` (default) | x 1364–1824 (460 wide), top 118 (302 on Quiet Weather, under the next-risk card), bottom ≤ 712 | Radar Wide, Warning Focus, Quiet Weather. Hidden while the camera is up. |
| `left` | x 96–556, top 354 (under the alert box), bottom ≤ 928 | Radar Wide, Quiet Weather, Outlook |
| `full` | x 96–1824, top 118, bottom ≤ 712 (above the crew) | Quiet Weather and Outlook, or any map scene with no warning in effect. Stands alone; a new warning clears it. |
| `band` | x 96–1376, y 848–928, one row | Every scene but Standby (the only slot on Split View and Multi-Cam) |

**Rules the tool and the hub enforce:** every number, place and time is in a result from the tools the graphic cites,
read this session (eve's session messages), and copied exactly; in a replay only replay results count (and a mode
switch clears graphics). Times carry the place's own zone, one zone per graphic. Alert names are exact NWS names (SPC
words are SPC's), and any alert named or coloured is cited and in effect. `source` and `asOf` are required. Owner:
Cheif's meteorologist while a warning or emergency is in effect, Gale's otherwise (an author may always clear its
own). One change per 20 s per slot (a new warning graphic is not held back); one graphic per slot, at most two on
screen. Auto-clear after `durationSeconds` (default 90, max 600) and the moment a cited alert ends. The runner never
switches to a scene that would hide a live graphic (scene policy and shot plans wait), except for a warning.

Motion: fade + 18 px rise in 420 ms (enter ease), out 320 ms (exit ease), one after the other. No idle motion.

Worked examples with the exact call: `agents/*-meteorologist/agent/skills/briefing-writing/references/on-air-graphics.md`
(rainfall totals ranked, what to watch, single stat with backdrop, warning summary table).

### Forecast video

The forecast-video pipeline (`lib/forecast/show/`, branch `feature/forecast-video`) is separate and unchanged. It could
reuse the composer later: its planner would emit the same specs (`lib/graphics/spec.mjs`), laid out with the video
frame's card position (x 96, top 88, 600 wide, radius 16) instead of the live slots, and rendered with `GraphicView`
inside its scene; the grounding check would read the planner's fetched data instead of session messages.

### Worked examples (design reference)

**A. Rainfall totals card (`bars`)**

```yaml
slot: right, x 1364–1824, top 118, width 460                 # video: x 96, top 88, width 600
card: { fill: "#0F1513", border: "1px #1D2522", radius: 12, padding: 24 }
kicker: { text: "RAINFALL TOTALS", style: Label 20, color: "#4ADB94" }   # the one accent
title: { text: "Since 7 AM CT Sunday", style: H1 or H2, color: "#F6F9F8" }
rows: up to 6, highest first, values from the source only (H3 label, neutral bar, Mono 20 value)
colour: none (numbers are not coloured by the precipitation scale unless a legend is shown)
source: { text: "Source: NWS <office> rainfall reports · as of 4:15 PM CT", style: Body 20, color: "#9EA7A4" }
rules: observed totals only, labelled "reported"; no rounding beyond the source; clear when superseded
```

**B. "What to watch" list card (`list`)**

```yaml
slot: left, x 96, top 354, width 460
items: 2–6, each one line, verb or noun first, 24 px Derecho icon, H3
alert_tie_in: if an item names an alert, use the exact NWS name and an 8 px tab in its NWS colour (alertEvent)
source: { text: "Source: SPC Day 1 Outlook · as of 11:30 AM CT", style: Body 20, color: "#9EA7A4" }
rules: only what the cited product says ("possible" stays "possible"); no times not in the source
```

**C. Single stat with number backdrop (`stat`)**

```yaml
slot: right, top 118, width 460
backdrop: Dot matrix / Number backdrop (10 px pitch, 8 px cells, dots at 45%), tint Forest, Neutral or Alert
value: { style: "Display Light 96 (88 if needed)", color: "#F6F9F8", unit: { style: H2 32, color: "#9EA7A4" } }
label: { text: "<place> at 5:42 PM CT", style: H3 }
rules: one stat per frame; tint Alert only while that alert is in effect (alertEvent + alertIds), else Forest
```

**D. Warning summary table (`alert` + `table`)** — Cheif's meteorologist only

```yaml
slot: right
blocks: alert pill (exact NWS name, NWS colour, textOn text) + table (Counties | Until, times in the counties' zone)
rules: every warning cited in alertIds; the graphic clears itself when one ends
```
