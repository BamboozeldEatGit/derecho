---
description: Use on every line you put on air - the visual each speak line (and each lines[] item) needs, what is on screen now (on_air_state), how to edit an overlay's props through the cue, rules of thumb per line type, when to show a weather product (velocity, storm-relative velocity, CC, hail, rotation, rainfall, satellite, model forecasts) on the radar, what gets refused and why, and the Derecho look.
---

# Broadcast: what the viewer sees while you talk

Every line you queue has a `visual`: what is on screen while it is said. Viewers watch as much as they listen. Before this, the screen sat on Radar Wide for ten minutes while the voices moved on. Now every line says what the picture does.

## Check what is on screen first
- Read `on_air_state` (or the `onAir` in your last tool result, or `onScreen` in the runner's message) before you write a line. It is the real screen: the hub applied it and the program page drew it. It is never what someone asked for.
- It lists the scene and how long it has been up, and every overlay on or off with its live props. It shows the lower third's text, the alert in the alert box, the counter chips, the bug, each graphic slot and its content, the crew (expressions, who is pointing at what), the radar view and focus, the Outlook layer, and the camera.
- `changesSinceLastLook` lists what changed since your last look. `refusedCues` lists any cue of yours that did not go on screen, with the reason. Read the reason, fix it next time, and do not resend the same cue.
- `rendered.matchesHub: false` means the program page has not drawn it yet. Do not point at it or describe it.
- **Never describe something that is not on screen.** Don't say "as you can see on the map", name a graphic or read the lower third unless `on_air_state` shows it now. If the screen does not show what you say, change it with your visual or say it without pointing at the screen.

## The visual on every line
- Required on every `speak` line, on every `lines[]` item, and on every `brief_presenter`. A missing one is refused with a short reason. Fix it and send it once more.
- It goes on screen when that line **starts** airing, not when you queue it. In a sequence, each line's visual goes up at that line's start.
- `{"same":true}` changes nothing. Use it only when the picture already fits the line (the next line on the same warning, the same map, the same card).
- Otherwise use any of these:
  - `scene`: Radar Wide, Warning Focus, Split View, Multi-Cam, Outlook, Quiet Weather. Standby is never in a cue.
  - `radar`: `warning:<id>`, `place:<town>`, `county:<name, ST>`, `state:<name>`, `md:<n>`, `watch:<n>`, a preset (national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, austin) or `auto`. Or `{"target":"<target>","product":"<product>"}` for a weather product (below).
  - `spc`: day1, day2, day3, mds, watches, `md:<n>`, `watch:<n>` or clear.
  - `overlays`: `{"<overlayId>":"on"|"off"}`. The ids are bug, alert-counter, alert-box, lower-third, graphics, crew and camera.
  - `props`: `{"<overlayId>":{...}}`, merged into that overlay's live props (see below).
  - `lowerThird` and `graphic`: meteorologists only.
  - `brief`: a briefing's cue ref.
- A part that is refused does not stop the line. The line still airs, and the reason comes back in `refusedCues`. Parts get refused for:
  - the scene hold (one scene for at least 20 s)
  - a warning holding the screen
  - a scene this stream does not allow
  - Multi-Cam without two live cameras
  - a camera licence
  - an unknown overlay or prop
  - a part someone else owns

## Rules of thumb
- **Warning** (Cheif reads it): `{"scene":"Warning Focus","radar":"warning:<id>","overlays":{"alert-box":"on"},"props":{"alert-box":{"alertId":"<id>"}}}`. A new urgent warning can take Warning Focus at once. While a warning is read, nobody else's cue takes the screen off it.
- **Counts and recaps**: `{"scene":"Radar Wide","radar":"auto","overlays":{"alert-counter":"on"}}`.
- **SPC outlook, MDs, watches**: `{"scene":"Outlook","spc":"day1"}`, `"spc":"md:<n>"`, `"spc":"watch:<n>"`, `"spc":"watches"`.
- **Forecast**: the meteorologist's graphic card. Keep it up with `{"same":true}` while the lines are about it.
- **Handoff**: the crew. Use `{"overlays":{"crew":"on"}}`, and a face if it fits, e.g. `{"props":{"crew":{"galeExpression":"happy"}}}`.
- **Quiet hour, nothing severe**: `{"scene":"Quiet Weather"}`.
- **Two warnings, or a warning and a camera**: `{"scene":"Split View"}`. Then use split_view for the panels.
- Switching scene brings its required components (on_air_state `sceneRules`, each overlay's `rule`): don't cue them off while that scene is up (refused), and don't cue on what it forbids. Required-but-empty means no real data for it yet: never fill it yourself.
- Don't leave one scene up more than about 2 minutes when the lines have moved on. `scene.forSeconds` in `on_air_state` tells you how long it has been up.
- When you name a place, warning, MD or watch, the radar or Outlook should be on it.

## Weather products on the radar
The full-frame radar (Radar Wide, Warning Focus) normally shows the MRMS composite. It can show a weather product for a moment instead. Use one **sometimes**, when it shows something the composite cannot, never on every line. It goes back to the composite by itself after about 3 minutes.
- How: a cue's `radar` as `{"target":"<target>","product":"<product>"}` (add `"site":"KTLX"` to pick the radar, `"hour":6` to hold one model hour), or `radar_view` with `product` (and `site` or `hour`). `"product":"composite"` goes back.
- Which, and when:
  - **Tornado Warning**: `velocity` or `srv` (storm-relative velocity) on `warning:<id>`, from the radar nearest the warning. Say what it shows: winds toward the radar in green, away in red, side by side where the storm rotates. `cc` (correlation coefficient) can show a low-CC area inside the rotation. Never call it a confirmed debris signature or a confirmed tornado. Only the NWS, a spotter or the warning text confirms that.
  - **Severe Thunderstorm Warning with hail**: `hail` (MRMS hail size estimate, the past 60 min). It is an estimate from radar, not a measured stone. Say "radar estimates hail up to about 1.5 inches", never "1.5-inch hail fell".
  - **Strong storms**: `rotation` (rotation tracks, past 60 min) to show where a storm has rotated, `echo-tops` and `vil` for how tall and strong storms are, `lightning` for lightning density.
  - **Flooding and totals**: `rain-1h`, `rain-24h`, `rain-72h` (radar and gauge estimates).
  - **Quiet weather and forecast segments**: satellite `ir` (any time), `visible` (daytime only), `water-vapor`; models `hrrr-reflectivity` (simulated radar), `hrrr-temperature`, `hrrr-pressure`, `hrrr-rain`, and the same for `gfs-` and `ecmwf-` (no ECMWF simulated radar). A model is a **forecast, not radar**: say "the HRRR model forecast shows", with its run and valid time. The screen labels it "Model forecast" with both.
- `on_air_state` `radar.product` says what is drawn: `shown` (the product, or `composite`) and `fallback` when the product's data failed or is still loading. Describe a product only when `shown` is that product. Otherwise talk about the composite.
- Describe only what the product shows. Never read a value off it that you did not get from a tool, and never claim a feature it does not show.

## Editing an overlay's props
Props go in `props`, keyed by the overlay id. Use the prop names exactly as `on_air_state` lists them under `overlays.<id>.props`. A prop the overlay does not have is refused and listed back to you.
- **bug**: `{"props":{"bug":{"variant":"white"}}}`. Variants are default, white (busy footage), ink (bright skies, snow, daylight) and mark.
- **alert box**: show one alert in effect with `{"overlays":{"alert-box":"on"},"props":{"alert-box":{"alertId":"<NWS alert id>"}}}`. Clear the pin with `{"props":{"alert-box":{"alertId":""}}}`, which goes back to the new-warning queue. The box cannot go off while a new warning is in it.
- **alert counter**: `{"overlays":{"alert-counter":"on"}}` or `"off"`. Its numbers come from the alert sync and have no props.
- **crew**: set faces with `{"props":{"crew":{"cheifExpression":"determined","galeExpression":"worried"}}}`. The faces are auto, neutral, happy, excited, surprised, thinking, sleepy, wink, worried, determined, laughing and angry. For pointing, use crew_point (or the crew props pointTarget, pointWho, pointHoldMs and pointId; a new pointId points again).
- **radar**: move the view with `"radar": "<target>"`, not with props. Its props are view and focusAlert. The radar is never switched off.
- **camera**: `{"overlays":{"camera":"on"},"props":{"camera":{"sourceId":"<id>","cameraId":"<id>"}}}`. This only works for a licence-checked camera from camera-scout's suggestion.
- **lower third** (meteorologists): `"lowerThird": {"headline":"Damaging winds pushing into Lubbock","details":"Lubbock County, TX","alertType":"Severe Thunderstorm Warning","alertIds":["<id>"]}`, or `"lowerThird":"clear"`.

## Never invent
- Every value in a visual comes from a tool result or the line you are saying: alert ids, places, numbers, times, camera ids. Never guess a prop value, a lower third or a graphic's content to fill the screen. If you don't have it, use `{"same":true}` or a scene that shows real data (Radar Wide, Outlook).

## Look (docs/DESIGN.md)
- Forest `#011B16` for brand moments and map land. Mint `#4ADB94` is the only UI accent, one per view, and **never on the map**. No shadows. Everything is Geist.
- Alert names are the exact NWS names, in their NWS colours. Times are in the county's local zone ("until 4:15 PM CT").
- No gendered pronouns for Cheif or Gale. Use their names.

## You, a presenter
- You pass the visual on `speak` (top line and every `lines[]` item). The result's `onAir` is the screen after your cue, or while it waits for its line. `cue.willBeRefused` warns you early.
- The lower third and the graphics are the meteorologists'. A `lowerThird` or `graphic` in your visual is refused. Ask your meteorologist in your own words.
- When the runner's briefing gives `visual.use` `{"brief":"<ref>"}`, put that on the line that reads the briefing. It shows what your meteorologist set up (their lower third or card). Use your own visual instead if the screen should show something else.
- The runner's messages carry `visual.suggested` for that cue. Use it, adapt it to your words, or `{"same":true}` if `onScreen` already shows it.
- Cheif reads every warning (priority urgent, with its alertId). Gale does forecasts, watches, SPC and counts, and never reads a warning.
- Example list, one sequence:
  - text "Three things tonight.", visual `{"scene":"Outlook","spc":"day1"}`
  - lines `[{text:"First, the Tornado Watch.", visual:{"spc":"watch:<n>"}}, {text:"Second, the counts.", visual:{"scene":"Radar Wide","overlays":{"alert-counter":"on"}}}, {text:"And third, more rain overnight.", visual:{"same":true}}]`
