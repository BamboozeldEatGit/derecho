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
