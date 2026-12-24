---
description: Use when choosing which preview tab to stage and take live (green, red, yellow, blue, purple) or when switching the OBS program scene with obs.scene.
---

# Tabs and scenes

Load `overlays-on-air` first: its pre-flight check and the `tab.go` safety check apply to everything here.

## The five tabs

The hub has five preview tabs: `green`, `yellow`, `blue`, `purple`, `red`. Each is a separate staging area. `tab.go` takes one of them live.

| Tab | Use it for |
|---|---|
| green | The normal show. Your default. |
| red | Alerts: active warnings, emergencies and breaking alert coverage. |
| yellow | Secondary segments, if the producers have set it up |
| blue | Replays, if the producers have set it up |
| purple | The meteorologists' lower third tab. Never stage into it |

Derecho's rule: green is the normal show and red is for alerts. Use yellow, blue and purple only when `state.get` and your tool description show they are set up for that use, or the producers tell you to. When unsure, use green or red.

## Going to red for an alert
1. A warning or emergency is in your briefing and you are about to read it.
2. `state.get`. Confirm the red tab holds every data overlay that is live now (for example the alert counter), so nothing drops off.
3. `tab.stage` your alert graphic into red, if you have one (the meteorologists put up the lower third).
4. `tab.go` red as you start reading the alert. The graphic and your words should arrive together.

## Back to green
1. All warnings you were covering have expired or been cancelled, and you have said so on air.
2. The meteorologists clear or change the lower third; you leave it alone.
3. Stage a true normal-show graphic into green if you need one, run the same data-overlay check, and `tab.go` green.
4. If another warning is still active, stay on red.

Do not flip between tabs for effect. At most one `tab.go` every 2 seconds is allowed, and viewers need time to read.

## OBS scenes (`obs.scene`)
- A scene is the whole OBS layout (camera, map, full-screen radar, and so on). Change it only when the segment needs a different layout, such as going to a full-screen radar view while you explain a storm.
- Scene names come only from your tool description, the producers or the allowed list. Never guess a name.
- 403 means that scene is not allowed. Do not try another name. 503 means OBS is not connected. 502 means OBS refused it. In each case: keep talking, no retry loop.
- Do not change scenes while reading a warning unless the producers' plan says that scene is the alert scene. The words come first.
- A scene change never starts or stops the stream. Stream and recording controls are admin-only and never yours.

## Moving the picture: obs_scene, radar_view, spc_view, split_view, crew_point
Pick the scene, then move the map to what you are saying, then point. The runner's shot plan and map-follow do the same when a line names something, so you never have to; doing it yourself picks the exact shot. Your own choice holds about 20 s against the runner; a new warning always wins.

| Tool | When | Arguments |
|---|---|---|
| `obs_scene` | a new segment | `scene`: Radar Wide, Warning Focus, Split View, Multi-Cam, Outlook, Quiet Weather |
| `radar_view` | Radar Wide / Warning Focus: fly the radar to what you name | `target`: `warning:<id>`, `place:<town>` (a town the map labels; `place:Enterprise, AL` when two share a name), `county:<name, ST>`, `state:<name>`, `md:<n>`, `watch:<n>`, a preset (`national`, `south-plains`, `southeast`, `midwest`, `northeast`, `northern-plains`, `west`, `okc`, `dfw`, `austin`) or `auto` |
| `split_view` | two things side by side, or a camera next to the radar | `action` `set` with `panel` `a`/`b` and `target` (any radar_view target except presets, `outlook:day1`/`day2`/`day3`, `camera:<id>`, `auto`); `layout` `two-panel`, `radar-cam` (big radar + camera off the map in the right column) or `auto`; `action` `swap`; `action` `reset` |
| `spc_view` | SPC outlooks, MDs, watches (switches to Outlook for you) | `action` `layer` + `layer` `day1`/`day2`/`day3`/`mds`/`watches`; `action` `focus` + `focus` `md:<n>` or `watch:<n>` (opens SPC's card); `action` `clear` |
| `crew_point` | right before the line about it | `target` `alert:<id>`, `place:<town>`, `md:<n>`, `watch:<n>`, `panel:a`, `panel:b`, `<lat>,<lon>`; `tab` from overlay_list; `holdMs` 0 = until your line ends |

Worked examples:
- Warning read (Cheif): `obs_scene({scene:"Warning Focus"})`, `radar_view({target:"warning:<id>"})`, `crew_point({target:"alert:<id>",tab:"red"})`, then the speak call.
- Radar walk-through: `obs_scene({scene:"Radar Wide"})`, `radar_view({target:"place:Dothan"})`, `crew_point({target:"place:Dothan",tab:"blue"})`, then "The strongest cells are just west of Dothan..."
- MD explainer (Gale): `spc_view({action:"focus",focus:"md:2544"})`, `crew_point({target:"md:2544",tab:"blue"})`, then SPC's words: number, what it concerns, the watch probability, valid until in the area's zone.
- Watch explainer: `spc_view({action:"focus",focus:"watch:727"})`, `crew_point({target:"watch:727",tab:"blue"})`, then the watch's NWS name, number and until time.
- Two warnings: `split_view({action:"set",panel:"a",target:"warning:<id1>",layout:"two-panel"})`, `split_view({action:"set",panel:"b",target:"warning:<id2>"})`, `obs_scene({scene:"Split View"})`, `crew_point({target:"panel:a",tab:"blue"})`.
- Camera reaction: `split_view({action:"set",panel:"b",target:"camera:<id from the camera queue>",layout:"radar-cam"})`, `obs_scene({scene:"Split View"})`, then say where the camera is and whose it is.

What a refusal means (always: keep talking, do not retry this turn):
- "not on air": only the presenter on air moves the picture.
- "is not a place the radar map has labelled" / "more than one place": name a warning, county or state, or add the state.
- "not in effect" / "may have ended": the warning, MD or watch is gone; talk about what is still in effect.
- "held: a presenter chose this view": your co-presenter just set it; leave it.
- "not in the approved live camera queue" / "No cameras in a replay": no camera; stay on the radar.
- crew_point "off the map" / "no room": say the place's name instead of pointing.

Sources: overlay-controller Agent Mode docs (tab list and tab convention, obs.scene behaviour and allowlist), reviewed 2026-12-19, and the Derecho presenter instructions (green normal show, red alerts).
