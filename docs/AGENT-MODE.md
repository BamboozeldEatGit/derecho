# Agent Mode

Agent Mode lets an AI agent send requests to the hub (socket-server.mjs on port 3002)
to do **everything a human can from the UI** — plus every OBS obs-websocket v5
capability. The hub owns all agent state; the Next.js app is just a thin proxy.

## Architecture

```
Agent (your code)
      │ HTTPS POST /api/agent  (Next.js proxy)
      ▼
Hub (socket-server.mjs, port 3002)
      ├─ Auth (AGENT_API_KEY / AGENT_ADMIN_KEY)
      ├─ Rate limiting + idempotency + freeze kill switch
      ├─ State ops → relayState → socket.io state:update → browsers
      ├─ OBS obs-websocket v5 (full API surface)
      └─ Events → Socket.io /agent namespace + AGENT_CALLBACK_URL webhook
```

## Setup

1. Copy `.env.example` to `.env` (hub).
2. Set `AGENT_API_KEY` — **required**. If unset, Agent Mode returns 403 on all routes.
   Then switch Agent Mode on (see *Enabling Agent Mode*).
3. Optionally set `AGENT_ADMIN_KEY` for admin-only commands. The admin key also works as
   an agent key (any command).
4. Optionally set `AGENT_ALLOWED_SCENES` to restrict `obs.scene` to specific scene names.
5. Optionally set `AGENT_CALLBACK_URL` to receive webhook events.
6. Optionally set `AGENT_LIVE_PATCH_ALLOW` as JSON `{"overlayId":["propKey"]}` to allow
   live.patch on specific overlay props.
7. Set `OBS_URL` and `OBS_PASSWORD` for the hub's OBS WebSocket connection.
8. Start the hub: `npm run socket` (or `npm run dev` which starts both).
9. Start Next.js: `npm run dev` (port 3001).

## Enabling Agent Mode

Setting `AGENT_API_KEY` only makes Agent Mode *available*. The hub starts with Agent Mode
**off**, and every `POST /agent/command` returns `403` until it is switched on. It lives in
hub memory, so it is off again after every hub restart (unless `AGENT_MODE_ON_START=on`, for an
unattended 24/7 run, docs/LIVE-TEST.md). There are two ways to switch it:

1. **Settings toggle (local operator UI).** Open `/settings` and flip **Agent Mode** on. The
   page talks to the hub on its default Socket.io namespace (`agent:set-enabled`), which
   needs no key: it is the local operator's control, like the Freeze button. The page reads
   the hub's status the same way (`agent:get-status`, read-only) and saves the callback URL
   with `agent:set-callback-url`, so it never needs an agent key.
2. **`/agent` namespace with the admin key.** An agent connected to the `/agent` namespace
   with `auth: { token: AGENT_ADMIN_KEY }` can emit `agent:set-enabled` with `true`/`false`.
   The regular `AGENT_API_KEY` is refused (`agent:error`).

```js
import { io } from "socket.io-client";
const admin = io("http://localhost:3002/agent", { auth: { token: process.env.AGENT_ADMIN_KEY } });
admin.emit("agent:set-enabled", true);
admin.on("agent:status", (s) => console.log(s.agentMode)); // true
```

Both paths broadcast `agent:status` to the default namespace (Settings) and to `/agent`.

> The default namespace is unauthenticated by design: it is how the local UI on the
> operator's machine talks to the hub. Don't expose the hub port (3002) beyond the machine
> or a trusted network.

## Authentication

Every agent HTTP request must include:

```
Authorization: Bearer <AGENT_API_KEY or AGENT_ADMIN_KEY>
```

Socket.io `/agent` namespace connections must include `token` in handshake auth:

```
io("http://localhost:3002/agent", { auth: { token: "AGENT_API_KEY" } })
```

If `AGENT_API_KEY` is not set in the hub env, all agent routes return `403`.

Admin commands (`obs.startStream`, `obs.stopStream`, `obs.startRecord`, `obs.stopRecord`,
`obs.request`, `hub:set-callback-url`) require the `AGENT_ADMIN_KEY`; with the agent key they
return `403`. On the `/agent` socket, `agent:freeze` and `agent:set-enabled` also require the
admin key. The admin key also works as a regular agent key.

The local operator UI is the exception: the Settings toggle, the Settings callback URL field
and the Controls **Freeze** button use the default namespace and need no key.

## Endpoints

### GET /api/agent → GET /agent/status (hub)

Returns agent mode status:

```json
{
  "agentMode": true,
  "agentApiKeySet": true,
  "agentCallbackUrl": null,
  "obsConnected": true,
  "frozen": false
}
```

### POST /api/agent → POST /agent/command (hub)

Body:
```json
{
  "command": "tab.go",
  "args": { "tab": "green" },
  "idempotencyKey": "optional-unique-key"
}
```

Response:
```json
{
  "ok": true,
  "command": "tab.go",
  "tab": "green",
  "overlays": ["Score Board", "Game Timer"]
}
```

Failures carry `"ok": false` and an `error` message, with a matching HTTP status.

### Status codes

| Status | When |
|--------|------|
| `200` | Command succeeded (`ok: true`). Only successes return 200. |
| `409` | `obs.scene` Multi-Cam without 2+ live approved camera feeds (body: `fallback`, `liveFeeds`) |
| `400` | Bad request: invalid JSON or non-object body, missing or unknown `command`, missing args, unknown `tab`, unknown `overlayId`, unknown prop key, wrong prop type or out-of-range value, `tab.go` with no enabled overlays, invalid callback URL |
| `401` | Missing `Authorization` header or wrong key |
| `403` | `AGENT_API_KEY` not set on the hub; Agent Mode is off (enable it first); admin-only command sent with the agent key; scene not in `AGENT_ALLOWED_SCENES`; prop not in `AGENT_LIVE_PATCH_ALLOW` |
| `423` | Frozen (kill switch on). Every command returns 423 while frozen, reads included (auth and the Agent Mode off check run first, so 401/403 can still come before it) |
| `429` | Rate limited; body has `retryAfterMs` |
| `503` | OBS is not connected (OBS commands) |
| `502` | OBS is connected but rejected the request (e.g. bad `obs.request`) |
| `500` | Unexpected hub error |

`423` and `429` responses are never stored under an `idempotencyKey`, so retrying with the
same key after unfreezing or waiting runs the command.

## Agent Commands

| Command | Args | Description | Admin? |
|---------|------|-------------|--------|
| `overlays.list` | — | Returns overlay schema (id, name, props, animation times) | No |
| `state.get` | — | Returns live state, preview tabs, enabled overlays | No |
| `tab.stage` | `{ tab, overlayId, props?, enabled? }` | Stage an overlay in a preview tab | No |
| `tab.clear` | `{ tab }` | Disable all overlays in a tab | No |
| `tab.go` | `{ tab, animate? }` | Transition a tab to live (respects animation times) | No |
| `live.patch` | `{ overlayId, props }` | Change props of a live overlay (no transition) | No |
| `live.hide` | `{ overlayId }` | Play leave animation and remove from live | No |
| `obs.scene` | `{ name }` | Switch OBS program scene (allowed scenes only). `Multi-Cam` is refused (`409`, with `fallback` and `liveFeeds`) unless 2+ live approved camera feeds exist near the most severe warning (docs/SCENES.md; `SCENE_MULTICAM_GUARD=off` skips it) | No |
| `obs.startStream` | — | Start OBS stream | **Yes** |
| `obs.stopStream` | — | Stop OBS stream | **Yes** |
| `obs.startRecord` | — | Start OBS recording | **Yes** |
| `obs.stopRecord` | — | Stop OBS recording | **Yes** |
| `obs.request` | `{ requestType, requestData? }` | Raw obs-websocket v5 passthrough | **Yes** |
| `hub:set-callback-url` | `{ url }` | Set the webhook callback URL (http/https; empty clears) | **Yes** |
| `voice.speak` | `{ speaker, text, priority?, id? }` | Queue a spoken line (see docs/VOICE.md). 409 if `speaker` is not on air; 403 for an urgent line from Gale | No |
| `voice.status` | — | Voice mode, on-air presenter, current line, queue and monthly usage | No |
| `voice.stop` | — | Stop the current line at once and clear the queue | **Yes** |
| `voice.onAir` | `{ speaker }` (`cheif`, `gale` or `null`) | Set which presenter is on air | **Yes** |

### Tabs

The hub seeds five preview tabs before any browser connects: `green`, `yellow`, `blue`,
`purple`, `red` (empty overlays and props). Once the operator UI connects, its state (with
the same five tabs) replaces the hub's. If a client sends a null state, the hub falls back
to these defaults.

### Tab convention

- **green** — normal show / main content
- **red** — alerts / breaking news / emergencies
- **yellow** — secondary segments
- **blue** — replays
- **purple** — graphics / lower thirds

## Events back to agents

### Socket.io `/agent` namespace

Connect to `http://localhost:3002/agent`. Events:

| Event | Data |
|-------|------|
| `agent:status` | `{ agentMode, agentApiKeySet, agentCallbackUrl, obsConnected, frozen }` |
| `agent:frozen` | `boolean` (default namespace) |
| `agent.command` | `{ command, args, result, ok }` |
| `agent.event` | `{ type: "overlay.entered" \| "overlay.left" \| "transition.done" \| "obs.connected" \| "obs.disconnected" \| "voice.queued" \| "voice.started" \| "voice.done" \| "voice.cut" \| "voice.error" \| "voice.warning" \| "voice.mode" \| "voice.stopped" \| "voice.onAir", ... }` |
| `voice.level` | `{ speaker, level, at }`, about 30 a second while someone speaks |

`tab.go` emits `overlay.left` for each overlay leaving, `overlay.entered` for each overlay
entering, then `transition.done`. With `animate: false` they fire immediately in that order;
otherwise each fires after its overlay's animation time and `transition.done` comes last.
`obs.connected` / `obs.disconnected` fire only when the OBS connection state changes, not on
every reconnect attempt.

### Default namespace (local operator UI, no key)

| Emit | Payload | Reply |
|------|---------|-------|
| `agent:get-status` | — | ack + `agent:status` with the status object |
| `agent:set-enabled` | `boolean` | ack `{ ok, ...status }`; broadcasts `agent:status` |
| `agent:set-callback-url` | `string` (empty clears) | ack `{ ok, ...status }` or `{ ok: false, error }` |
| `agent:freeze` | `boolean` | broadcasts `agent:frozen` and `agent:status` |
| `obs:test` | `{ url? }` | ack `{ ok, url, error? }`, tested with the hub's `OBS_PASSWORD` |

### Webhook (`AGENT_CALLBACK_URL`)

The hub POSTs JSON to this URL for:
- `transition.done` — tab.go animations complete
- `overlay.entered` — an overlay's enter animation finished
- `overlay.left` — an overlay's leave animation finished
- `obs.connected` / `obs.disconnected` — OBS WebSocket state
- `agent.command` — every command with its result

## Guards

### Rate limiting
- **10 commands per second** overall → 429 with `retryAfterMs`
- **1 `tab.go` per 2 seconds** per hub → 429 with `retryAfterMs`

### Idempotency
Pass an `idempotencyKey` in the request body. The hub remembers the last 500 keys
for 10 minutes and returns the cached result on repeats.

### Audit log
Every command is appended as JSON lines to `logs/agent.log`:
```json
{"time":"2026-12-18T...","command":"tab.go","args":{...},"result":{...},"ok":true}
```

### Freeze kill switch
The **Freeze** button on the Controls page (big red button) sets `agentFrozen` in the hub.
It talks to the hub on the default namespace and needs no key. Agents can also freeze via
`agent:freeze` on the `/agent` socket, which requires the admin key.
While frozen, **all** commands (reads and writes) return `423` until unfrozen.

### OBS scene allowlist
`obs.scene` only works on scene names listed in `AGENT_ALLOWED_SCENES` (comma-separated).
If empty, all scenes are allowed.

## Testing

```bash
npm run test:agent
```

Starts the hub on a free port with `AGENT_API_KEY=k AGENT_ADMIN_KEY=a` and a stub overlay
schema, then checks auth, the Settings-style toggle, status codes, freeze, rate limiting,
idempotency, seeded tabs and `tab.go` event order. Exits non-zero on any failure.

## Example curl commands

```bash
KEY=your_agent_api_key

# Check status
curl -H "Authorization: Bearer $KEY" http://localhost:3001/api/agent

# List overlays
curl -H "Authorization: Bearer $KEY" -X POST http://localhost:3001/api/agent \
  -d '{"command":"overlays.list"}'

# Stage Score Board in green tab
curl -H "Authorization: Bearer $KEY" -X POST http://localhost:3001/api/agent \
  -d '{"command":"tab.stage","args":{"tab":"green","overlayId":"Score Board","enabled":true}}'

# Transition green tab to live
curl -H "Authorization: Bearer $KEY" -X POST http://localhost:3001/api/agent \
  -d '{"command":"tab.go","args":{"tab":"green"}}'

# Patch live score
curl -H "Authorization: Bearer $KEY" -X POST http://localhost:3001/api/agent \
  -d '{"command":"live.patch","args":{"overlayId":"Score Board","props":{"homeScore":3}}}'

# Switch OBS scene
curl -H "Authorization: Bearer $KEY" -X POST http://localhost:3001/api/agent \
  -d '{"command":"obs.scene","args":{"name":"Main"}}'

# Admin: start stream (needs AGENT_ADMIN_KEY matching the bearer token)
curl -H "Authorization: Bearer $ADMIN_KEY" -X POST http://localhost:3001/api/agent \
  -d '{"command":"obs.startStream"}'
```

## Files

| File | Purpose |
|------|---------|
| `socket-server.mjs` | Hub — owns agent state, auth, rate limiting, audit log, OBS client, HTTP routes |
| `lib/state-ops.ts` / `lib/state-ops.js` | Pure state transformations shared by store and hub |
| `lib/store.ts` | Browser store — delegates to state-ops, syncs state with the hub |
| `app/api/agent/route.ts` | Thin proxy → hub |
| `app/api/overlays/schema/route.ts` | Overlay schema for validation and animation timing |
| `app/settings/page.tsx` | Agent Mode toggle, callback URL, hub status and OBS test (all over the default socket namespace) |
| `scripts/test-agent-mode.mjs` | `npm run test:agent` — integration test for the hub |
| `app/controls/page.tsx` | Freeze kill-switch button |
| `.env.example` | Required environment variables |
| `logs/agent.log` | Audit log (gitignored) |
