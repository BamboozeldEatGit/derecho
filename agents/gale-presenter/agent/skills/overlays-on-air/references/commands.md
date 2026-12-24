# Overlay controller commands: worked JSON

Every command is one request with this body. Your overlay tools build it for you; this file shows what goes in and what comes back.

```json
{ "command": "<name>", "args": { }, "idempotencyKey": "<unique key>" }
```

THE LOWER THIRD IS THE METEOROLOGISTS': the lower-third examples below show the hub's commands only; you never stage, patch, take or hide it.

IDS AND PROP NAMES BELOW ARE PLACEHOLDERS. `lower-third`, `headline`, `tone`, `Main`, `Alerts` are examples only. Use the ids, props and scene names that `overlays.list` and your tool descriptions give you in this session.

Every success has `"ok": true`. Every failure has `"ok": false`, an `"error"` message and an HTTP status (see the error table in SKILL.md).

---

## overlays.list (read)

```json
{ "command": "overlays.list" }
```
Returns the overlay schema:
```json
{
  "ok": true,
  "overlays": [
    {
      "id": "lower-third",
      "name": "Lower Third",
      "animation": { "enter": 600, "leave": 400 },
      "props": [
        { "key": "headline", "type": "string" },
        { "key": "tone", "type": "select", "options": ["normal", "alert"] }
      ]
    }
  ]
}
```
Read from it: each `id`; each prop's `key`, `type` (string, number, boolean, color, select, button), `options` for selects, `min`/`max` for numbers; `animation.enter` and `animation.leave` in milliseconds.

## state.get (read)

```json
{ "command": "state.get" }
```
Returns:
```json
{
  "ok": true,
  "live": [ { "id": "alert-counter", "enabled": true }, { "id": "lower-third", "enabled": true } ],
  "liveOverlayProps": { "lower-third": { "headline": "Lark City: sunny, high near 47", "tone": "normal" } },
  "tabs": {
    "green": { "overlays": ["alert-counter", "lower-third"], "overlayProps": { } },
    "red":   { "overlays": ["alert-counter"], "overlayProps": { } },
    "yellow": { "overlays": [], "overlayProps": { } },
    "blue":   { "overlays": [], "overlayProps": { } },
    "purple": { "overlays": [], "overlayProps": { } }
  },
  "preview": [ ],
  "activePreviewTab": "green",
  "broadcastMode": "..."
}
```
`live` is what viewers see. `tabs.<tab>.overlays` lists the enabled overlays in each tab: these are exactly what will be live after `tab.go` on that tab. (Here `alert-counter` stands for a code-driven data overlay.)

## tab.stage (write)

Stage a lower third in the red tab with props, enabled:
```json
{
  "command": "tab.stage",
  "args": {
    "tab": "red",
    "overlayId": "lower-third",
    "props": { "headline": "Cedar Hollow County: Tornado Warning until 4:45 PM", "tone": "alert" },
    "enabled": true
  },
  "idempotencyKey": "cheif-20260514T2113Z-stage-lt-01"
}
```
Returns `{ "ok": true, "tab": "red", "overlayId": "lower-third", "enabled": true }`.
- `props` merge into what the tab already holds for that overlay. Every key and value is checked against the schema (400 if wrong).
- `enabled` defaults to true. Send `"enabled": false` to switch one overlay off in a tab without touching the others.
- Staging changes the preview tab only. Nothing goes on air until `tab.go`.

## tab.go (write)

```json
{ "command": "tab.go", "args": { "tab": "red", "animate": true }, "idempotencyKey": "cheif-20260514T2113Z-go-red-01" }
```
Returns `{ "ok": true, "tab": "red", "overlays": ["alert-counter", "lower-third"] }`.
- Live becomes exactly the enabled overlays of that tab. Anything else live leaves.
- 400 if the tab has no enabled overlays. 429 if another `tab.go` ran less than 2 seconds ago.
- `animate: false` cuts instantly. Use the default (true) unless told otherwise.
- Check before sending: `state.get` live list minus what you mean to remove must be inside `tabs.<tab>.overlays`. If a data overlay would drop off, do not send.

## live.patch (write)

Change text on an overlay that is already live, with no transition:
```json
{
  "command": "live.patch",
  "args": { "overlayId": "lower-third", "props": { "headline": "Cedar Hollow County: Tornado Warning now until 5:15 PM" } },
  "idempotencyKey": "cheif-20260514T2131Z-patch-lt-01"
}
```
Returns `{ "ok": true, "overlayId": "lower-third", "props": { "headline": "..." } }`.
- Only props the operator allowed for live patching. 403 means not allowed: stage then go, or skip.

## live.hide (write)

Take one overlay off air with its leave animation:
```json
{ "command": "live.hide", "args": { "overlayId": "lower-third" }, "idempotencyKey": "cheif-20260514T2146Z-hide-lt-01" }
```
Returns `{ "ok": true, "overlayId": "lower-third" }`. Only for editorial overlays.

## tab.clear (write)

```json
{ "command": "tab.clear", "args": { "tab": "purple" }, "idempotencyKey": "gale-20261219T2200Z-clear-purple-01" }
```
Returns `{ "ok": true, "tab": "purple" }`. Disables every overlay in that tab and wipes their props. Use only on a tab that holds nothing but your editorial overlays. Never on a tab with data overlays in it.

## obs.scene (write)

```json
{ "command": "obs.scene", "args": { "name": "Main" }, "idempotencyKey": "cheif-20261219T2205Z-scene-main-01" }
```
Returns `{ "ok": true, "scene": "Main" }`. 403 if that scene is not on the allowed list. 503 if OBS is down. 502 if OBS refused. Scene names come from your tool description or the producers, never guessed.

## Never send

`obs.startStream`, `obs.stopStream`, `obs.startRecord`, `obs.stopRecord`, `obs.request`, `hub:set-callback-url`. They are admin-only and not yours.

---

## Full worked flow (FICTIONAL warning): show an alert lower third, then take it down

1. `overlays.list`: find the lower-third id, its `headline` prop (string) and a `tone` select with an alert option. Enter animation 600 ms.
2. `state.get`: live is `alert-counter` (data) and `lower-third` (old quiet-day headline). Red tab enabled: `alert-counter`.
3. `tab.stage` red, `lower-third`, headline "Cedar Hollow County: Tornado Warning until 4:45 PM", tone alert, enabled true. Result ok.
4. Check: live minus the overlay being replaced = `alert-counter`, which is enabled in red. Safe.
5. `tab.go` red. Result ok, overlays `["alert-counter", "lower-third"]`. Read the warning on air.
6. Warning extended: `live.patch` headline "Cedar Hollow County: Tornado Warning now until 5:15 PM". If 403, `tab.stage` red with the new headline, then `tab.go` red (2 or more seconds after the last go).
7. Warning expires: say it on air, then `live.hide` `lower-third`. Then, if nothing else is active, stage the normal-show tab with a true headline and go green, using the same safety check.

## Retry example (429)

`tab.go` returns 429 with `"retryAfterMs": 850`. Wait 850 ms. Send the same body with the same `idempotencyKey` once. If that fails, skip the graphic and keep talking.

Source: overlay-controller docs/AGENT-MODE.md and socket-server.mjs (commands, validation, tab.go replacement behaviour, rate limits of 10 commands per second and 1 tab.go per 2 seconds, 10-minute idempotency cache), reviewed 2026-12-19. Response shapes for overlays.list are inferred from the hub code (id, name, props with key/type/options/min/max, animation enter/leave) and may include more fields.

## Map view commands (behind radar_view, split_view, spc_view)
Your tools send these; you never send them by hand. Shown so the results make sense.
- `radar.view {"target":"warning:<id>"}` -> `{"ok":true,"radar":{"target":{"kind":"warning","label":"Tornado Warning · Coffee, AL","bounds":[w,s,e,n]}}}`. `target` also takes `place:<town>`, `county:<name, ST>`, `state:<name>`, `md:<n>`, `watch:<n>`, a preset or `auto` (`"radar":null`: the scene's default).
- `split.view {"action":"set","panel":"b","target":"camera:<id>","layout":"radar-cam"}` -> `{"ok":true,"split":{"layout":"radar-cam","a":{"type":"auto"},"b":{"type":"camera",...}}}`; `{"action":"swap"}`, `{"action":"reset"}`.
- `spc.view {"action":"focus","focus":"md:2544"}` -> `{"ok":true,"spc":{"layer":"mds","focus":{"kind":"md","number":2544,"label":"MD 2544"}}}`; `{"action":"layer","layer":"watches"}`, `{"action":"clear"}`.
- `view.get` (read only): the current radar view, Split View panels, Outlook layer, and the MDs and watches in effect.
- Refusals: 404 (not real or not in effect), 409 (held by a presenter's choice, or not on air), 400 (bad format), 423 (frozen). The `next` field says: keep talking, do not retry.
