#!/usr/bin/env node
// Derecho show runner (docs/SHOW-RUNNER.md). Started by `npm run dev` and
// `npm run dev:replay`; SHOW_RUNNER=off disables it.
//
// - Listens to the hub's /agent namespace for alert.new / alert.update and
//   wakes the presenter on air through eve's session API (warnings: Cheif
//   only, with a handoff from Gale through the voice on-air state).
// - Serves POST /brief for the meteorologists' brief_presenter tool and
//   GET /status, on 127.0.0.1:$SHOW_RUNNER_PORT (3003), AGENT_API_KEY required.
//
// Env: AGENT_API_KEY (required), AGENT_ADMIN_KEY (needed for the handoff),
// SHOW_RUNNER_HUB_URL (http://localhost:$SOCKET_PORT), SHOW_RUNNER_PORT (3003),
// SHOW_RUNNER_HOST (127.0.0.1), SHOW_RUNNER_CHEIF_URL (http://127.0.0.1:2101),
// SHOW_RUNNER_GALE_URL (http://127.0.0.1:2102), SHOW_RUNNER_MERGE_MS (1500),
// SHOW_RUNNER_QUEUE_CAP (20), SHOW_RUNNER_QUEUE_TTL_SECONDS (600),
// SHOW_RUNNER_DEDUPE_HOURS (12),
// SHOW_RUNNER_HANDBACK (on), SHOW_RUNNER_HANDBACK_SECONDS (3),
// SHOW_RUNNER_BRIDGES (on), SHOW_RUNNER_STALL_SECONDS (25), SHOW_RUNNER_TURN_TIMEOUT_SECONDS (45),
// SHOW_RUNNER_SILENCE_LOG_SECONDS (5), SHOW_RUNNER_LOOKAHEAD (on), SHOW_RUNNER_LOOKAHEAD_SECONDS (40),
// SHOW_RUNNER_CUE_TIMEOUT_SECONDS (60), SHOW_RUNNER_BRIDGE_POOL (on), SHOW_RUNNER_BRIDGE_AT_SECONDS (3),
// SHOW_RUNNER_BRIDGE_NO_REPEAT_MINUTES (5), SHOW_RUNNER_MS_PER_WORD (400), SHOW_RUNNER_POLL_MS (500)
// (continuous talk and handoffs without dead air, docs/SHOW-RUNNER.md),
// SHOW_RUNNER_GALE_SEGMENTS (on), SHOW_RUNNER_GALE_SEGMENT_SECONDS (60),
// SHOW_RUNNER_ASK_METEOROLOGIST (on), SHOW_RUNNER_GALE_MET_URL (http://127.0.0.1:2104),
// SHOW_RUNNER_ASK_CAMERA_SCOUT (on), SHOW_RUNNER_CAMERA_SCOUT_URL (http://127.0.0.1:2105);
// camera-scout is asked once per warning unless camera auto-approval is off (CAMERAS_AUTO / Settings).
// SHOW_RUNNER_FILLERS (on), SHOW_RUNNER_FILLER_SEVERE_SECONDS (20), SHOW_RUNNER_FILLER_QUIET_SECONDS (45),
// SHOW_RUNNER_FILLER_STOP_HOLD_SECONDS (300), SHOW_RUNNER_APP_URL (http://localhost:3001, SPC's next risk day);
// SHOW_RUNNER_STATE_FILE (.show-runner-state.json in the repo root, gitignored) keeps what was
// announced and which ends were handled across restarts; SHOW_RUNNER_STATE=off keeps it in memory only.

import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { createShowRunner } from "../lib/show-runner/runner.mjs";
import { createEveLink } from "../lib/show-runner/eve-client.mjs";
import { connectRunnerHub, hubCommand, hubUrlFromEnv } from "../lib/show-runner/hub.mjs";
import { autoState } from "../lib/cameras/auto.mjs";
import { createFileStateStore } from "../lib/show-runner/state-store.mjs";
import { createSegmentBank, createSegmentFileStore } from "../lib/show-runner/segment-bank.mjs";

const env = process.env;
const log = (m) => console.log(m);
const num = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

if ((env.SHOW_RUNNER || "").toLowerCase() === "off") {
  log("[runner] SHOW_RUNNER=off: show runner not started");
  setInterval(() => {}, 1 << 30); // stay alive quietly for `concurrently`
} else if (!env.AGENT_API_KEY) {
  log("[runner] AGENT_API_KEY is not set: the show runner needs Agent Mode. Not started.");
  setInterval(() => {}, 1 << 30);
} else {
  const hubUrl = hubUrlFromEnv(env);
  const port = num(env.SHOW_RUNNER_PORT, 3003);
  const host = env.SHOW_RUNNER_HOST || "127.0.0.1";
  const eve = {
    cheif: createEveLink({ name: "cheif-presenter", url: env.SHOW_RUNNER_CHEIF_URL || "http://127.0.0.1:2101", log }),
    gale: createEveLink({ name: "gale-presenter", url: env.SHOW_RUNNER_GALE_URL || "http://127.0.0.1:2102", log }),
  };

  const metUrl = env.SHOW_RUNNER_GALE_MET_URL || "http://127.0.0.1:2104";
  const meteorologists = (env.SHOW_RUNNER_ASK_METEOROLOGIST || "on").toLowerCase() === "off" ? {} : { gale: createEveLink({ name: "gale-meteorologist", url: metUrl, log }) };
  const scoutUrl = env.SHOW_RUNNER_CAMERA_SCOUT_URL || "http://127.0.0.1:2105";
  const cameraScout = (env.SHOW_RUNNER_ASK_CAMERA_SCOUT || "on").toLowerCase() === "off" ? undefined : createEveLink({ name: "camera-scout", url: scoutUrl, log });
  const stateOff = (env.SHOW_RUNNER_STATE || "on").toLowerCase() === "off";
  const stateFile = resolve(env.SHOW_RUNNER_STATE_FILE || join(dirname(fileURLToPath(import.meta.url)), "..", ".show-runner-state.json"));
  const store = stateOff ? undefined : createFileStateStore({ file: stateFile, log });
  const bankOn = (env.SEGMENT_BANK || "on").toLowerCase() !== "off";
  const segmentStore = createSegmentFileStore(resolve(env.SEGMENT_BANK_FILE || join(dirname(fileURLToPath(import.meta.url)), "..", ".segment-bank.json")));
  const segmentBank = bankOn ? createSegmentBank({ store: segmentStore, onLog: log, targetSeconds: num(env.BANK_TARGET_SECONDS, 480), minSeconds: num(env.BANK_MIN_SECONDS, 120) }) : null;
  if (segmentBank) void segmentStore.load().then((items) => { segmentBank.load(items); log(`[bank] restored ${segmentBank.list().length} segment(s), ${Math.round(segmentBank.seconds())}s`); }).catch((e) => log(`[bank] state load failed: ${e.message}`));
  log(stateOff ? "[runner] SHOW_RUNNER_STATE=off: announcements are kept in memory only" : `[runner] state file ${stateFile}`);
  const runner = createShowRunner({
    eve,
    segmentBank,
    log,
    store,
    meteorologists,
    cameraScout,
    camerasAuto: () => autoState({ env }).enabled,
    handback: (env.SHOW_RUNNER_HANDBACK || "on").toLowerCase() !== "off",
    segments: (env.SHOW_RUNNER_GALE_SEGMENTS || "on").toLowerCase() !== "off",
    handbackMs: num(env.SHOW_RUNNER_HANDBACK_SECONDS, 3) * 1000,
    // Handoffs without dead air (docs/SHOW-RUNNER.md): bridge lines, stalled turns, silence log.
    bridges: (env.SHOW_RUNNER_BRIDGES || "on").toLowerCase() !== "off",
    stallMs: num(env.SHOW_RUNNER_STALL_SECONDS, 25) * 1000,
    turnTimeoutMs: num(env.SHOW_RUNNER_TURN_TIMEOUT_SECONDS, 45) * 1000,
    silenceLogMs: num(env.SHOW_RUNNER_SILENCE_LOG_SECONDS, 5) * 1000,
    // Continuous talk (docs/SHOW-RUNNER.md): look-ahead cues and the instant bridge pool.
    lookahead: (env.SHOW_RUNNER_LOOKAHEAD || "on").toLowerCase() !== "off",
    lookaheadMs: num(env.SHOW_RUNNER_LOOKAHEAD_SECONDS, 40) * 1000,
    cueTimeoutMs: num(env.SHOW_RUNNER_CUE_TIMEOUT_SECONDS, 60) * 1000,
    bridgePool: (env.SHOW_RUNNER_BRIDGE_POOL || "on").toLowerCase() !== "off",
    bridgeAtMs: num(env.SHOW_RUNNER_BRIDGE_AT_SECONDS, 3) * 1000,
    bridgeNoRepeatMs: num(env.SHOW_RUNNER_BRIDGE_NO_REPEAT_MINUTES, 5) * 60_000,
    msPerWord: num(env.SHOW_RUNNER_MS_PER_WORD, 400),
    galeSegmentMs: num(env.SHOW_RUNNER_GALE_SEGMENT_SECONDS, 60) * 1000,
    // No dead air (docs/SHOW-RUNNER.md, "No dead air").
    fillers: (env.SHOW_RUNNER_FILLERS || "on").toLowerCase() !== "off",
    severeSilenceMs: num(env.SHOW_RUNNER_FILLER_SEVERE_SECONDS, 20) * 1000,
    quietSilenceMs: num(env.SHOW_RUNNER_FILLER_QUIET_SECONDS, 45) * 1000,
    fillerStopHoldMs: num(env.SHOW_RUNNER_FILLER_STOP_HOLD_SECONDS, 300) * 1000,
    // SPC's next risk day (Day 2/3 categorical, Slight or higher), from the app's Quiet Weather route. Live only.
    async nextRisk() {
      const base = (env.SHOW_RUNNER_APP_URL || "http://localhost:3001").replace(/\/$/, "");
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch(`${base}/api/scenes/next-risk`, { signal: ctl.signal });
        if (!r.ok) return null;
        const j = await r.json();
        if (!j?.ok || (j.status !== "risk" && j.status !== "none")) return null;
        const { ok: _ok, ...rest } = j;
        return rest;
      } catch {
        return null;
      } finally {
        clearTimeout(t);
      }
    },
    async hub(command, args, o = {}) {
      const k = o.admin ? env.AGENT_ADMIN_KEY : env.AGENT_API_KEY;
      return hubCommand({ url: hubUrl, key: k, command, args });
    },
    mergeMs: num(env.SHOW_RUNNER_MERGE_MS, 1500),
    // Scene policy (lib/show-runner/scene-policy.mjs).
    scenePolicy: (env.SCENE_POLICY || "on").toLowerCase() === "off" ? "off" : "on",
    sceneMinSeconds: num(env.SCENE_MIN_SECONDS, 20),
    // Shot plans, map-follow and the visual cadence (lib/show-runner/director.mjs); SHOT_PLANS=off turns them off.
    director: (env.SHOT_PLANS || "on").toLowerCase() === "off" ? "off" : "on",
    pointTab: env.RUNNER_POINT_TAB || "red",
    // Locked sequences (lib/voice/service.mjs speakSequence): handoffs and handbacks as one sequence; off = the old front lines.
    sequences: (env.SHOW_RUNNER_SEQUENCES || "on").toLowerCase() !== "off",
    reentryMs: num(env.SHOW_RUNNER_REENTRY_SECONDS, 12) * 1000,
    queueCap: num(env.SHOW_RUNNER_QUEUE_CAP, 20),
    queueTtlMs: num(env.SHOW_RUNNER_QUEUE_TTL_SECONDS, 600) * 1000,
    dedupeTtlMs: num(env.SHOW_RUNNER_DEDUPE_HOURS, 12) * 3600_000,
    async switchOnAir(speaker) {
      // Cheif for a warning; Gale when Cheif's queue is empty (handback).
      if (!env.AGENT_ADMIN_KEY) return { ok: false, error: "AGENT_ADMIN_KEY is not set (voice.onAir is admin-only)" };
      const r = await hubCommand({ url: hubUrl, key: env.AGENT_ADMIN_KEY, command: "voice.onAir", args: { speaker } });
      return r.ok ? { ok: true, onAir: r.body.onAir } : { ok: false, error: `${r.status} ${r.body?.error ?? ""}`.trim() };
    },
  });

  const hub = connectRunnerHub({
    url: hubUrl,
    key: env.AGENT_API_KEY,
    log,
    onEvent: (e) => runner.onAlertEvent(e),
    onOnAir: (s) => runner.setOnAir(s),
    onStatus: (s) => runner.setFrozen(!!s?.frozen),
    // After a (re)start or reconnect: line the saved state up with what the hub holds.
    onConnect: () => void runner.reconcile(),
  });

  // 500 ms: the bridge pool must see the buffer run low within a second (continuous talk). A tick
  // still running when the next is due is skipped, never stacked.
  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    void runner.tick().finally(() => (ticking = false));
  }, num(env.SHOW_RUNNER_POLL_MS, 500));

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const auth = req.headers.authorization || "";
    const tok = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (tok !== env.AGENT_API_KEY && !(env.AGENT_ADMIN_KEY && tok === env.AGENT_ADMIN_KEY)) return send(401, { ok: false, error: "Missing or invalid key" });
    const url = new URL(req.url, `http://${host}`);
    if (req.method === "GET" && url.pathname === "/status") return send(200, { ok: true, ...runner.status() });
    if (req.method === "POST" && url.pathname === "/segment") {
      if (!segmentBank) return send(503, { ok: false, error: "Segment bank is off" });
      let body;
      try { body = await new Promise((resolve, reject) => { let d = ""; req.on("data", (c) => { d += c; if (d.length > 16_000_000) reject(new Error("too large")); }); req.on("end", () => resolve(d ? JSON.parse(d) : {})); req.on("error", reject); }); }
      catch { return send(400, { ok: false, error: "Invalid JSON body" }); }
      try { const segment = segmentBank.add(body); return send(200, { ok: true, id: segment.id, bankSeconds: segmentBank.seconds(segment.mode) }); }
      catch (e) { return send(400, { ok: false, error: e.message }); }
    }
    if (req.method === "GET" && url.pathname === "/briefings/latest") {
      const p = url.searchParams.get("presenter");
      if (p !== "cheif" && p !== "gale") return send(400, { ok: false, error: "presenter must be cheif or gale" });
      return send(200, { ok: true, presenter: p, briefing: runner.latestBriefing(p) });
    }
    if (req.method === "POST" && url.pathname === "/brief") {
      let body;
      try {
        body = await new Promise((resolve, reject) => {
          let d = "";
          req.on("data", (c) => {
            d += c;
            if (d.length > 64_000) reject(new Error("too large"));
          });
          req.on("end", () => resolve(d ? JSON.parse(d) : {}));
          req.on("error", reject);
        });
      } catch {
        return send(400, { ok: false, error: "Invalid JSON body" });
      }
      const r = await runner.brief(body ?? {});
      return send(r.ok ? 200 : r.status ?? 400, r);
    }
    send(404, { ok: false, error: "Not found" });
  });
  server.listen(port, host, () => log(`[runner] show runner on http://${host}:${port} (hub ${hubUrl}; cheif ${eve.cheif.url}, gale ${eve.gale.url})`));

  const shutdown = () => {
    clearInterval(timer);
    hub.close();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
