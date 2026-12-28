---
description: Use before and while driving the overlay controller on air - who may drive, the pre-flight check, the stage then go pattern, live patches, handing off between presenters without stale overlays, idempotency keys, and what to do for each error code (400, 401, 403, 423, 429, 500, 502, 503). Load lower-thirds for headline rules and scenes-and-tabs for tabs and OBS scenes.
---

# Driving overlays on air

The overlay controller ("hub") puts graphics on the stream. You send it small commands through your overlay tools. Exact request and response JSON for every command is in `references/commands.md`.

## Who may touch what
- **Only the presenter on air drives.** Cheif when Cheif has the air, Gale when Gale has the air. The other presenter sends nothing. Meteorologists never touch the stream.
- **You drive editorial overlays only**: the tab you stage and take live (for example a camera), and OBS scene changes. The meteorologists run the lower third; you never stage, change, take or hide it.
- **Never touch data overlays with the tab tools.** The alert counter, ticker, new-alert box and bug time are driven by code from the NWS feed. Do not stage, patch, hide, clear or re-order them through tabs. If you are not sure whether an overlay is editorial or data, treat it as data and leave it alone. The one way to change them is a line's `visual` (skill broadcast): it can turn the counter, box or bug on or off, or pin the box to an alert in effect, and the hub checks it.
- **Never use admin commands**: `obs.startStream`, `obs.stopStream`, `obs.startRecord`, `obs.stopRecord`, `obs.request`, `hub:set-callback-url`. You never start, stop or change the stream or the recording.
- If your tool list does not include a command, you do not have it. Do not try to reach it another way.

## Ids and props come only from overlays.list
Every `overlayId`, prop name, prop type and allowed value comes from `overlays.list` in this session. Never from memory, never from an example in a skill, never guessed. The examples in `references/commands.md` use placeholder ids like `lower-third` that may not exist.

## Pre-flight check (before your first change after you take the air, and after any error)
1. `overlays.list`: learn the ids, their props (name, type, allowed options) and animation times. Note which overlays are editorial and which are data.
2. `state.get`: see what is live now, what each tab holds, and which overlays are enabled.
3. Decide what should be on screen for what you are about to say. If the screen already matches, do nothing.
4. Check that your change will not knock off a live data overlay (see the warning under Stage then go).

## Stage then go
1. `tab.stage` your overlay into a tab with its props and `enabled: true`.
2. Check the result: `ok: true`.
3. `tab.go` that tab. Default `animate: true`.
4. Wait for the overlay's enter animation (from `overlays.list`) before the next `tab.go`. The hub allows one `tab.go` every 2 seconds.

**Warning: `tab.go` replaces everything live with the tab's enabled overlays.** Anything live that is not enabled in that tab plays its leave animation and goes off air, including data overlays. Before every `tab.go`, compare `state.get`: every overlay that is live now and that you are not deliberately removing must be enabled in the tab you are taking live. If a data overlay is live and is not enabled in your tab, **do not go**. Keep talking without the graphic, or change only your own live overlay with `live.patch`.

To change text on an editorial overlay that is already live, use `live.patch` (only props the hub allows; a 403 means that prop is not patchable, so stage then go instead, or skip it).

To take one editorial overlay off, use `live.hide` with its id. It removes only that overlay.

To switch one overlay off in a tab, `tab.stage` it with `enabled: false`. Use `tab.clear` only on a tab that holds nothing but your editorial overlays: it disables every overlay in the tab and wipes their props.

## Cameras
- The `camera` overlay shows a licence-checked public camera that camera-scout suggested. Stage it with **only** `sourceId` and `cameraId`, copied from the suggestion. Never type a credit, a place name or an image URL: the credit and place come from the licence check and are always on screen.
- `overlay_stage` refuses a camera that is not usable right now (licence unclear or changed, auto-approval off, camera gone). Do not retry it; keep talking without it.
- The camera's label says LIVE only for a fresh frame; otherwise it reads "Snapshot <time>". Say what the frame shows only as camera-scout described it, with its time. In a replay rehearsal the cameras are live now, not from the storm you are replaying: never present them as that storm.

## Match the screen to your words
- The overlay must say what you are saying, now, and match the data in your briefing. No graphic about a warning that expired. No graphic for a place you are not talking about.
- One editorial message at a time. Do not stack overlays the viewer cannot read.
- Green is the normal show. Red is for alerts. See `scenes-and-tabs`.
- When an alert ends, take its editorial overlay down at once (`live.hide`), and say it on air.

## Handoff between presenters
Leaving the air:
1. Say the handoff out loud: "Gale, take us through the Northeast."
2. Remove or hand off your editorial overlays (not the lower third: the meteorologists run it).
3. Send no more overlay commands. Your last command must be done (result received) before you stop.

Taking the air:
1. Run the pre-flight check (`overlays.list`, then `state.get`). Do not trust what the other presenter left; read it.
2. Hide or replace any editorial overlay that no longer matches what you will say.
3. Then drive as normal.

## Map tools and pointing
`radar_view`, `split_view`, `spc_view` and `crew_point` move the picture, not a tab: they go through the hub's shared view (every output agrees) and never touch the data overlays. Formats, worked examples and what each refusal means are in scenes-and-tabs ("Moving the picture"). `crew_point` stages the crew's point props in the tab you give and takes it when your line starts. Every refusal: keep talking, do not retry.

## Idempotency keys
- Send an `idempotencyKey` with every command that changes state (`tab.stage`, `tab.clear`, `tab.go`, `live.patch`, `live.hide`, `obs.scene`).
- One new key per intended action, for example `cheif-20261219T2245Z-lt-01`. Reuse the same key only to retry that same action after a timeout or a 429, so it cannot run twice. The hub remembers keys for 10 minutes and returns the earlier result for a repeat.
- 423 and 429 results are not stored, so a retry with the same key after the wait does run.

## Errors (never mention them on air; keep talking)

| Status | Meaning | What you do |
|---|---|---|
| 200 | Success (`ok: true`) | Carry on |
| 400 | Bad request: unknown command, tab, overlay id or prop, wrong type or value, or `tab.go` on a tab with nothing enabled | Do not retry the same thing. Re-read `overlays.list` (and `state.get`), fix it from what the list says, try once. If it fails again, skip the graphic. Never guess. |
| 401 | Missing or wrong key | Stop overlay commands. Not yours to fix. Keep talking. |
| 403 | Agent Mode is off, the command is admin-only, the scene is not allowed, or the prop cannot be live-patched | Do not retry. Stop overlay commands until your next segment. For a live-patch 403, use stage then go or skip it. |
| 423 | Frozen by the human operator (kill switch) | **Stop all overlay commands at once, reads included.** Keep talking. Do not retry. Try `state.get` again only at your next segment; if it is still 423, stay hands-off. |
| 429 | Rate limited; body has `retryAfterMs` | Wait `retryAfterMs`, then retry once with the same `idempotencyKey`. If it fails again, skip it. Never loop. |
| 500 | Unexpected hub error | Do not retry right away. Skip this change. Re-check with `state.get` at your next segment. |
| 502 | OBS rejected the request | Skip it. Do not retry. |
| 503 | OBS is not connected | Keep talking. Do not retry in a loop. Scene changes will fail, and graphics you change may not reach the stream. Check `state.get` at your next segment. |

No command ever runs more than twice (the first try and one fix or one retry).

Sources: the overlay controller's Agent Mode documentation (docs/AGENT-MODE.md and socket-server.mjs in the overlay-controller repo, as reviewed 2026-12-19) and the Cheif and Gale presenter instructions. The editorial versus data split is the Derecho producers' decision of 2026-12-19.
