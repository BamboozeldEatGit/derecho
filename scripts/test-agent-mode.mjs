#!/usr/bin/env node
// Agent Mode integration test for the hub (socket-server.mjs).
//
// Starts a throwaway overlay-schema server and the hub on free ports, then
// exercises auth, the Settings-style toggle on the default namespace, status
// codes, the /agent socket auth, freeze, rate limiting, idempotency, seeded
// preview tabs, tab.go event ordering and the tab.go neutral/explicit rule. Exits non-zero on any failure and
// always kills the hub.
//
// Usage: npm run test:agent

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { io as ioClient } from "socket.io-client";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const AGENT_KEY = "k";
const ADMIN_KEY = "a";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
// Mock Next.js app: serves /api/overlays/schema and records callback POSTs
// ---------------------------------------------------------------------------
const SCHEMA = {
  overlays: [
    {
      id: "Test A",
      name: "Test A",
      animation: { enter: 50, leave: 50 },
      props: [
        { key: "title", type: "string", default: "" },
        { key: "count", type: "number", default: 0, min: 0, max: 10 },
      ],
    },
    {
      id: "Test B",
      name: "Test B",
      animation: { enter: 50, leave: 50 },
      props: [{ key: "visible", type: "boolean", default: true }],
    },
  ],
};
const callbacks = [];
const mock = createServer((req, res) => {
  if (req.url === "/api/overlays/schema") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(SCHEMA));
    return;
  }
  if (req.url === "/cb" && req.method === "POST") {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        callbacks.push(JSON.parse(data));
      } catch {}
      res.writeHead(204);
      res.end();
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

let hub = null;
let hubExited = false;
let hubOutput = "";
const sockets = [];

async function cleanup() {
  for (const s of sockets) {
    try { s.close(); } catch {}
  }
  if (hub && !hubExited) {
    hub.kill("SIGTERM");
    await Promise.race([new Promise((r) => hub.once("exit", r)), sleep(2000)]);
    if (!hubExited) hub.kill("SIGKILL");
  }
  await new Promise((r) => mock.close(() => r()));
}

async function main() {
  const mockPort = await freePort();
  await new Promise((r) => mock.listen(mockPort, "127.0.0.1", r));
  const hubPort = await freePort();
  const deadPort = await freePort(); // nothing listens here: OBS / vMix stay "down"
  const HUB = `http://127.0.0.1:${hubPort}`;

  console.log(`Starting hub on port ${hubPort} (schema mock on ${mockPort})`);
  hub = spawn(process.execPath, ["--env-file-if-exists=.env", "socket-server.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      SOCKET_PORT: String(hubPort),
      AGENT_API_KEY: AGENT_KEY,
      AGENT_ADMIN_KEY: ADMIN_KEY,
      AGENT_CALLBACK_URL: "",
      AGENT_ALLOWED_SCENES: "",
      AGENT_LIVE_PATCH_ALLOW: "{}",
      AGENT_MODE_ON_START: "off",
      NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${mockPort}`,
      OBS_URL: `ws://127.0.0.1:${deadPort}`,
      OBS_PASSWORD: "",
      VMIX_URL: `http://127.0.0.1:${deadPort}/api`,
      VOICE_MODE: "dry-run",
      VOICE_ON_AIR: "cheif",
      VOICE_DRY_RUN_MS_PER_WORD: "60",
      ELEVENLABS_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hub.stdout.on("data", (d) => (hubOutput += d));
  hub.stderr.on("data", (d) => (hubOutput += d));
  hub.on("exit", () => (hubExited = true));

  // Wait for the hub to listen
  const started = Date.now();
  while (!hubOutput.includes("Hub running") && !hubExited && Date.now() - started < 10000) {
    await sleep(100);
  }
  if (!hubOutput.includes("Hub running")) {
    throw new Error(`Hub did not start:\n${hubOutput}`);
  }

  const status = (headers = {}) =>
    fetch(`${HUB}/agent/status`, { headers }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const cmd = (key, command, args, idempotencyKey) =>
    fetch(`${HUB}/agent/command`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ command, ...(args ? { args } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) }),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));

  // /agent event listener (connected early so it sees every event)
  const events = [];
  const agentSock = ioClient(`${HUB}/agent`, { auth: { token: AGENT_KEY }, transports: ["websocket"], reconnection: false });
  sockets.push(agentSock);
  agentSock.on("agent.event", (e) => events.push({ ...e, at: Date.now() }));
  const agentConnected = await new Promise((resolve) => {
    agentSock.once("connect", () => resolve(true));
    agentSock.once("connect_error", () => resolve(false));
    setTimeout(() => resolve(false), 3000);
  });

  // -------------------------------------------------------------------------
  console.log("\nHub startup");
  await sleep(5000);
  check("hub stays up for 5 s", !hubExited, hubOutput);

  // -------------------------------------------------------------------------
  console.log("\nAuth");
  let r = await status({ authorization: `Bearer ${AGENT_KEY}` });
  check("GET /agent/status with agent key -> 200", r.status === 200, r);
  check("status reports agentMode off initially", r.body.agentMode === false, r.body);
  r = await status();
  check("GET /agent/status without header -> 401", r.status === 401, r);
  r = await status({ authorization: "Bearer wrong" });
  check("GET /agent/status with bad key -> 401", r.status === 401, r);

  // -------------------------------------------------------------------------
  console.log("\nAgent Mode off");
  r = await cmd(AGENT_KEY, "state.get");
  check("command while Agent Mode off -> 403", r.status === 403, r);
  r = await cmd(ADMIN_KEY, "state.get");
  check("command with admin key while Agent Mode off -> 403", r.status === 403, r);

  // -------------------------------------------------------------------------
  console.log("\n/agent socket auth");
  const tryConnect = (auth) =>
    new Promise((resolve) => {
      const s = ioClient(`${HUB}/agent`, { auth, transports: ["websocket"], reconnection: false });
      sockets.push(s);
      s.once("connect", () => { s.close(); resolve("connected"); });
      s.once("connect_error", (err) => { s.close(); resolve(`rejected: ${err.message}`); });
      setTimeout(() => resolve("timeout"), 3000);
    });
  let res = await tryConnect({});
  check("/agent without token rejected", res.startsWith("rejected"), res);
  res = await tryConnect({ token: "bad" });
  check("/agent with bad token rejected", res.startsWith("rejected"), res);
  check("/agent with agent key accepted", agentConnected === true);

  // Agent key on /agent cannot toggle Agent Mode
  const agentErr = await new Promise((resolve) => {
    agentSock.once("agent:error", (e) => resolve(e));
    agentSock.emit("agent:set-enabled", true);
    setTimeout(() => resolve(null), 1500);
  });
  check("/agent agent:set-enabled with agent key -> agent:error", !!agentErr, agentErr);
  r = await status({ authorization: `Bearer ${AGENT_KEY}` });
  check("Agent Mode still off after agent-key toggle attempt", r.body.agentMode === false, r.body);

  // -------------------------------------------------------------------------
  console.log("\nSettings-style toggle on default namespace (no key)");
  const ui = ioClient(HUB, { transports: ["websocket"], reconnection: false });
  sockets.push(ui);
  await new Promise((resolve, reject) => {
    ui.once("connect", resolve);
    ui.once("connect_error", reject);
  });
  const uiStatus = await ui.timeout(3000).emitWithAck("agent:get-status").catch((e) => ({ error: e.message }));
  check("default-namespace agent:get-status returns status", uiStatus && uiStatus.agentMode === false && uiStatus.agentApiKeySet === true, uiStatus);

  const statusBroadcast = new Promise((resolve) => {
    const onStatus = (s) => {
      if (s?.agentMode === true) {
        ui.off("agent:status", onStatus);
        resolve(s);
      }
    };
    ui.on("agent:status", onStatus);
    setTimeout(() => resolve(null), 3000);
  });
  ui.emit("agent:set-enabled", true);
  const broadcasted = await statusBroadcast;
  check("default namespace receives agent:status after enabling", !!broadcasted, broadcasted);
  r = await status({ authorization: `Bearer ${AGENT_KEY}` });
  check("Agent Mode enabled via default namespace", r.body.agentMode === true, r.body);

  // -------------------------------------------------------------------------
  console.log("\nStatus codes (Agent Mode on)");
  r = await cmd(AGENT_KEY, "overlays.list");
  check("overlays.list -> 200 with schema", r.status === 200 && r.body.ok === true && r.body.overlays?.length === 2, r);
  r = await cmd(AGENT_KEY, "obs.stopStream");
  check("obs.stopStream with agent key -> 403", r.status === 403, r);
  r = await cmd(ADMIN_KEY, "obs.stopStream");
  check("obs.stopStream with admin key, OBS down -> 503", r.status === 503, r);
  r = await cmd(AGENT_KEY, "obs.scene", { name: "Main" });
  check("obs.scene with OBS down -> 503", r.status === 503, r);
  r = await cmd(AGENT_KEY, "no.such.command");
  check("invalid command -> 400", r.status === 400 && r.body.ok === false, r);
  r = await cmd(AGENT_KEY, undefined);
  check("missing command -> 400", r.status === 400, r);
  await sleep(1100); // stay under 10 req/s
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "green" });
  check("tab.stage missing overlayId -> 400", r.status === 400, r);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "orange", overlayId: "Test A" });
  check("tab.stage unknown tab -> 400", r.status === 400, r);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "green", overlayId: "Nope" });
  check("tab.stage unknown overlayId -> 400", r.status === 400, r);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "green", overlayId: "Test A", props: { count: "abc" } });
  check("tab.stage bad prop type -> 400", r.status === 400, r);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "green", overlayId: "Test A", props: { nope: 1 } });
  check("tab.stage unknown prop key -> 400 (no crash)", r.status === 400, r);
  r = await cmd(AGENT_KEY, "hub:set-callback-url", { url: "http://example.com" });
  check("hub:set-callback-url with agent key -> 403", r.status === 403, r);
  const badJson = await fetch(`${HUB}/agent/command`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${AGENT_KEY}` },
    body: "null",
  });
  check("JSON null body -> 400 (no crash)", badJson.status === 400, badJson.status);
  check("hub still running after bad input", !hubExited, hubOutput);

  // -------------------------------------------------------------------------
  console.log("\nCallback URL from default namespace");
  let ack = await ui.timeout(3000).emitWithAck("agent:set-callback-url", "ftp://nope").catch((e) => ({ error: e.message }));
  check("invalid callback URL rejected", ack && ack.ok === false, ack);
  ack = await ui.timeout(3000).emitWithAck("agent:set-callback-url", `http://127.0.0.1:${mockPort}/cb`).catch((e) => ({ error: e.message }));
  check("callback URL set via default namespace", ack?.ok === true && ack.agentCallbackUrl === `http://127.0.0.1:${mockPort}/cb`, ack);

  // -------------------------------------------------------------------------
  console.log("\nFreeze (default namespace, no key)");
  await sleep(1100);
  const frozenSeen = new Promise((resolve) => {
    ui.once("agent:frozen", (f) => resolve(f));
    setTimeout(() => resolve(null), 3000);
  });
  ui.emit("agent:freeze", true);
  check("agent:frozen true broadcast", (await frozenSeen) === true);
  r = await cmd(AGENT_KEY, "state.get", undefined, "freeze-key-1");
  check("command while frozen -> 423", r.status === 423, r);
  r = await cmd(ADMIN_KEY, "obs.stopStream");
  check("admin command while frozen -> 423", r.status === 423, r);
  const unfrozen = new Promise((resolve) => {
    ui.once("agent:frozen", (f) => resolve(f));
    setTimeout(() => resolve(null), 3000);
  });
  ui.emit("agent:freeze", false);
  check("agent:frozen false broadcast", (await unfrozen) === false);
  r = await cmd(AGENT_KEY, "state.get", undefined, "freeze-key-1");
  check("423 not cached under idempotency key (retry -> 200)", r.status === 200 && r.body.ok === true, r);
  const r2 = await cmd(AGENT_KEY, "state.get", undefined, "freeze-key-1");
  check("successful result cached under idempotency key", r2.status === 200 && JSON.stringify(r2.body) === JSON.stringify(r.body), r2);

  // -------------------------------------------------------------------------
  console.log("\nRate limit");
  await sleep(1100);
  for (let i = 0; i < 10; i++) await cmd(AGENT_KEY, "overlays.list");
  r = await cmd(AGENT_KEY, "overlays.list", undefined, "burst-key-1");
  check("11th command within 1 s -> 429", r.status === 429 && typeof r.body.retryAfterMs === "number", r);
  await sleep(1100);
  r = await cmd(AGENT_KEY, "overlays.list", undefined, "burst-key-1");
  check("429 not cached under idempotency key (retry -> 200)", r.status === 200, r);
  // The show runner (admin key) has its own budget: its bursts never 429 below 40/s and never use the agents' 10.
  await sleep(1100);
  const adminBurst = [];
  for (let i = 0; i < 25; i++) adminBurst.push((await cmd(ADMIN_KEY, "overlays.list")).status);
  r = await cmd(AGENT_KEY, "overlays.list");
  check("admin key: 25 commands within 1 s all pass (own budget), and the agents' key still has its 10", adminBurst.every((s) => s === 200) && r.status === 200, adminBurst);
  for (let i = 0; i < 9; i++) await cmd(AGENT_KEY, "overlays.list");
  r = await cmd(AGENT_KEY, "overlays.list");
  check("the agents' key is still limited to 10 per second", r.status === 429, r);

  // -------------------------------------------------------------------------
  console.log("\nSeeded tabs + tab.stage / tab.go");
  await sleep(1100);
  r = await cmd(AGENT_KEY, "state.get");
  const tabIds = Object.keys(r.body.tabs || {});
  check("five seeded tabs (green, yellow, blue, purple, red)",
    ["green", "yellow", "blue", "purple", "red"].every((t) => tabIds.includes(t)) && tabIds.length === 5, tabIds);

  r = await cmd(AGENT_KEY, "tab.stage", { tab: "green", overlayId: "Test A", props: { title: "Hello", count: 3 } });
  check("tab.stage green / Test A -> 200", r.status === 200 && r.body.ok === true, r);
  let mark = events.length;
  r = await cmd(AGENT_KEY, "tab.go", { tab: "green", animate: false });
  check("tab.go green (animate:false) -> 200", r.status === 200 && r.body.ok === true, r);
  await sleep(300);
  let evs = events.slice(mark).map((e) => `${e.type}:${e.overlayId ?? e.tab}`);
  check("go green emits overlay.entered then transition.done",
    evs.indexOf("overlay.entered:Test A") !== -1 && evs.indexOf("transition.done:green") > evs.indexOf("overlay.entered:Test A"), evs);

  await sleep(2100); // 1 tab.go per 2 s
  // tab.go rule: an overlay the target tab does not mention stays on air as it is.
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "yellow", overlayId: "Test B", props: { visible: true } });
  check("tab.stage yellow / Test B -> 200", r.status === 200, r);
  mark = events.length;
  r = await cmd(AGENT_KEY, "tab.go", { tab: "yellow", animate: false });
  check("tab.go yellow (animate:false) -> 200", r.status === 200, r);
  check("neutral: tab.go yellow reports Test A kept", JSON.stringify(r.body.kept) === JSON.stringify(["Test A"]), r.body);
  r = await cmd(AGENT_KEY, "tab.go", { tab: "green", animate: false });
  check("second tab.go within 2 s -> 429", r.status === 429, r);
  await sleep(300);
  evs = events.slice(mark).map((e) => `${e.type}:${e.overlayId ?? e.tab}`);
  const iEnter = evs.indexOf("overlay.entered:Test B");
  const iDone = evs.indexOf("transition.done:yellow");
  check("animate:false emits overlay.entered then transition.done", iEnter !== -1 && iDone !== -1 && iEnter < iDone, evs);
  check("neutral: no overlay.left for Test A (yellow does not mention it)", !evs.includes("overlay.left:Test A"), evs);
  r = await cmd(AGENT_KEY, "state.get");
  let liveIds = (r.body.live || []).map((o) => o.id).sort();
  check("neutral: live is Test A + Test B after tab.go yellow", JSON.stringify(liveIds) === JSON.stringify(["Test A", "Test B"]), liveIds);
  check("neutral: Test A live props unchanged (title Hello, count 3)",
    r.body.liveOverlayProps?.["Test A"]?.title === "Hello" && r.body.liveOverlayProps?.["Test A"]?.count === 3, r.body.liveOverlayProps);

  // Explicit off: tab.stage with enabled:false makes the tab mention it.
  await sleep(2100);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "green", overlayId: "Test B", enabled: false });
  check("tab.stage green / Test B enabled:false -> 200", r.status === 200 && r.body.enabled === false, r);
  r = await cmd(AGENT_KEY, "state.get");
  check("state.get lists green explicitOff [Test B]", JSON.stringify(r.body.tabs?.green?.explicitOff) === JSON.stringify(["Test B"]), r.body.tabs?.green);
  mark = events.length;
  r = await cmd(AGENT_KEY, "tab.go", { tab: "green" });
  check("tab.go green (animated) -> 200", r.status === 200, r);
  check("explicit: tab.go green reports Test B off", JSON.stringify(r.body.off) === JSON.stringify(["Test B"]), r.body);
  await sleep(500);
  evs = events.slice(mark).map((e) => `${e.type}:${e.overlayId ?? e.tab}`);
  const aLeft = evs.indexOf("overlay.left:Test B");
  const aEnter = evs.indexOf("overlay.entered:Test A");
  const aDone = evs.indexOf("transition.done:green");
  check("animated: overlay.left and overlay.entered before transition.done",
    aLeft !== -1 && aEnter !== -1 && aDone > aLeft && aDone > aEnter, evs);
  r = await cmd(AGENT_KEY, "state.get");
  liveIds = (r.body.live || []).map((o) => o.id);
  check("explicit: only Test A live after green turns Test B off", JSON.stringify(liveIds) === JSON.stringify(["Test A"]), liveIds);
  check("callback URL received transition.done", callbacks.some((c) => c.type === "transition.done"), callbacks.map((c) => c.type));

  // A tab that only turns something off is a valid scene; a tab that mentions nothing is not.
  await sleep(2100);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "blue", overlayId: "Test A", enabled: false });
  check("tab.stage blue / Test A enabled:false -> 200", r.status === 200, r);
  r = await cmd(AGENT_KEY, "tab.go", { tab: "blue", animate: false });
  check("explicit-off-only tab.go blue -> 200 and Test A off", r.status === 200 && JSON.stringify(r.body.off) === JSON.stringify(["Test A"]), r);
  r = await cmd(AGENT_KEY, "state.get");
  check("nothing live after blue turns Test A off", (r.body.live || []).length === 0, r.body.live);
  r = await cmd(AGENT_KEY, "tab.clear", { tab: "blue" });
  check("tab.clear blue -> 200", r.status === 200, r);
  r = await cmd(AGENT_KEY, "state.get");
  check("tab.clear forgets blue's explicit offs", (r.body.tabs?.blue?.explicitOff || []).length === 0, r.body.tabs?.blue);
  await sleep(2100);
  r = await cmd(AGENT_KEY, "tab.go", { tab: "blue" });
  check("tab.go on a tab that mentions nothing -> 400", r.status === 400, r);


  // -------------------------------------------------------------------------
  console.log("\nGraphics follow their line (a take goes live when its line starts)");
  await sleep(2100);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "yellow", overlayId: "Test B" });
  check("tab.stage yellow / Test B -> 200", r.status === 200, r);
  const l1 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: "First line one two three four five six seven eight." });
  const l2 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: "Second line with the graphic.", takeTab: "yellow" });
  check("voice.speak with takeTab: the take waits for that line", l1.status === 200 && l2.status === 200 && l2.body.take?.deferred === true, l2.body);
  r = await cmd(AGENT_KEY, "state.get");
  check("the graphic is not live while the earlier line plays", !(r.body.live || []).some((o) => o.id === "Test B"), r.body.live);
  const tStart = Date.now();
  while (!events.some((e) => e.type === "voice.started" && e.id === l2.body.id) && Date.now() - tStart < 8000) await sleep(50);
  const startedAt = events.find((e) => e.type === "voice.started" && e.id === l2.body.id)?.at;
  await sleep(300);
  r = await cmd(AGENT_KEY, "state.get");
  const played = events.find((e) => e.type === "take.played" && e.lineId === l2.body.id);
  check("when the line starts, the tab is taken live", (r.body.live || []).some((o) => o.id === "Test B") && played?.ok && played.at >= startedAt, { live: r.body.live, played });
  await sleep(2100);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "purple", overlayId: "Test A", props: { title: "x" } });
  const l3 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: "Third line one two three four five six seven." });
  const l4 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: "Fourth line." });
  const tg = await cmd(AGENT_KEY, "tab.go", { tab: "purple", afterLine: "cheif" });
  check("tab.go afterLine: deferred until the presenter's latest line starts", tg.status === 200 && tg.body.deferred === true && tg.body.waitingForLine === l4.body.id, tg.body);
  const t2 = Date.now();
  while (!events.some((e) => e.type === "take.played" && e.lineId === l4.body.id) && Date.now() - t2 < 8000) await sleep(50);
  check("and goes live when it starts", events.some((e) => e.type === "take.played" && e.lineId === l4.body.id && e.ok), events.filter((e) => e.type === "take.played"));
  // v2 rehearsal: two reads queued, each staging the same tab; the first line must show its own graphic,
  // not the one staged for the next read.
  await sleep(2100);
  await cmd(AGENT_KEY, "tab.stage", { tab: "red", overlayId: "Test A", props: { title: "first warning" } });
  const l5 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: `Filler line ${"one two three four five six seven eight nine ten ".repeat(6)}end.` });
  const l6 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: "First warning read.", takeTab: "red" });
  await sleep(2100);
  await cmd(AGENT_KEY, "tab.stage", { tab: "red", overlayId: "Test A", props: { title: "second warning" } });
  const l7 = await cmd(AGENT_KEY, "voice.speak", { visual: { same: true }, speaker: "cheif", text: "Second warning read.", takeTab: "red" });
  check("two queued reads take the same tab, both still waiting when the second graphic is staged", l5.status === 200 && l6.body.take?.deferred && l7.body.take?.deferred && !events.some((e) => e.type === "voice.started" && e.id === l6.body.id), [l6.body, l7.body]);
  const t3 = Date.now();
  while (!events.some((e) => e.type === "take.played" && e.lineId === l6.body.id) && Date.now() - t3 < 30000) await sleep(50);
  await sleep(250);
  r = await cmd(AGENT_KEY, "state.get");
  const titleLive = (s) => s.body.liveOverlayProps?.["Test A"]?.title;
  check("the first read goes live with the graphic staged for it, not the one staged after it", titleLive(r) === "first warning", r.body.liveOverlayProps?.["Test A"]);
  while (!events.some((e) => e.type === "take.played" && e.lineId === l7.body.id) && Date.now() - t3 < 40000) await sleep(50);
  await sleep(250);
  r = await cmd(AGENT_KEY, "state.get");
  check("and the second read goes live with its own", titleLive(r) === "second warning", r.body.liveOverlayProps?.["Test A"]);
  const clk = await cmd(AGENT_KEY, "alerts.clock");
  check("alerts.clock with no sync: live mode, the real clock", clk.status === 200 && clk.body.mode === "live" && Math.abs(Date.parse(clk.body.syncClock) - Date.now()) < 5000, clk.body);
  await cmd(ADMIN_KEY, "voice.stop");
  await sleep(2100);
  // -------------------------------------------------------------------------
  console.log("\nstate:update null");
  ui.emit("state:update", null);
  await sleep(300);
  r = await cmd(AGENT_KEY, "state.get");
  const tabsAfterNull = Object.keys(r.body.tabs || {});
  check("state:update null falls back to defaultState (5 tabs, nothing live)",
    r.status === 200 && tabsAfterNull.length === 5 && Array.isArray(r.body.live) && r.body.live.length === 0, r.body);
  r = await cmd(AGENT_KEY, "tab.stage", { tab: "red", overlayId: "Test B" });
  check("tab.stage works after null state", r.status === 200, r);
  await sleep(2100);
  r = await cmd(AGENT_KEY, "tab.go", { tab: "red", animate: "no" });
  check("tab.go with non-boolean animate -> 400", r.status === 400, r);

  // -------------------------------------------------------------------------
  console.log("\nOBS");
  const obsTest = await ui.timeout(10000).emitWithAck("obs:test", {}).catch((e) => ({ error: e.message }));
  check("obs:test answers with a result (OBS down -> ok:false)", obsTest && obsTest.ok === false && typeof obsTest.error === "string", obsTest);
  const obsEvents = events.filter((e) => e.type === "obs.connected" || e.type === "obs.disconnected");
  check("no obs.connected/obs.disconnected spam across reconnect attempts", obsEvents.length === 0, obsEvents);

  check("hub still running at end", !hubExited, hubOutput);
}

let exitCode = 0;
try {
  await main();
} catch (err) {
  failed++;
  failures.push(`fatal: ${err?.message ?? err}`);
  console.error("\nFATAL:", err);
}
await cleanup();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  if (hubOutput) console.log("\nHub output:\n" + hubOutput);
  exitCode = 1;
}
process.exit(exitCode);
