# Crew overlay (Cheif and Gale on screen)

Overlay id `crew` (`user/overlays/crew/CrewOverlay.tsx`, logic in `lib/overlays/crew.mjs`).
Figma file `g8XfnnEMf3jwJkGEzMCWJm`: Crew component set `46:15203`, Personality pages
30 States `46:15450`, 31 On screen `46:15510`, 34 Rules `46:15723`, scene drafts `100:1937`.

## Art

`public/crew/<character>-<expression>.svg` are Figma's own SVG exports of the 22 variants,
unedited. `node scripts/crew-art.mjs` turns them into `lib/overlays/crew-art.json` (ring,
orb gradient, eye geometry). The overlay draws ring and orb itself so the ring can pulse
without moving the face. After a Figma change: re-export the variants
(`GET /v1/images/<file>?ids=<variant ids>&format=svg&svg_include_id=true`) into
`public/crew/` and run the script.

## Where it sits

| Output | No lower third | Lower third up |
| --- | --- | --- |
| Radar Wide /7, Warning Focus /6, Outlook /3, Quiet Weather /2, /streamout | Cheif x 1624 y 784 | Cheif y 736 (above the bar at y 952) |
| Split View /5, Multi-Cam /4 | Cheif x 1624 y 784 (below the panels, which end at y 758 / 766) | crew steps aside (fades out) |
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
- The ring is the voice: while a character's line plays it scales 1.00 to 1.06 with the
  `voice.level` readings the /voice browser source sends. If no level arrives while a line
  is on air, a smooth speech-like approximation drives it. Still on silence.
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

The presenter on air can send Cheif or Gale from home to point at a warning or a place on the
radar map with the ring-arrow. Logic in `lib/overlays/crew-point.mjs`; the presenters' tool is
`crew_point` (`lib/show-runner/crew-point.mjs`).

### Props (flat, so the hub's prop validation and /controls take them)

| Prop | Type | Meaning |
| --- | --- | --- |
| `pointTarget` | string | `alert:<id>` (NWS id or the sync's event key), `place:<name>`, or `<lat>,<lon>` |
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
- Split View (/5): panel A (x 96, y 118, 856x640), fitted to the first warning's zoom exactly as
  MapLibre fits it (`mercatorFit`). With one warning the panel is half or full width depending
  on the live camera, which the overlay cannot see: refused.
- Other scenes (Multi-Cam, Outlook, Quiet Weather) and Standby: refused.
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
from above or below (their label runs sideways). The arrow's tip stops 28 px short of the target.

### Motion (Derecho Motion guidelines)

| Step | Time | What |
| --- | --- | --- |
| leave | 0-200 ms | the forest disc fades out; the coloured voice ring (mint Cheif, #4A98DB Gale) takes over |
| travel | from 100 ms, 600-1200 ms by distance | glide to the spot, ease standard, no overshoot |
| unfold | 400 ms | the ring unfolds into the arrow pointing at the target |
| hold | until the line ends (min 1.5 s) or `pointHoldMs`; max 12 s | the arrow's stroke pulses with the voice |
| fold | 300 ms | the arrow folds back into the ring |
| return | from 200 ms into the fold, 600-1200 ms | glide home |
| disc | 200 ms around arrival | the forest disc fades back in |

While away the ring-arrow has a thin forest halo and the orb a soft forest shadow, so they read
on bright echoes. One character away at a time: a second point sends the first one home and
starts when it is back. A new warning (a polygon warning key not seen before) pre-empts: the
arrow folds in 200 ms and the glide home starts at once; a waiting point is dropped. Stepping
aside (panel scenes with the lower third up) or the overlay leaving also sends them home. Gale
comes on screen to point.
