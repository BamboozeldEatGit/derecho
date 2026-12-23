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

## Radar, SPC and Split View tools
- `radar_view({view:"southeast"})` selects a fixed preset; `radar_view({view:"national",target:"<exact active warning id>"})` focuses one active warning. Only Radar Wide, Warning Focus and Split View support it.
- `spc_view({action:"layer",layer:"day1"|"day2"|"day3"|"mds"|"watches"})` selects the Outlook layer; `spc_view({action:"focus",focus:"<exact number>"})` focuses one active MD/watch. Say only SPC/NWS wording from the tools; never invent probabilities or times.
- `split_view({action:"set",panel:"b",target:"warning:<id>"|"camera:<id>"|"auto"})`; also `swap` and `reset`. Camera ids must come from the live approved camera queue.
- `crew_point({target:"alert:<id>"|"place:<name>"|"panel:a"|"panel:b",tab:"green"})` starts with your line and returns at its end. Refusal means keep talking, do not retry.
- Examples: warning mention: `radar_view({view:"national",target:"<id>"})`; radar walk-through: `obs_scene({scene:"Radar Wide"})`, `radar_view({view:"southeast"})`; MD/watch explainer: `spc_view({action:"focus",focus:"1234"})`, then `crew_point({target:"place:<known town>",tab:"green"})`; camera reaction: `obs_scene({scene:"Split View"})`, `split_view({action:"set",panel:"b",target:"camera:<id>"})`.

Sources: overlay-controller Agent Mode docs (tab list and tab convention, obs.scene behaviour and allowlist), reviewed 2026-12-19, and the Derecho presenter instructions (green normal show, red alerts).
