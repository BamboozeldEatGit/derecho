# Crew overlay (Cheif and Gale on screen)

Overlay id `crew` (`user/overlays/crew/CrewOverlay.tsx`, logic in `lib/overlays/crew.mjs`).
Figma file `g8XfnnEMf3jwJkGEzMCWJm`: Crew component set `46:15203`, Personality pages
30 States `46:15450`, 31 On screen `46:15510`, 34 Rules `46:15723`, scene drafts `100:1937`.

## Art

The look is Figma's crew states on the Youtube page, drawn in their own 256 x 256 frame and
shown at 200 px:

| Node | Name | What |
| --- | --- | --- |
| `6:21` | Cheif | forest disc (#011B16, r 128), mint orb (raster `6:19`), two short vertical pill eyes |
| `6:22` | Cheif w/ pointer collapse | + a soft rim behind the orb (r 101, #93C4AC to #4ADB94, blur 2.7): the pointer is coming |
| `6:26` | Cheif w/ pointer out | + rim r 95 and the tail pointer `6:30` (mint #A7E9CB to #4BD295, 4 px white stroke inside) out of the bottom-right edge |

Their SVG exports are in `public/crew/states/` (the orb raster beside them as `orb-6-19.png`).
The orb is a raster in Figma, so `scripts/crew-art.mjs` draws it from measurements of that
raster (circle, radial gradient #B6EDD4 / #64D9A5 / #3DCF8D lit from the top left, the pill
eyes); disc, rim and pointer come straight from the SVG. Rendered at 2x against Figma's PNG
exports the three states differ by about 1/255 on average.

The other ten faces come from the Crew component set `46:15203`
(`public/crew/<character>-<expression>.svg`, Figma's own exports), rescaled onto the state
frame's orb. Neutral uses the pill eyes of `6:21` (the component set's Neutral still has round
eyes). Gale is Cheif with green and blue swapped (the component set's rule), Angry keeps the
component's red. Figma has no Gale state frames, so Gale uses the same shapes in her blue.

`node scripts/crew-art.mjs` writes `lib/overlays/crew-art.json`. After a Figma change:
re-export (`GET /v1/images/<file>?ids=6:21,6:22,6:26&format=svg`, and the variants with
`svg_include_id=true`) and run the script.

## Where it sits

| Output | No lower third | Lower third up |
| --- | --- | --- |
| Radar Wide /7, Warning Focus /6, Outlook /3, Quiet Weather /2, /streamout | Cheif x 1624 y 784 | Cheif y 736 (above the bar at y 952) |
| Split View /5 `two-panel`, Multi-Cam /4 | Cheif x 1624 y 784 (below the panels, which end at y 758 / 766) | crew steps aside (fades out) |
| Split View /5 `radar-cam` | Cheif at the top of the right column (x 1520, y 118), Gale below him (y 342); the camera sits bottom-aligned under them, off the map | stays in the column (clear of the map and the lower third) |
| Standby | no overlay output: never drawn | |

200 px, 96 px from the right and bottom edges. Gale sits 24 px to Cheif's left (x 1400),
same size. On Split View and Multi-Cam the panels' credit chips are in the bottom-right
corner, exactly where the raised position would be, and there is no room for 200 px
between the panels and the lower third, so the crew steps aside there.

## Behaviour

- Cheif is on screen all show. Gale slides in (0.4 s, ease standard) while Gale is on air,
  speaking or has a line queued, and leaves 3 s after the last of those (0.3 s).
- Who is speaking comes from the hub's `voice:get-status` (the same status /controls
  "Speaking" shows), refreshed on every `voice.*` event.
- **The voice glow is the audio visualizer** (Figma `6:22`, rim layers `6:25` / `6:27`; States
  page `46:15450` "Ring: talking"). Silent: no glow (`6:21`). While a character's line plays, a
  soft filled glow behind the orb fades in (150 ms) and its radius (r 95 to r 101 in the 256
  frame) and opacity follow that character's `voice.level` from the /voice browser source,
  smoothed (attack 60 ms, release 200 ms, `lib/overlays/useCrewVoice.ts`); it fades out (300 ms)
  when they stop. If no level arrives while a line is on air, a smooth speech-like wave drives
  it. The glow is filled, so it meets the orb with no seam. It is the only glow on the overlay
  (no drop shadows anywhere).
- **The disc and the orb never scale with audio** (fixed 1.00, `data-disc-scale`), at home or
  away; the pointing rim never pulses with the voice either: away from home the voice glow
  still carries it. Gale the same in her blue.
- Blink 100 ms every 3 to 6 s (open eyes only), breathing 2 px over 4 s, ease standard
  (0.4, 0, 0.2, 1). No bounce, no flashing.

## Expressions

Props `cheifExpression` and `galeExpression`: `auto` (default) or one of Neutral, Happy,
Excited, Surprised, Thinking, Sleepy, Wink, Worried, Determined, Laughing, Angry. The
presenter on air sets them with `overlay_stage` + `overlay_take` (the crew is editorial).

Auto is Neutral; while that character reads a Tornado or Severe Thunderstorm warning (or a
Tornado Emergency) it is Determined, and for those watches Worried (Figma page 29). While a
warning is read, a playful face (Happy, Excited, Wink, Laughing, Sleepy, Angry) gives way to
Determined (page 34: no joking during a warning).

## On by default

The registry entry has `defaultLive: true`: a fresh controller state, or a saved one from
before the crew existed, has it on in the master live state. No scene config hides it, so
every per-scene output (/2 to /7) draws it.

## Pointing (Hussain, 2026-12-22)

The presenter on air can send Cheif or Gale from home to point at a warning, a place, an SPC MD
or watch, or a Split View panel with the tail pointer. The runner's shot plans and map-follow
(docs/SHOW-RUNNER.md) point too, as the line that names the target starts. Logic in `lib/overlays/crew-point.mjs`; the presenters' tool is
`crew_point` (`lib/show-runner/crew-point.mjs`).

### Props (flat, so the hub's prop validation and /controls take them)

| Prop | Type | Meaning |
| --- | --- | --- |
| `pointTarget` | string | `alert:<id>` (NWS id or the sync's event key), `place:<name>`, `md:<number>`, `watch:<number>`, `panel:a` / `panel:b` (Split View), or `<lat>,<lon>` |
| `pointWho` | select | `cheif` (default) or `gale` |
| `pointHoldMs` | number 0-12000 | 0: until that presenter's current line ends (max 12 s) |
| `pointId` | string | a new id starts a point; the id live when the overlay loads is never replayed |

`crew_point` stages these on the crew (keeping its expression props) into a tab and takes it with
`tab.go afterLine`, so the point starts with the presenter's line. An operator can do the same
from /controls with a new `pointId`.

### Where the target is on screen

- Radar Wide (/7), Warning Focus (/6), and /streamout: the full-frame radar on the same page
  publishes what it really shows (`lib/radar/view-store.ts`: MapLibre's bounds after `fitBounds`,
  Web Mercator, plus the places it read from the basemap for its label declutter). The crew reads
  that, so it uses the same bounds as the radar.
- Split View (/5): either map panel exactly as the Split View page drew it, from the hub's view
  state (`view:update`, `lib/scenes/split-layout.mjs`): `two-panel` A at x 96 / B at x 968,
  y 118, 856x640; `radar-cam` one radar panel x 96-1392, y 118-910. Each panel is fitted the way
  MapLibre fits it (`mercatorFit`). `panel:a` / `panel:b` point at the panel itself (not on
  screen in this layout, or not a map: refused). A camera panel is not a map.
- Outlook (/3): the Outlook map, for `md:<number>` (the MD polygon's centroid) and
  `watch:<number>` (the middle of the watch's counties), only while that MD / watch is in effect
  (the replay's in a replay).
- Other scenes (Multi-Cam, Quiet Weather) and Standby: refused.
- `alert:` points at the area-weighted centroid of the warning polygon's largest ring.
  `place:` matches the radar map's own place list (case, punctuation and a ", ST" suffix
  ignored); no list on that output (Split View) or not on it: refused. A target within 24 px of
  the map's edge, or outside the safe frame, is off view: refused, never guessed.
- The server tool checks the same way with the map fitted from the live radar view preset /
  the Warning Focus zoom. It cannot see the browser's place labels, so `place:` is staged
  unverified (the overlay refuses it if the place is not on the map).
- A refusal in the overlay is logged (`[crew] point ... refused`) and set as
  `data-point-refused` on the overlay; the character stays home.

### Where the character goes

200 px box beside the target, 196 px centre-to-target (240 / 300 when crowded): inside the safe
frame (x 96-1824, y 54-1026), never over the alert box (x 400-1520, y 54-274), the alert counter,
the bug, the lower third while it is up, a Split View panel's warning label or credit chips, or
the other character at home. Closest to home wins; warnings are approached from the side, places
from above or below (their label runs sideways). The pointer turns about the disc centre to aim
at the target; its tip is 122 px from the centre, so it stops about 74 px short at 196 px.

### Motion (Figma page 30 States `46:15450`; Derecho Motion guidelines)

| Step | Time | What |
| --- | --- | --- |
| ring in | 0-400 ms, ease out, at home | the soft rim comes up (`6:22`) and the forest disc fades out (Hussain, 2:40 PM: the disc goes while they travel) |
| travel | from 400 ms, 600-1200 ms by distance | glide to the spot, ease standard, no overshoot |
| pointer out | first 300 ms of the glide | the tail pointer (`6:26`) slides out from behind the orb, already aimed at the target, and turns to keep aiming as they glide |
| hold | until the line ends (at least 2 s) or `pointHoldMs`; max 12 s | the voice glow carries the voice; the rim stays still |
| pointer in | 300 ms | the pointer slides back behind the orb |
| back | from 200 ms into it, 600-1200 ms | glide home |
| ring out | 400 ms at home | the rim goes down, the disc comes back: idle |

Figma's pointing pose (`46:15485`, and the on-screen mock `46:15581`) has no disc, so the disc
stays off for the whole time away. No long arrow, halo or drop shadow (not in Figma).
One character away at a time: a second point sends the first one home and
starts when it is back. A new warning (a polygon warning key not seen before) pre-empts: the
pointer goes in over 200 ms and the glide home starts at once; a waiting point is dropped. Stepping
aside (panel scenes with the lower third up) or the overlay leaving also sends them home. Gale
comes on screen to point.
