import { createServer } from "http";
import { Server } from "socket.io";
import { mkdirSync, existsSync, appendFileSync } from "fs";
import { join } from "path";
import { createVoiceService } from "./lib/voice/service.mjs";
import { createUsageGuard, createUnmeteredUsage } from "./lib/voice/usage.mjs";
import { synthesize as elevenSynthesize, fetchSubscription } from "./lib/voice/elevenlabs.mjs";
import { synthesize as kokoroSynthesize, health as kokoroHealth } from "./lib/voice/kokoro.mjs";
import { voiceMode, voiceEngine, kokoroUrl, monthlyCharLimit, SPEAKERS } from "./lib/voice/voices.mjs";
import { createAlertRegistry } from "./lib/alerts/registry.mjs";
import { presenterSheet } from "./lib/alerts/fact-sheet.mjs";
import { createSpeakDesk } from "./lib/voice/speak-desk.mjs";
import { syncedAlerts } from "./lib/alerts/in-view.mjs";
import { sceneWarnings } from "./lib/scenes/warnings.mjs";
import { createViewHub } from "./lib/scenes/view-hub.mjs";
import { MULTICAM_SCENE } from "./lib/scenes/multicam.mjs";
import { multicamGate } from "./lib/scenes/multicam-server.mjs";
import { createCameraQueue, verifyForQueue, publicEntry } from "./lib/cameras/camera-queue.mjs";
import { onAirCheck as cameraOnAirCheck, probeFrame as cameraProbeFrame, autoState as cameraAutoState } from "./lib/cameras/auto.mjs";
import { createGraphicsDesk } from "./lib/graphics/desk.mjs";
import { createCueDesk, agentOf } from "./lib/broadcast/cue-desk.mjs";
import { parseVisual, describeVisual } from "./lib/broadcast/visual.mjs";
import { buildOnAir, diffOnAir, boxKnows } from "./lib/broadcast/onair.mjs";
import { renderReport } from "./lib/overlays/output.mjs";
import { mergeBrowserState, isEmptyHubState } from "./lib/hub-state.mjs";
import { headlineProblem, cameraStageProblem, LOWER_THIRD_ID } from "./lib/show-runner/overlays.mjs";
import { lowerThird as lowerThirdTool } from "./lib/show-runner/lower-third.mjs";
import { DERECHO_SCENES } from "./lib/scenes/obs-scenes.mjs";
import { effectiveSceneRules, defaultSceneRules, checkSceneRule, focusWarning, focusValues, resolveRequired, enforceRule, ruleProblem, ruleStatus, forbiddenIds, describeRule, stashOf, restoreStash } from "./lib/scenes/scene-rules.mjs";

const PORT = process.env.SOCKET_PORT ? parseInt(process.env.SOCKET_PORT) : 3002;
const VMIX_URL = process.env.VMIX_URL || "http://127.0.0.1:8088/api";
const VMIX_POLL_MS = process.env.VMIX_POLL_MS ? parseInt(process.env.VMIX_POLL_MS) : 500;
const OBS_RECONNECT_MS = 5000;
const BROWSER_TITLE_PREFIX = "Overlay ";

// ---------------------------------------------------------------------------
// Agent Mode configuration (from env)
// ---------------------------------------------------------------------------
const AGENT_API_KEY = process.env.AGENT_API_KEY || null;
const AGENT_ADMIN_KEY = process.env.AGENT_ADMIN_KEY || null;
const AGENT_CALLBACK_URL = process.env.AGENT_CALLBACK_URL || null;
const AGENT_ALLOWED_SCENES = (process.env.AGENT_ALLOWED_SCENES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const AGENT_LIVE_PATCH_ALLOW = (() => {
  try {
    return JSON.parse(process.env.AGENT_LIVE_PATCH_ALLOW || "{}");
  } catch {
    return {};
  }
})();

// If AGENT_API_KEY is not set, agent mode is off entirely.
const AGENT_ENABLED = !!AGENT_API_KEY;

// ---------------------------------------------------------------------------
// HTTP + Socket.io setup (must exist before anything uses io or httpServer)
// ---------------------------------------------------------------------------
const httpServer = createServer();
const io = new Server(httpServer, {
  cors: { origin: "*" },
});

// ---------------------------------------------------------------------------
// Agent Mode runtime state (owned by the hub, not the browser)
// ---------------------------------------------------------------------------
// Settings toggle: agents can only command when true. Off at every start,
// unless AGENT_MODE_ON_START=on (an unattended 24/7 run restarted by a loop;
// docs/LIVE-TEST.md). Needs AGENT_API_KEY either way.
let agentMode = AGENT_ENABLED && String(process.env.AGENT_MODE_ON_START || "").toLowerCase() === "on";
let agentCallbackUrl = AGENT_CALLBACK_URL || null;
let agentFrozen = false; // kill switch

// tab.go rule (Hussain, 2026-12-19): a scene changes only the overlays it
// mentions. "On" = enabled in the tab. "Off" = an explicit tab.stage with
// enabled:false, remembered here per tab (the browser's tab state lists every
// overlay as enabled:false, so it cannot tell "off" from "not mentioned").
// tab.clear forgets a tab's explicit offs. Everything else live stays as it is.
const tabExplicitOff = new Map(); // tabId -> Set(overlayId)

// Data overlays (alert counter, ticker, new-alert box, bug time) are fed by the
// alert sync (scripts/alert-sync.mjs) over the /data namespace. The hub keeps
// the latest data and sends it to browsers as data:update. See docs/ALERT-SYNC.md.
const ALERT_SYNC_KEY = process.env.ALERT_SYNC_KEY || null;
let alertData = null;
let alertDataAt = 0; // wall ms when alertData arrived

/** The sync clock: the alert sync's own time (the replay clock in a replay), advanced at its rate. */
function syncNow() {
  const t = alertData?.bug?.time ? Date.parse(alertData.bug.time) : NaN;
  if (!Number.isFinite(t)) return Date.now();
  const rate = Number(alertData?.bug?.rate) || 1;
  return t + (Date.now() - alertDataAt) * rate;
}
function syncMode() {
  return alertData?.status?.mode ?? "live";
}

// Fact sheets for every alert the sync announced, updated or ended (docs/SHOW-RUNNER.md).
const alertRegistry = createAlertRegistry({ now: syncNow });

// The meteorologists' on-air graphics (lib/graphics/desk.mjs, docs/DESIGN.md §12): one record,
// sent to every output page (graphics:update) so /N and /streamout draw the same graphics.
/** One alert's state for the graphics desk: the registry's fact sheet, else the sync's own list. */
function graphicAlertState(id) {
  const sheet = alertRegistry.get(id);
  if (sheet) return { id, event: sheet.event, emergencyLabel: sheet.emergencyLabel ?? null, state: sheet.state, areas: (sheet.counties ?? []).map((c) => c.label ?? c) };
  const hit = syncedAlerts(alertData).inEffect.find((a) => a.id === id);
  return hit ? { id, event: hit.event, emergencyLabel: null, state: "active", areas: hit.areas ?? [] } : null;
}
const graphicsDesk = createGraphicsDesk({
  alertState: graphicAlertState,
  emit: (snap, change) => {
    io.emit("graphics:update", snap);
    agentNs.emit("agent.event", { type: "graphics.update", change, graphics: snap.graphics.map((g) => ({ slot: g.slot, id: g.id, by: g.by, title: g.title, visible: g.visible, secondsLeft: g.secondsLeft })) });
  },
});
/** What the desk needs to know about the show: mode, program scene, warnings in effect, the camera. */
function graphicsContext() {
  const warningsInEffect = alertRegistry.all({ includeEnded: false }).some((x) => (x.state === "active" || x.state === "expiring") && (/(Warning|Emergency)$/.test(x.event ?? "") || !!x.emergencyLabel));
  const live = (relayState || defaultState || {}).live ?? [];
  return { mode: syncMode(), scene: obsState?.programSceneName ?? null, warningsInEffect, cameraLive: live.some((o) => o.id === "camera" && o.enabled !== false) };
}
setInterval(() => {
  try {
    graphicsDesk.setContext(graphicsContext());
    graphicsDesk.tick();
  } catch {
    /* the desk never takes the hub down */
  }
}, 1000);


// licence-checked LIVE public cameras near a warning in effect, for the presenters to cut to.
const cameraQueue = createCameraQueue();
const CAMERA_QUEUE_PRUNE_MS = Number(process.env.CAMERA_QUEUE_PRUNE_SECONDS || 60) * 1000;
function cameraQueueState() {
  const auto = cameraAutoState();
  return {
    mode: syncMode(),
    auto: auto.enabled,
    entries: cameraQueue.list().map(publicEntry),
    note: syncMode() === "replay"
      ? "Replay rehearsal: live cameras are never queued."
      : !auto.enabled
        ? "Cameras are off (CAMERAS_AUTO=off or the Settings toggle)."
        : "Licence-checked LIVE public cameras near a warning in effect. To cut: overlay_stage the camera overlay with only its sourceId and cameraId, then overlay_take; or obs_scene Split View (panel B shows the first live queued camera near the warning; with one warning) or Multi-Cam (needs 2+ live feeds).",
  };
}
function broadcastCameraQueue(change) {
  const st = cameraQueueState();
  io.emit("cameras:queue", { ...st, change });
  agentNs.emit("agent.event", { type: "camera.queue", change, entries: st.entries });
}
function cameraWarningsNow() {
  return sceneWarnings(alertData, alertDataAt, Date.now());
}
/** Drop entries whose warning ended, whose frame went stale, or all of them when cameras are off or in a replay. */
async function pruneCameraQueue({ reprobe = false } = {}) {
  if (!cameraQueue.size()) return [];
  const sw = cameraWarningsNow();
  const keys = sw.state === "unknown" ? null : new Set(sw.warnings.flatMap((w) => [w.key, w.id]));
  const removed = cameraQueue.prune({ warningKeys: keys, autoEnabled: cameraAutoState().enabled, mode: syncMode(), syncNowMs: syncNow() });
  if (reprobe) {
    // Re-check each camera that is left (licence, list, a fresh frame): a feed that froze leaves the queue.
    for (const e of cameraQueue.list()) {
      try {
        const v = await verifyForQueue({ sourceId: e.sourceId, cameraId: e.cameraId, alertId: e.warning?.key }, { mode: syncMode(), warnings: sw.warnings, autoEnabled: cameraAutoState().enabled }, { onAirCheck: cameraOnAirCheck, probeFrame: cameraProbeFrame });
        if (v.ok) cameraQueue.add(v.entry);
        else removed.push(...cameraQueue.remove(e.id, `recheck: ${v.reasons.join("; ")}`));
      } catch (err) {
        removed.push(...cameraQueue.remove(e.id, `recheck failed: ${err?.message ?? err}`));
      }
    }
  }
  if (removed.length) {
    console.log(`[cameras] queue: removed ${removed.map((r) => `${r.id} (${r.reason})`).join(", ")}`);
    broadcastCameraQueue({ removed });
  }
  return removed;
}
setInterval(() => void pruneCameraQueue({ reprobe: true }).catch(() => {}), CAMERA_QUEUE_PRUNE_MS);

/** A queued camera went on air: tell the show runner so the presenter reacts to it. */
function noteCameraCut(entries, via) {
  const cut = entries.filter(Boolean).map((e) => publicEntry(cameraQueue.markCut(e.id, via) ?? e));
  if (!cut.length) return;
  console.log(`[cameras] cut to ${cut.map((e) => e.id).join(", ")} via ${via}`);
  agentNs.emit("agent.event", { type: "camera.cut", via, entries: cut, mode: syncMode() });
  broadcastCameraQueue({ cut: cut.map((e) => e.id), via });
}

// Radar snapshot store (latest snapshot per view, in memory only).
const RADAR_SNAPSHOT_MAX_AGE_MS = 2 * 60 * 1000; // 2 minutes
const radarSnapshots = new Map(); // view -> { meta, image, capturedAt }

// Default state for relayState when no browser has connected yet
const defaultState = {
  preview: [],
  live: [],
  keybinds: {},
  previewOverlayProps: {},
  liveOverlayProps: {},
  inputOverlayConfigs: {},
  vmixActiveInputKey: null,
  obsActiveSceneUuid: null,
  previousLiveOverlayProps: {},
  broadcastMode: "vmix",
  obsUrl: process.env.OBS_URL || "ws://localhost:4455",
  obsConnected: false,
  sceneTransitionVideoEndedAt: null,
  addedOverlays: [],
  hubDisconnectSeconds: 6,
  nextSourceKey: null,
  previewTabs: buildDefaultPreviewTabs(),
  activePreviewTab: "green",
};

// Five preview tabs matching the browser store's initial shape (lib/store.ts
// buildPreviewTabs). Overlays and overlayProps start empty on the hub; the
// browser store fills them in from the overlay registry once it connects.
function buildDefaultPreviewTabs() {
  const defs = [
    { id: "green", name: "Preview Green", color: "text-emerald-400 border-emerald-500/40" },
    { id: "yellow", name: "Preview Yellow", color: "text-amber-400 border-amber-500/40" },
    { id: "blue", name: "Preview Blue", color: "text-blue-400 border-blue-500/40" },
    { id: "purple", name: "Preview Purple", color: "text-violet-400 border-violet-500/40" },
    { id: "red", name: "Preview Red", color: "text-rose-400 border-rose-500/40" },
  ];
  const tabs = {};
  for (const d of defs) {
    tabs[d.id] = { ...d, overlays: [], overlayProps: {}, nextSourceKey: null };
  }
  return tabs;
}

function cloneDefaultState() {
  return JSON.parse(JSON.stringify(defaultState));
}

// Status snapshot shared by HTTP status, /agent and the local operator UI
function agentStatusPayload() {
  return {
    agentMode,
    agentApiKeySet: !!AGENT_API_KEY,
    agentCallbackUrl,
    obsConnected: !!obsClient?.isConnected,
    frozen: agentFrozen,
  };
}

// Broadcast agent status to both the default namespace (Settings UI) and /agent
function broadcastAgentStatus() {
  const payload = agentStatusPayload();
  io.emit("agent:status", payload);
  agentNs.emit("agent:status", payload);
}

// Failure helper: every failed command carries an HTTP status
function fail(status, error, extra = {}) {
  return { ok: false, status, error, ...extra };
}

// Rate limiting: the agents' key 10 commands per second, the admin key (the show
// runner) its own 40 per second, so the runner's per-line reads (view, on air,
// overlay state) never starve the presenters or get its handbacks and points
// refused. 1 tab.go every 2 s for everyone.
const RATE_PER_SECOND = { agent: 10, admin: 40 };
const rateLimitState = {
  commandTimestamps: { agent: [], admin: [] },
  lastTabGo: 0,
};

// The on-air state reads (every speak / brief / cue result carries one) are cheap in-memory reads:
// they never use up the agents' command budget, so a result's state never starves a real command.
const RATE_FREE = new Set(["onair.state", "cue.status"]);

function rateLimitCheck(command, role = "agent") {
  if (RATE_FREE.has(command)) return { ok: true };
  const now = Date.now();
  const bucket = role === "admin" ? "admin" : "agent";
  const list = (rateLimitState.commandTimestamps[bucket] = rateLimitState.commandTimestamps[bucket].filter((t) => now - t < 1000));
  if (list.length >= RATE_PER_SECOND[bucket]) {
    const oldest = Math.min(...list);
    return { ok: false, retryAfterMs: oldest + 1000 - now };
  }
  if (command === "tab.go" && now - rateLimitState.lastTabGo < 2000) {
    return { ok: false, retryAfterMs: 2000 - (now - rateLimitState.lastTabGo) };
  }
  list.push(now);
  if (command === "tab.go") rateLimitState.lastTabGo = now;
  return { ok: true };
}

// Idempotency: remember last 500 keys for 10 minutes.
// Do NOT cache 429 (rate-limited) or 423 (frozen) results.
const idempotencyCache = new Map();
const IDEMPOTENCY_TTL = 10 * 60 * 1000;
const IDEMPOTENCY_MAX = 500;

function idempotencyCheck(key) {
  if (!key) return null;
  const entry = idempotencyCache.get(key);
  if (entry && entry.expiresAt > Date.now()) {
    return entry;
  }
  return null;
}

function idempotencyStore(key, result, status) {
  if (!key) return;
  // Never cache rate-limited or frozen responses
  if (status === 429 || status === 423) return;
  const now = Date.now();
  for (const [k, v] of idempotencyCache.entries()) {
    if (v.expiresAt <= now) idempotencyCache.delete(k);
  }
  if (idempotencyCache.size >= IDEMPOTENCY_MAX) {
    const firstKey = idempotencyCache.keys().next().value;
    if (firstKey !== undefined) idempotencyCache.delete(firstKey);
  }
  idempotencyCache.set(key, {
    result,
    status,
    expiresAt: now + IDEMPOTENCY_TTL,
  });
}

// Audit log
const LOG_DIR = join(process.cwd(), "logs");
const LOG_FILE = join(LOG_DIR, "agent.log");
if (!existsSync(LOG_DIR)) {
  mkdirSync(LOG_DIR, { recursive: true });
}

function auditLog(command, args, result, ok) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    command,
    args,
    result,
    ok,
  });
  try {
    appendFileSync(LOG_FILE, line + "\n");
  } catch {
    // ignore log errors
  }
}

// ---------------------------------------------------------------------------
// Callback URL posting
// ---------------------------------------------------------------------------
async function postCallback(eventType, payload) {
  if (!agentCallbackUrl) return;
  try {
    await fetch(agentCallbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: eventType, ...payload, time: new Date().toISOString() }),
    });
  } catch {
    // ignore callback errors
  }
}

// ---------------------------------------------------------------------------
// Overlay schema cache (loaded at startup, retried every 10s)
// ---------------------------------------------------------------------------
let overlaySchemaCache = null;
let overlaySchemaLoaded = false;

async function loadOverlaySchema() {
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001";
    const res = await fetch(`${appUrl}/api/overlays/schema`, { cache: "no-store" });
    if (res.ok) {
      const body = await res.json();
      overlaySchemaCache = body.overlays || [];
      overlaySchemaLoaded = true;
      return;
    }
  } catch {
    // ignore, retry later
  }
}

function getOverlaySchema() {
  return overlaySchemaCache || [];
}

// Load schema at startup, retry every 10s until it loads (fix #9)
loadOverlaySchema();
setInterval(loadOverlaySchema, 10000);

// Validate a single prop value against its prop definition
function validateProp(propDef, value, key) {
  if (!propDef) return { ok: false, error: `Unknown prop key: ${key ?? "(unknown)"}` };
  const { type, options, min, max } = propDef;

  switch (type) {
    case "string":
      if (typeof value !== "string") {
        return { ok: false, error: `Prop ${propDef.key} must be a string` };
      }
      break;
    case "number": {
      if (typeof value !== "number" && typeof value !== "string") {
        return { ok: false, error: `Prop ${propDef.key} must be a number` };
      }
      const n = Number(value);
      if (value === "" || isNaN(n)) {
        return { ok: false, error: `Prop ${propDef.key} must be a number` };
      }
      if (min != null && n < min) {
        return { ok: false, error: `Prop ${propDef.key} must be >= ${min}` };
      }
      if (max != null && n > max) {
        return { ok: false, error: `Prop ${propDef.key} must be <= ${max}` };
      }
      break;
    }
    case "boolean":
      if (typeof value !== "boolean") {
        return { ok: false, error: `Prop ${propDef.key} must be a boolean` };
      }
      break;
    case "color":
      if (typeof value !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(value)) {
        return { ok: false, error: `Prop ${propDef.key} must be a hex color` };
      }
      break;
    case "select":
      if (options && !options.some((o) => o.value === value)) {
        return { ok: false, error: `Prop ${propDef.key} must be one of: ${options.map((o) => o.value).join(", ")}` };
      }
      break;
  }
  return { ok: true };
}

// Validate overlayId exists in schema and props are valid
function validateOverlayProps(overlayId, props) {
  const schema = getOverlaySchema();
  const overlayDef = schema.find((o) => o.id === overlayId);
  if (!overlayDef) {
    return { ok: false, error: `Unknown overlayId: ${overlayId}` };
  }
  const propMap = {};
  for (const p of overlayDef.props || []) {
    propMap[p.key] = p;
  }
  for (const [key, value] of Object.entries(props || {})) {
    const propDef = propMap[key];
    if (!propDef) {
      return { ok: false, error: `Unknown prop key "${key}" for overlay ${overlayId}` };
    }
    const result = validateProp(propDef, value, key);
    if (!result.ok) return result;
  }
  return { ok: true };
}

// Check if overlayId is allowed for live.patch
function isLivePatchAllowed(overlayId, propKey) {
  const allowlist = AGENT_LIVE_PATCH_ALLOW[overlayId];
  if (!allowlist || !Array.isArray(allowlist)) return false;
  return allowlist.includes(propKey);
}

// ---------------------------------------------------------------------------
// Auth helper: accepts AGENT_API_KEY or AGENT_ADMIN_KEY, returns role
// ---------------------------------------------------------------------------
function checkAuth(req) {
  if (!AGENT_ENABLED) {
    return { ok: false, status: 403, error: "Agent mode is not enabled on the hub", role: null };
  }
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Missing or invalid Authorization header", role: null };
  }
  const key = auth.slice(7).trim();
  if (key === AGENT_ADMIN_KEY) {
    return { ok: true, status: 200, error: null, role: "admin" };
  }
  if (key === AGENT_API_KEY) {
    return { ok: true, status: 200, error: null, role: "agent" };
  }
  return { ok: false, status: 401, error: "Invalid agent API key", role: null };
}

// Validate a callback URL: http(s) only, empty clears it
function normalizeCallbackUrl(url) {
  if (url === null || url === undefined || url === "") return { ok: true, url: null };
  if (typeof url !== "string") return { ok: false, error: "url must be a string" };
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { ok: false, error: "url must be http(s)" };
    }
    return { ok: true, url: u.toString() };
  } catch {
    return { ok: false, error: "Invalid url" };
  }
}


// ---------------------------------------------------------------------------
// Voice (ElevenLabs speech service). See docs/VOICE.md.
// ---------------------------------------------------------------------------
// The presenter on air. Only they may speak (409 otherwise). Set by the local
// operator (voice:set-on-air on the default namespace) or the admin command
// voice.onAir. Defaults to Cheif, who leads the show.
let voiceOnAir = SPEAKERS.includes(process.env.VOICE_ON_AIR) ? process.env.VOICE_ON_AIR : "cheif";
const voicePlayWaiters = new Map(); // `${id}:${seq}` -> resolve

function voiceEmit(event, payload) {
  if (event === "voice.started" && deferredTakes.has(payload?.id)) {
    const t = deferredTakes.get(payload.id);
    deferredTakes.delete(payload.id);
    // The tab as it was staged when this line was queued: a later stage into the same tab (the next
    // warning's lower third) must not change what this line shows (v2 rehearsal: the Marion lower third
    // went live with the Jackson read).
    if (t.snapshot) restoreTabSnapshot(t.tab, t.snapshot);
    Promise.resolve(handleAgentCommand("tab.go", { tab: t.tab, animate: t.animate }, t.role))
      .then((r) => agentNs.emit("agent.event", { type: "take.played", lineId: payload.id, tab: t.tab, ok: r?.ok !== false, error: r?.error ?? null }))
      .catch(() => {});
  }
  if (event === "voice.dropped" && deferredTakes.has(payload?.id)) deferredTakes.delete(payload.id);
  // Broadcast cues: a line's visual goes on screen when the line starts, never when it was queued.
  if (event === "voice.started") {
    if (agentFrozen && cueDesk.pendingFor(payload?.id)) {
      const p = cueDesk.pendingFor(payload.id);
      cueDesk.drop(payload.id);
      void cueDesk.apply({ same: true }, { by: p.by, lineId: payload.id }).then(() => null);
    } else void cueDesk.onLineStart(payload).catch((e) => console.log(`[cue] ${payload?.id}: ${e?.message ?? e}`));
  }
  if (event === "voice.done") cueDesk.onLineEnd(payload);
  if (event === "voice.dropped") cueDesk.drop(payload?.id);
  if (event === "voice.seq" && SEQ_DROP_STATES.has(payload?.state)) for (const lid of payload.lineIds ?? []) cueDesk.drop(lid);
  if (event === "voice.audio") {
    io.emit("voice:audio", payload); // only the /voice browser source needs the audio
    return;
  }
  io.emit(event, payload);
  if (event === "voice.level") {
    agentNs.emit("voice.level", payload);
    return;
  }
  agentNs.emit("agent.event", { type: event, ...payload });
  if (event === "voice.error" || event === "voice.warning" || event === "voice.mode") {
    if (agentCallbackUrl) postCallback(event, payload);
  }
}

function voicePlay(clip, signal) {
  // Wait for the /voice page to say it finished, or for the clip's length
  // (plus a little) if no page answers, so lines never overlap.
  return new Promise((resolve) => {
    const key = `${clip.id}:${clip.seq}`;
    const done = () => {
      clearTimeout(timer);
      voicePlayWaiters.delete(key);
      resolve();
    };
    const timer = setTimeout(done, (clip.durationMs || 1000) + 1500);
    voicePlayWaiters.set(key, done);
    signal?.addEventListener("abort", () => {
      io.emit("voice:stop", { id: clip.id });
      done();
    });
  });
}

const GUARD_LOG = join(process.cwd(), "logs", "guard.log");
function guardLog(entry) {
  const line = { time: new Date().toISOString(), syncClock: new Date(syncNow()).toISOString(), mode: syncMode(), ...entry };
  if (entry.blocks?.length) console.log(`[guard] ${entry.stage} BLOCK ${entry.speaker}: ${entry.blocks.map((b) => `${b.rule}: ${b.detail}`).join(" | ")}`);
  else if (entry.stage === "template") console.log(`[guard] template read for ${entry.speaker} (${entry.reason}): ${entry.text}`);
  try {
    mkdirSync(join(process.cwd(), "logs"), { recursive: true });
    appendFileSync(GUARD_LOG, JSON.stringify(line) + "\n");
  } catch {
    /* logging never breaks speech */
  }
  agentNs.emit("agent.event", { type: entry.stage === "template" ? "voice.template" : "voice.blocked", ...line });
}

// VOICE_ENGINE=kokoro (default: local Kokoro-82M service, free, no key) or
// elevenlabs (ELEVENLABS_API_KEY, monthly character guard).
const VOICE_ENGINE = voiceEngine();
const voiceService = createVoiceService({
  mode: voiceMode(),
  engine: VOICE_ENGINE,
  prefetch: VOICE_ENGINE === "kokoro",
  emit: voiceEmit,
  play: voicePlay,
  beforePlay: (item) => speakDesk.beforePlay(item),
  beforeSequence: (seq) => speakDesk.beforeSequence(seq),
  synthesize:
    VOICE_ENGINE === "kokoro"
      ? ({ speaker, text, signal }) => kokoroSynthesize({ speaker, text, signal })
      : ({ speaker, text, signal }) => elevenSynthesize({ speaker, text, signal }),
  usage:
    VOICE_ENGINE === "kokoro"
      ? createUnmeteredUsage()
      : createUsageGuard({ file: join(process.cwd(), ".voice-usage.json"), limit: monthlyCharLimit() }),
  dryRunMsPerWord: process.env.VOICE_DRY_RUN_MS_PER_WORD ? Number(process.env.VOICE_DRY_RUN_MS_PER_WORD) : undefined,
});
console.log(`[voice] engine ${VOICE_ENGINE}, mode ${voiceService.getMode()}`);
if (VOICE_ENGINE === "elevenlabs") {
  voiceService.initRemoteUsage(() => fetchSubscription());
} else if (voiceService.getMode() === "live") {
  // Say so at startup if the Kokoro service is not up; lines still try it each time.
  kokoroHealth()
    .then((h) => console.log(`[voice] Kokoro ready at ${kokoroUrl()} (${h.model}, ${h.voices} voices)`))
    .catch((e) => {
      console.log(`[voice] ${e.message}. Start it: docker compose up -d kokoro`);
      voiceEmit("voice.error", { id: null, speaker: null, status: e?.status ?? null, error: e.message });
    });
}
const speakDesk = createSpeakDesk({ registry: alertRegistry, voice: voiceService, syncNow, log: guardLog, syncData: () => alertData });

// What the map scenes show (radar view, Split View panels, Outlook layer) and the SPC MDs / watches
// (lib/scenes/view-hub.mjs). Every change goes to every page as "view:update".
const viewHub = createViewHub({
  emit: (v) => {
    io.emit("view:update", v);
    setImmediate(() => applySceneRules({ reason: "view" })); // the radar's focused warning may have changed
  },
  alertData: () => alertData,
  clockMs: () => syncNow(),
  mode: () => syncMode(),
  cameras: async () => {
    await pruneCameraQueue();
    return cameraQueueState().entries ?? [];
  },
  getText: async (url) => {
    const res = await fetch(url, { headers: { "user-agent": process.env.NWS_USER_AGENT || "Derecho (derecho live weather)", accept: "text/html, application/xml, text/xml, */*" }, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.text();
  },
  holdMs: (Number(process.env.SCENE_MIN_SECONDS) || 20) * 1000,
  log: (m) => console.log(m),
});
setInterval(() => void viewHub.tick().catch(() => {}), 5000).unref?.();

// Graphics go live when their line starts: a take waiting on a line (voice id -> take).
const deferredTakes = new Map();

/** A staged tab's overlays, props and explicit offs, copied when a line that takes it is queued. */
function tabSnapshot(tab) {
  const ts = (relayState || defaultState || {}).previewTabs?.[tab];
  if (!ts) return null;
  return { overlays: ts.overlays.map((o) => ({ ...o })), overlayProps: JSON.parse(JSON.stringify(ts.overlayProps ?? {})), offs: [...(tabExplicitOff.get(tab) ?? [])] };
}

/** Put a tab back to a snapshot (only its staged content; nothing goes live here). */
function restoreTabSnapshot(tab, snap) {
  const state = relayState || defaultState;
  const ts = state?.previewTabs?.[tab];
  if (!ts || !snap) return;
  const next = { ...state, previewTabs: { ...state.previewTabs, [tab]: { ...ts, overlays: snap.overlays.map((o) => ({ ...o })), overlayProps: JSON.parse(JSON.stringify(snap.overlayProps)) } } };
  if (next.activePreviewTab === tab) {
    next.preview = next.previewTabs[tab].overlays.map((o) => ({ ...o }));
    next.previewOverlayProps = JSON.parse(JSON.stringify(next.previewTabs[tab].overlayProps));
  }
  relayState = next;
  tabExplicitOff.set(tab, new Set(snap.offs));
  publishState();
}

// ---------------------------------------------------------------------------
// Show state revisions (the props bug, lib/hub-state.mjs)
// ---------------------------------------------------------------------------
// Every state the hub sends carries hubRev; the last 64 are kept so a
// browser's update can be merged against the state it was based on.
let stateRev = 0;
const stateHistory = new Map(); // rev -> state
function publishState() {
  const obsScene = obsState?.connected && obsState.programSceneUuid ? { obsActiveSceneUuid: obsState.programSceneUuid } : {};
  relayState = { ...relayState, ...(relayState?.broadcastMode === "obs" ? obsScene : {}), hubRev: ++stateRev };
  stateHistory.set(stateRev, JSON.parse(JSON.stringify(relayState)));
  for (const k of stateHistory.keys()) if (k <= stateRev - 64) stateHistory.delete(k);
  io.emit("state:update", relayState);
}

// ---------------------------------------------------------------------------
// Broadcast cues (lib/broadcast/): every queued line's visual, applied when
// the line starts airing, and the on-air state the crew reads.
// ---------------------------------------------------------------------------
const SCENE_MIN_MS = (Number(process.env.SCENE_MIN_SECONDS) || 20) * 1000;
/** A hub command run from inside the hub (cues), answered like the HTTP API. */
async function innerCommand(command, args, role) {
  const b = await handleAgentCommand(command, args, role);
  const ok = b?.ok !== false;
  return { ok, status: ok ? 200 : b?.status ?? 400, body: b ?? {} };
}
const metOf = (by) => (by === "gale-meteorologist" ? "gale" : "cheif");
function liveIdsNow() {
  return new Set(((relayState || defaultState).live ?? []).filter((o) => o.enabled !== false).map((o) => o.id));
}

/**
 * Turn overlays on/off and merge live props in ONE state change (agents and the
 * runner through cues; the operator's tabs are untouched). Props are checked
 * against the registry first.
 */
function applyLiveChange({ on = [], off = [], props = {} }) {
  const state = relayState || defaultState;
  for (const [id, p] of Object.entries(props)) {
    const v = validateOverlayProps(id, p);
    if (!v.ok) return { ok: false, error: v.error };
  }
  let live = (state.live ?? []).map((o) => ({ ...o }));
  const liveProps = { ...(state.liveOverlayProps ?? {}) };
  for (const id of on) {
    const cur = live.find((o) => o.id === id);
    if (cur) cur.enabled = true;
    else live.push({ id, enabled: true, offsetX: 0, offsetY: 0 });
  }
  if (off.length) live = live.filter((o) => !off.includes(o.id));
  for (const id of off) delete liveProps[id];
  for (const [id, p] of Object.entries(props)) liveProps[id] = { ...(liveProps[id] ?? defaultPropsOf(id)), ...p };
  const before = liveIdsNow();
  relayState = { ...state, live, liveOverlayProps: liveProps, transitionSource: "manual", disableAnimation: false };
  applySceneRules({ reason: "cue", publish: false });
  publishState();
  for (const id of on) if (!before.has(id)) agentNs.emit("agent.event", { type: "overlay.entered", tab: "cue", overlayId: id });
  for (const id of off) if (before.has(id)) agentNs.emit("agent.event", { type: "overlay.left", overlayId: id });
  return { ok: true };
}
function defaultPropsOf(id) {
  const def = getOverlaySchema().find((o) => o.id === id);
  return Object.fromEntries((def?.props ?? []).filter((p) => p.type !== "button").map((p) => [p.key, p.default]));
}

const cueDesk = createCueDesk({
  sceneMinMs: SCENE_MIN_MS,
  log: (m) => console.log(m),
  emit: (e) => agentNs.emit("agent.event", e),
  programScene: () => obsState?.programSceneName ?? null,
  async setScene(name, { by }) {
    const r = await handleAgentCommand("obs.scene", { name }, by === "runner" || by === "operator" ? "admin" : "agent");
    return r?.ok === false ? { ok: false, status: r.status, error: r.error } : { ok: true };
  },
  async setRadar(radar, { by, force }) {
    const runner = by === "runner" || by === "operator";
    // A cue's radar part: a target string, or { target?, product, site?, hour? } (lib/broadcast/visual.mjs).
    const cue = typeof radar === "string" ? { target: radar } : radar ?? {};
    const r = await handleAgentCommand("radar.view", { target: cue.target ?? "auto", product: cue.product, site: cue.site ?? null, hour: cue.hour ?? null, setBy: runner ? "runner" : "presenter", force: runner && force, reason: "cue" }, runner ? "admin" : "agent");
    return r?.ok === false ? { ok: false, error: r.error } : { ok: true };
  },
  async setSpc(a, { by }) {
    const runner = by === "runner" || by === "operator";
    const r = await handleAgentCommand("spc.view", { ...a, setBy: runner ? "runner" : "presenter" }, runner ? "admin" : "agent");
    return r?.ok === false ? { ok: false, error: r.error } : { ok: true };
  },
  async checkLive({ id, on, props }, { by, speaker }) {
    const def = getOverlaySchema().find((o) => o.id === id);
    if (!def) return `Unknown overlay "${id}". Overlays: ${getOverlaySchema().map((o) => o.id).join(", ")}.`;
    const presenter = by === "cheif" || by === "gale";
    // the program scene's required / forbidden components (scene rules)
    const rp = sceneRuleProblem({ id, on, props });
    if (rp) return rp;
    if (id === "radar" && on === false) return "The radar is the picture on the map scenes; it is never switched off by a cue.";
    if (id === "alert-box" && on === false && (alertData?.box?.queue ?? []).length) return "A new warning is in the alert box; it stays on until its turn ends.";
    if (props) {
      const v = validateOverlayProps(id, props);
      if (!v.ok) return `${v.error}. Props for ${id}: ${(def.props ?? []).map((p) => p.key).join(", ") || "none"}.`;
      if (id === "alert-box" && props.alertId && !boxKnows(alertData, props.alertId)) return `Alert ${props.alertId} is not in effect in the alert sync; the box shows only alerts in effect.`;
      if (id === LOWER_THIRD_ID) {
        const hp = headlineProblem(props);
        if (hp) return hp;
      }
    }
    if (id === "camera" && on !== false) {
      const cur = (relayState || defaultState).liveOverlayProps?.camera ?? {};
      const p = { sourceId: props?.sourceId ?? cur.sourceId ?? "", cameraId: props?.cameraId ?? cur.cameraId ?? "" };
      const no = await cameraStageProblem({ speaker: presenter ? by : speaker ?? "cheif" }, p);
      if (no) return no;
    }
    return null;
  },
  applyLive: applyLiveChange,
  async lowerThird(lt, { by }) {
    const ctx = sceneRuleContext();
    const req = ctx.resolved.find((r) => r.id === LOWER_THIRD_ID);
    if (req && lt.clear) return { ok: false, error: `${ctx.scene} requires the lower third: it stays on while ${ctx.scene} is on air.` };
    if (!lt.clear && ctx.rule && forbiddenIds(ctx.rule, getOverlaySchema()).includes(LOWER_THIRD_ID)) return { ok: false, error: `The lower third is off while ${ctx.scene} is on air (the scene forbids it).` };
    if (!lt.clear && req && req.locked.length) {
      const focusIds = [ctx.focus?.id, ctx.focus?.key].filter(Boolean);
      if (focusIds.length && (lt.alertIds ?? []).some((x) => focusIds.includes(x))) return { ok: true, kept: `lower third kept on ${ctx.scene}'s focused warning "${req.props.headline ?? ctx.focus?.name}" (required)` };
      return { ok: false, error: `${ctx.scene} holds the lower third on the focused warning${req.props.headline ? ` ("${req.props.headline}")` : ""} while it is on air.` };
    }
    const role = by === "runner" || by === "operator" ? "admin" : "agent";
    const cmd = (c, a) => innerCommand(c, a, role);
    const r = await lowerThirdTool({ met: metOf(by), command: cmd }, lt.clear ? { action: "clear" } : { action: "set", headline: lt.headline, details: lt.details ?? "", alertType: lt.alertType ?? "none", alertIds: lt.alertIds ?? [], ...(lt.showTime !== undefined ? { showTime: lt.showTime } : {}) });
    return r?.ok ? { ok: true } : { ok: false, error: r?.error ?? "lower third refused" };
  },
  async graphic(g, { by }) {
    if (!g.clear) {
      const rp = sceneRuleProblem({ id: "graphics", on: true });
      if (rp) return { ok: false, error: rp };
    }
    if (g.clear) {
      const r = await handleAgentCommand("graphics.clear", { by, slot: g.slot ?? "all" }, "agent");
      return r?.ok === false ? { ok: false, error: r.error } : { ok: true };
    }
    // Prepared (grounded) by the meteorologist's brief_presenter tool: lib/graphics/tool.mjs prepareGraphic.
    const args = g.set ?? null;
    if (!args) return { ok: false, error: "graphic cue was not prepared by brief_presenter (no grounding); use the graphic tool" };
    graphicsDesk.setContext(graphicsContext());
    const r = await handleAgentCommand("graphics.set", { ...args, by }, "agent");
    return r?.ok === false ? { ok: false, error: r.error } : { ok: true, slot: r.slot };
  },
});

// ---------------------------------------------------------------------------
// Scene rules (lib/scenes/scene-rules.mjs): the components a scene brings.
// Applied in the same state change as the scene on every path; a change that
// would undo them while the scene is up is refused with a reason.
// ---------------------------------------------------------------------------
let sceneRulesCache = { key: null, value: null };
/** The rules in effect: defaults with the saved per-scene rules (state.sceneRules, /controls) over them. */
function sceneRulesNow() {
  const schema = getOverlaySchema();
  const saved = (relayState || defaultState).sceneRules ?? {};
  const key = JSON.stringify([saved, schema.map((o) => [o.id, (o.props ?? []).map((p) => p.key)])]);
  if (sceneRulesCache.key !== key) sceneRulesCache = { key, value: effectiveSceneRules(saved, schema) };
  return sceneRulesCache.value;
}
let sceneRuleFills = {}; // overlay id -> the props the rules filled last (taken back when their data goes)
let sceneStash = null; // { scene, live, props }: what a forbidding scene (Standby) turned off
let rulesScene = null; // the program scene the rules were last applied for
let sceneRulesReport = { scene: null, empty: [], at: null };
const sceneRuleRefusals = []; // { at, by, scene, part, reason }: refusals outside a line's cue (toggles, tab takes, hides)
function noteRuleRefusal(by, scene, part, reason) {
  sceneRuleRefusals.push({ at: new Date().toISOString(), by, scene, part, reason });
  while (sceneRuleRefusals.length > 20) sceneRuleRefusals.shift();
  console.log(`[scene-rules] ${scene}: refused ${part} (${by}): ${reason}`);
  agentNs.emit("agent.event", { type: "scene.rule.refused", by, scene, part, reason });
  emitSceneRules();
}
function programSceneNow() {
  return obsState?.connected === false ? null : obsState?.programSceneName ?? null;
}
/** The program scene's rule, its required components resolved against the data now. */
function sceneRuleContext(scene = programSceneNow()) {
  const eff = sceneRulesNow();
  const rule = scene ? eff.rules[scene] ?? null : null;
  if (!rule) return { scene, rule: null, resolved: [], focus: null };
  const st = relayState || defaultState;
  const view = viewHub.snapshot();
  const fw = focusWarning({ alertData, alertDataAt, nowMs: Date.now(), radarTarget: view?.radar?.target ?? null, focusAlert: st.liveOverlayProps?.radar?.focusAlert ?? "" });
  const fv = focusValues(fw.warning, alertData);
  if (!fw.warning) for (const k of Object.keys(fv.missing)) fv.missing[k] = fw.reason;
  const resolved = resolveRequired(rule, fv);
  // a filled prop the registry would refuse (a time zone the lower third has no option for) is left unfilled, never forced
  const schema = getOverlaySchema();
  for (const r of resolved) {
    const def = schema.find((o) => o.id === r.id);
    for (const [k, v] of Object.entries(r.props)) {
      const pd = def?.props?.find((p) => p.key === k);
      if (!pd || !validateProp(pd, v, k).ok) {
        delete r.props[k];
        r.locked = r.locked.filter((x) => x !== k);
        r.unbound.push(k);
        r.empty = [r.empty, `${k}: ${JSON.stringify(v)} is not an option the overlay takes`].filter(Boolean).join("; ");
      }
    }
  }
  return { scene, rule, resolved, focus: fv.focus ?? null };
}

/**
 * Apply the program scene's rules to the show state. Returns whether the state changed;
 * publishes it unless publish is false (the caller publishes with its own change).
 */
function applySceneRules({ scene = programSceneNow(), reason = "check", publish = true } = {}) {
  const schema = getOverlaySchema();
  if (!schema.length || isEmptyHubState(relayState)) return false;
  const ctx = sceneRuleContext(scene);
  let state = relayState;
  const restored = [];
  if (scene !== rulesScene) {
    if (sceneStash && sceneStash.scene !== scene) {
      const r = restoreStash(state, sceneStash, ctx.rule, schema);
      state = r.state;
      restored.push(...r.restored);
      sceneStash = null;
    }
    if (ctx.rule && forbiddenIds(ctx.rule, schema).length && !sceneStash) sceneStash = { scene, ...stashOf(state, forbiddenIds(ctx.rule, schema)) };
    rulesScene = scene;
  }
  const before = liveIdsNow();
  let res = { changed: false, on: [], off: [], propsSet: {}, empty: [], filled: sceneRuleFills, state };
  if (ctx.rule) res = enforceRule(state, ctx.rule, ctx.resolved, { schema, defaultsOf: defaultPropsOf, filled: sceneRuleFills });
  sceneRuleFills = res.filled ?? {};
  const prevEmpty = JSON.stringify(sceneRulesReport.empty);
  sceneRulesReport = { scene, empty: res.empty, at: Date.now() };
  const changed = res.changed || restored.length > 0;
  if (changed) {
    relayState = { ...res.state, transitionSource: "manual", disableAnimation: false };
    if (publish) publishState();
    const after = liveIdsNow();
    for (const id of after) if (!before.has(id)) agentNs.emit("agent.event", { type: "overlay.entered", tab: "scene", overlayId: id });
    for (const id of before) if (!after.has(id)) agentNs.emit("agent.event", { type: "overlay.left", overlayId: id });
    const parts = [res.on.length ? `on ${res.on.join(", ")}` : null, res.off.length ? `off ${res.off.join(", ")}` : null, Object.keys(res.propsSet).length ? `props ${Object.entries(res.propsSet).map(([id, k]) => `${id}.${k.join("/")}`).join(", ")}` : null, restored.length ? `back after ${"the forbidding scene"}: ${restored.join(", ")}` : null].filter(Boolean);
    console.log(`[scene-rules] ${scene ?? "no scene"} (${reason}): ${parts.join("; ")}`);
  }
  if (changed || prevEmpty !== JSON.stringify(res.empty)) emitSceneRules();
  return changed;
}

/** Would this change break the program scene's rule? The reason, or null. */
function sceneRuleProblem(change) {
  const ctx = sceneRuleContext();
  return ctx.rule ? ruleProblem(ctx.scene, ctx.rule, ctx.resolved, change, getOverlaySchema()) : null;
}

/** The scene rules for /controls and the on-air state. */
function sceneRulesPayload() {
  const eff = sceneRulesNow();
  const ctx = sceneRuleContext();
  const schema = getOverlaySchema();
  const recent = sceneRuleRefusals.filter((r) => Date.now() - Date.parse(r.at) < 10 * 60_000);
  return {
    rules: eff.rules,
    defaults: defaultSceneRules(),
    custom: eff.custom,
    problems: eff.problems,
    program: ctx.scene,
    overlayRules: ruleStatus(ctx.rule, schema),
    required: ctx.resolved.map((r) => ({ id: r.id, props: r.props, locked: r.locked, fill: r.fill })),
    forbidden: ctx.rule ? forbiddenIds(ctx.rule, schema) : [],
    empty: sceneRulesReport.scene === ctx.scene ? sceneRulesReport.empty : [],
    focus: ctx.focus,
    describe: ctx.rule ? describeRule(ctx.rule) : null,
    refused: recent,
  };
}
function emitSceneRules() {
  io.emit("scene:rules", sceneRulesPayload());
}

/** Save one scene's rule (null: back to its default), as /controls does. */
function setSceneRule(scene, rule) {
  if (!DERECHO_SCENES.some((s) => s.name === scene)) return { ok: false, status: 400, error: `"${scene}" is not a Derecho scene` };
  const st = relayState || defaultState;
  const saved = { ...(st.sceneRules ?? {}) };
  if (rule == null) delete saved[scene];
  else {
    const c = checkSceneRule(scene, rule, getOverlaySchema());
    if (!c.ok) return { ok: false, status: 400, error: c.problems.join(" | "), problems: c.problems };
    saved[scene] = c.rule;
  }
  relayState = { ...st, sceneRules: saved };
  applySceneRules({ reason: "rules edited", publish: false });
  publishState();
  emitSceneRules();
  return { ok: true, scene, rule: sceneRulesNow().rules[scene] };
}

/** Page render reports (socket render:report): path -> { report, at }. */
const renderReports = new Map();
/** The program scene's page report (its /N page, else /streamout). */
function programRender() {
  const uuid = obsState?.programSceneUuid ?? null;
  let best = null;
  for (const [, v] of renderReports) {
    if (Date.now() - v.at > 60_000) continue;
    const r = v.report;
    const isProgram = uuid ? r.inputKey === uuid && r.active : r.active;
    if (isProgram && (!best || v.at > best.at)) best = v;
  }
  if (!best) best = renderReports.get("/streamout") ?? null;
  return best;
}

/** agent -> their last on-air state (for "changed since your last look") */
const lastLookOf = new Map();
function onAirStateFor(agent, { consume = true, look = true } = {}) {
  graphicsDesk.setContext(graphicsContext());
  const pr = programRender();
  const s = buildOnAir({
    state: relayState || defaultState,
    schema: getOverlaySchema(),
    program: obsState?.programSceneName ?? null,
    obsConnected: !!obsClient?.isConnected,
    sceneForMs: cueDesk.sceneForMs(),
    alertData,
    graphics: graphicsDesk.snapshot(),
    view: viewHub.snapshot(),
    voice: voiceStatusPayload(),
    rendered: pr?.report ?? null,
    renderedAt: pr?.at ?? null,
    pendingCues: cueDesk.pendingCount(),
    sceneRules: sceneRulesPayload(),
    nowMs: Date.now(),
    rev: stateRev,
  });
  if (!agent) return s;
  const prev = lastLookOf.get(agent) ?? null;
  s.changesSinceLastLook = diffOnAir(prev, s);
  s.refusedCues = cueDesk.refusalsFor(agent, { consume });
  const last = cueDesk.lastAppliedFor(agent);
  if (last) s.lastCue = { lineId: last.lineId, applied: last.applied, refused: last.refused, same: last.same, at: new Date(last.at).toISOString() };
  if (look) lastLookOf.set(agent, s);
  return s;
}
const SEQ_DROP_STATES = new Set(["dropped", "cut-by-warning", "stale"]);
const lastLineOf = new Map(); // speaker -> voice id of their latest line

function voiceStatusPayload() {
  return { ...voiceService.status(), onAir: voiceOnAir };
}

// ---------------------------------------------------------------------------
// Agent command handler
// ---------------------------------------------------------------------------
async function handleAgentCommand(command, args, role) {
  if (!command || typeof command !== "string") return fail(400, "Missing command");
  if (args == null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return fail(400, "args must be an object");
  switch (command) {
    case "overlays.list": {
      return { ok: true, overlays: getOverlaySchema() };
    }

    case "voice.speak": {
      const { speaker, text, priority = "normal", id, alertId = null, alertIds = null, takeTab = null, handoff = false, preSynthesized = null, visual, cueBy = null } = args;
      if (!SPEAKERS.includes(speaker)) return fail(400, `speaker must be one of ${SPEAKERS.join(", ")}`);
      // Every queued line carries its visual (lib/broadcast/visual.mjs): checked before anything is voiced.
      const pv = parseVisual(visual);
      if (!pv.ok) return fail(400, pv.error, { schema: "visual" });
      if (priority === "urgent" && speaker !== "cheif") {
        return fail(403, "Only Cheif reads warnings: urgent lines must come from Cheif. Hand the warning to Cheif.");
      }
      if (handoff && role !== "admin") return fail(403, "Admin key required for a handoff line");
      if (voiceOnAir !== speaker) {
        return fail(409, `${speaker} is not on air (on air: ${voiceOnAir ?? "nobody"})`, { onAir: voiceOnAir });
      }
      if (typeof text !== "string" || !text.trim()) return fail(400, "Missing text");
      // The speak guard runs before any audio is made (lib/voice/speak-desk.mjs).
      const ids = Array.isArray(alertIds) ? alertIds.filter((x) => typeof x === "string").slice(0, 20) : [];
      const r = speakDesk.speak({ speaker, text, priority, id, alertId: typeof alertId === "string" ? alertId : null, alertIds: ids, front: !!handoff, preSynthesized });
      if (!r.ok) {
        const { ok: _o, status: st, error, ...extra } = r;
        return fail(st ?? 400, error, extra);
      }
      lastLineOf.set(speaker, r.id);
      {
        const by = role === "admin" ? (typeof cueBy === "string" && cueBy ? cueBy : "runner") : speaker;
        cueDesk.register(r.id, pv.cue, { by, speaker, priority, alertId: typeof alertId === "string" ? alertId : null, text });
        r.cue = { visual: pv.cue, description: describeVisual(pv.cue), appliesWhen: "this line starts", precheck: await cueDesk.precheck(pv.cue, { by, speaker }) };
      }
      if (takeTab && typeof takeTab === "string") {
        deferredTakes.set(r.id, { tab: takeTab, animate: true, role, snapshot: tabSnapshot(takeTab) });
        r.take = { tab: takeTab, deferred: true, goesLiveWhen: "this line starts" };
      }
      return r;
    }

    case "voice.sequence": {
      // A locked sequence (docs/SHOW-RUNNER.md, "Locked sequences"): lines that only make sense
      // together, voiced before they start, aired back to back with nothing in between.
      const { id, kind = "custom", lines, owner = null, gate = null } = args ?? {};
      if (!Array.isArray(lines) || !lines.length) return fail(400, "lines[] is required");
      if (lines.length > 12) return fail(400, "A sequence has at most 12 lines");
      const cues = [];
      for (const [k, l] of lines.entries()) {
        if (!SPEAKERS.includes(l?.speaker)) return fail(400, `speaker must be one of ${SPEAKERS.join(", ")}`);
        if (l.priority === "urgent" && l.speaker !== "cheif") return fail(403, "Only Cheif reads warnings: urgent lines must come from Cheif.");
        const pv = parseVisual(l.visual, { path: `lines[${k}].visual` });
        if (!pv.ok) return fail(400, pv.error, { schema: "visual", line: k + 1 });
        cues.push(pv.cue);
      }
      // An agent may queue a sequence only when its first speaker is on air (the runner, with the admin key, may queue any).
      if (role !== "admin" && voiceOnAir !== lines[0].speaker) return fail(409, `${lines[0].speaker} is not on air (on air: ${voiceOnAir ?? "nobody"})`, { onAir: voiceOnAir });
      const clean = lines.map((l) => ({
        speaker: l.speaker,
        text: typeof l.text === "string" ? l.text : "",
        priority: l.priority === "urgent" ? "urgent" : "normal",
        alertId: typeof l.alertId === "string" ? l.alertId : null,
        alertIds: Array.isArray(l.alertIds) ? l.alertIds.filter((x) => typeof x === "string").slice(0, 20) : [],
        ...(l.preSynthesized && typeof l.preSynthesized.audioBase64 === "string" ? { preSynthesized: l.preSynthesized } : {}),
      }));
      // gate (runner only): later lines wait for this sequence ("normal"), or every later line, warnings too ("all": the handoff before a warning read).
      const g = role === "admin" && (gate === "normal" || gate === "all") ? gate : null;
      const r = speakDesk.speakSequence({ id: typeof id === "string" ? id : undefined, kind, owner: typeof owner === "string" ? owner : null, gate: g, lines: clean });
      if (!r.ok) {
        const { ok: _o, status: st, error, ...extra } = r;
        return fail(st ?? 400, error, extra);
      }
      // Each line's cue goes on screen at that line's start.
      const cueBy0 = typeof args.cueBy === "string" && args.cueBy ? args.cueBy : "runner";
      r.cues = [];
      for (const [k, li] of (r.lines ?? []).entries()) {
        const by = role === "admin" ? cueBy0 : lines[k].speaker;
        cueDesk.register(li.id, cues[k], { by, speaker: lines[k].speaker, priority: clean[k].priority, alertId: clean[k].alertId, text: clean[k].text });
        r.cues.push({ lineId: li.id, description: describeVisual(cues[k]), precheck: await cueDesk.precheck(cues[k], { by, speaker: lines[k].speaker }) });
      }
      return r;
    }

    case "onair.state": {
      // Read-only: what is on screen now, as applied and as the program page reported drawing it.
      const agent = typeof args.for === "string" ? args.for : null;
      return { ok: true, onAir: onAirStateFor(agent, { consume: args.consume !== false, look: args.look !== false }) };
    }

    case "scene.rules": {
      // Read-only: each scene's required / forbidden components and the program scene's status.
      return { ok: true, ...sceneRulesPayload() };
    }

    case "scene.rules.set": {
      // The operator (or the runner, admin key): change one scene's rule; rule null = its default.
      if (role !== "admin") return fail(403, "Admin key required (scene rules are the operator's)");
      const r = setSceneRule(String(args.scene ?? ""), args.rule ?? null);
      return r.ok ? { ...r, ...sceneRulesPayload() } : fail(r.status ?? 400, r.error, { problems: r.problems });
    }

    case "cue.status": {
      const lineId = String(args.lineId ?? "");
      const p = cueDesk.pendingFor(lineId);
      const done = cueDesk.history().filter((h) => h.lineId === lineId).at(-1) ?? null;
      return { ok: true, lineId, pending: !!p, applied: done ? { applied: done.applied, refused: done.refused, same: done.same } : null };
    }

    case "cue.register": {
      // The runner, for a meteorologist's briefing: the presenter points at it with visual {brief: ref}.
      if (role !== "admin") return fail(403, "Admin key required");
      const r = cueDesk.registerBrief(args.visual, String(args.by ?? ""));
      return r.ok ? r : fail(r.status ?? 400, r.error);
    }

    case "cue.apply": {
      // Apply a cue now (the operator / runner, or tests): the same rules as at a line's start.
      if (role !== "admin") return fail(403, "Admin key required (agents' cues ride on their lines)");
      const pv = parseVisual(args.visual);
      if (!pv.ok) return fail(400, pv.error, { schema: "visual" });
      const by = typeof args.by === "string" && args.by ? args.by : "operator";
      const res = await cueDesk.apply(pv.cue, { by, speaker: SPEAKERS.includes(args.speaker) ? args.speaker : null, priority: args.priority === "urgent" ? "urgent" : "normal", lineId: args.lineId ?? null });
      return { ok: true, applied: res.applied, refused: res.refused, same: res.same, onAir: onAirStateFor(typeof args.for === "string" ? args.for : agentOf(by), { consume: false }) };
    }

    case "voice.guard": {
      const { speaker, text, alertId = null, alertIds = [] } = args;
      if (!SPEAKERS.includes(speaker) || typeof text !== "string") return fail(400, "speaker and text are required");
      const result = speakDesk.check({ speaker, text, alertId, alertIds });
      return { ok: true, guard: result };
    }

    case "voice.template": {
      // The safe template read for one alert, built from its fact sheet (the show runner's fallback).
      const { alertId, speaker = "cheif" } = args;
      if (!alertId) return fail(400, "Missing alertId");
      if (!SPEAKERS.includes(speaker)) return fail(400, `speaker must be one of ${SPEAKERS.join(", ")}`);
      if (voiceOnAir !== speaker) return fail(409, `${speaker} is not on air (on air: ${voiceOnAir ?? "nobody"})`, { onAir: voiceOnAir });
      const r = speakDesk.template({ alertId, speaker, reason: args.reason ?? "runner fallback" });
      if (!r.ok) return fail(r.status ?? 400, r.error);
      lastLineOf.set(speaker, r.id);
      return r;
    }

    case "alerts.fact": {
      // Read-only: one alert's current state by any id it had (or its event key), on the sync clock.
      const { id } = args;
      if (!id || typeof id !== "string") return fail(400, "Missing id");
      const sheet = alertRegistry.get(id);
      if (!sheet) return fail(404, `No alert with id ${id} in the alert sync (it may be older than the sync's memory, or not announced)`);
      return { ok: true, mode: syncMode(), syncClock: new Date(syncNow()).toISOString(), state: sheet.state, superseded: sheet.superseded, latestId: sheet.latestId, factSheet: presenterSheet(sheet), partialEnds: sheet.partialEnds?.map((p) => ({ kind: p.kind, counties: p.counties.map((c) => c.label) })) ?? [] };
    }

    case "alerts.recap": {
      // Read-only: counts exactly as the alert sync publishes them, plus what is active and what ended lately.
      const endedWithinMs = Math.min(Math.max(Number(args.endedWithinMinutes ?? 30), 0), 240) * 60_000;
      const sheets = alertRegistry.all({ includeEnded: true, endedWithinMs });
      const brief = (x) => ({ id: x.latestId ?? x.id, key: x.key ?? null, event: x.emergencyLabel ?? x.event, state: x.state, counties: (x.counties ?? []).map((c) => c.label), until: x.expires?.spoken ?? null, expiresAt: x.expires?.at ?? null, detection: x.detection ?? null, watchNumber: x.watchNumber ?? null, willBeNear: (x.willBeNear ?? []).map((n) => ({ places: n.places, at: n.at ?? null, spoken: n.spoken ?? null, nwsTime: n.nwsTime ?? null })) });
      return {
        ok: true,
        mode: syncMode(),
        syncClock: new Date(syncNow()).toISOString(),
        counts: (alertData?.counter?.items ?? []).map((i) => ({ label: i.label, count: i.count, event: i.event ?? null })),
        totals: alertData?.counter?.totals ?? null,
        countsNote: "Counts are the alert sync's own (the on-screen counter). Say only these numbers.",
        active: sheets.filter((x) => x.state === "active" || x.state === "expiring").map(brief),
        recentlyEnded: sheets.filter((x) => x.state === "cancelled" || x.state === "expired").map(brief),
        // Everything the sync has in effect (the ticker), including alerts that were in effect before the
        // hub saw them announced, which have no fact sheet in "active".
        inEffect: syncedAlerts(alertData).inEffect.map(({ inView: _v, ...a }) => a),
      };
    }

    case "alerts.synced": {
      // Read-only: the alert sync's own alerts in effect, and those whose NWS polygon is in a view's bounds.
      const { bounds = null } = args;
      const b = Array.isArray(bounds) && bounds.length >= 4 && bounds.every((x) => Number.isFinite(Number(x))) ? bounds.map(Number) : null;
      return { ok: true, mode: syncMode(), syncClock: new Date(syncNow()).toISOString(), ...syncedAlerts(alertData, { bounds: b }) };
    }

    case "alerts.clock": {
      return { ok: true, mode: syncMode(), syncClock: new Date(syncNow()).toISOString(), rate: Number(alertData?.bug?.rate) || 1, label: alertData?.bug?.label ?? null, zone: alertData?.bug?.zone ?? null };
    }

    case "guard.context": {
      // Texts a presenter was given (a briefing, an SPC summary), so the speak guard knows their places.
      const { text, source = "tool", speaker = null } = args;
      if (!text || typeof text !== "string") return fail(400, "Missing text");
      return alertRegistry.addContext(text, source, SPEAKERS.includes(speaker) ? speaker : null);
    }

    case "voice.status": {
      return { ok: true, ...voiceStatusPayload() };
    }

    case "graphics.list": {
      graphicsDesk.setContext(graphicsContext());
      return graphicsDesk.snapshot();
    }

    case "graphics.set": {
      // The meteorologists' graphic tool (lib/graphics/tool.mjs) has already traced every number to its sources.
      const { by, spec, alertIds = [], sources = [], update = false } = args;
      graphicsDesk.setContext(graphicsContext());
      const r = graphicsDesk.set({ by, spec, alertIds: Array.isArray(alertIds) ? alertIds : [], sources: Array.isArray(sources) ? sources : [], update: !!update });
      if (!r.ok) {
        const { ok: _o, status: st, error, ...extra } = r;
        return fail(st ?? 400, error, extra);
      }
      return r;
    }

    case "graphics.clear": {
      const { by, slot = "all" } = args;
      const r = graphicsDesk.clear({ by, slot: String(slot) });
      if (!r.ok) {
        const { ok: _o, status: st, error, ...extra } = r;
        return fail(st ?? 400, error, extra);
      }
      return r;
    }

    case "cameras.queue": {
      // Read-only: the camera cut queue (licence-checked LIVE cameras near a warning in effect).
      await pruneCameraQueue();
      return { ok: true, ...cameraQueueState() };
    }

    case "cameras.enqueue": {
      // camera-scout's suggestions, passed on by the show runner. Each camera is re-checked here
      // (licence, terms, list, a live frame, a warning in effect nearby); the caller's word counts for nothing.
      const list = Array.isArray(args.cameras) ? args.cameras.slice(0, 5) : [];
      if (!list.length) return fail(400, "cameras must be a non-empty array of { sourceId, cameraId }");
      const sw = cameraWarningsNow();
      const auto = cameraAutoState().enabled;
      const added = [];
      const refused = [];
      for (const c of list) {
        try {
          const v = await verifyForQueue({ ...c, alertId: c?.alertId ?? args.alertId ?? null }, { mode: syncMode(), warnings: sw.warnings, autoEnabled: auto }, { onAirCheck: cameraOnAirCheck, probeFrame: cameraProbeFrame });
          if (v.ok) {
            const r = cameraQueue.add(v.entry);
            added.push({ ...publicEntry(r.entry), added: r.added });
          } else refused.push({ sourceId: c?.sourceId ?? null, cameraId: c?.cameraId ?? null, reasons: v.reasons });
        } catch (err) {
          refused.push({ sourceId: c?.sourceId ?? null, cameraId: c?.cameraId ?? null, reasons: [String(err?.message ?? err)] });
        }
      }
      console.log(`[cameras] enqueue: ${added.length} queued${refused.length ? `, ${refused.length} refused (${refused.map((r) => `${r.sourceId}/${r.cameraId}: ${r.reasons[0]}`).join("; ")})` : ""}`);
      if (added.length) broadcastCameraQueue({ added: added.map((e) => e.id) });
      return { ok: true, added, refused, queue: cameraQueueState().entries };
    }

    case "cameras.dismiss": {
      // The operator takes a camera out of the queue.
      if (role !== "admin") return fail(403, "Admin key required");
      const { id } = args;
      if (!id || typeof id !== "string") return fail(400, "Missing id");
      const removed = cameraQueue.remove(id, "dismissed by the operator");
      if (removed.length) broadcastCameraQueue({ removed });
      return { ok: true, removed };
    }

    case "voice.stop": {
      if (role !== "admin") return fail(403, "Admin key required");
      return { ...voiceService.stop(), ok: true };
    }

    case "voice.onAir": {
      if (role !== "admin") return fail(403, "Admin key required");
      const { speaker } = args;
      if (speaker !== null && !SPEAKERS.includes(speaker)) return fail(400, `speaker must be one of ${SPEAKERS.join(", ")} or null`);
      voiceOnAir = speaker;
      io.emit("voice.onAir", { speaker: voiceOnAir });
      agentNs.emit("agent.event", { type: "voice.onAir", speaker: voiceOnAir });
      return { ok: true, onAir: voiceOnAir };
    }

    case "radar.status": {
      const { view } = args || {};
      if (!view || typeof view !== "string") {
        return fail(400, "Missing view");
      }
      const snap = radarSnapshots.get(view);
      if (!snap) {
        return fail(503, "No radar snapshot yet for this view");
      }
      const ageMs = Date.now() - snap.capturedAt;
      if (ageMs > RADAR_SNAPSHOT_MAX_AGE_MS) {
        return fail(503, "Radar snapshot is over 2 minutes old");
      }
      return { ok: true, view, meta: snap.meta };
    }

    case "radar.snapshot": {
      const { view, meta, image } = args || {};
      if (!view || typeof view !== "string") {
        return fail(400, "Missing view");
      }
      if (!meta || typeof meta !== "object") {
        return fail(400, "Missing meta");
      }
      radarSnapshots.set(view, {
        meta,
        image: image || null,
        capturedAt: Date.now(),
      });
      return { ok: true, view, meta };
    }

    case "alerts.get": {
      // Read-only: the latest data the alert sync published (null before the first publish).
      return { ok: true, data: alertData };
    }

    case "state.get": {
      const state = relayState || defaultState || {};
      const tabs = {};
      for (const [tabId, tab] of Object.entries(state.previewTabs || {})) {
        tabs[tabId] = {
          name: tab.name,
          color: tab.color,
          nextSourceKey: tab.nextSourceKey,
          overlays: tab.overlays.filter((o) => o.enabled).map((o) => o.id),
          explicitOff: [...(tabExplicitOff.get(tabId) ?? [])],
          overlayProps: tab.overlayProps,
        };
      }
      return {
        ok: true,
        preview: state.preview ? state.preview.filter((o) => o.enabled) : [],
        live: state.live ? state.live.filter((o) => o.enabled) : [],
        liveOverlayProps: state.liveOverlayProps || {},
        tabs,
        activePreviewTab: state.activePreviewTab,
        broadcastMode: state.broadcastMode,
      };
    }

    case "tab.stage": {
      const { tab, overlayId, props, enabled } = args;
      if (!tab || !overlayId) return fail(400, "Missing tab or overlayId");

      const state = relayState || defaultState || {};
      const tabState = state.previewTabs?.[tab];
      if (!tabState) return fail(400, `Unknown tab: ${tab}`);

      // Validate overlayId exists in schema
      const schema = getOverlaySchema();
      if (!schema.some((o) => o.id === overlayId)) {
        return fail(400, `Unknown overlayId: ${overlayId}`);
      }

      if (props !== undefined && (props === null || typeof props !== "object" || Array.isArray(props))) {
        return fail(400, "props must be an object");
      }
      if (enabled !== undefined && typeof enabled !== "boolean") {
        return fail(400, "enabled must be a boolean");
      }

      // Validate props if provided
      if (props) {
        const validation = validateOverlayProps(overlayId, props);
        if (!validation.ok) return fail(400, validation.error);
      }

      // Add overlay to tab if not present
      let overlays = tabState.overlays;
      if (!overlays.some((o) => o.id === overlayId)) {
        overlays = [...overlays, { id: overlayId, enabled: false, offsetX: 0, offsetY: 0 }];
      }

      // Set enabled state
      const enabledState = enabled !== undefined ? enabled : true;

      // Apply props
      let overlayProps = { ...tabState.overlayProps };
      if (props) {
        overlayProps = {
          ...overlayProps,
          [overlayId]: { ...overlayProps[overlayId], ...props },
        };
      }

      const next = {
        ...state,
        previewTabs: {
          ...state.previewTabs,
          [tab]: {
            ...tabState,
            overlays: overlays.map((o) =>
              o.id === overlayId ? { ...o, enabled: enabledState } : o
            ),
            overlayProps,
          },
        },
      };

      if (next.activePreviewTab === tab) {
        next.preview = next.previewTabs[tab].overlays.map((o) => ({ ...o }));
        next.previewOverlayProps = JSON.parse(JSON.stringify(next.previewTabs[tab].overlayProps));
      }

      relayState = next;
      publishState();

      const offs = tabExplicitOff.get(tab) ?? new Set();
      if (enabledState) offs.delete(overlayId);
      else offs.add(overlayId);
      tabExplicitOff.set(tab, offs);

      if (enabledState) {
        agentNs.emit("agent.event", {
          type: "overlay.entered",
          tab,
          overlayId,
        });
        postCallback("overlay.entered", { tab, overlayId });
      }

      return { ok: true, tab, overlayId, enabled: enabledState };
    }

    case "tab.clear": {
      const { tab } = args;
      if (!tab) return fail(400, "Missing tab");
      const state = relayState || defaultState || {};
      const tabState = state.previewTabs?.[tab];
      if (!tabState) return fail(400, `Unknown tab: ${tab}`);

      const next = {
        ...state,
        previewTabs: {
          ...state.previewTabs,
          [tab]: {
            ...tabState,
            overlays: tabState.overlays.map((o) => ({ ...o, enabled: false })),
            overlayProps: {},
          },
        },
      };

      if (next.activePreviewTab === tab) {
        next.preview = state.preview.map((o) => ({ ...o, enabled: false }));
        next.previewOverlayProps = {};
      }
      tabExplicitOff.delete(tab);

      relayState = next;
      publishState();
      return { ok: true, tab };
    }

    case "tab.go": {
      const { tab, animate = true, afterLine = null } = args;
      if (!tab) return fail(400, "Missing tab");
      if (typeof animate !== "boolean") return fail(400, "animate must be a boolean");
      // A presenter's take waits for their latest line to start, so the graphic matches the words.
      if (afterLine && SPEAKERS.includes(afterLine)) {
        const vid = lastLineOf.get(afterLine);
        if (vid && voiceService.pending(vid)) {
          if (!relayState?.previewTabs?.[tab] && !defaultState?.previewTabs?.[tab]) return fail(400, `Unknown tab: ${tab}`);
          deferredTakes.set(vid, { tab, animate, role, snapshot: tabSnapshot(tab) });
          return { ok: true, tab, deferred: true, waitingForLine: vid, note: "Goes live when that line starts playing." };
        }
      }

      const state = relayState || defaultState || {};
      const tabState = state.previewTabs?.[tab];
      if (!tabState) return fail(400, `Unknown tab: ${tab}`);

      let enabledOverlays = tabState.overlays.filter((o) => o.enabled);
      const explicitOffIds = new Set(
        [...(tabExplicitOff.get(tab) ?? [])].filter((id) => !enabledOverlays.some((o) => o.id === id))
      );

      if (enabledOverlays.length === 0 && explicitOffIds.size === 0) {
        return fail(400, `No overlays enabled in tab: ${tab}`);
      }

      // The program scene's rules: a take never turns a required component off, a forbidden one on,
      // or changes a required component's locked props. Those parts are refused; the rest goes.
      const ruleRefused = [];
      {
        const ctx = sceneRuleContext();
        if (ctx.rule) {
          const curLive = new Set((state.live || []).filter((o) => o.enabled !== false).map((o) => o.id));
          for (const id of [...explicitOffIds]) {
            const why = curLive.has(id) ? sceneRuleProblem({ id, on: false }) : null;
            if (why) {
              explicitOffIds.delete(id);
              ruleRefused.push({ part: `overlay ${id} off`, reason: why });
            }
          }
          enabledOverlays = enabledOverlays.filter((o) => {
            const why = sceneRuleProblem({ id: o.id, on: true, props: tabState.overlayProps?.[o.id] });
            if (why) ruleRefused.push({ part: `overlay ${o.id}`, reason: why });
            return !why;
          });
          for (const r of ruleRefused) noteRuleRefusal(role === "admin" ? "runner" : "agent", ctx.scene, r.part, r.reason);
          if (enabledOverlays.length === 0 && explicitOffIds.size === 0) return fail(409, ruleRefused.map((r) => r.reason).join(" "), { refused: ruleRefused, scene: ctx.scene });
        }
      }

      // Capture currently live ids BEFORE replacing relayState (fix #11)
      const currentLive = (state.live || []).filter((o) => o.enabled !== false);
      const currentLiveIds = new Set(currentLive.map((o) => o.id));
      // Overlays the tab does not mention stay on air exactly as they are.
      const onIds = new Set(enabledOverlays.map((o) => o.id));
      const keptLive = currentLive.filter((o) => !onIds.has(o.id) && !explicitOffIds.has(o.id));
      const newLiveIds = new Set([...keptLive.map((o) => o.id), ...onIds]);
      const nextLiveProps = JSON.parse(JSON.stringify(tabState.overlayProps));
      for (const o of keptLive) {
        if (state.liveOverlayProps?.[o.id] !== undefined) {
          nextLiveProps[o.id] = JSON.parse(JSON.stringify(state.liveOverlayProps[o.id]));
        } else {
          delete nextLiveProps[o.id];
        }
      }

      // Use cached schema for animation times (fix #9)
      const schema = getOverlaySchema();
      const animationTimes = {};
      for (const o of schema) {
        animationTimes[o.id] = {
          enter: o.animation?.enter ?? 0,
          leave: o.animation?.leave ?? 0,
        };
      }

      // Transition the tab to live
      relayState = {
        ...state,
        live: [...keptLive, ...enabledOverlays].map((o) => ({ ...o })),
        liveOverlayProps: nextLiveProps,
        transitionSource: "manual",
        disableAnimation: !animate,
      };
      applySceneRules({ reason: "take", publish: false });
      publishState();

      const leavingIds = Array.from(currentLiveIds).filter((id) => !newLiveIds.has(id));
      const emitLeft = (id) => {
        agentNs.emit("agent.event", { type: "overlay.left", overlayId: id });
        postCallback("overlay.left", { overlayId: id });
      };
      const emitEntered = (id) => {
        agentNs.emit("agent.event", { type: "overlay.entered", tab, overlayId: id });
        postCallback("overlay.entered", { tab, overlayId: id });
      };
      const emitDone = () => {
        agentNs.emit("agent.event", { type: "transition.done", tab });
        postCallback("transition.done", { tab });
      };

      if (!animate) {
        // No animation: everything happens at once, but keep a deterministic
        // order so overlay.left always precedes transition.done.
        setTimeout(() => {
          for (const id of leavingIds) emitLeft(id);
          for (const ov of enabledOverlays) emitEntered(ov.id);
          emitDone();
        }, 0);
      } else {
        // Emit overlay.left for overlays leaving
        for (const id of leavingIds) {
          setTimeout(() => emitLeft(id), animationTimes[id]?.leave ?? 350);
        }
        // Emit overlay.entered for overlays entering
        for (const ov of enabledOverlays) {
          setTimeout(() => emitEntered(ov.id), animationTimes[ov.id]?.enter ?? 1200);
        }
        // Emit transition.done after all animations (+1ms so it lands after the
        // last enter/leave timer scheduled for the same delay)
        const maxTime = Math.max(
          ...enabledOverlays.map((o) => animationTimes[o.id]?.enter ?? 1200),
          ...leavingIds.map((id) => animationTimes[id]?.leave ?? 350),
          0
        );
        setTimeout(emitDone, maxTime + 1);
      }

      // A queued camera went on air with the camera overlay: the presenter reacts to it (show runner).
      if (enabledOverlays.some((o) => o.id === "camera")) {
        const cp = tabState.overlayProps?.camera ?? {};
        const hit = cp.sourceId && cp.cameraId ? cameraQueue.find(String(cp.sourceId), String(cp.cameraId)) : null;
        if (hit) noteCameraCut([hit], "camera overlay");
      }

      return {
        ok: true,
        tab,
        overlays: enabledOverlays.map((o) => o.id),
        off: [...explicitOffIds].filter((id) => currentLiveIds.has(id)),
        kept: keptLive.map((o) => o.id),
        ...(ruleRefused.length ? { refused: ruleRefused } : {}),
      };
    }

    case "live.patch": {
      const { overlayId, props } = args;
      if (!overlayId || !props) return fail(400, "Missing overlayId or props");
      if (typeof props !== "object" || Array.isArray(props)) return fail(400, "props must be an object");

      const state = relayState || defaultState || {};

      // Validate overlayId exists in schema
      const schema = getOverlaySchema();
      if (!schema.some((o) => o.id === overlayId)) {
        return fail(400, `Unknown overlayId: ${overlayId}`);
      }

      // Check allowlist (fix #9)
      for (const propKey of Object.keys(props)) {
        if (!isLivePatchAllowed(overlayId, propKey)) {
          return fail(403, `Prop "${propKey}" not allowed for live.patch on overlay "${overlayId}"`);
        }
        // Validate prop type
        const overlayDef = schema.find((o) => o.id === overlayId);
        const propDef = overlayDef?.props?.find((p) => p.key === propKey);
        if (propDef) {
          const validation = validateProp(propDef, props[propKey], propKey);
          if (!validation.ok) return fail(400, validation.error);
        }
      }

      {
        const why = sceneRuleProblem({ id: overlayId, props });
        if (why) {
          noteRuleRefusal(role === "admin" ? "runner" : "agent", programSceneNow(), `overlay ${overlayId} props`, why);
          return fail(409, why, { scene: programSceneNow() });
        }
      }
      relayState = {
        ...state,
        liveOverlayProps: {
          ...state.liveOverlayProps,
          [overlayId]: {
            ...state.liveOverlayProps[overlayId],
            ...props,
          },
        },
      };
      publishState();
      return { ok: true, overlayId, props };
    }

    case "live.hide": {
      const { overlayId } = args;
      if (!overlayId) return fail(400, "Missing overlayId");

      const state = relayState || defaultState || {};

      // Validate overlayId exists in schema (fix #9)
      const schema = getOverlaySchema();
      if (!schema.some((o) => o.id === overlayId)) {
        return fail(400, `Unknown overlayId: ${overlayId}`);
      }

      {
        const on = (state.live || []).some((o) => o.id === overlayId && o.enabled !== false);
        const why = on ? sceneRuleProblem({ id: overlayId, on: false }) : null;
        if (why) {
          noteRuleRefusal(role === "admin" ? "runner" : "agent", programSceneNow(), `overlay ${overlayId} off`, why);
          return fail(409, why, { scene: programSceneNow() });
        }
      }
      // Remove from live
      relayState = {
        ...state,
        live: (state.live || []).filter((o) => o.id !== overlayId),
        liveOverlayProps: {
          ...state.liveOverlayProps,
          [overlayId]: undefined,
        },
      };
      delete relayState.liveOverlayProps[overlayId];
      publishState();

      // Play leave animation using cached schema
      const leaveMs = schema.find((o) => o.id === overlayId)?.animation?.leave ?? 350;

      setTimeout(() => {
        agentNs.emit("agent.event", { type: "overlay.left", overlayId });
        postCallback("overlay.left", { overlayId });
      }, leaveMs);

      return { ok: true, overlayId };
    }

    case "view.get": {
      // Read-only: what the map scenes show (radar view, Split View panels, Outlook layer) and the SPC MDs / watches.
      await viewHub.tick();
      const v = viewHub.snapshot();
      return { ok: true, ...v, places: viewHub.places().length };
    }

    case "view.match": {
      // Map-follow (the runner): the warnings, places, counties, states, MDs and watches a line names, from real data only.
      const { text } = args ?? {};
      if (typeof text !== "string" || !text.trim()) return fail(400, "text is required");
      return { ok: true, targets: await viewHub.matchLine(text.slice(0, 4000)) };
    }

    case "radar.view": {
      // radar_view, map-follow and the shot plans: the full-frame radar's view (Radar Wide, Warning Focus).
      if (role !== "admin" && agentFrozen) return fail(423, "Agent Mode is frozen");
      const { target = "auto", targets = null, setBy = "presenter", force = false, reason = null, product = undefined, site = null, hour = null } = args ?? {};
      // Only the runner (admin key) sets a view as "runner" (shot plans, map-follow) or forces one (a new warning).
      const runner = role === "admin" && setBy === "runner";
      // product: a weather product on the full-frame radar (lib/radar/products.mjs), "composite" to go back; site / hour narrow it.
      const r = await viewHub.setRadar({
        target,
        targets: runner && Array.isArray(targets) ? targets.slice(0, 6) : null,
        setBy: runner ? "runner" : "presenter",
        force: runner && !!force,
        reason: typeof reason === "string" ? reason.slice(0, 120) : null,
        product: typeof product === "string" ? product.slice(0, 40) : undefined,
        site: typeof site === "string" ? site.slice(0, 8) : null,
        hour: hour == null ? null : Number(hour),
      });
      if (!r.ok) return fail(r.status ?? 400, r.error, { next: r.next });
      return r;
    }

    case "split.view": {
      if (role !== "admin" && agentFrozen) return fail(423, "Agent Mode is frozen");
      const { action = "set", panel = null, target = null, layout = null, setBy = "presenter", force = false } = args ?? {};
      const runner = role === "admin" && setBy === "runner";
      const r = await viewHub.setSplit({ action, panel, target, layout, setBy: runner ? "runner" : "presenter", force: runner && !!force });
      if (!r.ok) return fail(r.status ?? 400, r.error, { next: r.next });
      return r;
    }

    case "split.state": {
      return { ok: true, ...viewHub.snapshot().split, panels: { a: viewHub.snapshot().split.a, b: viewHub.snapshot().split.b } };
    }

    case "spc.view": {
      if (role !== "admin" && agentFrozen) return fail(423, "Agent Mode is frozen");
      const { action = "layer", layer = null, focus = null, setBy = "presenter", force = false } = args ?? {};
      const runner = role === "admin" && setBy === "runner";
      const r = await viewHub.setSpc({ action, layer, focus, setBy: runner ? "runner" : "presenter", force: runner && !!force });
      if (!r.ok) return fail(r.status ?? 400, r.error, { next: r.next });
      return r;
    }

    case "obs.program": {
      // Read-only: the OBS program scene now and the scenes agents may switch to.
      return { ok: true, connected: !!obsClient?.isConnected, scene: obsState.programSceneName ?? null, allowed: AGENT_ALLOWED_SCENES };
    }

    case "obs.scene": {
      const { name } = args;
      if (!name) return fail(400, "Missing scene name");

      // Check allowed scenes
      if (
        AGENT_ALLOWED_SCENES.length > 0 &&
        !AGENT_ALLOWED_SCENES.includes(name)
      ) {
        return fail(403, `Scene not allowed: ${name}`);
      }

      // Multi-Cam only with 2+ live approved camera feeds (docs/SCENES.md).
      // Refused with the scene to use instead; nothing is switched.
      if (name === MULTICAM_SCENE && String(process.env.SCENE_MULTICAM_GUARD || "").toLowerCase() !== "off") {
        const gate = await multicamGate({ data: alertData, receivedAtMs: alertDataAt, nowMs: Date.now() }, { sceneWarnings });
        if (!gate.allow) {
          return fail(409, `${MULTICAM_SCENE} refused: ${gate.decision.reason}${gate.decision.fallback ? ` Use ${gate.decision.fallback}.` : ""}`, {
            fallback: gate.decision.fallback,
            liveFeeds: gate.decision.liveFeeds,
          });
        }
      }

      if (!obsClient || !obsClient.isConnected) {
        return fail(503, "OBS not connected");
      }

      try {
        await obsClient.setCurrentProgramScene(name);
        cueDesk.noteSceneSwitch();
        // The scene's required / forbidden components go with it, in the same state change.
        {
          const sc = (obsState.scenes ?? []).find((x) => x.sceneName === name);
          obsState = { ...obsState, programSceneName: name, programSceneUuid: sc?.sceneUuid ?? obsState.programSceneUuid };
          applySceneRules({ scene: name, reason: "obs_scene", publish: false });
          publishState();
        }
        // Split View (panel B) and Multi-Cam show queued cameras near the warning when they are live.
        if ((name === "Split View" || name === MULTICAM_SCENE) && cameraQueue.size()) {
          const top = cameraWarningsNow().warnings[0];
          const near = cameraQueue.list().filter((e) => !top || e.warning?.key === top.key);
          if (near.length) noteCameraCut(name === MULTICAM_SCENE ? near.slice(0, 4) : near.slice(0, 1), `scene ${name}`);
        }
        return { ok: true, scene: name };
      } catch (err) {
        return fail(502, err?.message ?? "Failed to switch scene");
      }
    }

    case "obs.startStream":
    case "obs.stopStream":
    case "obs.startRecord":
    case "obs.stopRecord":
    case "obs.request":
    case "hub:set-callback-url": {
      // Admin-only (fix #3)
      if (role !== "admin") {
        return fail(403, "Admin key required");
      }

      if (command === "hub:set-callback-url") {
        const { url } = args;
        const check = normalizeCallbackUrl(url);
        if (!check.ok) return fail(400, check.error);
        agentCallbackUrl = check.url;
        broadcastAgentStatus();
        return { ok: true, agentCallbackUrl };
      }

      if (!obsClient || !obsClient.isConnected) {
        return fail(503, "OBS not connected");
      }

      if (command === "obs.request") {
        const { requestType, requestData } = args;
        if (!requestType) return fail(400, "Missing requestType");
        try {
          const result = await obsClient.sendRequest(requestType, requestData || {});
          return { ok: true, result };
        } catch (err) {
          return fail(502, err?.message ?? "OBS request failed");
        }
      }

      const action = command.replace("obs.", "");
      try {
        if (action === "startStream") await obsClient.startStream();
        else if (action === "stopStream") await obsClient.stopStream();
        else if (action === "startRecord") await obsClient.startRecord();
        else if (action === "stopRecord") await obsClient.stopRecord();
        return { ok: true, action };
      } catch (err) {
        return fail(502, err?.message ?? `Failed to ${action}`);
      }
    }

    default:
      return fail(400, `Unknown command: ${command}`);
  }
}

// ---------------------------------------------------------------------------
// Shared store relay (multi-browser state sync) — kept from before
// ---------------------------------------------------------------------------
// If null, agent commands start from defaultState (fix #14)
let relayState = cloneDefaultState();

// ---------------------------------------------------------------------------
// Hub configuration (pushed by browser clients)
// OBS_URL and OBS_PASSWORD are read from env; browser-sent obsPassword is ignored
// ---------------------------------------------------------------------------
let hubConfig = {
  broadcastMode: "vmix",
  obsUrl: process.env.OBS_URL || "ws://localhost:4455",
  obsPassword: process.env.OBS_PASSWORD || "",
  origin: "http://localhost:3001",
};

// ---------------------------------------------------------------------------
// vMix (HTTP API — polled server-side, fast)
// ---------------------------------------------------------------------------
let vmixState = {
  connected: false,
  url: VMIX_URL,
  inputs: [],
  activeInputKey: null,
  previewInputNumber: null,
  activeInputNumber: null,
};
let lastVmixJson = "";

// ---------------------------------------------------------------------------
// OBS (obs-websocket v5 — event driven)
// ---------------------------------------------------------------------------
let obsState = {
  connected: false,
  url: hubConfig.obsUrl,
  scenes: [],
  programSceneUuid: null,
  programSceneName: null,
  previewSceneUuid: null,
  previewSceneName: null,
};
let lastObsJson = "";

class ObsClient {
  constructor(url, password) {
    this.url = url;
    this.password = password;
    this.ws = null;
    this.pending = new Map();
    this.reqCounter = 0;
    this.identified = false;
    this.onEvent = null;
    this.onStatus = null;
    this.connecting = false;
  }

  connect() {
    if (this.connecting) return Promise.reject(new Error("already connecting"));
    this.connecting = true;
    return new Promise((resolve, reject) => {
      if (this.ws) {
        try { this.ws.close(); } catch {}
        this.ws = null;
      }
      this.identified = false;
      this.pending.clear();

      let ws;
      try {
        ws = new WebSocket(this.url, "obswebsocket.json");
      } catch (err) {
        this.connecting = false;
        reject(err);
        return;
      }
      this.ws = ws;

      const timeout = setTimeout(() => {
        this.connecting = false;
        reject(new Error("Connection timeout"));
        try { ws.close(); } catch {}
      }, 5000);

      ws.onopen = () => {};
      ws.onerror = () => {
        clearTimeout(timeout);
        this.connecting = false;
        reject(new Error("WebSocket connection error"));
        this.onStatus && this.onStatus(false);
      };
      ws.onclose = () => {
        clearTimeout(timeout);
        this.connecting = false;
        this.identified = false;
        this.onStatus && this.onStatus(false);
      };
      ws.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          await this.handleMessage(msg);
          if (msg.op === 2) {
            clearTimeout(timeout);
            this.connecting = false;
            this.onStatus && this.onStatus(true);
            resolve();
          }
        } catch (err) {
          clearTimeout(timeout);
          this.connecting = false;
          reject(err);
        }
      };
    });
  }

  disconnect() {
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.identified = false;
    this.pending.clear();
  }

  async handleMessage(msg) {
    if (msg.op === 0) await this.handleHello(msg.d);
    else if (msg.op === 2) this.identified = true;
    else if (msg.op === 5) this.onEvent && this.onEvent(msg.d.eventType, msg.d.eventData ?? {});
    else if (msg.op === 7) this.handleResponse(msg.d);
  }

  async handleHello(d) {
    const rpcVersion = d.rpcVersion ?? 1;
    const auth = d.authentication;
    const identify = {
      op: 1,
      d: {
        rpcVersion: Math.min(rpcVersion, 1),
        // General, Config, Scenes, Inputs, Transitions (SceneTransitionVideoEnded:
        // the stinger sync of the per-scene outputs), Filters, Outputs, SceneItems.
        eventSubscriptions: (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7),
      },
    };
    if (auth && this.password) {
      const enc = new TextEncoder();
      const pwHash = await crypto.subtle.digest("SHA-256", enc.encode(this.password + auth.salt));
      const secret = Buffer.from(new Uint8Array(pwHash)).toString("base64");
      const authStr = secret + auth.challenge;
      const authHash = await crypto.subtle.digest("SHA-256", enc.encode(authStr));
      const authChallenge = Buffer.from(new Uint8Array(authHash)).toString("base64");
      identify.d.authentication = authChallenge;
    } else if (auth && !this.password) {
      identify.d.authentication = "";
    }
    this.ws && this.ws.send(JSON.stringify(identify));
  }

  handleResponse(d) {
    const pending = this.pending.get(d.requestId);
    if (!pending) return;
    this.pending.delete(d.requestId);
    if (d.requestStatus?.result) pending.resolve(d.responseData ?? {});
    else pending.reject(new Error(d.requestStatus?.comment ?? "Request failed"));
  }

  sendRequest(requestType, requestData = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || !this.identified) {
        reject(new Error("Not connected"));
        return;
      }
      const reqId = "req_" + (++this.reqCounter);
      this.pending.set(reqId, { resolve, reject });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId: reqId, requestData } }));
    });
  }

  async getSceneList() {
    const data = await this.sendRequest("GetSceneList");
    return (data.scenes ?? []).map((s) => ({
      sceneName: s.sceneName ?? "Unknown",
      sceneUuid: s.sceneUuid ?? s.sceneName,
    }));
  }

  async getCurrentProgramScene() {
    const data = await this.sendRequest("GetCurrentProgramScene");
    const name = data.currentProgramSceneName ?? data.sceneName ?? null;
    const uuid = data.currentProgramSceneUuid ?? data.sceneUuid ?? name;
    return name ? { sceneName: name, sceneUuid: uuid } : null;
  }

  async getCurrentPreviewScene() {
    const data = await this.sendRequest("GetCurrentPreviewScene");
    const name = data.currentPreviewSceneName ?? data.sceneName ?? null;
    const uuid = data.currentPreviewSceneUuid ?? data.sceneUuid ?? name;
    return name ? { sceneName: name, sceneUuid: uuid } : null;
  }

  async setCurrentPreviewScene(sceneName) {
    await this.sendRequest("SetCurrentPreviewScene", { sceneName });
  }

  async setCurrentProgramScene(sceneName) {
    await this.sendRequest("SetCurrentProgramScene", { sceneName });
  }

  async triggerStudioModeTransition() {
    await this.sendRequest("TriggerStudioModeTransition", {});
  }

  async getSceneItemList(sceneName) {
    const data = await this.sendRequest("GetSceneItemList", { sceneName });
    return data.sceneItems ?? [];
  }

  async getInputSettings(inputUuid, inputName) {
    return this.sendRequest("GetInputSettings", {
      ...(inputUuid ? { inputUuid } : {}),
      ...(inputName ? { inputName } : {}),
    });
  }

  async getInputList() {
    const data = await this.sendRequest("GetInputList");
    return data.inputs ?? [];
  }

  async pressInputPropertiesButton(inputUuid, propertyName) {
    await this.sendRequest("PressInputPropertiesButton", {
      inputUuid,
      propertyName,
    });
  }

  async createInput(inputName, inputKind, inputSettings, sceneName) {
    const data = await this.sendRequest("CreateInput", {
      inputName,
      inputKind,
      inputSettings,
      ...(sceneName ? { sceneName } : {}),
    });
    return data.inputUuid ?? data.sourceUuid;
  }

  async createSceneItem(sceneName, sourceName) {
    const data = await this.sendRequest("CreateSceneItem", { sceneName, sourceName });
    return data.sceneItemId;
  }

  async setSceneItemIndex(sceneName, sceneItemId, sceneItemIndex) {
    await this.sendRequest("SetSceneItemIndex", { sceneName, sceneItemId, sceneItemIndex });
  }

  get isConnected() {
    return !!this.ws && this.identified;
  }
}

let obsClient = null;
// Last OBS connection state we announced via obs.connected / obs.disconnected
let lastObsConnectedEvent = false;

// ---------------------------------------------------------------------------
// vMix XML parsing (subset)
// ---------------------------------------------------------------------------
function parseVmix(xml) {
  const inputs = [];
  const re = /<input\b[^>]*>/g;
  let m;
  while ((m = re.exec(xml))) {
    const tag = m[0];
    const key = / key="([^"]*)"/.exec(tag)?.[1] ?? null;
    const number = parseInt(/ number="([^"]*)"/.exec(tag)?.[1] ?? "0", 10) || 0;
    const type = / type="([^"]*)"/.exec(tag)?.[1] ?? "";
    const title = / title="([^"]*)"/.exec(tag)?.[1] ?? "";
    const state = / state="([^"]*)"/.exec(tag)?.[1] ?? "";
    inputs.push({ key, number, type, title, state });
  }
  const am = /<active>([^<]*)<\/active>/.exec(xml);
  const pm = /<preview>([^<]*)<\/preview>/.exec(xml);
  const activeNumber = am ? parseInt(am[1], 10) : null;
  const previewNumber = pm ? parseInt(pm[1], 10) : null;
  const activeInputKey = inputs.find((i) => i.number === activeNumber)?.key ?? null;
  return { inputs, activeInputKey, activeInputNumber: activeNumber, previewInputNumber: previewNumber };
}

// ---------------------------------------------------------------------------
// vMix polling
// ---------------------------------------------------------------------------
async function pollVmix() {
  try {
    const res = await fetch(VMIX_URL, { cache: "no-store" });
    const text = await res.text();
    if (!res.ok || !text.includes("<vmix")) {
      if (vmixState.connected) {
        vmixState = { ...vmixState, connected: false, inputs: [], activeInputKey: null, previewInputNumber: null, activeInputNumber: null };
        emitVmix();
      }
      return;
    }
    const parsed = parseVmix(text);
    const next = {
      connected: true,
      url: VMIX_URL,
      inputs: parsed.inputs,
      activeInputKey: parsed.activeInputKey,
      previewInputNumber: parsed.previewInputNumber,
      activeInputNumber: parsed.activeInputNumber,
    };
    const json = JSON.stringify(next);
    if (json !== lastVmixJson) {
      lastVmixJson = json;
      vmixState = next;
      emitVmix();
    }
    scanVmixOnlyNeeded(parsed.inputs);
  } catch {
    if (vmixState.connected) {
      vmixState = { ...vmixState, connected: false, inputs: [], activeInputKey: null, previewInputNumber: null, activeInputNumber: null };
      emitVmix();
    }
  }
}

function emitVmix() {
  io.emit("vmix:state", vmixState);
}

async function vmixCommand(params) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`${VMIX_URL}/?${qs}`, { cache: "no-store" });
  return res;
}

async function vmixSetPreviewInput(input) {
  await vmixCommand({ Function: "PreviewInput", Input: input });
}

async function vmixCut() {
  await vmixCommand({ Function: "Cut" });
}

async function vmixTransition(input) {
  // Set the preview input then cut preview -> program
  await vmixSetPreviewInput(input);
  await vmixCut();
}

async function vmixResetInput(inputKey) {
  await vmixCommand({ Function: "ResetInput", Input: inputKey });
}

// Refresh every overlay browser source in the active broadcast software
async function refreshOverlaySources() {
  const kind = hubConfig.broadcastMode;
  if (kind === "obs") {
    if (!obsClient?.isConnected) return { ok: false, error: "OBS not connected" };
    const inputs = await obsClient.getInputList();
    const browsers = inputs.filter((i) => i.inputKind === "browser_source");
    for (const b of browsers) {
      try {
        await obsClient.pressInputPropertiesButton(b.inputUuid, "refreshnocache");
      } catch {}
    }
    return { ok: true, count: browsers.length };
  }
  // vMix: reload each Browser input
  const browsers = vmixState.inputs.filter((i) => i.type === "Browser");
  for (const b of browsers) {
    try {
      await vmixResetInput(b.key);
    } catch {}
  }
  return { ok: true, count: browsers.length };
}

// ---------------------------------------------------------------------------
// OBS connection + events
// ---------------------------------------------------------------------------
async function refreshObsState() {
  if (!obsClient || !obsClient.isConnected) return;
  try {
    const [scenes, program, preview] = await Promise.all([
      obsClient.getSceneList(),
      obsClient.getCurrentProgramScene(),
      obsClient.getCurrentPreviewScene(),
    ]);
    const next = {
      connected: true,
      url: hubConfig.obsUrl,
      scenes,
      programSceneUuid: program?.sceneUuid ?? null,
      programSceneName: program?.sceneName ?? null,
      previewSceneUuid: preview?.sceneUuid ?? null,
      previewSceneName: preview?.sceneName ?? null,
    };
    const json = JSON.stringify(next);
    if (json !== lastObsJson) {
      lastObsJson = json;
      obsState = next;
      io.emit("obs:state", obsState);
    }
    // A switch made in OBS (or /controls' TRANSITION) reported back: the scene's rules follow it.
    if (next.programSceneName !== rulesScene) applySceneRules({ scene: next.programSceneName, reason: "obs" });
    scanObsNeeded(scenes);
  } catch {
    // transient request failure; keep last known state
  }
}

async function connectObsAndSync() {
  if (obsClient) obsClient.disconnect();
  const client = new ObsClient(hubConfig.obsUrl, hubConfig.obsPassword);
  obsClient = client;

  client.onStatus = (connected) => {
    const next = { ...obsState, connected, url: hubConfig.obsUrl };
    const json = JSON.stringify(next);
    if (json !== lastObsJson) {
      lastObsJson = json;
      obsState = next;
      io.emit("obs:state", obsState);
    }
    // Emit obs.connected / obs.disconnected only when the connection state
    // actually changes, not on every failed reconnect attempt.
    if (connected !== lastObsConnectedEvent) {
      lastObsConnectedEvent = connected;
      const type = connected ? "obs.connected" : "obs.disconnected";
      agentNs.emit("agent.event", { type });
      postCallback(type, {});
      broadcastAgentStatus();
    }
  };

  client.onEvent = async (eventType, eventData) => {
    io.emit("obs:event", { type: eventType, data: eventData });
    if (eventType === "CurrentProgramSceneChanged" || eventType === "CurrentPreviewSceneChanged") {
      await refreshObsState();
    } else if (
      eventType === "SceneListChanged" ||
      eventType === "SceneItemCreated" ||
      eventType === "SceneItemRemoved" ||
      eventType === "InputCreated" ||
      eventType === "InputRemoved" ||
      eventType === "CurrentSceneCollectionChanged"
    ) {
      await refreshObsState();
    }
  };

  (async function keepAlive() {
    while (true) {
      if (!obsClient || obsClient !== client) return;
      if (!client.isConnected) {
        try {
          await client.connect();
          await refreshObsState();
        } catch {}
      }
      await new Promise((r) => setTimeout(r, OBS_RECONNECT_MS));
    }
  })();
}

// ---------------------------------------------------------------------------
// Missing browser-source detection (permission-gated)
// ---------------------------------------------------------------------------
let vmixMissing = [];
let obsMissing = [];
let missingBrowsers = [];
let lastMissingJson = "";
let ignoredAdds = new Set();

function normalizeUrl(url) {
  return url.replace(/\/+$/, "");
}

function sortMissing(list) {
  return [...list].sort((a, b) => (a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind.localeCompare(b.kind)));
}

function updateMissing(kind, missing) {
  if (kind === "obs") obsMissing = missing;
  else vmixMissing = missing;
  const merged = sortMissing([...obsMissing, ...vmixMissing]);
  const json = JSON.stringify(merged);
  if (json === lastMissingJson) return;
  lastMissingJson = json;
  missingBrowsers = merged;
  io.emit("browser:needed", missingBrowsers);
}

async function scanObsNeeded(scenes) {
  if (!obsClient || !obsClient.isConnected || !hubConfig.origin) return;
  const origin = normalizeUrl(hubConfig.origin);
  try {
    const missing = [];
    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const expected = `${origin}/${i + 1}`;
      const items = await obsClient.getSceneItemList(scene.sceneName);
      let covered = false;
      for (const item of items) {
        if (
          item.inputKind !== "browser_source" &&
          item.itemKind !== "browser_source" &&
          !item.sourceName?.startsWith(BROWSER_TITLE_PREFIX)
        ) {
          continue;
        }
        try {
          const settings = await obsClient.getInputSettings(item.inputUuid, item.sourceName);
          const url = settings.inputSettings?.url ?? "";
          if (url.startsWith(`${origin}/`) || item.sourceName?.startsWith(BROWSER_TITLE_PREFIX)) {
            covered = true;
            break;
          }
        } catch {}
      }
      if (!covered) {
        const id = `obs:${scene.sceneUuid}`;
        if (!ignoredAdds.has(id)) {
          missing.push({ kind: "obs", id, label: scene.sceneName, url: expected });
        }
      }
    }
    updateMissing("obs", missing);
  } catch {}
}

function scanVmixOnlyNeeded(inputs) {
  if (!hubConfig.origin) return;
  const origin = normalizeUrl(hubConfig.origin);
  const missing = [];
  for (const input of inputs) {
    if (input.type === "Browser") continue;
    const expectedTitle = `${BROWSER_TITLE_PREFIX}${input.number}`;
    const exists = inputs.some(
      (i) => i.type === "Browser" && i.title === expectedTitle
    );
    if (!exists) {
      const id = `vmix:${input.key}`;
      if (!ignoredAdds.has(id)) {
        missing.push({
          kind: "vmix",
          id,
          label: `${input.title} (#${input.number})`,
          url: `${origin}/${input.number}`,
        });
      }
    }
  }
  updateMissing("vmix", missing);
}

// ---------------------------------------------------------------------------
// Adding browser sources (only after user approval)
// ---------------------------------------------------------------------------
async function findObsInputByName(name) {
  // GetInputList occasionally returns stale/empty results right after a create;
  // retry a couple of times before giving up.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const inputs = await obsClient.getInputList();
      const match = inputs.find((s) => s.inputName === name);
      if (match) return match;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

async function ensureObsInput(inputName, url, sceneName) {
  // Reuse an existing input if one already exists (OBS inputs are global across
  // scenes) — otherwise create it. If creation fails because a source with that
  // name appeared in the meantime, fall back to reusing it.
  const existing = await findObsInputByName(inputName);
  if (existing) {
    try {
      await obsClient.sendRequest("SetInputSettings", {
        inputUuid: existing.inputUuid,
        inputSettings: { url },
        overlay: true,
      });
    } catch {}
    return existing.inputUuid;
  }
  try {
    const created = await obsClient.createInput(inputName, "browser_source", {
      url,
      width: 1920,
      height: 1080,
    }, sceneName);
    return created;
  } catch (err) {
    const again = await findObsInputByName(inputName);
    if (again) {
      try {
        await obsClient.sendRequest("SetInputSettings", {
          inputUuid: again.inputUuid,
          inputSettings: { url },
          overlay: true,
        });
      } catch {}
      return again.inputUuid;
    }
    throw err;
  }
}

async function addObsBrowser(item) {
  const i = parseInt(/(\d+)$/.exec(item.url)?.[1] ?? "1", 10) || 1;
  const inputName = `${BROWSER_TITLE_PREFIX}${i}`;

  // Resolve the scene by the UUID embedded in the item id (obs:<uuid>), falling back to label
  const uuid = item.id.startsWith("obs:") ? item.id.slice(4) : null;
  let scene = obsState.scenes.find((s) => s.sceneUuid === uuid || s.sceneName === item.label);
  if (!scene) {
    await refreshObsState();
    scene = obsState.scenes.find((s) => s.sceneUuid === uuid || s.sceneName === item.label);
  }
  if (!scene) throw new Error(`Scene "${item.label}" not found in OBS`);

  const inputUuid = await ensureObsInput(inputName, item.url, scene.sceneName);

  // Verify the scene item exists; create it manually if not
  const items = await obsClient.getSceneItemList(scene.sceneName);
  const added = items.some((si) => si.sourceName === inputName || si.inputName === inputName);
  if (!added) {
    const itemId = await obsClient.createSceneItem(scene.sceneName, inputName);
    await obsClient.setSceneItemIndex(scene.sceneName, itemId, 99999);
  }
  return inputUuid;
}

async function addVmixBrowser(item) {
  const n = parseInt(/(\d+)$/.exec(item.url)?.[1] ?? "1", 10) || 1;
  const title = `${BROWSER_TITLE_PREFIX}${n}`;
  const qs = encodeURIComponent(item.url);
  const res = await fetch(`${VMIX_URL}/?Function=AddInput&Input=Browser&Title=${encodeURIComponent(title)}&Value=${qs}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`vMix AddInput failed (${res.status})`);
  return title;
}

async function processApproval(items) {
  const results = [];
  for (const item of items) {
    try {
      if (item.kind === "obs") {
        await addObsBrowser(item);
      } else if (item.kind === "vmix") {
        await addVmixBrowser(item);
      }
      ignoredAdds.add(item.id);
      results.push({ kind: item.kind, id: item.id, ok: true });
      io.emit("browser:added", { id: item.id, ok: true });
    } catch (err) {
      results.push({ kind: item.kind, id: item.id, ok: false, error: err.message });
      io.emit("browser:added", { id: item.id, ok: false, error: err.message });
    }
  }
  refreshMissingFromScans();
  io.emit("browser:processed", results);
}

function refreshMissingFromScans() {
  // Re-scan so successfully added sources drop out, failures (still absent) stay visible
  if (obsClient?.isConnected && obsState.scenes.length) {
    scanObsNeeded(obsState.scenes);
  }
  if (vmixState.inputs.length) {
    scanVmixOnlyNeeded(vmixState.inputs);
  }
}

// ---------------------------------------------------------------------------
// Socket wiring
// ---------------------------------------------------------------------------
io.on("connection", (socket) => {
  socket.emit("state:update", relayState);
  if (alertData) socket.emit("data:update", alertData);
  socket.emit("view:update", viewHub.snapshot());
  socket.emit("graphics:update", graphicsDesk.snapshot());
  socket.emit("scene:rules", sceneRulesPayload());
  socket.on("scene-rules:get", (respond) => {
    if (typeof respond === "function") respond(sceneRulesPayload());
  });
  // /controls' scene rule editor (the operator): one scene's rule, or null for its default.
  socket.on("scene-rules:set", (msg, respond) => {
    const r = setSceneRule(String(msg?.scene ?? ""), msg?.rule ?? null);
    if (typeof respond === "function") respond(r.ok ? { ok: true, ...sceneRulesPayload() } : r);
  });
  socket.on("graphics:get", (respond) => {
    if (typeof respond === "function") respond(graphicsDesk.snapshot());
  });
  // The radar pages report the place labels on their map: the places map-follow and radar_view may name.
  socket.on("radar:places", (list) => {
    viewHub.reportPlaces(list);
  });
  // Split View and Outlook report what they drew (panels and their rects, the map's view), for the crew and crew_point.
  socket.on("split:rendered", (v) => {
    viewHub.reportRendered("split", v);
  });
  socket.on("outlook:rendered", (v) => {
    viewHub.reportRendered("outlook", v);
  });
  // The full-frame radar reports the product it drew (or that it fell back to the composite, and why).
  socket.on("radar:rendered", (v) => {
    viewHub.reportRendered("radar", v);
  });
  socket.emit("vmix:state", vmixState);
  socket.emit("obs:state", obsState);
  socket.emit("browser:needed", missingBrowsers);
  // Send current frozen state to each new default-namespace connection (fix #8)
  socket.emit("agent:frozen", agentFrozen);

  socket.emit("agent:status", agentStatusPayload());

  // --- Voice: the /voice browser source and the local operator ---
  socket.on("voice:played", ({ id, seq } = {}) => {
    voicePlayWaiters.get(`${id}:${seq}`)?.();
  });
  socket.on("voice:level", ({ speaker, level } = {}) => {
    voiceService.level(speaker, level);
  });
  socket.on("voice:get-status", (respond) => {
    if (typeof respond === "function") respond(voiceStatusPayload());
  });
  socket.on("voice:set-on-air", (speaker, respond) => {
    if (speaker !== null && !SPEAKERS.includes(speaker)) {
      if (typeof respond === "function") respond({ ok: false, error: "unknown speaker" });
      return;
    }
    voiceOnAir = speaker;
    io.emit("voice.onAir", { speaker: voiceOnAir });
    agentNs.emit("agent.event", { type: "voice.onAir", speaker: voiceOnAir });
    if (typeof respond === "function") respond({ ok: true, onAir: voiceOnAir });
  });

  // Local operator: stop the line on air now and clear the queue (/controls
  // emergency button). Same as the admin command voice.stop, on the default
  // namespace like the other local operator controls (agent:freeze).
  socket.on("voice:stop-all", (respond) => {
    const r = { ...voiceService.stop(), ok: true };
    if (typeof respond === "function") respond(r);
  });

  socket.on("agent:freeze", (frozen) => {
    // Local human operator kill switch on the default namespace (fix #8)
    agentFrozen = !!frozen;
    io.emit("agent:frozen", agentFrozen);
    broadcastAgentStatus();
  });

  // Local operator UI (Settings) toggles Agent Mode on the default namespace.
  // /agent keeps its own admin-only handler.
  socket.on("agent:set-enabled", (enabled, respond) => {
    agentMode = !!enabled;
    broadcastAgentStatus();
    io.emit("agent:frozen", agentFrozen);
    if (typeof respond === "function") respond({ ok: true, ...agentStatusPayload() });
  });

  // Read-only status for the local operator UI (no key required)
  socket.on("agent:get-status", (respond) => {
    const payload = agentStatusPayload();
    socket.emit("agent:status", payload);
    if (typeof respond === "function") respond(payload);
  });

  // Local operator UI sets the webhook callback URL
  socket.on("agent:set-callback-url", (url, respond) => {
    const check = normalizeCallbackUrl(url);
    if (!check.ok) {
      if (typeof respond === "function") respond({ ok: false, error: check.error });
      return;
    }
    agentCallbackUrl = check.url;
    broadcastAgentStatus();
    if (typeof respond === "function") respond({ ok: true, ...agentStatusPayload() });
  });

  // Test an OBS connection using the hub's env credentials (OBS_PASSWORD).
  // The browser may pass a URL to test; the password never leaves the hub.
  socket.on("obs:test", async (opts, respond) => {
    if (typeof opts === "function") {
      respond = opts;
      opts = {};
    }
    const url = (opts && typeof opts.url === "string" && opts.url) || hubConfig.obsUrl;
    const client = new ObsClient(url, hubConfig.obsPassword);
    let result;
    try {
      await client.connect();
      result = { ok: true, url };
    } catch (err) {
      result = { ok: false, url, error: err?.message ?? "Connection failed" };
    } finally {
      client.disconnect();
    }
    if (typeof respond === "function") respond(result);
  });

  socket.on("state:update", (newState) => {
    // A null / non-object state falls back to the hub's default state so
    // agent commands always have tabs to work with.
    if (!newState || typeof newState !== "object") {
      relayState = cloneDefaultState();
      tabExplicitOff.clear();
      return;
    }
    // Merged against the state this browser was based on (lib/hub-state.mjs): a page's older
    // copy never overwrites what an agent or the hub changed since.
    const m = mergeBrowserState(relayState, newState, (rev) => stateHistory.get(rev) ?? null);
    if (m.mode !== "current") console.log(`[state] browser update ${m.mode} (based on rev ${newState.hubRev ?? "none"}, hub at ${stateRev})`);
    const prevState = relayState;
    relayState = m.state;
    // A manual toggle that undoes the program scene's rules is refused (put back) with the reason.
    if (!isEmptyHubState(prevState)) {
      const ctx = sceneRuleContext();
      if (ctx.rule) {
        const onIn = (st) => new Set((st?.live ?? []).filter((o) => o.enabled !== false).map((o) => o.id));
        const a = onIn(prevState);
        const b = onIn(relayState);
        const schema = getOverlaySchema();
        for (const r of ctx.resolved) {
          if (a.has(r.id) && !b.has(r.id)) noteRuleRefusal("operator", ctx.scene, `overlay ${r.id} off`, ruleProblem(ctx.scene, ctx.rule, ctx.resolved, { id: r.id, on: false }, schema));
          else if (b.has(r.id) && r.locked.length) {
            const pa = prevState.liveOverlayProps?.[r.id] ?? {};
            const pb = relayState.liveOverlayProps?.[r.id] ?? {};
            const changed = Object.fromEntries(r.locked.filter((k) => JSON.stringify(pa[k]) !== JSON.stringify(pb[k])).map((k) => [k, pb[k]]));
            const why = Object.keys(changed).length ? ruleProblem(ctx.scene, ctx.rule, ctx.resolved, { id: r.id, props: changed }, schema) : null;
            if (why) noteRuleRefusal("operator", ctx.scene, `overlay ${r.id} props`, why);
          }
        }
        for (const id of forbiddenIds(ctx.rule, schema)) if (!a.has(id) && b.has(id)) noteRuleRefusal("operator", ctx.scene, `overlay ${id} on`, ruleProblem(ctx.scene, ctx.rule, ctx.resolved, { id, on: true }, schema));
      }
    }
    applySceneRules({ reason: "browser", publish: false });
    publishState();
  });
  // A page reports what it drew (app/[inputNumber], /streamout): the on-air state's "rendered".
  socket.on("render:report", (r) => {
    if (!r || typeof r !== "object") return;
    const rep = renderReport(r);
    renderReports.set(rep.path, { report: rep, at: Date.now() });
  });

  socket.on("config:update", (cfg) => {
    const prev = hubConfig;
    // obsPassword is read from env only; ignore browser-sent values (fix #5)
    hubConfig = {
      broadcastMode: cfg?.broadcastMode ?? prev.broadcastMode,
      obsUrl: cfg?.obsUrl || prev.obsUrl,
      obsPassword: prev.obsPassword,
      origin: cfg?.origin || prev.origin,
    };
    if (hubConfig.obsUrl !== prev.obsUrl || hubConfig.obsPassword !== prev.obsPassword) {
      connectObsAndSync();
    }
    if (hubConfig.origin !== prev.origin) {
      lastVmixJson = "";
      lastObsJson = "";
      refreshObsState();
      if (vmixState.connected) pollVmix();
    }
    socket.emit("config:ack", { ok: true });
  });

  socket.on("browser:approve", ({ items } = {}) => {
    if (Array.isArray(items) && items.length) processApproval(items);
  });

  socket.on("browser:dismiss", ({ items } = {}) => {
    if (!Array.isArray(items)) return;
    for (const item of items) ignoredAdds.add(item.id);
    for (const item of items) {
      if (item.kind === "obs") obsMissing = obsMissing.filter((b) => b.id !== item.id);
      else vmixMissing = vmixMissing.filter((b) => b.id !== item.id);
    }
    updateMissing("obs", obsMissing);
    updateMissing("vmix", vmixMissing);
  });

  socket.on("refresh:overlays", async (respond) => {
    let result;
    try {
      result = await refreshOverlaySources();
    } catch (err) {
      result = { ok: false, error: err.message };
    }
    if (typeof respond === "function") respond(result);
  });

  socket.on("transition:preview-select", async ({ key, kind } = {}) => {
    try {
      // Select the clicked scene/input as the "next" source in the broadcast software.
      // This must NOT touch the program/live output — only set the preview/bus target.
      if (kind === "obs") {
        if (!obsClient?.isConnected) return;
        const scene = obsState.scenes.find((s) => s.sceneUuid === key);
        if (scene) {
          try {
            await obsClient.setCurrentPreviewScene(scene.sceneName);
            refreshObsState();
          } catch {
            // Studio mode is off — nothing to preview yet; the cut happens on transition:go.
          }
        }
      } else if (kind === "vmix") {
        const input = vmixState.inputs.find((i) => i.key === key);
        if (input) {
          await vmixSetPreviewInput(input.key);
          pollVmix();
        }
      }
    } catch {}
  });

  socket.on("transition:go", async ({ key, kind } = {}) => {
    try {
      // Run the default/current transition to the selected next source
      if (kind === "obs") {
        if (!obsClient?.isConnected) return;
        const scene = obsState.scenes.find((s) => s.sceneUuid === key);
        if (!scene) return;
        const programName = obsState.programSceneName;
        const wantsSameAsProgram = programName === scene.sceneName;
        if (!wantsSameAsProgram) {
          try {
            await obsClient.setCurrentPreviewScene(scene.sceneName);
            await obsClient.triggerStudioModeTransition();
          } catch {
            await obsClient.setCurrentProgramScene(scene.sceneName);
          }
          refreshObsState();
        }
      } else if (kind === "vmix") {
        const input = vmixState.inputs.find((i) => i.key === key);
        if (input && input.number !== vmixState.activeInputNumber) {
          await vmixTransition(input.key);
          pollVmix();
        }
      }
    } catch {}
  });
});

// ---------------------------------------------------------------------------
// Agent Socket.io namespace — for realtime events back to agents
// ---------------------------------------------------------------------------
const agentNs = io.of("/agent");

// Agent namespace auth middleware (fix #7)
agentNs.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!AGENT_API_KEY && !AGENT_ADMIN_KEY) {
    return next(new Error("Agent mode is not enabled on the hub"));
  }
  if (token === AGENT_API_KEY || token === AGENT_ADMIN_KEY) {
    return next();
  }
  return next(new Error("Invalid agent token"));
});

agentNs.on("connection", (socket) => {
  socket.join("agent");

  socket.on("agent:set-enabled", (enabled) => {
    // Only admin key may set agent mode (fix #7)
    const token = socket.handshake.auth?.token;
    if (token !== AGENT_ADMIN_KEY) {
      socket.emit("agent:error", { error: "Admin key required" });
      return;
    }
    agentMode = !!enabled;
    broadcastAgentStatus();
    // Also broadcast frozen state to all clients
    io.emit("agent:frozen", agentFrozen);
  });

  socket.on("agent:freeze", (frozen) => {
    // Only admin key may freeze (fix #7)
    const token = socket.handshake.auth?.token;
    if (token !== AGENT_ADMIN_KEY) {
      socket.emit("agent:error", { error: "Admin key required" });
      return;
    }
    agentFrozen = !!frozen;
    io.emit("agent:frozen", agentFrozen);
    broadcastAgentStatus();
  });

  socket.on("agent:get-status", () => {
    socket.emit("agent:status", agentStatusPayload());
  });
});

// ---------------------------------------------------------------------------
// /data namespace: the alert sync (scripts/alert-sync.mjs) publishes the data
// overlays' data here. Thin wrapper beside the operator UI and Agent Mode: it
// never touches relayState (visibility stays with the scene / operator).
// ---------------------------------------------------------------------------
const dataNs = io.of("/data");

function isLoopback(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

dataNs.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (ALERT_SYNC_KEY) {
    return token === ALERT_SYNC_KEY ? next() : next(new Error("Invalid data sync token"));
  }
  return isLoopback(socket.handshake.address) ? next() : next(new Error("Data sync is local-only (set ALERT_SYNC_KEY)"));
});

dataNs.on("connection", (socket) => {
  socket.on("data:publish", (data) => {
    if (!data || typeof data !== "object" || Array.isArray(data) || !data.status || !data.counter) return;
    alertData = data;
    alertDataAt = Date.now();
    io.emit("data:update", alertData);
    void viewHub.tick().catch(() => {});
    applySceneRules({ reason: "data" }); // a focused warning's fill follows the data (and comes off when it ends)
  });
  socket.on("data:alert.new", (evt) => {
    if (!evt || typeof evt !== "object" || !evt.id || !evt.event) return;
    const payload = { ...evt, type: "alert.new" };
    alertRegistry.ingest(payload);
    // A new warning: the full-screen graphic yields to it (lib/graphics/desk.mjs).
    if (/(Warning|Emergency)$/.test(String(evt.emergencyLabel ?? evt.event))) graphicsDesk.newWarning(evt);
    io.emit("alert.new", payload);
    agentNs.emit("agent.event", payload);
    postCallback("alert.new", payload);
  });
  // Alerts already in effect when the sync started: the registry (the speak guard's
  // fact sheets) holds them; nothing is announced or forwarded to the runner.
  socket.on("data:alert.known", (evt) => {
    if (!evt || typeof evt !== "object" || !evt.id || !evt.event) return;
    alertRegistry.ingest({ ...evt, type: "alert.known" });
  });
  // Updates to alerts in effect, for the show runner (docs/SHOW-RUNNER.md).
  // /agent only: browsers and the callback keep getting alert.new as before.
  socket.on("data:alert.update", (evt) => {
    if (!evt || typeof evt !== "object" || !evt.id || !evt.event) return;
    alertRegistry.ingest({ ...evt, type: "alert.update" });
    agentNs.emit("agent.event", { ...evt, type: "alert.update" });
  });
  // A warning or watch that was cancelled or expired (/agent only, for the show runner).
  socket.on("data:alert.end", (evt) => {
    if (!evt || typeof evt !== "object" || !evt.id || !evt.event) return;
    alertRegistry.ingest({ ...evt, type: "alert.end" });
    // A graphic citing an alert that ended is stale: it goes now.
    graphicsDesk.alertEnded(evt.id);
    agentNs.emit("agent.event", { ...evt, type: "alert.end" });
  });
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
pollVmix();
setInterval(pollVmix, VMIX_POLL_MS);
connectObsAndSync();
setInterval(() => {
  refreshObsState();
  io.emit("obs:event", { type: "__ping__", data: {} });
}, 5000);

// The runner owns the segment bank; relay its read-only status to the operator desk.
setInterval(async () => {
  if (!AGENT_API_KEY) return;
  try {
    const base = (process.env.SHOW_RUNNER_URL || "http://127.0.0.1:3003").replace(/\/$/, "");
    const response = await fetch(`${base}/status`, { headers: { authorization: `Bearer ${AGENT_API_KEY}` }, signal: AbortSignal.timeout(1500) });
    if (!response.ok) return;
    const status = await response.json();
    io.emit("runner:status", { bank: status.bank ?? { enabled: false, seconds: 0, lastWriteAt: null } });
  } catch {}
}, 2000);

// ---------------------------------------------------------------------------
// Agent HTTP routes
// ---------------------------------------------------------------------------
httpServer.on("request", async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  // --- GET /agent/status ---
  if (pathname === "/agent/status" && req.method === "GET") {
    const auth = checkAuth(req);
    if (!auth.ok) {
      res.writeHead(auth.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: auth.error }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(agentStatusPayload()));
    return;
  }

  // --- GET /agent/radar/snapshot/:view ---
  const radarSnapshotMatch = pathname.match(/^\/agent\/radar\/snapshot\/([^\/]+)$/);
  if (radarSnapshotMatch && req.method === "GET") {
    const auth = checkAuth(req);
    if (!auth.ok) {
      res.writeHead(auth.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: auth.error }));
      return;
    }
    const view = decodeURIComponent(radarSnapshotMatch[1]);
    const snap = radarSnapshots.get(view);
    if (!snap || !snap.image) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "No radar snapshot image for this view" }));
      return;
    }
    const ageMs = Date.now() - snap.capturedAt;
    if (ageMs > RADAR_SNAPSHOT_MAX_AGE_MS) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Radar snapshot is over 2 minutes old" }));
      return;
    }
    // image is a data URL: data:image/png;base64,...
    const match = snap.image.match(/^data:image\/([a-zA-Z]+);base64,(.*)$/);
    if (!match) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid snapshot image format" }));
      return;
    }
    const buffer = Buffer.from(match[2], "base64");
    res.writeHead(200, { "content-type": `image/${match[1]}` });
    res.end(buffer);
    return;
  }

  // --- POST /agent/command ---
  if (pathname === "/agent/command" && req.method === "POST") {
    const auth = checkAuth(req);
    if (!auth.ok) {
      res.writeHead(auth.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: auth.error }));
      return;
    }
    if (!agentMode) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Agent mode is disabled (enable it in Settings)" }));
      return;
    }
    if (agentFrozen) {
      res.writeHead(423, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Agent mode is frozen (kill switch active)" }));
      return;
    }

    let body;
    try {
      body = await new Promise((resolve, reject) => {
        let data = "";
        req.on("data", (chunk) => (data += chunk));
        req.on("end", () => resolve(data ? JSON.parse(data) : {}));
        req.on("error", reject);
      });
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON body" }));
      return;
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Body must be a JSON object" }));
      return;
    }

    const { command, args = {}, idempotencyKey } = body;

    // Idempotency check
    const cached = idempotencyCheck(idempotencyKey);
    if (cached) {
      res.writeHead(cached.status, { "content-type": "application/json" });
      res.end(JSON.stringify(cached.result));
      return;
    }

    // Rate limit
    const rl = rateLimitCheck(command, auth.role);
    if (!rl.ok) {
      const result = { ok: false, error: "Rate limited", retryAfterMs: rl.retryAfterMs };
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }

    // Execute command (pass role from auth)
    let result;
    let status;
    try {
      result = await handleAgentCommand(command, args, auth.role);
      status = result?.ok === false ? (result.status ?? 400) : 200;
    } catch (err) {
      result = { ok: false, error: err?.message ?? String(err) };
      status = 500;
    }
    const ok = status === 200;
    const { status: _ignored, ...resultBody } = result || {};

    const response = { ...resultBody, ok, command };
    idempotencyStore(idempotencyKey, response, status);

    auditLog(command, args, response, ok);

    // Post callback event
    if (agentCallbackUrl) {
      postCallback("agent.command", { command, args, result: response, ok });
    }

    // Emit on /agent namespace (fix #6: use agentNs.emit, not io.to("agent").emit)
    agentNs.emit("agent.command", { command, args, result: response, ok });

    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
    return;
  }

  // Fallback: let socket.io handle other requests (upgrade, etc.)
  // socket.io handles its own paths; we don't intercept them.
});

httpServer.listen(PORT, () => {
  console.log(`[socket] Hub running on port ${PORT}`);
});
