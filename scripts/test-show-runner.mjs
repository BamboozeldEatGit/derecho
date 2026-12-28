#!/usr/bin/env node
// test:runner — the show runner, the brief_presenter route and the presenter
// overlay tools. No live LLM calls and no ElevenLabs: the presenters are stub
// eve endpoints that speak eve's session API (POST /eve/v1/session,
// POST /eve/v1/session/:id with turnPolicy, GET .../stream?follow=false) and
// reject unknown fields the way eve's own request parser does. Alerts come
// from the bundled Dec 14 2026 replay set (real NWS messages). No network.
//
// Usage: npm run test:runner

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import net from "node:net";
import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { io as ioClient } from "socket.io-client";

import { createReplayFeed, loadReplaySet } from "../lib/alerts/feed.mjs";
import { createAlertSync } from "../lib/alerts/sync.mjs";
import { parseArea } from "../lib/alerts/area.mjs";
import { isWarningClass, mergeOverlapping, alertFacts, createAnnouncementLog, parseMessage, tagChanges, endMessage } from "../lib/show-runner/policy.mjs";
import { createFifo } from "../lib/show-runner/queue.mjs";
import { createEveLink } from "../lib/show-runner/eve-client.mjs";
import { createShowRunner, cameraScoutMessage } from "../lib/show-runner/runner.mjs";
import { createFileStateStore, createMemoryStateStore } from "../lib/show-runner/state-store.mjs";
import { createAlertRegistry } from "../lib/alerts/registry.mjs";
import { mkdtempSync, writeFileSync, readFileSync as readFile, existsSync, readdirSync as listDir } from "node:fs";
import { tmpdir } from "node:os";
import { hubCommand } from "../lib/show-runner/hub-command.mjs";
import { parseVisual } from "../lib/broadcast/visual.mjs";

// Broadcast cues: every line the runner queues carries a visual (the real hub refuses one without).
// The mock hubs below refuse it too and remember it, so every flow in this file proves it.
const missingVisuals = [];
function visualProblem(command, args) {
  if (command === "voice.speak") {
    const v = parseVisual(args?.visual);
    return v.ok ? null : v.error;
  }
  if (command === "voice.sequence") {
    for (const [k, l] of (args?.lines ?? []).entries()) {
      const v = parseVisual(l?.visual, { path: `lines[${k}].visual` });
      if (!v.ok) return v.error;
    }
  }
  return null;
}
function strictVisual(command, args) {
  const p = visualProblem(command, args);
  if (!p) return null;
  missingVisuals.push({ command, text: args?.text ?? args?.lines?.map((l) => l.text).join(" | "), error: p });
  return { ok: false, status: 400, body: { ok: false, error: p, schema: "visual" } };
}
import { overlayList, overlayStage, overlayTake, isDataOverlay } from "../lib/show-runner/overlays.mjs";
import { lowerThird, createLowerThirdStore } from "../lib/show-runner/lower-third.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPLAY_DIR = join(ROOT, "test/fixtures/alerts/replay-2026-12-14-southeast");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (x) => JSON.parse(JSON.stringify(x));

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
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 700)}` : ""}`);
  }
}

async function freePort() {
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

async function waitFor(fn, ms = 10000, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Stub eve endpoint. Accepted fields are eve 1.21's (dist/src/eve-channel/
// request.js parseCreateBody / parseSessionMessageBody); turnPolicy must be
// "steer" or "queue". Turns: "auto" settles each turn after turnMs; "manual"
// keeps it open until settle().
// ---------------------------------------------------------------------------
const CREATE_FIELDS = ["message", "clientContext", "outputSchema", "operationId", "callback", "protocolVersion", "capabilities", "stubs", "forwardedPrincipal"];
const MESSAGE_FIELDS = ["inbox", "message", "answers", "clientContext", "outputSchema", "turnPolicy", "callback", "forwardedPrincipal", "idempotencyKey"];

async function createStubEve(name, { mode = "auto", turnMs = 30 } = {}) {
  const sessions = new Map(); // id -> { lines, openTurn, consumed: [], queued: [], turnSeq }
  const received = []; // { sessionId, message, turnPolicy, created, idempotencyKey, at, turnOpen }
  const rejected = [];
  let seq = 0;
  let stubMode = mode;

  function push(s, facts) {
    s.lines.push({ at: new Date().toISOString(), facts });
  }
  function startTurn(s, deliveryIds) {
    const turnId = `turn_${s.turnSeq++}`;
    s.openTurn = turnId;
    s.consumed = [...deliveryIds];
    push(s, [...deliveryIds.map((d) => ({ type: "delivery.consumed", data: { deliveryId: d, turnId } })), { type: "turn.started", scope: { turnId }, data: { turnId } }]);
    if (stubMode === "auto") setTimeout(() => settle(s), turnMs);
  }
  function settle(s) {
    if (!s.openTurn) return false;
    const turnId = s.openTurn;
    push(s, [{ type: "turn.settled", scope: { turnId }, data: { turnId, outcome: "completed", reply: [] } }, ...s.consumed.map((d) => ({ type: "delivery.settled", data: { deliveryId: d, outcome: "handled", turnId } }))]);
    s.openTurn = null;
    s.consumed = [];
    if (s.queued.length) {
      const next = s.queued.splice(0);
      startTurn(s, next);
    }
    return true;
  }
  function deliver(s, turnPolicy) {
    const deliveryId = `delivery_${++seq}`;
    push(s, [{ type: "delivery.admitted", data: { deliveryId } }]);
    if (!s.openTurn) startTurn(s, [deliveryId]);
    else if (turnPolicy === "steer") {
      s.consumed.push(deliveryId); // joins the running turn
      push(s, [{ type: "delivery.consumed", data: { deliveryId, turnId: s.openTurn } }]);
    } else s.queued.push(deliveryId);
    return deliveryId;
  }
  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let body = {};
    if (req.method === "POST") {
      const raw = await new Promise((r) => {
        let d = "";
        req.on("data", (c) => (d += c));
        req.on("end", () => r(d));
      });
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return json(res, 400, { ok: false, error: "bad json" });
      }
    }
    if (req.method === "POST" && url.pathname === "/eve/v1/session") {
      const unknown = Object.keys(body).filter((k) => !CREATE_FIELDS.includes(k));
      if (unknown.length) {
        rejected.push({ path: url.pathname, unknown });
        return json(res, 400, { ok: false, error: `Unknown fields: ${unknown.join(", ")}` });
      }
      const id = `wrun_${name}_${++seq}`;
      const s = { lines: [], openTurn: null, consumed: [], queued: [], turnSeq: 0 };
      sessions.set(id, s);
      if (typeof body.message !== "string") return json(res, 202, { ok: true, sessionId: id });
      push(s, [{ type: "session.started", data: {} }]);
      received.push({ sessionId: id, message: body.message, turnPolicy: null, created: true, at: Date.now(), turnOpen: false });
      const deliveryId = deliver(s, "queue");
      return json(res, 202, { ok: true, sessionId: id, deliveryId });
    }
    const m = url.pathname.match(/^\/eve\/v1\/session\/([^/]+)(\/stream)?$/);
    if (m) {
      const s = sessions.get(m[1]);
      if (m[2] && req.method === "GET") {
        if (!s) return json(res, 404, { ok: false });
        const start = Number(url.searchParams.get("startIndex") ?? 0);
        const lines = s.lines.slice(start);
        res.writeHead(200, { "content-type": "application/x-ndjson", "x-eve-stream-tail-index": String(s.lines.length - 1) });
        res.end(lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : ""));
        return;
      }
      if (req.method === "POST") {
        const unknown = Object.keys(body).filter((k) => !MESSAGE_FIELDS.includes(k));
        if (unknown.length) {
          rejected.push({ path: url.pathname, unknown });
          return json(res, 400, { ok: false, error: `Unknown fields: ${unknown.join(", ")}` });
        }
        if (body.turnPolicy !== undefined && body.turnPolicy !== "queue" && body.turnPolicy !== "steer") {
          rejected.push({ path: url.pathname, turnPolicy: body.turnPolicy });
          return json(res, 400, { ok: false, error: "Expected 'turnPolicy' to be either 'queue' or 'steer'." });
        }
        if (!s) return json(res, 409, { ok: false, code: "session_not_active", error: "The session is no longer active." });
        received.push({ sessionId: m[1], message: body.message, turnPolicy: body.turnPolicy ?? "steer", created: false, idempotencyKey: body.idempotencyKey, at: Date.now(), turnOpen: !!s.openTurn });
        const deliveryId = deliver(s, body.turnPolicy ?? "steer");
        return json(res, 202, { ok: true, sessionId: m[1], deliveryId });
      }
    }
    json(res, 404, { ok: false });
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    rejected,
    settleAll() {
      let n = 0;
      for (const s of sessions.values()) if (settle(s)) n++;
      return n;
    },
    setMode(m) {
      stubMode = m;
    },
    open: () => [...sessions.values()].some((s) => s.openTurn),
    endSessions() {
      sessions.clear();
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}

const bodies = (stub) =>
  stub.received.map((r) => {
    try {
      return { ...r, ...parseMessage(r.message) };
    } catch {
      return { ...r, header: r.message, body: {} }; // a test's own plain message
    }
  });

// ---------------------------------------------------------------------------
// The replay events, exactly as the alert sync emits them.
// ---------------------------------------------------------------------------
const set = loadReplaySet(REPLAY_DIR);
async function replayTicks() {
  let t = set.snapshots[0].ms;
  const clock = { now: () => t };
  const feed = createReplayFeed({ set, clock });
  const ticks = [];
  let cur = [];
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: clock.now, publish() {}, emit: (e, p) => cur.push(clone({ ...p, type: e })) });
  for (; t <= feed.endMs + 60_000; t += 60_000) {
    await sync.tick();
    if (cur.length) ticks.push(cur);
    cur = [];
  }
  return ticks;
}
const ticks = await replayTicks();
const allEvents = ticks.flat().filter((e) => e.type !== "alert.end"); // alert.new / alert.update
const endEvents = ticks.flat().filter((e) => e.type === "alert.end");

// ---------------------------------------------------------------------------
console.log("1. Policy: warning class, merging, de-duplication, updates");
{
  const news = allEvents.filter((e) => e.type === "alert.new");
  const updates = allEvents.filter((e) => e.type === "alert.update");
  check("replay gives alert.new and alert.update events with an event key", news.length > 5 && updates.length > 5 && allEvents.every((e) => typeof e.key === "string" && e.key), { news: news.length, updates: updates.length });
  check("warnings are warning class, the Tornado Watch is not", news.filter((e) => /Warning$/.test(e.event)).every(isWarningClass) && news.filter((e) => /Watch$/.test(e.event)).every((e) => !isWarningClass(e)));
  check("an emergency label alone makes it warning class", isWarningClass({ event: "Special Weather Statement", tier: "statement", emergencyLabel: "Tornado Emergency" }));

  const w = news.find((e) => e.event === "Tornado Warning");
  const seg = { ...clone(w), id: w.id + ".seg2", areas: [w.areas[0], "Test County, AL"] };
  const merged = mergeOverlapping([{ facts: alertFacts(w), key: w.key }, { facts: alertFacts(seg), key: seg.key }]);
  check("overlapping segments of one warning merge into one item (areas unioned, both ids kept)", merged.length === 1 && merged[0].ids.length === 2 && merged[0].areas.includes("Test County, AL"), merged);
  const later = { ...clone(w), id: w.id + ".later", until: "2099-01-01T00:00:00-06:00", untilLabel: "Until 6:00 PM CST" };
  check("different until times never merge (times stay exactly as given)", mergeOverlapping([{ facts: alertFacts(w), key: w.key }, { facts: alertFacts(later), key: later.key }]).length === 2);

  const log = createAnnouncementLog();
  const decisions = [];
  for (const e of allEvents) {
    const d = log.consider(e);
    if (d.announce) log.remember(e);
    decisions.push({ e, d });
  }
  check("every alert.new is announced once on the first pass", decisions.filter((x) => x.e.type === "alert.new").every((x) => x.d.announce));
  const again = allEvents.filter((e) => e.type === "alert.new").map((e) => log.consider(e));
  check("the same alerts again (a replay loop, a reconnect) are suppressed", again.every((d) => !d.announce), again.filter((d) => d.announce).length);
  const reworded = { ...clone(news[0]), id: "urn:same-content-new-id" };
  check("the same content under a new id is suppressed", log.consider(reworded).announce === false);

  // Independent expectation: an update is re-announced exactly when its tags differ from the last announcement of its key.
  const lastChips = new Map();
  let expected = 0;
  for (const e of allEvents) {
    if (e.type === "alert.new") lastChips.set(e.key, e.chips);
    else if (lastChips.has(e.key)) {
      const c = tagChanges(lastChips.get(e.key), e.chips);
      if (c.added.length || c.removed.length) {
        expected++;
        lastChips.set(e.key, e.chips);
      }
    }
  }
  const reannounced = decisions.filter((x) => x.e.type === "alert.update" && x.d.announce);
  check("updates re-announce only when NWS tags change (or severity rises)", reannounced.length === expected && expected > 0, { reannounced: reannounced.length, expected });
  check("unchanged updates are not re-announced", decisions.filter((x) => x.e.type === "alert.update" && !x.d.announce).length === updates.length - expected);
  const obs = reannounced.find((x) => x.e.key === "KHUN.TO.W.0022");
  check("KHUN Tornado Warning 22: Radar indicated -> Observed is re-announced with the tag change", !!obs && obs.d.changes.tagsAdded?.includes("Observed") && obs.d.changes.tagsRemoved?.includes("Radar indicated"), obs?.d);

  const sevLog = createAnnouncementLog();
  const base = { type: "alert.new", kind: "new", id: "a1", key: "K1", event: "Tornado Warning", tier: "short-fused-warning", severity: "Severe", chips: ["Radar indicated"], areas: ["X"], until: "u" };
  sevLog.remember(base);
  check("an update whose severity rises is re-announced", sevLog.consider({ ...base, type: "alert.update", kind: "update", id: "a2", severity: "Extreme" }).announce === true);
  check("an update with the same tags and severity is not", sevLog.consider({ ...base, type: "alert.update", kind: "update", id: "a3" }).announce === false);

  let t = 0;
  const expired = [];
  const q = createFifo({ cap: 2, ttlMs: 100, now: () => t, onExpire: (x) => expired.push(x.label) });
  const a = q.push({ label: "a", target: "cheif" });
  q.push({ label: "b", target: "gale" });
  const c = q.push({ label: "c", target: "cheif" });
  check("FIFO refuses past its cap (never drops silently)", a.ok && !c.ok && /full/.test(c.error));
  check("FIFO keeps each target's order and skips busy targets", q.takeFirst((x) => x.target === "gale")?.label === "b" && q.takeFirst(() => true)?.label === "a");
  q.push({ label: "d", target: "cheif" });
  t = 150;
  check("FIFO expires old items and reports them", q.takeFirst(() => true) === null && expired.includes("d"), expired);
}

// ---------------------------------------------------------------------------
console.log("\n2. Runner on the replay: Cheif-only warnings, Gale handoff, routine alerts, nothing invented");
{
  const cheif = await createStubEve("cheif", { mode: "auto", turnMs: 5 });
  const gale = await createStubEve("gale", { mode: "auto", turnMs: 5 });
  const onAirCalls = [];
  const runner = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      lookahead: false, // these sections test the timer/silence-threshold mode (section 12 tests continuous talk)
      bridgePool: false,
    eve: { cheif: createEveLink({ name: "cheif-presenter", url: cheif.url }), gale: createEveLink({ name: "gale-presenter", url: gale.url }) },
    switchOnAir: async (s) => {
      onAirCalls.push({ s, at: Date.now(), cheifMsgs: cheif.received.length });
      return { ok: true, onAir: s };
    },
    mergeMs: 60_000, // flushed by hand after each sync tick: one tick = alerts that arrived together
    handback: false, // tested in section 6
    segments: false,
  });
  runner.setOnAir("gale"); // Gale has the air when the first warning lands
  // Cheif "speaks" each warning it is sent (the hub reports voice.queued with the alert id).
  let acked = 0;
  const ackLines = () => {
    for (; acked < cheif.received.length; acked++) {
      let b = {};
      try {
        b = parseMessage(cheif.received[acked].message).body;
      } catch {}
      if (b.alertId) runner.onAlertEvent({ type: "voice.queued", speaker: "cheif", alertId: b.alertId, alertKey: null });
    }
  };

  // A routine alert (the Tornado Watch) while Gale is on air goes to Gale.
  const watch = allEvents.find((e) => e.type === "alert.new" && e.event === "Tornado Watch");
  runner.onAlertEvent(watch);
  await runner.flushBatch();
  await waitFor(async () => (await runner.tick(), gale.received.length >= 1), 3000);
  const g0 = bodies(gale);
  check("routine alert (Tornado Watch) goes to whoever is on air (Gale), queued", g0.length === 1 && g0[0].body.priority === "routine" && g0[0].body.alerts[0].event === "Tornado Watch", g0.map((x) => x.body));
  check("no warning reached anyone yet; Cheif got nothing", cheif.received.length === 0);

  for (const tk of ticks) {
    for (const e of tk) runner.onAlertEvent(e);
    await runner.flushBatch();
    ackLines();
    await runner.tick();
    await sleep(15);
    ackLines();
    await runner.tick();
    await sleep(10);
    ackLines();
    await runner.tick();
  }
  await waitFor(async () => (ackLines(), await runner.tick(), runner.status().queued.length === 0 && runner.status().cheifQueue.length === 0 && !runner.status().inFlight), 5000);
  const cb = bodies(cheif);
  const gb = bodies(gale);
  const warnMsgs = [...cb, ...gb].filter((x) => x.body.type === "nws-alert" && x.body.priority === "warning");
  check("warnings went to Cheif only", warnMsgs.length > 0 && warnMsgs.every((x) => x.sessionId.includes("cheif")), warnMsgs.map((x) => x.sessionId));
  check("every warning-class alert reached Cheif and none reached Gale", gb.every((x) => (x.body.alerts ?? []).every((a) => !/Warning|Emergency/.test(a.event))));
  check("Gale on air -> exactly one handoff to Cheif through voice on-air, before Cheif's first warning", onAirCalls.length === 1 && onAirCalls[0].s === "cheif" && onAirCalls[0].cheifMsgs === 0, onAirCalls);
  check("Cheif's first warning says who handed off", cb[0]?.body.handoff?.from === "gale" && cb[0]?.body.onAir === "cheif", cb[0]?.body);
  const note = gb.find((x) => x.body.type === "handoff");
  check("Gale gets a handoff note (steer): Cheif has the air", !!note && note.turnPolicy === "steer" && note.body.onAir === "cheif", note?.body);
  check("warnings interrupt (turnPolicy steer); routine alerts wait (queue or a new session)", warnMsgs.every((x) => x.turnPolicy === "steer" || x.created) && gb.filter((x) => x.body.priority === "routine").every((x) => x.turnPolicy === "queue" || x.created));
  check("replay messages are marked as replay", [...cb, ...gb].filter((x) => x.body.type === "nws-alert").every((x) => x.body.mode === "replay" && /REPLAY/.test(x.header)));

  // Nothing invented: every fact equals the sync's event for that id.
  const byId = new Map(allEvents.map((e) => [e.id, e]));
  const allowed = new Set(["kind", "ids", "event", "emergencyLabel", "areas", "until", "untilLabel", "sent", "tags", "senderName", "changes"]);
  const problems = [];
  let alertCount = 0;
  for (const m of [...cb, ...gb].filter((x) => x.body.type === "nws-alert")) {
    for (const a of m.body.alerts) {
      alertCount++;
      const src = a.ids.map((id) => byId.get(id));
      if (src.some((s) => !s)) problems.push(["unknown id", a.ids]);
      const s0 = src[0];
      for (const k of Object.keys(a)) if (!allowed.has(k)) problems.push(["extra field", k]);
      for (const k of ["event", "until", "sent", "senderName"]) if (a[k] !== undefined && a[k] !== s0[k]) problems.push([k, a[k], s0[k]]);
      // until label: the county's local zone from the fact sheet, never the office's headline zone
      const wantUntil = s0.factSheet?.expires?.local ? `Until ${s0.factSheet.expires.local}` : s0.untilLabel;
      if (a.untilLabel !== undefined && a.untilLabel !== wantUntil) problems.push(["untilLabel", a.untilLabel, wantUntil]);
      if ((a.emergencyLabel ?? null) !== (s0.emergencyLabel ?? null)) problems.push(["emergencyLabel", a.emergencyLabel]);
      if (JSON.stringify(a.tags) !== JSON.stringify(s0.chips)) problems.push(["tags", a.tags, s0.chips]);
      const areaPool = new Set(src.flatMap((s) => s.areas));
      if (!a.areas.every((x) => areaPool.has(x))) problems.push(["areas", a.areas]);
      for (const ch of [...(a.changes?.tagsAdded ?? []), ...(a.changes?.tagsRemoved ?? [])]) {
        if (!allEvents.some((e) => e.key === s0.key && e.chips.includes(ch))) problems.push(["change tag", ch]);
      }
    }
  }
  check("nothing invented: every alert field is copied from the NWS event (times exactly as given, in the county's local zone)", problems.length === 0 && alertCount > 5, problems.slice(0, 5));
  const coffee = cb.find((x) => x.body.type === "nws-alert" && x.body.alerts?.[0]?.areas?.includes("Coffee, AL"));
  check("Coffee County, AL: until 4:15 PM CST (county zone), never the Tallahassee office's 5:15 PM EST", coffee?.body.alerts[0].untilLabel === "Until 4:15 PM CST" && coffee.body.factSheet?.expires?.spoken === "4:15 PM Central" && !JSON.stringify(coffee.body).includes("EST"), coffee?.body.alerts?.[0]);
  const sheetW = cb.find((x) => x.body.factSheet?.willBeNear?.length);
  check("a warning message carries the fact sheet built from the NWS text (places in order, hazard, source, motion, will be near)", !!sheetW && Array.isArray(sheetW.body.factSheet.places) && sheetW.body.factSheet.hazard && sheetW.body.factSheet.source && sheetW.body.factSheet.motion && sheetW.body.alertId, sheetW?.body.factSheet);
  check("Cheif's lines covered every warning: no reminder was needed when Cheif spoke", !cb.some((x) => /Reminder/.test(x.header)), cb.filter((x) => /Reminder/.test(x.header)).map((x) => x.body.alerts?.[0]?.areas));
  const announcedIds = new Set([...cb, ...gb].flatMap((x) => (x.body.alerts ?? []).flatMap((a) => a.ids)));
  const newIds = allEvents.filter((e) => e.type === "alert.new").map((e) => e.id);
  const annList = [...cb, ...gb].filter((x) => !/Reminder/.test(x.header)).flatMap((x) => (x.body.alerts ?? []).filter((a) => a.kind !== "update").flatMap((a) => a.ids));
  check("every new NWS alert was announced exactly once", newIds.every((id) => announcedIds.has(id)) && annList.length === new Set(newIds).size, { missing: newIds.filter((id) => !announcedIds.has(id)), n: annList.length, want: new Set(newIds).size });
  const upd = cb.filter((x) => (x.body.alerts ?? []).some((a) => a.kind === "update"));
  check("re-announced updates carry their NWS tag changes", upd.length > 0 && upd.every((x) => x.body.alerts.filter((a) => a.kind === "update").every((a) => a.changes && (a.changes.tagsAdded || a.changes.tagsRemoved || a.changes.severity || a.changes.emergencyLabel))));
  const warnBodies = cb.filter((x) => x.body.type === "nws-alert" && x.body.priority === "warning");
  check("every warning goes out in its own message (one alert, one alertId): merged turns can't drop one", warnBodies.length > 5 && warnBodies.every((x) => x.body.alerts.length === 1 && x.body.alertId), warnBodies.map((x) => x.body.alerts?.length));
  const ends = cb.filter((x) => x.body.type === "nws-alert-end");
  check("cancellations and expiries of announced warnings are forwarded to Cheif", ends.length >= 4 && ends.some((x) => x.body.end.kind === "cancel" && x.body.end.areas.includes("Coffee, AL")) && ends.filter((x) => /Warning$/.test(x.body.end.event)).length >= 4, ends.map((x) => [x.body.end.kind, x.body.end.event, x.body.end.areas]));
  check("an end message carries the fact sheet with its status (cancel / expire)", ends.every((x) => ["cancel", "expire"].includes(x.body.factSheet?.status)), ends.map((x) => x.body.factSheet?.status));
  // v2 rehearsal: "the NWS says it has expired or will expire" told viewers neither; the read now says which.
  const exps = ends.filter((x) => x.body.end.kind === "expire");
  check("an expiry's read says 'will expire at <local time>' or 'has expired', never 'expired or will expire'", exps.length > 0 && exps.every((x) => !/expired or will expire/.test(x.body.read) && (/will expire at \d{1,2}:\d{2} [AP]M (Central|Eastern)/.test(x.body.read) || /has expired/.test(x.body.read))), exps.map((x) => [x.body.factSheet?.state, x.body.read.slice(60, 200)]));
  const em = (state) => parseMessage(endMessage({ evt: { kind: "expire", event: "Tornado Warning", id: "x", areas: ["Jackson, AL"], mode: "replay" }, factSheet: { id: "x", key: "k", event: "Tornado Warning", status: "expire", state, expires: { spoken: "7:15 PM Central" }, counties: [] }, onAir: "cheif" })).body.read;
  check("endMessage: expiring -> 'will expire at 7:15 PM Central'; expired -> 'has expired'", /Jackson, AL will expire at 7:15 PM Central/.test(em("expiring")) && /Jackson, AL has expired/.test(em("expired")), [em("expiring"), em("expired")]);

  // Replay loop: the same events again announce nothing.
  const before = cheif.received.length + gale.received.length;
  for (const tk of ticks) {
    for (const e of tk) runner.onAlertEvent(e);
    await runner.flushBatch();
  }
  await runner.tick();
  await sleep(50);
  check("duplicates are suppressed (replay loop sends nothing new)", cheif.received.length + gale.received.length === before);
  check("all messages passed eve's field validation", cheif.rejected.length === 0 && gale.rejected.length === 0, [...cheif.rejected, ...gale.rejected]);

  // Frozen: no wake at all.
  runner.setFrozen(true);
  const fresh = { ...clone(allEvents.find((e) => e.type === "alert.new" && e.event === "Tornado Warning")), id: "urn:frozen-test", key: "TEST.TO.W.9001", areas: ["Nowhere, ZZ"], until: "2026-12-14T23:59:00-06:00" };
  runner.onAlertEvent(fresh);
  await runner.flushBatch();
  check("operator kill switch (frozen): the runner wakes nobody", cheif.received.length + gale.received.length === before && runner.history().some((h) => h.kind === "suppressed-frozen"));
  runner.setFrozen(false);

  // Session lost (eve dev restarted): the next message starts a new session.
  cheif.endSessions();
  const fresh2 = { ...clone(fresh), id: "urn:restart-test", key: "TEST.TO.W.9002", areas: ["Elsewhere, ZZ"] };
  runner.onAlertEvent(fresh2);
  await runner.flushBatch();
  const last = cheif.received[cheif.received.length - 1];
  check("a 409 session_not_active starts a new show session with the message", last?.created === true && parseMessage(last.message).body.alerts[0].ids[0] === "urn:restart-test", last);
  await cheif.close();
  await gale.close();
}

// ---------------------------------------------------------------------------
console.log("\n3. Briefings: urgent vs queued ordering, warning-class to Cheif, cap and expiry");
{
  const cheif = await createStubEve("cheif", { mode: "manual" });
  const gale = await createStubEve("gale", { mode: "manual" });
  let t = 1_000_000;
  const onAirCalls = [];
  const cheifLink = createEveLink({ name: "cheif-presenter", url: cheif.url, now: () => t });
  const runner = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      lookahead: false, // these sections test the timer/silence-threshold mode (section 12 tests continuous talk)
      bridgePool: false,
    eve: { cheif: cheifLink, gale: createEveLink({ name: "gale-presenter", url: gale.url, now: () => t }) },
    switchOnAir: async (s) => (onAirCalls.push(s), { ok: true, onAir: s }),
    now: () => t,
    queueCap: 3,
    queueTtlMs: 60_000,
    handback: false,
    segments: false,
  });
  runner.setOnAir("cheif");
  // Cheif is mid-turn (talking).
  await cheifLink.send("[test] start of segment", { turnPolicy: "queue" });
  await runner.tick();
  check("Cheif is busy (an open turn on the stub)", !cheifLink.isIdle());
  const q1 = await runner.brief({ from: "cheif-meteorologist", visual: { same: true }, presenter: "cheif", text: "Q1: queued note one.", priority: "queued" });
  const q2 = await runner.brief({ from: "cheif-meteorologist", visual: { same: true }, presenter: "cheif", text: "Q2: queued note two.", priority: "queued" });
  await runner.tick();
  check("queued briefings wait while the presenter is busy", q1.ok && q1.delivery === "queued" && q2.position === 2 && cheif.received.length === 1, { q1, q2, n: cheif.received.length });
  const u = await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "U: urgent note.", priority: "urgent" });
  const ub = bodies(cheif)[1];
  check("urgent briefing interrupts the presenter on air at once (turnPolicy steer, mid-turn)", u.ok && u.target === "cheif" && ub?.turnPolicy === "steer" && ub.turnOpen && ub.body.text === "U: urgent note.", ub);
  cheif.settleAll();
  await runner.tick();
  await runner.tick();
  const b1 = bodies(cheif);
  check("after the turn ends, only the first queued briefing goes (turnPolicy queue)", b1.length === 3 && b1[2].body.text === "Q1: queued note one." && b1[2].turnPolicy === "queue", b1.map((x) => x.body.text ?? x.message));
  cheif.settleAll();
  await runner.tick();
  await runner.tick();
  const b2 = bodies(cheif);
  check("then the second (FIFO)", b2.length === 4 && b2[3].body.text === "Q2: queued note two.");
  check("briefing text is passed on word for word", b2.slice(1).every((x) => ["U: urgent note.", "Q1: queued note one.", "Q2: queued note two."].includes(x.body.text)));

  // Gale has the air; an urgent warning-class briefing goes to Cheif with a handoff.
  cheif.settleAll();
  await runner.tick();
  runner.setOnAir("gale");
  const uw = await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "W: warning detail from the tools.", priority: "urgent", warning: true, alertIds: ["urn:x"] });
  const cw = bodies(cheif).at(-1);
  check("urgent warning briefing from Gale's meteorologist goes to Cheif (through Cheif's queue) after a handoff", uw.ok && uw.target === "cheif" && uw.delivery === "sent" && onAirCalls.at(-1) === "cheif" && cw.body.handoff?.from === "gale" && cw.body.text === "W: warning detail from the tools.", { uw, body: cw?.body });
  check("Gale gets the handoff note", bodies(gale).some((x) => x.body.type === "handoff"));

  // Queued warning briefing from Gale's meteorologist targets Cheif.
  cheif.settleAll();
  gale.settleAll();
  await runner.tick();
  const qw = await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "QW: warning follow-up.", priority: "queued", warning: true });
  check("queued warning-class briefing is for Cheif", qw.ok && qw.target === "cheif");
  await runner.tick();
  check("and is delivered to Cheif when idle", bodies(cheif).at(-1).body.text === "QW: warning follow-up.");

  // Non-warning queued briefing from Gale's meteorologist goes to Gale.
  gale.settleAll();
  cheif.settleAll();
  await runner.tick();
  const qg = await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "QG: for Gale.", priority: "queued" });
  await runner.tick();
  check("queued routine briefing goes to the meteorologist's own presenter", qg.target === "gale" && bodies(gale).at(-1).body.text === "QG: for Gale.");

  // Cap and expiry: keep Cheif busy.
  await runner.tick();
  const busy = cheif.open() || (await cheifLink.send("[test] busy again", { turnPolicy: "queue" }), true);
  await runner.tick();
  const caps = [];
  for (let i = 0; i < 4; i++) caps.push(await runner.brief({ from: "cheif-meteorologist", visual: { same: true }, presenter: "cheif", text: `C${i}`, priority: "queued" }));
  check("the queue has a cap: the 4th of 3 is refused with 429", busy && caps.slice(0, 3).every((r) => r.ok) && caps[3].status === 429, caps);
  t += 61_000;
  cheif.settleAll();
  const n = cheif.received.length;
  await runner.tick();
  await runner.tick();
  check("queued briefings expire and are never delivered late", cheif.received.length === n && runner.history().filter((h) => h.kind === "expired").length === 3);
  const bad = await runner.brief({ from: "x", presenter: "cheif", text: "", priority: "queued" });
  const bad2 = await runner.brief({ from: "x", presenter: "cheif", text: "t", priority: "soon" });
  check("invalid briefings are refused (400)", bad.status === 400 && bad2.status === 400);
  check("all briefing messages passed eve's field validation", cheif.rejected.length === 0 && gale.rejected.length === 0);
  await cheif.close();
  await gale.close();
}

// ---------------------------------------------------------------------------
console.log("\n4. End to end: hub + alert-sync replay + show-runner process + stub eve presenters");
await endToEnd();

async function endToEnd() {
  const SCHEMA = {
    overlays: [
      { id: "radar", name: "Radar", animation: { enter: 20, leave: 20 }, props: [{ key: "view", type: "string", default: "national" }] },
      { id: "alert-ticker", name: "Alert ticker", animation: { enter: 20, leave: 20 }, props: [] },
      { id: "alert-counter", name: "Alert counter", animation: { enter: 20, leave: 20 }, props: [] },
      { id: "lower-third", name: "Lower third", animation: { enter: 20, leave: 20 }, props: [{ key: "headline", type: "string", default: "" }, { key: "details", type: "string", default: "" }, { key: "alertType", type: "select", default: "none", options: [{ value: "none" }, { value: "Tornado Warning" }] }, { key: "icon", type: "string", default: "auto" }, { key: "showTime", type: "boolean", default: true }] },
      { id: "graphic", name: "Graphic", animation: { enter: 20, leave: 20 }, props: [{ key: "headline", type: "string", default: "" }] },
    ],
  };
  const mock = createServer((req, res) => {
    if (req.url === "/api/overlays/schema") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(SCHEMA));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const mockPort = await freePort();
  await new Promise((r) => mock.listen(mockPort, "127.0.0.1", r));
  const hubPort = await freePort();
  const deadPort = await freePort();
  const runnerPort = await freePort();
  const HUB = `http://127.0.0.1:${hubPort}`;
  const RUNNER = `http://127.0.0.1:${runnerPort}`;
  const cheif = await createStubEve("cheif", { mode: "auto", turnMs: 20 });
  const gale = await createStubEve("gale", { mode: "auto", turnMs: 20 });
  const procs = [];
  const sockets = [];
  const outs = {};
  const start = (name, args, env) => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    outs[name] = "";
    p.stdout.on("data", (d) => (outs[name] += d));
    p.stderr.on("data", (d) => (outs[name] += d));
    procs.push(p);
    return p;
  };
  try {
    start("hub", ["socket-server.mjs"], {
      SOCKET_PORT: String(hubPort),
      AGENT_API_KEY: "k",
      AGENT_ADMIN_KEY: "a",
      ALERT_SYNC_KEY: "sync-key",
      NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${mockPort}`,
      OBS_URL: `ws://127.0.0.1:${deadPort}`,
      VMIX_URL: `http://127.0.0.1:${deadPort}/api`,
      VOICE_MODE: "off",
    });
    if (!(await waitFor(() => outs.hub.includes("Hub running"), 10000))) throw new Error(`hub did not start:\n${outs.hub}`);
    await sleep(1200); // overlay schema load
    const connect = (path, auth = {}) =>
      new Promise((resolve) => {
        const s = ioClient(`${HUB}${path}`, { auth, transports: ["websocket"], reconnection: false });
        sockets.push(s);
        s.once("connect", () => resolve(s));
        s.once("connect_error", () => resolve(null));
      });
    const ui = await connect("/");
    await new Promise((r) => ui.emit("agent:set-enabled", true, r));
    await new Promise((r) => ui.emit("voice:set-on-air", "gale", r));
    // The hub allows 10 commands a second; pace the test's own calls under that.
    let lastCmd = 0;
    const paced = async (o) => {
      const wait = lastCmd + 130 - Date.now();
      if (wait > 0) await sleep(wait);
      lastCmd = Date.now();
      return hubCommand(o);
    };
    const cmd = (command, args, key = "k") => paced({ url: HUB, key, command, args });

    // ---- overlay tools (presenters), against the real hub ----
    const ctx = (speaker) => ({ speaker, command: (c, a, k) => paced({ url: HUB, key: "k", command: c, args: a, idempotencyKey: k }), extra: [] });
    const offAir = await overlayList(ctx("cheif"));
    check("overlay tools: Cheif off air (Gale on air) -> clear refusal", offAir.ok === false && offAir.refused && /not on air/.test(offAir.error), offAir);
    await new Promise((r) => ui.emit("voice:set-on-air", "cheif", r));
    const gl = await overlayList(ctx("gale"));
    const gs = await overlayStage(ctx("gale"), { tab: "red", overlayId: "lower-third", props: { headline: "x" } });
    const gt = await overlayTake(ctx("gale"), { tab: "red" });
    check("overlay tools: the off-air presenter (Gale) is refused on list, stage and take", [gl, gs, gt].every((r) => r.ok === false && r.refused && /gale is not on air/.test(r.error)), [gl, gs, gt]);
    const st0 = await cmd("state.get");
    check("refused calls changed nothing", JSON.stringify(st0.body.tabs.red.overlays) === "[]", st0.body.tabs.red);
    const list = await overlayList(ctx("cheif"));
    check("overlay_list (on air): editorial = registered minus data; data overlays listed read-only", list.ok && list.editorial.map((o) => o.id).join() === "graphic" && list.meteorologistOverlays?.join() === "lower-third" && ["radar", "alert-ticker", "alert-counter"].every((id) => list.dataOverlays.includes(id)), list);
    check("overlay_list shows the camera cut queue with how to cut to it", Array.isArray(list.cameraQueue?.entries) && typeof list.cameraQueue.note === "string", list.cameraQueue);
    const sData = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "alert-counter" });
    const sRadar = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "radar", props: { view: "okc" } });
    check("overlay_stage refuses data overlays (alert counter, radar)", !sData.ok && sData.refused && !sRadar.ok && sRadar.refused, [sData, sRadar]);
    const sUnknown = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "made-up" });
    check("overlay_stage refuses an unregistered id", !sUnknown.ok && /Unknown overlay/.test(sUnknown.error));
    const s1 = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "graphic", props: { headline: "Test headline" }, idempotencyKey: "cheif-t-1" });
    check("overlay_stage stages an editorial overlay", s1.ok && s1.overlayId === "graphic" && s1.enabled === true, s1);
    // Data overlays live (operator's doing): radar + counter go live through purple.
    await cmd("tab.stage", { tab: "purple", overlayId: "radar", props: { view: "national" } });
    await cmd("tab.stage", { tab: "purple", overlayId: "alert-counter" });
    const gp = await cmd("tab.go", { tab: "purple", animate: false });
    check("(setup) operator puts radar and the counter live", gp.ok, gp.body);
    await sleep(2100);
    const t1 = await overlayTake(ctx("cheif"), { tab: "red", animate: false, idempotencyKey: "cheif-t-2" });
    const st1 = await cmd("state.get");
    const live1 = st1.body.live.map((o) => o.id).sort();
    check("overlay_take takes the editorial tab live; data overlays stay exactly as they were", t1.ok && JSON.stringify(live1) === JSON.stringify(["alert-counter", "graphic", "radar"]) && st1.body.liveOverlayProps.radar?.view === "national", { t1, live1, props: st1.body.liveOverlayProps });
    // A tab that would change a data overlay is refused.
    await cmd("tab.stage", { tab: "blue", overlayId: "graphic", props: { headline: "B" } });
    await cmd("tab.stage", { tab: "blue", overlayId: "alert-ticker" });
    await sleep(2100);
    const tb = await overlayTake(ctx("cheif"), { tab: "blue" });
    await cmd("tab.stage", { tab: "yellow", overlayId: "graphic", props: { headline: "Y" } });
    await cmd("tab.stage", { tab: "yellow", overlayId: "alert-counter", enabled: false });
    const ty = await overlayTake(ctx("cheif"), { tab: "yellow" });
    await cmd("tab.stage", { tab: "green", overlayId: "graphic", props: { headline: "G" } });
    await cmd("tab.stage", { tab: "green", overlayId: "radar", props: { view: "dfw" } });
    const tg = await overlayTake(ctx("cheif"), { tab: "green" });
    const st2 = await cmd("state.get");
    check("overlay_take refuses a tab that would put a data overlay on air", !tb.ok && tb.refused && /alert-ticker \(would go on air\)/.test(tb.error), tb);
    check("... or take one off air", !ty.ok && ty.refused && /alert-counter \(would go off air\)/.test(ty.error), ty);
    check("... or change a data overlay's props (radar view)", !tg.ok && tg.refused && /radar \(props would change\)/.test(tg.error), tg);
    check("refused takes left live untouched", JSON.stringify(st2.body.live.map((o) => o.id).sort()) === JSON.stringify(live1) && st2.body.liveOverlayProps.radar?.view === "national");
    check("isDataOverlay is conservative (alert/radar/ticker/counter/bug ids)", isDataOverlay("alert-box") && isDataOverlay("bug-time") && isDataOverlay("severe-alert-crawl") && !isDataOverlay("lower-third"));
    // The lower third is the meteorologists': presenters are refused, the met tool takes it live through the hub.
    const pLt = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "lower-third", props: { headline: "Damaging winds pushing into Lubbock" } });
    check("presenter overlay_stage of the lower third is refused (the meteorologists run it)", !pLt.ok && pLt.refused && /meteorologists run the lower third/.test(pLt.error), pLt);
    await sleep(2100);
    const ltCtx = (met) => ({ met, command: (c, a, k) => paced({ url: HUB, key: "k", command: c, args: a, idempotencyKey: k }), store: createLowerThirdStore("off") });
    const mSet = await lowerThird(ltCtx("cheif"), { action: "set", headline: "Storms building across north Texas", details: "Dallas, TX" });
    const stM = await cmd("state.get");
    check("met lower_third (real hub): on air with the summary; data overlays untouched", mSet.ok && stM.body.live.some((o) => o.id === "lower-third") && stM.body.liveOverlayProps["lower-third"]?.headline === "Storms building across north Texas" && stM.body.liveOverlayProps.radar?.view === "national" && stM.body.live.some((o) => o.id === "graphic"), { mSet, live: stM.body.live, props: stM.body.liveOverlayProps });
    const mClr = await lowerThird(ltCtx("cheif"), { action: "clear" });
    const stC = await cmd("state.get");
    check("met lower_third clear (real hub): off air, everything else stays", mClr.ok && !stC.body.live.some((o) => o.id === "lower-third") && stC.body.live.some((o) => o.id === "radar"), { mClr, live: stC.body.live });
    // Back to Gale on air for the alert handoff.
    await new Promise((r) => ui.emit("voice:set-on-air", "gale", r));

    // ---- show runner process ----
    start("runner", ["scripts/show-runner.mjs"], {
      AGENT_API_KEY: "k",
      AGENT_ADMIN_KEY: "a",
      SHOW_RUNNER_HUB_URL: HUB,
      SHOW_RUNNER_PORT: String(runnerPort),
      SHOW_RUNNER_CHEIF_URL: cheif.url,
      SHOW_RUNNER_GALE_URL: gale.url,
      SHOW_RUNNER_MERGE_MS: "300",
      SHOW_RUNNER_POLL_MS: "100",
      SHOW_RUNNER_STATE_FILE: join(mkdtempSync(join(tmpdir(), "derecho-runner-e2e-")), "state.json"),
    });
    const up = await waitFor(async () => outs.runner.includes("connected to hub") && outs.runner.includes("show runner on"), 8000);
    check("show-runner.mjs starts and connects to the hub /agent namespace", up, outs.runner);
    const st = await waitFor(async () => {
      const r = await fetch(`${RUNNER}/status`, { headers: { authorization: "Bearer k" } }).then((x) => x.json()).catch(() => null);
      return r?.onAir === "gale";
    }, 5000);
    check("runner reads who is on air from the hub (Gale)", st);
    const noKey = await fetch(`${RUNNER}/brief`, { method: "POST", body: "{}" });
    check("POST /brief needs the agent key (401)", noKey.status === 401);
    const qb = await fetch(`${RUNNER}/brief`, {
      method: "POST",
      headers: { authorization: "Bearer k", "content-type": "application/json" },
      body: JSON.stringify({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "Quiet-day note for Gale.", priority: "queued" }),
    }).then((r) => r.json());
    check("POST /brief queues a briefing", qb.ok && qb.delivery === "queued" && qb.target === "gale", qb);
    await waitFor(() => bodies(gale).some((x) => x.body.text === "Quiet-day note for Gale."), 4000);
    check("the queued briefing reached Gale's eve session", bodies(gale).some((x) => x.body.text === "Quiet-day note for Gale."));

    start("sync", ["scripts/alert-sync.mjs", "--replay", REPLAY_DIR, "--speed", "1500"], { ALERT_SYNC_HUB_URL: HUB, ALERT_SYNC_KEY: "sync-key" });
    const gotWarning = await waitFor(() => bodies(cheif).some((x) => x.body.priority === "warning"), 25000, 100);
    check("a replayed warning woke Cheif through the hub", gotWarning, { runner: outs.runner.slice(-1500), sync: outs.sync.slice(-800) });
    await waitFor(() => bodies(gale).some((x) => x.body.type === "handoff"), 3000);
    const vs = await cmd("voice.status");
    check("hub on-air switched Gale -> Cheif (voice on-air state)", vs.body.onAir === "cheif", vs.body);
    check("Gale got the handoff note and no warning", bodies(gale).some((x) => x.body.type === "handoff") && !bodies(gale).some((x) => x.body.priority === "warning"));
    const w = bodies(cheif).find((x) => x.body.priority === "warning");
    check("Cheif's wake message carries the handoff and replay marking", w.body.handoff?.from === "gale" && w.body.mode === "replay", w.body);
    await sleep(1500);
    // Reminders repeat an unread warning on purpose (the stubs never speak); they are not new announcements.
    const ids = bodies(cheif).filter((x) => !/Reminder/.test(x.header)).flatMap((x) => (x.body.alerts ?? []).filter((a) => a.kind !== "update").flatMap((a) => a.ids));
    check("no alert announced twice end to end", new Set(ids).size === ids.length, ids);
    check("end to end messages passed eve's field validation", cheif.rejected.length === 0 && gale.rejected.length === 0, [...cheif.rejected, ...gale.rejected]);
  } finally {
    for (const s of sockets) {
      try {
        s.close();
      } catch {}
    }
    for (const p of procs.reverse()) p.kill("SIGTERM");
    await sleep(300);
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    await new Promise((r) => mock.close(() => r()));
    await cheif.close();
    await gale.close();
  }
}


// ---------------------------------------------------------------------------
console.log("\n6. Cheif's queue: severity order, one line per warning, ends, spoken handoffs, Gale between warnings");
{
  const fakeLink = (name) => {
    const l = { name, sent: [], idle: true, send: async (m, o = {}) => (l.sent.push({ m, o, body: (() => { try { return parseMessage(m).body; } catch { return {}; } })() }), { ok: true }), poll: async () => ({ ok: true }), isIdle: () => l.idle, status: () => ({}) };
    return l;
  };
  const make = (over = {}) => {
    let t = 1_000_000;
    const calls = [];
    const cheif = fakeLink("cheif");
    const gale = fakeLink("gale");
    const met = fakeLink("gale-meteorologist");
    const recap = { mode: "replay", counts: [{ label: "Tornado Warning", count: 1 }], active: [{ id: "w", event: "Tornado Warning", counties: ["Marion County, Tennessee"] }, { id: "tw", event: "Tornado Watch", counties: ["Brevard County, Florida"] }], recentlyEnded: [] };
    const runner = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      sequences: false, // the front-line handoff path (SHOW_RUNNER_SEQUENCES=off); section 13 tests handoffs as locked sequences
      lookahead: false, // these sections test the timer/silence-threshold mode (section 12 tests continuous talk)
      bridgePool: false,
      eve: { cheif, gale },
      meteorologists: { gale: met },
      now: () => t,
      mergeMs: 10,
      handbackMs: 20_000,
      galeSegmentMs: 60_000,
      steerWarnings: false, // this section tests warnings waiting for Cheif's turn (section 12: steer)
      switchOnAir: async (sp) => (calls.push(["onAir", sp]), { ok: true, onAir: sp }),
      hub: async (command, args, o = {}) => {
        { const sv = strictVisual(command, args); if (sv) return sv; }
        calls.push([command, args, !!o.admin]);
        if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, ...recap } };
        if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, current: null, queue: [] } };
        if (command === "voice.template") return { ok: true, status: 200, body: { ok: true, id: "v-t", spokenText: "template" } };
        return { ok: true, status: 200, body: { ok: true, id: "v1" } };
      },
      ...over,
    });
    return { runner, cheif, gale, met, calls, adv: (ms) => (t += ms), recap };
  };
  const ev = (pred) => clone(allEvents.find(pred));
  const svr = ev((e) => e.type === "alert.new" && e.event === "Severe Thunderstorm Warning" && e.areas.includes("Marion, TN"));
  const tor = ev((e) => e.type === "alert.new" && e.event === "Tornado Warning" && e.areas.includes("Marion, TN"));

  // a) severity order: the SVR arrives first, the TOR a moment later; Cheif is busy when both wait.
  {
    const { runner, cheif } = make({ handback: false, segments: false });
    cheif.idle = false;
    runner.onAlertEvent(svr);
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    cheif.idle = true;
    await runner.tick();
    check("urgent work is ordered by severity: the Tornado Warning goes before the Severe Thunderstorm Warning that arrived first", cheif.sent[0]?.body.alerts?.[0]?.event === "Tornado Warning" && runner.status().cheifQueue[0]?.label === "Severe Thunderstorm Warning", cheif.sent.map((x) => x.body.alerts?.[0]?.event));
    check("one warning per message, with its alertId and a read instruction", cheif.sent.length === 1 && cheif.sent[0].body.alerts.length === 1 && /alertId/.test(cheif.sent[0].body.read ?? ""));
    check("the next warning waits until Cheif's turn for the last one has ended", runner.status().inFlight?.label === "Tornado Warning");
  }

  // b) every new warning gets its own line: reminder once, then the hub's template read
  {
    const { runner, cheif, calls } = make({ handback: false, segments: false });
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    await runner.tick(); // turn ended, no voice.queued for it
    check("Cheif's turn ended with no line for the warning: one reminder", cheif.sent.length === 2 && /Reminder/.test(parseMessage(cheif.sent[1].m).header), cheif.sent.map((x) => parseMessage(x.m).header));
    await runner.tick();
    const tpl = calls.find((c) => c[0] === "voice.template");
    check("still no line after the reminder: the hub reads the safe template for that alert", !!tpl && tpl[1].alertId === tor.id && tpl[1].speaker === "cheif", calls.map((c) => c[0]));
    check("never a third message for the same warning", cheif.sent.length === 2);
    const { runner: r2, cheif: c2 } = make({ handback: false, segments: false });
    r2.onAlertEvent(tor);
    await r2.flushBatch();
    r2.onAlertEvent({ type: "voice.queued", speaker: "cheif", alertId: tor.id, alertKey: tor.key });
    await r2.tick();
    check("a line queued with the alert's id covers it (no reminder)", c2.sent.length === 1 && r2.history().some((h) => h.kind === "covered"));
    const { runner: r3, cheif: c3 } = make({ handback: false, segments: false });
    r3.onAlertEvent(tor);
    await r3.flushBatch();
    r3.onAlertEvent({ type: "voice.queued", speaker: "cheif", alertId: svr.id, alertIds: [svr.id, tor.id], alertKey: null });
    await r3.tick();
    check("a wrap-up line queued with several alertIds covers each of them (no reminder)", c3.sent.length === 1 && r3.history().some((h) => h.kind === "covered"));
  }

  // c) ends: forwarded to Cheif; an unread warning that ended is announced as ended, never as active
  {
    const { runner, cheif } = make({ handback: false, segments: false });
    const coffeeNew = ev((e) => e.type === "alert.new" && e.areas.includes("Coffee, AL"));
    const coffeeEnd = clone(endEvents.find((e) => e.key === coffeeNew.key));
    cheif.idle = false;
    runner.onAlertEvent(coffeeNew);
    await runner.flushBatch();
    runner.onAlertEvent(coffeeEnd);
    cheif.idle = true;
    await runner.tick();
    const b = cheif.sent[0]?.body;
    check("a warning cancelled before Cheif read it goes out as its cancellation, not as an active warning", cheif.sent.length === 1 && b.type === "nws-alert-end" && b.end.kind === "cancel" && b.note && /cancelled/.test(b.read), b);
    runner.onAlertEvent(coffeeEnd);
    await runner.tick();
    check("the same end again is ignored", cheif.sent.length === 1 || cheif.sent.every((x, i) => i === 0 || x.body.type !== "nws-alert-end" || /Reminder/.test(parseMessage(x.m).header)));
    const unknownEnd = { ...clone(coffeeEnd), key: "NOT.ANNOUNCED.1", id: "urn:x-end" };
    const n = cheif.sent.length;
    runner.onAlertEvent(unknownEnd);
    await runner.tick();
    check("an end for an alert never announced is not forwarded", cheif.sent.length === n);
  }

  // d) spoken handoff: Gale says one short line, then the runner switches the air, then Cheif is woken
  {
    const { runner, cheif, gale, calls } = make({ handback: false, segments: false });
    runner.setOnAir("gale");
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    const iLine = calls.findIndex((c) => c[0] === "voice.speak" && c[1].speaker === "gale");
    const iSwitch = calls.findIndex((c) => c[0] === "onAir" && c[1] === "cheif");
    check("Gale says the handoff line first (admin handoff line, through the hub's speak guard)", iLine >= 0 && calls[iLine][1].text === "Cheif has a new warning." && calls[iLine][1].handoff === true && calls[iLine][2] === true, calls);
    check("then the runner switches the air to Cheif, then wakes Cheif", iSwitch > iLine && cheif.sent[0]?.body.handoff?.from === "gale");
    check("Gale's note says the handoff line is on air and not to speak", gale.sent.some((x) => x.body.type === "handoff" && /Don't speak/.test(parseMessage(x.m).header)));
  }

  // e) handback: Cheif's queue is empty -> a short line from Cheif, the air to Gale, Gale cued with a recap
  {
    const { runner, cheif, gale, met, calls, adv } = make({ segments: true });
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    runner.onAlertEvent({ type: "voice.queued", speaker: "cheif", alertId: tor.id, alertKey: tor.key });
    await runner.tick();
    check("Cheif keeps the air while the handback wait runs", !calls.some((c) => c[0] === "onAir" && c[1] === "gale"));
    adv(21_000);
    await runner.tick();
    const iBack = calls.findIndex((c) => c[0] === "voice.speak" && c[1].speaker === "cheif" && c[1].text === "Gale, back to you.");
    const iSw = calls.findIndex((c) => c[0] === "onAir" && c[1] === "gale");
    check("handback: Cheif says a short line, then the air returns to Gale", iBack >= 0 && iSw > iBack, calls.map((c) => c[0] + (c[1]?.speaker ? `:${c[1].speaker}` : "")));
    const cue = gale.sent.find((x) => x.body.type === "segment");
    check("Gale is cued with the alert sync's recap (counts only from the sync)", !!cue && cue.body.handback && cue.body.recap?.counts?.[0]?.count === 1, cue?.body);
    check("Gale's meteorologist is asked for a radar briefing", met.sent.length === 1 && /brief_presenter/.test(met.sent[0].m));
    // f) Gale between warnings: a new segment after galeSegmentMs, rotating topics
    const n0 = gale.sent.length;
    await runner.tick();
    check("no second segment before galeSegmentMs", gale.sent.length === n0);
    const topics = [];
    for (let i = 0; i < 5; i++) {
      adv(61_000);
      await runner.tick();
      topics.push(gale.sent.at(-1).body.topic);
    }
    check("Gale gets segments between warnings: outlook, watches, radar, discussions, recap", ["outlook", "watches", "radar", "discussions", "recap"].every((x) => topics.includes(x)), topics);
    check("segments ask for one short line and never a warning read", gale.sent.filter((x) => x.body.type === "segment").every((x) => /One speak call/.test(x.body.cue) && !x.body.alertId));
    // a warning while Gale has the air goes straight back through the spoken handoff
    const before = calls.length;
    runner.onAlertEvent(svr);
    await runner.flushBatch();
    check("a new warning during Gale's segment: Gale's handoff line, then the air to Cheif", calls.slice(before).some((c) => c[0] === "voice.speak" && c[1].speaker === "gale") && calls.slice(before).some((c) => c[0] === "onAir" && c[1] === "cheif"));
  }

  // g) an update replaces an older undelivered message for the same warning
  {
    const { runner, cheif } = make({ handback: false, segments: false });
    const kh = allEvents.filter((e) => e.key === "KHUN.TO.W.0022");
    const kNew = clone(kh.find((e) => e.type === "alert.new"));
    const kUpd = clone(kh.find((e) => e.type === "alert.update" && JSON.stringify(e.chips) !== JSON.stringify(kNew.chips)));
    cheif.idle = false;
    runner.onAlertEvent(kNew);
    await runner.flushBatch();
    runner.onAlertEvent(kUpd);
    await runner.flushBatch();
    check("a newer update replaces the queued message for the same warning (no stale line)", runner.status().cheifQueue.length === 1, runner.status().cheifQueue);
    cheif.idle = true;
    await runner.tick();
    const a = cheif.sent[0]?.body.alerts?.[0];
    check("and it still goes out as the new warning, with the newest facts", a?.kind === "new" && a.ids.includes(kUpd.id), a);
  }

  // h) camera-scout is asked once per warning (auto-approval on), never for routine alerts
  {
    const scout = fakeLink("camera-scout");
    let auto = true;
    const { runner, cheif } = make({ handback: false, segments: false, cameraScout: scout, camerasAuto: () => auto });
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    await sleep(5);
    check("camera-scout is asked about a new warning, queued", scout.sent.length === 1 && scout.sent[0].o.turnPolicy === "queue" && /New Tornado Warning/.test(scout.sent[0].m) && scout.sent[0].m.includes(tor.id), scout.sent.map((x) => x.m));
    check("in replay the ask says the cameras are live now", /REPLAY rehearsal/.test(scout.sent[0].m) && /cameras are live now/.test(scout.sent[0].m));
    check("Cheif still gets the warning (the camera ask never blocks Cheif)", cheif.sent.length === 1);
    const torUpd = { ...clone(tor), type: "alert.update", kind: "update", id: tor.id + ".u" };
    runner.onAlertEvent(torUpd);
    await runner.flushBatch();
    await sleep(5);
    check("only once per warning (an update to it does not ask again)", scout.sent.length === 1, scout.sent.length);
    auto = false;
    runner.onAlertEvent(svr);
    await runner.flushBatch();
    await sleep(5);
    check("not asked while camera auto-approval is off", scout.sent.length === 1);
    const live = cameraScoutMessage({ event: "Tornado Warning", place: "Coffee, AL", id: "urn:x" }, "live");
    check("a live ask does not mention replay", !/REPLAY/.test(live) && /camera_recommend/.test(live));
  }
}


// ---------------------------------------------------------------------------
console.log("\n7. Restarts: the runner keeps what it announced (rehearsal v2: 4 warning ends lost after a restart)");
{
  // Rehearsal v2: everything restarted at replay 7:33:30 PM CST. The alert sync started again from a
  // new baseline there (no alert.new for warnings already in effect), and the fresh runner's in-memory
  // announcement log was empty, so it skipped as "not announced" the ends of the Marion, TN Severe
  // Thunderstorm and Tornado Warnings, the Van Buren cancel and the Cumberland/White expiry. Only
  // Bledsoe's (issued after the restart) was read. Same replay, same restart point, real sync events.
  const RESTART = Date.parse("Mon 2026-12-14 7:33 PM CST (UTC-06:00)") + 30_000;
  async function syncEvents(fromMs, toMs) {
    let t = fromMs;
    const feed = createReplayFeed({ set, clock: { now: () => t } });
    const out = [];
    let cur = [];
    const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: () => t, publish() {}, emit: (e, p) => cur.push(clone({ ...p, type: e })) });
    for (; t <= toMs; t += 60_000) {
      await sync.tick();
      if (cur.length) out.push(cur);
      cur = [];
    }
    return out;
  }
  const part1 = await syncEvents(set.snapshots[0].ms, RESTART - 1);
  const part2 = await syncEvents(RESTART, Date.parse("Mon 2026-12-14 9:00 PM CST (UTC-06:00)") + 60_000);
  // What the hub held at the restart (its registry outlives the runner): for alerts.recap.
  const reg = createAlertRegistry({ now: () => RESTART });
  for (const e of part1.flat()) reg.ingest(e);
  const recapBody = (clockMs = RESTART) => {
    const all = reg.all({ includeEnded: true });
    const brief = (x) => ({ id: x.latestId ?? x.id, key: x.key, event: x.emergencyLabel ?? x.event, state: x.state, counties: x.counties.map((c) => c.label) });
    return { ok: true, mode: "replay", syncClock: new Date(clockMs).toISOString(), active: all.filter((x) => x.state === "active" || x.state === "expiring").map(brief), recentlyEnded: all.filter((x) => x.state === "cancelled" || x.state === "expired").map(brief), inEffect: [] };
  };

  let wall = 5_000_000;
  const link = (name) => ({ name, sent: [], send: async function (m) { this.sent.push(m); return { ok: true }; }, poll: async () => ({ ok: true }), isIdle: () => true, status: () => ({}) });
  const makeRunner = (store, recap = recapBody) => {
    const r = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      eve: { cheif: link("cheif"), gale: link("gale") },
      now: () => wall,
      mergeMs: 5,
      handback: false,
      segments: false,
      store,
      log: () => {},
      switchOnAir: async (sp) => ({ ok: true, onAir: sp }),
      hub: async (command) => {
        if (command === "alerts.recap") return { ok: true, status: 200, body: recap() };
        return { ok: true, status: 200, body: { ok: true } };
      },
    });
    r.setOnAir("cheif");
    return r;
  };
  // Cheif reads everything it is sent: a line with the item's key covers it.
  async function play(runner, tickList) {
    const acked = new Set();
    const ack = () => {
      for (const h of runner.history()) if (h.kind === "sent" && h.target === "cheif" && h.key && !acked.has(h.at + h.key)) {
        acked.add(h.at + h.key);
        runner.onAlertEvent({ type: "voice.queued", speaker: "cheif", alertKey: h.key, alertId: null });
      }
    };
    for (const tk of tickList) {
      for (const e of tk) runner.onAlertEvent(clone(e));
      await runner.flushBatch();
      for (let i = 0; i < 12; i++) {
        wall += 2000;
        ack();
        await runner.tick();
      }
    }
  }
  const sentTo = (runner, type) => runner.history().filter((h) => h.kind === "sent" && h.target === "cheif" && h.itemType === type && !/^reminder/.test(h.label));
  const LOST = ["KMRX.SV.W.0190", "KMRX.TO.W.0012", "KOHX.SV.W.0149"];

  const store = createMemoryStateStore();
  const A = makeRunner(store);
  await play(A, part1);
  const aWarnings = sentTo(A, "warning").map((h) => h.key);
  check("before the restart Cheif was sent the Marion, TN warnings and the Cumberland/Van Buren/White warning", LOST.every((k) => aWarnings.includes(k)), aWarnings);
  const saved = store.peek();
  check("the state is saved as it changes, keyed by mode (replay only here)", saved?.version === 1 && saved.modes.replay && !saved.modes.live && LOST.every((k) => saved.modes.replay.announced.keys.some(([kk]) => kk === k)), saved && Object.keys(saved.modes));

  // The bug, reproduced: a runner with no saved state skips those ends.
  const C = makeRunner(undefined);
  await C.reconcile();
  await play(C, part2);
  const cEnds = sentTo(C, "end").map((h) => h.key);
  const cSkipped = C.history().filter((h) => h.kind === "skipped-end").map((h) => h.id);
  check("without the state file (the v2 behaviour): only Bledsoe's end reaches Cheif after the restart", JSON.stringify([...new Set(cEnds)]) === JSON.stringify(["KMRX.SV.W.0191"]) && cSkipped.length >= 4, { cEnds, cSkipped: cSkipped.length });

  // The fix: the restarted runner reloads the state and lines it up with the hub.
  wall += 60_000;
  const B = makeRunner(store);
  const rec = await B.reconcile();
  check("reconcile: the warnings active on the hub that the state shows are treated as announced", rec.ok && rec.mode === "replay" && !rec.rewound && ["KMRX.SV.W.0190", "KMRX.TO.W.0012", "KOHX.SV.W.0149"].every((k) => rec.announced.includes(k)) && rec.notInState.length === 0, rec);
  await play(B, part2);
  const bEnds = sentTo(B, "end");
  const endOf = (key, kind) => bEnds.find((h) => h.key === key && h.label.startsWith(kind));
  check("after the restart Cheif gets the Marion, TN Severe Thunderstorm Warning expiry (7:38 PM)", !!endOf("KMRX.SV.W.0190", "expire"), bEnds.map((h) => h.label + " " + h.key));
  check("the Marion, TN Tornado Warning expiry (7:40 PM)", !!endOf("KMRX.TO.W.0012", "expire"));
  check("the Van Buren, TN cancel (7:54 PM), which says Cumberland and White remain", !!endOf("KOHX.SV.W.0149", "cancel") && /remains in effect for Cumberland, TN; White, TN/.test(B.history().find((h) => h.kind === "sent" && h.key === "KOHX.SV.W.0149" && h.itemType === "end" && /cancel/.test(h.label))?.message ?? ""));
  check("and the Cumberland/White expiry (8:10 PM)", !!endOf("KOHX.SV.W.0149", "expire"));
  check("Bledsoe's warning (new after the restart) is read and its end too", sentTo(B, "warning").some((h) => h.key === "KMRX.SV.W.0191") && !!endOf("KMRX.SV.W.0191", "expire"));
  const bNew = sentTo(B, "warning").map((h) => h.key);
  check("no warning read before the restart is read again as new after it", !bNew.some((k) => aWarnings.includes(k)), bNew);

  // Never re-read: the same alert.new again after a restart is a duplicate.
  const D = makeRunner(store);
  const marionNew = clone(part1.flat().find((e) => e.type === "alert.new" && e.key === "KMRX.TO.W.0012"));
  D.onAlertEvent(marionNew);
  await D.flushBatch();
  check("a warning already read, sent again after a restart (a reconnect, a replay loop), is not re-read", sentTo(D, "warning").length === 0 && D.history().some((h) => h.kind === "skipped" && h.reason === "duplicate-id"));
  const e1 = clone(part2.flat().find((e) => e.type === "alert.end" && e.key === "KMRX.TO.W.0012"));
  D.onAlertEvent(e1);
  await D.flushBatch();
  await D.tick();
  check("an end already handled before the restart is not handled again", sentTo(D, "end").length === 0);
  // Replay and live never mix.
  D.onAlertEvent({ ...clone(marionNew), mode: "live" });
  await D.flushBatch();
  check("the replay's state does not mute a live alert with the same id (state is keyed by mode)", sentTo(D, "warning").length === 1 && store.peek().modes.live);

  // A replay started over: its saved state is dropped so the rehearsal is read again (live state kept).
  const E = makeRunner(store, () => ({ ...recapBody(set.snapshots[0].ms + 60_000), active: [] }));
  const r2 = await E.reconcile();
  check("a replay started over (sync clock behind the saved state): saved replay state dropped", r2.rewound === true && store.peek().modes.replay.announced.keys.length === 0 && store.peek().modes.live.announced.keys.length > 0, r2);
  E.onAlertEvent(clone(marionNew));
  await E.flushBatch();
  check("and the replay's warnings are read again", sentTo(E, "warning").length === 1);

  // Hub warnings the state does not show are not treated as read (nothing proves they were).
  const F = makeRunner(createMemoryStateStore());
  const r3 = await F.reconcile();
  check("reconcile with no saved state: active hub warnings are reported as not in the state, not marked read", r3.ok && r3.announced.length === 0 && LOST.every((k) => r3.notInState.includes(k)));
  const r4 = await createShowRunner({ eve: { cheif: link("c"), gale: link("g") }, now: () => wall, store, switchOnAir: async () => ({ ok: true }), hub: async () => ({ ok: false, status: 502, body: { error: "Hub unreachable" } }) }).reconcile();
  check("reconcile with the hub unreachable keeps the saved state as it is", r4.ok === false && store.peek().modes.live.announced.keys.length > 0);

  // TTL: entries older than the dedupe window are pruned on load.
  wall += 13 * 3600_000;
  const H = makeRunner(store);
  check("after the dedupe TTL (12 h) the saved entries are pruned", H.status().announced === 0);

  // The file store: atomic writes, reload, a broken file is not trusted.
  const dir = mkdtempSync(join(tmpdir(), "derecho-runner-state-"));
  const file = join(dir, "state.json");
  const fs1 = createFileStateStore({ file });
  check("file store: nothing saved yet loads as null", fs1.load() === null);
  wall = 9_000_000;
  const I = makeRunner(fs1);
  I.onAlertEvent(clone(marionNew));
  await I.flushBatch();
  const onDisk = JSON.parse(readFile(file, "utf8"));
  check("file store: the state is on disk after a change, with no temp file left", onDisk.modes.replay.announced.keys.some(([k]) => k === "KMRX.TO.W.0012") && listDir(dir).every((f) => !f.endsWith(".tmp")), listDir(dir));
  const J = makeRunner(createFileStateStore({ file }));
  J.onAlertEvent(clone(marionNew));
  await J.flushBatch();
  check("file store: a new process reloads it (the same warning is not re-read)", sentTo(J, "warning").length === 0);
  writeFileSync(file, "{ not json");
  const logs = [];
  check("file store: a broken file is ignored and kept aside as .bad", createFileStateStore({ file, log: (m) => logs.push(m) }).load() === null && existsSync(`${file}.bad`) && logs.some((m) => /not valid/.test(m)));
  const gi = readFile(join(ROOT, ".gitignore"), "utf8");
  check("the default state file is gitignored", /^\.show-runner-state\.json$/m.test(gi));
}

// ---------------------------------------------------------------------------
console.log("\n8. No dead air: silence timer, filler rotation and grounding, warnings first, voice off / stop");
{
  const { createSilenceTracker, eligibleFillers, pickFiller, fillerContent, silenceThreshold, safetyFor, nextHour, FILLERS_FOR } = await import("../lib/show-runner/fillers.mjs");

  // a) the silence timer, from the hub's voice events
  {
    let t = 0;
    const s = createSilenceTracker({ now: () => t });
    t = 5000;
    check("silence counts from the runner's start before any line", s.silenceMs() === 5000);
    s.onEvent({ type: "voice.queued", id: "v1", speaker: "gale" });
    t = 9000;
    check("a queued line is not silence", s.silenceMs() === 0);
    s.onEvent({ type: "voice.started", id: "v1", speaker: "gale" });
    t = 30000;
    check("a playing line is not silence, however long", s.silenceMs() === 0);
    s.onEvent({ type: "voice.done", id: "v1", speaker: "gale" });
    t = 51000;
    check("silence counts from the end of the last line", s.silenceMs() === 21000, s.silenceMs());
    s.onEvent({ type: "voice.queued", id: "v2" });
    s.onEvent({ type: "voice.dropped", id: "v2" });
    check("a dropped line that never played leaves the silence running", s.silenceMs() > 0);
    s.onEvent({ type: "voice.stopped" });
    check("the operator's voice.stop is remembered", s.stoppedAt() === 51000);
    s.onEvent({ type: "voice.mode", mode: "off" });
    check("voice.mode is tracked", s.mode() === "off");
  }

  // b) thresholds, grounding and rotation
  const quietRecap = { mode: "live", syncClock: "2026-12-14T22:00:00Z", counts: [{ label: "Tornado Watch", count: 1 }], active: [{ id: "tw", event: "Tornado Watch", counties: ["Brevard County, Florida"], until: "9:00 PM Eastern", expiresAt: "2026-12-15T02:00:00Z", willBeNear: [] }], recentlyEnded: [], inEffect: [] };
  const severeRecap = {
    mode: "replay",
    syncClock: "2026-12-14T22:00:00Z",
    counts: [{ label: "Tornado Warning", count: 1 }, { label: "Tornado Watch", count: 1 }],
    active: [
      { id: "w1", event: "Tornado Warning", counties: ["Marion County, Tennessee"], until: "4:45 PM Central", expiresAt: "2026-12-14T22:45:00Z", willBeNear: [{ places: ["Jasper"], at: "2026-12-14T22:20:00Z", spoken: "4:20 PM Central" }, { places: ["Kimball"], at: "2026-12-14T21:50:00Z", spoken: "3:50 PM Central" }] },
      { id: "tw", event: "Tornado Watch", counties: ["Marion County, Tennessee"], until: "9:00 PM Central", expiresAt: "2026-12-15T03:00:00Z", willBeNear: [] },
    ],
    recentlyEnded: [],
    inEffect: [],
  };
  check("threshold: 20 s while a warning is in effect, 45 s when quiet", silenceThreshold(severeRecap) === 20000 && silenceThreshold(quietRecap) === 45000 && silenceThreshold({ active: [] }) === 45000);
  check("thresholds are configurable", silenceThreshold(severeRecap, { severeSilenceMs: 12000, quietSilenceMs: 90000 }) === 12000 && silenceThreshold(quietRecap, { severeSilenceMs: 12000, quietSilenceMs: 90000 }) === 90000);
  const nh = nextHour(severeRecap);
  check("next hour: the warning ending within the hour, and only future 'will be near' times as NWS gave them", nh.endingWithinHour.length === 1 && nh.endingWithinHour[0].until === "4:45 PM Central" && nh.willBeNear.length === 1 && nh.willBeNear[0].time === "4:20 PM Central", nh);
  const saf = safetyFor(["Tornado Warning", "Tornado Watch", "Flash Flood Warning"]);
  check("safety lines match the hazards in effect (each hazard once) and carry their NWS source", saf.length === 2 && saf[0].hazard === "tornado" && saf[1].hazard === "flooding" && saf.every((x) => /NWS/.test(x.source)), saf);
  check("no safety filler without a hazard in effect", !eligibleFillers({ onAir: "gale", recap: { active: [], inEffect: [] } }).includes("safety"));
  const galeQuiet = eligibleFillers({ onAir: "gale", recap: quietRecap, nextRisk: { status: "risk", label: "Slight Risk", weekday: "Monday", level: 2 }, mode: "live" });
  check("quiet, live: Gale's fillers include watches, outlook, next risk day and the stream reminder", ["recap", "radar", "safety", "watches", "outlook", "next-risk", "about"].every((x) => galeQuiet.includes(x)), galeQuiet);
  check("next risk day only with SPC data (none read: not offered)", !eligibleFillers({ onAir: "gale", recap: quietRecap, nextRisk: null }).includes("next-risk"));
  check("replay: no next risk day (today's SPC Day 2/3 is not the replay's)", !eligibleFillers({ onAir: "gale", recap: quietRecap, nextRisk: { status: "risk" }, mode: "replay" }).includes("next-risk"));
  const galeSevere = eligibleFillers({ onAir: "gale", recap: severeRecap, nextRisk: { status: "none" }, mode: "live" });
  check("severe: Gale stays on what matters now (no small talk) and gets next-hour", galeSevere.includes("next-hour") && !galeSevere.includes("about") && !galeSevere.includes("next-risk"), galeSevere);
  const cheifF = eligibleFillers({ onAir: "cheif", recap: severeRecap });
  check("Cheif's fillers are only recap, safety, next-hour and the handoff to Gale", cheifF.every((x) => FILLERS_FOR.cheif.includes(x)) && cheifF.includes("handoff") && !cheifF.includes("outlook"), cheifF);
  const hist = [];
  for (let i = 0; i < 12; i++) hist.push(pickFiller(galeQuiet, hist));
  const noRepeat = hist.every((x, i) => i === 0 || x !== hist[i - 1]);
  const window4 = hist.every((x, i) => !hist.slice(Math.max(0, i - 4), i).includes(x));
  check("rotation: never the same filler twice in a row, nothing repeated within 4 when there is choice", noRepeat && window4, hist);
  check("rotation with one choice still picks it", pickFiller(["recap"], ["recap", "recap"]) === "recap");
  const fc = fillerContent("recap", { onAir: "gale", recap: severeRecap });
  check("recap filler data are the hub's counts and names exactly", JSON.stringify(fc.data.counts) === JSON.stringify(severeRecap.counts) && fc.data.active.length === 2);
  check("Gale's filler cue says not to read a warning", /Cheif reads those/.test(fc.cue));
  const numbersIn = (o) => (JSON.stringify(o).match(/\d+/g) ?? []);
  const srcNums = new Set(numbersIn(severeRecap));
  for (const ty of ["recap", "safety", "next-hour", "watches", "radar"]) {
    const c = fillerContent(ty, { onAir: "gale", recap: severeRecap });
    const extra = numbersIn(c.data).filter((n) => !srcNums.has(n));
    check(`${ty} filler: every number in its data is from the hub's recap (nothing invented)`, extra.length === 0, extra);
  }

  // c) the runner: cues after the threshold, warnings first, voice off / stop
  const fakeLink = (name) => {
    const l = { name, sent: [], idle: true, send: async (m, o = {}) => (l.sent.push({ m, o, body: (() => { try { return parseMessage(m).body; } catch { return {}; } })() }), { ok: true }), poll: async () => ({ ok: true }), isIdle: () => l.idle, status: () => ({}) };
    return l;
  };
  const mk = (over = {}, recap = severeRecap, voice = { mode: "dry-run", current: null, queue: [] }) => {
    let t = 1_000_000;
    const calls = [];
    const logs = [];
    const cheif = fakeLink("cheif");
    const gale = fakeLink("gale");
    const v = { ...voice };
    const runner = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      sequences: false, // the front-line handoff path (SHOW_RUNNER_SEQUENCES=off); section 13 tests handoffs as locked sequences
      lookahead: false, // these sections test the timer/silence-threshold mode (section 12 tests continuous talk)
      bridgePool: false,
      eve: { cheif, gale },
      now: () => t,
      mergeMs: 10,
      log: (m) => logs.push(m),
      segments: false,
      switchOnAir: async (sp) => (calls.push(["onAir", sp]), { ok: true, onAir: sp }),
      hub: async (command, args, o = {}) => {
        { const sv = strictVisual(command, args); if (sv) return sv; }
        calls.push([command, args, !!o.admin]);
        if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, ...recap } };
        if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, ...v } };
        return { ok: true, status: 200, body: { ok: true, id: "v1" } };
      },
      ...over,
    });
    return { runner, cheif, gale, calls, logs, v, adv: (ms) => (t += ms) };
  };
  {
    const { runner, gale, adv, logs } = mk();
    runner.setOnAir("gale");
    adv(15_000);
    await runner.tick();
    check("no filler before the threshold (15 s of silence, 20 s threshold while severe)", gale.sent.length === 0);
    adv(6_000);
    await runner.tick();
    const f = gale.sent[0];
    check("a filler after 20 s of silence while a warning is in effect, queued (never steer)", f?.body.type === "filler" && f.o.turnPolicy === "queue", gale.sent.map((x) => x.body.type));
    check("the filler message carries its silence and grounding data and is marked REPLAY in a replay", f?.body.silence?.threshold === 20 && f?.body.mode === "replay" && !!f?.body.replay && typeof f?.body.data === "object");
    check("each filler cue is logged", logs.some((l) => /filler \S+ -> gale after 21 s of silence \(threshold 20 s, replay\)/.test(l)), logs);
    check("and recorded in history", runner.history().some((h) => h.kind === "filler" && h.target === "gale"));
    await runner.tick();
    check("not again right away (the presenter just got a cue)", gale.sent.length === 1);
    runner.onAlertEvent({ type: "voice.queued", id: "g1", speaker: "gale" });
    runner.onAlertEvent({ type: "voice.started", id: "g1", speaker: "gale" });
    adv(30_000);
    await runner.tick();
    check("no filler while a line is playing", gale.sent.length === 1);
    runner.onAlertEvent({ type: "voice.done", id: "g1", speaker: "gale" });
    adv(21_000);
    await runner.tick();
    check("the next filler after the next silence is a different kind", gale.sent.length === 2 && gale.sent[1].body.filler !== gale.sent[0].body.filler, gale.sent.map((x) => x.body.filler));
  }
  {
    const { runner, gale, adv } = mk({}, quietRecap);
    runner.setOnAir("gale");
    adv(30_000);
    await runner.tick();
    check("quiet (no warning): no filler at 30 s", gale.sent.length === 0);
    adv(16_000);
    await runner.tick();
    check("quiet: a filler at 45 s", gale.sent.length === 1 && gale.sent[0].body.silence.threshold === 45);
  }
  {
    const { runner, cheif, gale, adv } = mk({ handback: false });
    runner.setOnAir("gale");
    gale.idle = true;
    cheif.idle = false;
    const tor = clone(allEvents.find((e) => e.type === "alert.new" && e.event === "Tornado Warning"));
    adv(25_000);
    runner.onAlertEvent(tor); // a warning in the merge window
    await runner.tick();
    check("a new warning pre-empts a filler: none while the warning batch is open", gale.sent.length === 0 && cheif.sent.length === 0);
    await runner.flushBatch();
    await runner.tick();
    check("none while Cheif's warning is waiting or in flight", !gale.sent.some((x) => x.body.type === "filler") && !cheif.sent.some((x) => x.body.type === "filler"));
    cheif.idle = true;
    await runner.tick();
    check("the warning goes to Cheif first (steer), never behind a filler", cheif.sent[0]?.body.type === "nws-alert" && cheif.sent[0].o.turnPolicy === "steer" && !cheif.sent.some((x) => x.body.type === "filler"), cheif.sent.map((x) => x.body.type));
  }
  {
    const { runner, gale, adv } = mk();
    runner.setOnAir("gale");
    await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "Radar shows a line near Jasper.", priority: "queued" });
    gale.idle = false; // the briefing turn runs
    adv(25_000);
    await runner.tick();
    gale.idle = true;
    const before = gale.sent.length;
    await runner.tick();
    check("a queued briefing for the presenter is never overtaken by a filler", gale.sent.slice(before).every((x) => x.body.type !== "filler"));
  }
  {
    const { runner, gale, adv, logs } = mk({}, severeRecap, { mode: "off", current: null, queue: [] });
    runner.setOnAir("gale");
    adv(60_000);
    await runner.tick();
    check("VOICE_MODE=off: no filler (nothing would be heard), logged once", gale.sent.length === 0 && logs.filter((l) => /VOICE_MODE is off/.test(l)).length === 1);
  }
  {
    const { runner, gale, adv } = mk();
    runner.setOnAir("gale");
    runner.onAlertEvent({ type: "voice.stopped", current: null, dropped: [] });
    adv(120_000);
    await runner.tick();
    check("after the operator's voice.stop: no filler during the hold (5 min)", gale.sent.length === 0);
    adv(181_000);
    await runner.tick();
    check("after the hold, fillers resume", gale.sent.length === 1);
  }
  {
    const { runner, gale, adv } = mk({}, severeRecap, { mode: "dry-run", current: { id: "x", speaker: "cheif" }, queue: [] });
    runner.setOnAir("gale");
    adv(60_000);
    await runner.tick();
    check("no filler while the hub's voice is still playing a line (voice.status current)", gale.sent.length === 0);
  }
  {
    const { runner, gale, adv } = mk({ fillers: false });
    runner.setOnAir("gale");
    adv(120_000);
    await runner.tick();
    check("SHOW_RUNNER_FILLERS=off: no filler", gale.sent.length === 0);
  }
  {
    const { runner, gale, adv } = mk();
    runner.setOnAir("gale");
    runner.setFrozen(true);
    adv(120_000);
    await runner.tick();
    check("frozen (kill switch): no filler", gale.sent.length === 0);
  }
  {
    const { runner, cheif, gale, adv, calls } = mk({}, { ...severeRecap, mode: "live" });
    runner.setOnAir("cheif");
    adv(21_000);
    await runner.tick();
    const f = cheif.sent[0];
    check("Cheif on air, quiet: Cheif gets a filler of Cheif's kinds", f?.body.type === "filler" && FILLERS_FOR.cheif.includes(f.body.filler), cheif.sent.map((x) => x.body.filler));
    for (let i = 0; i < 4; i++) {
      adv(21_000);
      await runner.tick();
    }
    check("the handoff filler hands the air to Gale with Cheif's line", calls.some((c) => c[0] === "voice.speak" && c[1].speaker === "cheif" && /Gale, back to you/.test(c[1].text)) && calls.some((c) => c[0] === "onAir" && c[1] === "gale") && gale.sent.some((x) => x.body.type === "segment"), cheif.sent.map((x) => x.body.filler));
  }
  {
    const live = mk({ nextRisk: async () => ({ status: "risk", label: "Slight Risk", weekday: "Monday", level: 2, day: 2 }) }, { ...quietRecap, mode: "live" });
    live.runner.setOnAir("gale");
    const seen = [];
    for (let i = 0; i < 10; i++) {
      live.adv(46_000);
      await live.runner.tick();
    }
    for (const x of live.gale.sent) seen.push(x.body.filler);
    const nr = live.gale.sent.find((x) => x.body.filler === "next-risk");
    check("live: the next risk day filler carries SPC's Day 2/3 result exactly", nr?.body.data.nextRisk?.weekday === "Monday" && nr.body.data.nextRisk.level === 2, seen);
    check("over ten quiet gaps the fillers rotate through at least five kinds", new Set(seen).size >= 5, seen);
    let asked = 0;
    const rep = mk({ nextRisk: async () => (asked++, { status: "risk", weekday: "Monday" }) }, { ...quietRecap, mode: "replay" });
    rep.runner.setOnAir("gale");
    for (let i = 0; i < 10; i++) {
      rep.adv(46_000);
      await rep.runner.tick();
    }
    check("replay: SPC's live next risk day is never read or used", asked === 0 && !rep.gale.sent.some((x) => x.body.filler === "next-risk"));
    check("replay: the stream reminder says REPLAY", rep.gale.sent.filter((x) => x.body.filler === "about").every((x) => /REPLAY rehearsal/.test(x.body.cue)));
  }
}

// ---------------------------------------------------------------------------
console.log("\n9. Camera cut queue: add, dedupe, expire, kill switch, replay, cut and react");
{
  const { createCameraQueue, verifyForQueue, relateToWarning, nearestWarning, publicEntry } = await import("../lib/cameras/camera-queue.mjs");
  const { cameraReactMessage } = await import("../lib/show-runner/policy.mjs");
  // A square warning polygon around (35.0 N, -85.6 W): Marion County, TN area.
  const ring = [[-85.7, 34.9], [-85.5, 34.9], [-85.5, 35.1], [-85.7, 35.1], [-85.7, 34.9]];
  const warnings = [{ key: "KOHX.TO.W.0001", id: "urn:tor", event: "Tornado Warning", areas: ["Marion, TN"], until: "2026-12-22T21:00:00Z", untilText: "Until 3:00 PM CST", rings: [ring] }];
  const rel = relateToWarning(35.0, -85.6, [ring]);
  check("a camera inside the polygon is inside, 0 mi", rel.inside && rel.distanceMi === 0);
  const rel2 = relateToWarning(35.3, -85.6, [ring]);
  check("a camera north of it: distance to the polygon and bearing from its centre", !rel2.inside && rel2.distanceMi > 10 && rel2.distanceMi < 16 && rel2.bearingFromCentre === "N", rel2);
  check("a camera 100 mi away is not near any warning", nearestWarning(36.5, -85.6, warnings) === null);

  const NOW = Date.parse("2026-12-22T20:00:00Z");
  const source = { id: "usgs-nims", name: "USGS NIMS", verdict: "allowed_with_attribution", quote: "USGS-authored or produced data and information are considered to be in the U.S. Public Domain.", attribution: "USGS", termsUrl: "https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits" };
  const camera = { id: "TN_Jasper", name: "Sequatchie River at Jasper, TN", lat: 35.0, lon: -85.62, imageUrl: "https://example.test/frame.jpg" };
  const deps = (over = {}) => ({
    onAirCheck: async (ids) => ({ ok: true, reasons: [], source, camera: { ...camera, id: ids.cameraId } }),
    probeFrame: async () => ({ ok: true, live: true, label: "LIVE", frameTime: new Date(NOW - 5 * 60_000).toISOString(), staleMinutes: 60 }),
    ...over,
  });
  const st = { mode: "live", warnings, autoEnabled: true };
  const v = await verifyForQueue({ sourceId: "usgs-nims", cameraId: "TN_Jasper" }, st, deps());
  check("an approved LIVE camera near a warning passes, with warning id, source, credit, distance and frame time", v.ok && v.entry.warning.id === "urn:tor" && v.entry.credit === "USGS" && v.entry.inside === true && !!v.entry.frameTime, v);
  const ref = async (c, s, d) => (await verifyForQueue(c, s, d)).reasons.join("; ");
  check("replay: never queued", /Replay/.test(await ref({ sourceId: "usgs-nims", cameraId: "x" }, { ...st, mode: "replay" }, deps())));
  check("kill switch (cameras off): never queued", /off/.test(await ref({ sourceId: "usgs-nims", cameraId: "x" }, { ...st, autoEnabled: false }, deps())));
  check("a source that fails the on-air check (unclear verdict): refused with its reason", /unclear/.test(await ref({ sourceId: "fl511", cameraId: "x" }, st, deps({ onAirCheck: async () => ({ ok: false, reasons: ['verdict "unclear" is not usable'] }) }))));
  check("a verdict that is not allowed is refused even if a check says ok", /not allowed/.test(await ref({ sourceId: "s", cameraId: "x" }, st, deps({ onAirCheck: async () => ({ ok: true, source: { ...source, verdict: "unclear" }, camera }) }))));
  check("no verified quote: refused", /quote/.test(await ref({ sourceId: "s", cameraId: "x" }, st, deps({ onAirCheck: async () => ({ ok: true, source: { ...source, quote: "" }, camera }) }))));
  check("a stale frame (not LIVE): refused", /not live/.test(await ref({ sourceId: "usgs-nims", cameraId: "x" }, st, deps({ probeFrame: async () => ({ ok: true, live: false, label: "Snapshot 1:00 PM CST" }) }))));
  check("a camera far from every warning: refused", /not within/.test(await ref({ sourceId: "usgs-nims", cameraId: "x" }, st, deps({ onAirCheck: async () => ({ ok: true, source, camera: { ...camera, lat: 37.5 } }) }))));
  const vs = await verifyForQueue({ sourceId: "usgs-nims", cameraId: "TN_Jasper", shows: "Low cloud over the river", frameTime: "2026-12-22T19:55:00Z" }, st, deps());
  check("a vision note is kept only with the frame time it describes", vs.entry.shows === "Low cloud over the river" && vs.entry.showsFrameTime === "2026-12-22T19:55:00Z");
  const vn = await verifyForQueue({ sourceId: "usgs-nims", cameraId: "TN_Jasper", shows: "Rain" }, st, deps());
  check("a vision note without its frame time is dropped", vn.entry.shows === null);

  let t = NOW;
  const q = createCameraQueue({ now: () => t, cap: 3 });
  const r1 = q.add(v.entry);
  check("added, expiring at the earlier of the frame going stale and the warning's end", r1.added && r1.entry.expiresBecause === "frame-stale" && r1.entry.expiresAt === new Date(NOW + 55 * 60_000).toISOString(), r1.entry);
  const r2 = q.add({ ...v.entry, frameTime: new Date(NOW).toISOString() });
  check("the same camera again is de-duplicated (updated, one entry)", r2.updated && !r2.added && q.size() === 1 && r2.entry.addedAt === r1.entry.addedAt);
  q.add({ ...v.entry, cameraId: "b", distanceMi: 3 });
  q.add({ ...v.entry, cameraId: "c", distanceMi: 5 });
  q.add({ ...v.entry, cameraId: "d", distanceMi: 7 });
  check("capped (oldest dropped first)", q.size() === 3 && !q.find("usgs-nims", "TN_Jasper"));
  check("listed nearest to the warning first", q.list()[0].cameraId === "b");
  const keys = new Set(["KOHX.TO.W.0001", "urn:tor"]);
  check("nothing expires while the warning is in effect and the frame is fresh", q.prune({ warningKeys: keys, syncNowMs: NOW }).length === 0);
  const ended = q.prune({ warningKeys: new Set(), syncNowMs: NOW });
  check("the warning ended: its cameras leave the queue", ended.length === 3 && ended.every((x) => x.reason === "warning-ended") && q.size() === 0);
  q.add(v.entry);
  check("the warning's until time passed on the sync clock: expired", q.prune({ warningKeys: keys, syncNowMs: Date.parse("2026-12-22T21:00:01Z") })[0]?.reason === "warning-ended");
  q.add(v.entry);
  t = NOW + 56 * 60_000;
  check("the frame went stale: expired", q.prune({ warningKeys: keys, syncNowMs: NOW })[0]?.reason === "frame-stale");
  t = NOW;
  q.add(v.entry);
  check("kill switch: everything leaves the queue", q.prune({ warningKeys: keys, autoEnabled: false })[0]?.reason === "cameras-off" && q.size() === 0);
  q.add(v.entry);
  check("replay: everything leaves the queue", q.prune({ warningKeys: keys, mode: "replay" })[0]?.reason === "replay");
  q.add(v.entry);
  const cut = q.markCut("usgs-nims/TN_Jasper", "camera overlay");
  check("a cut is recorded on the entry", cut.cutVia === "camera overlay" && !!cut.cutAt);
  const pe = publicEntry(cut);
  check("the public entry has what a presenter needs to cut (sourceId, cameraId, credit, warning)", pe.sourceId === "usgs-nims" && pe.cameraId === "TN_Jasper" && pe.credit === "USGS" && pe.warning.event === "Tornado Warning" && !("lat" in pe));

  // reaction message: grounded, no picture description without a vision note
  const msg = parseMessage(cameraReactMessage({ entries: [pe], via: "camera overlay", onAir: "gale", mode: "live" })).body;
  check("reaction cue: place, credit, warning and frame time from the queue only", msg.cameras[0].place === camera.name && msg.cameras[0].credit === "USGS" && msg.cameras[0].warning.event === "Tornado Warning" && msg.cameras[0].where === "inside the warning polygon");
  check("reaction cue without a vision report forbids describing the picture", msg.rules.some((r) => /No vision tool has described this frame/.test(r)) && !msg.cameras[0].visionNote);
  check("Gale's reaction cue says not to read the warning", msg.rules.some((r) => /Cheif reads warnings/.test(r)));
  const pv = publicEntry({ ...cut, shows: "Low cloud over the river", showsFrameTime: "2026-12-22T19:55:00Z" });
  const msgV = parseMessage(cameraReactMessage({ entries: [pv], via: "camera overlay", onAir: "cheif", mode: "live" })).body;
  check("with camera-scout's vision note, the cue allows only that note, tied to its frame time", msgV.cameras[0].visionNote?.frameTime === "2026-12-22T19:55:00Z" && msgV.rules.some((r) => /only with the visionNote/.test(r)));

  // runner: camera-scout's suggestion -> hub cameras.enqueue; camera.cut -> reaction after warnings
  const fakeLink = (name) => {
    const l = { name, sent: [], idle: true, send: async (m, o = {}) => (l.sent.push({ m, o, body: (() => { try { return parseMessage(m).body; } catch { return {}; } })() }), { ok: true }), poll: async () => ({ ok: true }), isIdle: () => l.idle, status: () => ({}) };
    return l;
  };
  let tt = 2_000_000;
  const calls = [];
  let auto = true;
  const cheif = fakeLink("cheif");
  const gale = fakeLink("gale");
  const runner = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      lookahead: false, // these sections test the timer/silence-threshold mode (section 12 tests continuous talk)
      bridgePool: false,
    eve: { cheif, gale },
    now: () => tt,
    mergeMs: 10,
    segments: false,
    fillers: false,
    handback: false,
    camerasAuto: () => auto,
    switchOnAir: async (sp) => ({ ok: true, onAir: sp }),
    hub: async (command, args) => {
        { const sv = strictVisual(command, args); if (sv) return sv; }
      calls.push([command, args]);
      if (command === "cameras.enqueue") return { ok: true, status: 200, body: { ok: true, added: [{ id: "usgs-nims/TN_Jasper" }], refused: [] } };
      if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, current: null, queue: [] } };
      return { ok: true, status: 200, body: { ok: true } };
    },
  });
  runner.setOnAir("gale");
  const br = await runner.brief({ from: "camera-scout", presenter: "gale", priority: "queued", text: "Camera suggestions ...", cameras: [{ sourceId: "usgs-nims", cameraId: "TN_Jasper", shows: "x", frameTime: "2026-12-22T19:55:00Z" }, { bogus: true }], alertId: "urn:tor" });
  const enq = calls.find((c) => c[0] === "cameras.enqueue");
  check("camera-scout's recommendation asks the hub to queue its cameras (ids only, with the warning hint)", !!enq && enq[1].cameras.length === 1 && enq[1].cameras[0].sourceId === "usgs-nims" && enq[1].alertId === "urn:tor" && br.cameraQueue?.ok === true, enq);
  check("the briefing itself still reaches the presenter as before", br.ok && br.delivery === "queued");
  const callsBefore = calls.length;
  auto = false;
  await runner.brief({ from: "camera-scout", presenter: "gale", priority: "queued", text: "More cameras", cameras: [{ sourceId: "usgs-nims", cameraId: "TN_Jasper" }] });
  check("kill switch: nothing is sent to the queue", !calls.slice(callsBefore).some((c) => c[0] === "cameras.enqueue"));
  auto = true;
  await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", priority: "queued", text: "No cameras here", cameras: [{ sourceId: "usgs-nims", cameraId: "TN_Jasper" }] });
  check("only camera-scout's briefings feed the queue", calls.filter((c) => c[0] === "cameras.enqueue").length === 1);
  // drain the briefings
  for (let i = 0; i < 4; i++) await runner.tick();
  const galeBefore = gale.sent.length;
  cheif.idle = false;
  const tor = clone(allEvents.find((e) => e.type === "alert.new" && e.event === "Tornado Warning"));
  runner.onAlertEvent(tor);
  await runner.flushBatch();
  runner.onAlertEvent({ type: "camera.cut", via: "camera overlay", mode: "live", entries: [pe] });
  await runner.tick();
  check("a cut while a warning is waiting: the reaction waits (warnings first)", !gale.sent.slice(galeBefore).some((x) => x.body.type === "camera-cut") && !cheif.sent.some((x) => x.body.type === "camera-cut"));
  cheif.idle = true;
  await runner.tick(); // Cheif gets the warning
  check("Cheif reads the warning first", cheif.sent[0]?.body.type === "nws-alert");
  runner.onAlertEvent({ type: "voice.queued", speaker: "cheif", alertId: tor.id, alertKey: tor.key });
  await runner.tick(); // covered
  await runner.tick(); // reaction goes to whoever is on air (Cheif, after the handoff)
  const react = [...cheif.sent, ...gale.sent].find((x) => x.body.type === "camera-cut");
  check("then the presenter on air gets the camera reaction cue, queued", !!react && react.o.turnPolicy === "queue" && react.body.cameras[0].credit === "USGS", [...cheif.sent, ...gale.sent].map((x) => x.body.type));
  check("the camera's place and credit are registered with the speak guard", calls.some((c) => c[0] === "guard.context" && /Sequatchie River at Jasper/.test(c[1].text) && c[1].source === "camera queue"));
  check("each cut is recorded", runner.history().some((h) => h.kind === "camera-cut"));
  const n = [...cheif.sent, ...gale.sent].length;
  runner.onAlertEvent({ type: "camera.cut", via: "scene Split View", mode: "replay", entries: [pe] });
  await runner.tick();
  check("a replay cut gets no reaction", [...cheif.sent, ...gale.sent].length === n);
  runner.onAlertEvent({ type: "camera.cut", via: "camera overlay", mode: "live", entries: [pe] });
  tt += 3 * 60_000;
  await runner.tick();
  check("a reaction not delivered within 2 minutes is dropped (old news)", [...cheif.sent, ...gale.sent].length === n || runner.history().some((h) => h.kind === "expired" && /camera cut/.test(h.label)));
}

// ---------------------------------------------------------------------------
console.log("\n10. Hub: cameras.queue / cameras.enqueue / cameras.dismiss with the kill switch on (no network)");
{
  const hubPort = await freePort();
  const deadPort = await freePort();
  const HUB = `http://127.0.0.1:${hubPort}`;
  let out = "";
  const p = spawn(process.execPath, ["socket-server.mjs"], { cwd: ROOT, env: { PATH: process.env.PATH, SOCKET_PORT: String(hubPort), AGENT_API_KEY: "k", AGENT_ADMIN_KEY: "a", AGENT_MODE_ON_START: "on", CAMERAS_AUTO: "off", OBS_URL: `ws://127.0.0.1:${deadPort}`, VMIX_URL: `http://127.0.0.1:${deadPort}/api`, NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${deadPort}`, VOICE_MODE: "off" }, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  try {
    if (!(await waitFor(() => out.includes("Hub running"), 10000))) throw new Error(`hub did not start:\n${out}`);
    const cmd = (command, args, key = "k") => hubCommand({ url: HUB, key, command, args });
    const q = await cmd("cameras.queue", {});
    check("cameras.queue answers with an empty queue and says the cameras are off", q.ok && Array.isArray(q.body.entries) && q.body.entries.length === 0 && q.body.auto === false && /off/.test(q.body.note), q.body);
    await sleep(150);
    const e = await cmd("cameras.enqueue", { cameras: [{ sourceId: "usgs-nims", cameraId: "x" }] });
    check("cameras.enqueue with the kill switch on: nothing queued, refused with the reason", e.ok && e.body.added.length === 0 && /auto-approval is off/.test(e.body.refused[0]?.reasons?.[0] ?? ""), e.body);
    await sleep(150);
    const bad = await cmd("cameras.enqueue", { cameras: [] });
    check("cameras.enqueue needs cameras", bad.status === 400);
    await sleep(150);
    const d = await cmd("cameras.dismiss", { id: "usgs-nims/x" });
    check("cameras.dismiss is admin-only", d.status === 403);
    await sleep(150);
    const d2 = await cmd("cameras.dismiss", { id: "usgs-nims/x" }, "a");
    check("cameras.dismiss with the admin key answers", d2.ok && Array.isArray(d2.body.removed));
    await sleep(150);
    const r = await cmd("alerts.recap", {});
    check("alerts.recap now gives each alert's expiresAt and willBeNear (for next-hour fillers)", r.ok && Array.isArray(r.body.active));
  } finally {
    p.kill("SIGTERM");
  }
}

// ---------------------------------------------------------------------------
console.log("\n11. Presenter obs_scene tool: on air only, allowed scenes, Multi-Cam fallback, errors that never loop");
{
  const { obsScene, PRESENTER_SCENES } = await import("../lib/show-runner/scenes-tool.mjs");
  const mkCtx = (speaker, { onAir = "gale", program = "Radar Wide", sceneReply = { ok: true, status: 200, body: { ok: true } } } = {}) => {
    const calls = [];
    return {
      calls,
      ctx: {
        speaker,
        command: async (command, args) => {
          calls.push([command, args]);
          if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, onAir } };
          if (command === "obs.program") return { ok: true, status: 200, body: { ok: true, connected: true, scene: program } };
          if (command === "obs.scene") return sceneReply;
          return { ok: false, status: 400, body: { error: "unknown" } };
        },
      },
    };
  };
  check("the seven Derecho scenes", PRESENTER_SCENES.length === 7 && ["Radar Wide", "Warning Focus", "Split View", "Multi-Cam", "Outlook", "Quiet Weather", "Standby"].every((x) => PRESENTER_SCENES.includes(x)));
  const rd = mkCtx("cheif", { onAir: "gale" });
  const read = await obsScene(rd.ctx, {});
  check("no scene: reads the program scene (allowed off air), sends nothing", read.ok && read.scene === "Radar Wide" && !rd.calls.some((c) => c[0] === "obs.scene"));
  const off = mkCtx("cheif", { onAir: "gale" });
  const o = await obsScene(off.ctx, { scene: "Split View" });
  check("off air: refused, nothing sent, told to keep talking", !o.ok && !off.calls.some((c) => c[0] === "obs.scene") && /Keep talking/.test(o.next));
  const ok = mkCtx("gale");
  const r = await obsScene(ok.ctx, { scene: "Split View" });
  check("on air: obs.scene with the scene name; the stinger is automatic", r.ok && r.switched && ok.calls.some((c) => c[0] === "obs.scene" && c[1].name === "Split View") && /stinger/.test(r.note));
  const same = mkCtx("gale", { program: "Split View" });
  const sm = await obsScene(same.ctx, { scene: "Split View" });
  check("the scene already on program: nothing sent (no second stinger)", sm.ok && !sm.switched && !same.calls.some((c) => c[0] === "obs.scene"));
  const bad = mkCtx("gale");
  check("an unknown scene name is refused before the hub", !(await obsScene(bad.ctx, { scene: "Chase Cam" })).ok && !bad.calls.some((c) => c[0] === "obs.scene"));
  const sb = mkCtx("gale");
  const sbr = await obsScene(sb.ctx, { scene: "Standby" });
  check("Standby needs a reason (real problems only)", !sbr.ok && !sb.calls.some((c) => c[0] === "obs.scene"));
  const sb2 = mkCtx("gale");
  check("Standby with a reason is sent", (await obsScene(sb2.ctx, { scene: "Standby", reason: "radar picture is frozen" })).ok);
  const mc = mkCtx("gale", { sceneReply: { ok: false, status: 409, body: { ok: false, error: "Multi-Cam refused: Multi-Cam needs 2 or more live approved camera feeds; only 1 is live now. Use Split View.", fallback: "Split View", liveFeeds: 1 } } });
  const m = await obsScene(mc.ctx, { scene: "Multi-Cam" });
  check("Multi-Cam 409: the fallback scene is surfaced, with keep talking and no retry", !m.ok && m.status === 409 && m.fallback === "Split View" && /Use Split View instead/.test(m.suggestion) && /Do not call obs_scene again/.test(m.next));
  for (const [st, re] of [[403, /not allowed/], [502, /refused/], [503, /not connected/]]) {
    const c = mkCtx("gale", { sceneReply: { ok: false, status: st, body: { ok: false, error: "x" } } });
    const x = await obsScene(c.ctx, { scene: "Outlook" });
    check(`${st}: a clear one-line reason and keep talking`, !x.ok && x.status === st && re.test(x.error) && /Keep talking/.test(x.next), x);
  }
  const src = ["cheif-presenter", "gale-presenter"].map((a) => readFile(join(ROOT, "agents", a, "agent", "tools", "obs_scene.ts"), "utf8"));
  check("both presenters have obs_scene, speaker fixed by the agent, the 7 scenes and the stinger in the description", src.every((x, i) => x.includes(`const SPEAKER = "${i ? "gale" : "cheif"}"`) && /stinger/.test(x) && /Quiet Weather/.test(x) && /Standby/.test(x)));
}

// ---------------------------------------------------------------------------
console.log("\n12. Continuous talk: bridges at handoffs, stalled turns, look-ahead cues, the bridge pool, silence log, a 20-minute show");
{
  const fl = await import("../lib/show-runner/fillers.mjs");
  const { BRIDGE_LINES } = await import("../lib/show-runner/policy.mjs");
  const { RUNNER_DEFAULTS } = await import("../lib/show-runner/runner.mjs");
  const tor = clone(allEvents.find((e) => e.type === "alert.new" && e.event === "Tornado Warning" && e.areas.includes("Marion, TN")));
  const svr = clone(allEvents.find((e) => e.type === "alert.new" && e.event === "Severe Thunderstorm Warning"));
  const recap = {
    mode: "live",
    syncClock: "Mon 2026-12-14 4:00 PM CST (UTC-06:00)",
    counts: [{ label: "Tornado Warning", count: 1 }, { label: "Tornado Watch", count: 1 }],
    active: [
      { id: "w1", event: "Tornado Warning", counties: ["Marion County, Tennessee"], until: "4:45 PM Central", expiresAt: "Mon 2026-12-14 4:45 PM CST (UTC-06:00)", willBeNear: [] },
      { id: "tw", event: "Tornado Watch", watchNumber: 612, counties: ["Marion County, Tennessee", "Grundy County, Tennessee"], until: "9:00 PM Central", expiresAt: "Mon 2026-12-14 9:00 PM CST (UTC-06:00)", willBeNear: [] },
      { id: "a1", event: "Wind Advisory", counties: ["Hamilton County, Tennessee"], until: "6:00 PM Eastern", willBeNear: [] },
    ],
    recentlyEnded: [],
    inEffect: [],
  };
  const nextRisk = { status: "risk", label: "Slight Risk", weekday: "Monday", level: 2, day: 2 };

  // a) defaults and settings
  check("defaults: Cheif turn timeout 45 s (was 120 s), stall 25 s, handback hold 3 s, silence log 5 s, look-ahead 40 s, bridge at 3 s", RUNNER_DEFAULTS.turnTimeoutMs === 45_000 && RUNNER_DEFAULTS.stallMs === 25_000 && RUNNER_DEFAULTS.handbackMs === 3_000 && RUNNER_DEFAULTS.silenceLogMs === 5_000 && RUNNER_DEFAULTS.lookaheadMs === 40_000 && RUNNER_DEFAULTS.bridgeAtMs === 3_000 && RUNNER_DEFAULTS.lookahead && RUNNER_DEFAULTS.bridgePool && RUNNER_DEFAULTS.bridges);
  const srcRunner = readFile(join(ROOT, "scripts", "show-runner.mjs"), "utf8");
  check("every new threshold has an env setting in scripts/show-runner.mjs", ["SHOW_RUNNER_STALL_SECONDS", "SHOW_RUNNER_TURN_TIMEOUT_SECONDS", "SHOW_RUNNER_SILENCE_LOG_SECONDS", "SHOW_RUNNER_LOOKAHEAD", "SHOW_RUNNER_LOOKAHEAD_SECONDS", "SHOW_RUNNER_CUE_TIMEOUT_SECONDS", "SHOW_RUNNER_BRIDGE_POOL", "SHOW_RUNNER_BRIDGE_AT_SECONDS", "SHOW_RUNNER_BRIDGE_NO_REPEAT_MINUTES", "SHOW_RUNNER_BRIDGES", "SHOW_RUNNER_MS_PER_WORD"].every((k) => srcRunner.includes(k)));

  // b) the bridge pool: grounded, warnings never read, Gale gets no warning action
  const poolG = fl.bridgePool({ speaker: "gale", recap, nextRisk, mode: "live", cameraCredits: ["TDOT SmartWay"] });
  const poolC = fl.bridgePool({ speaker: "cheif", recap, nextRisk, mode: "live" });
  const allNums = new Set(JSON.stringify({ recap, nextRisk }).match(/\d+/g));
  const invented = poolG.concat(poolC).flatMap((l) => (l.text.match(/\d+/g) ?? []).filter((n) => !allNums.has(n) && n !== "24" && n !== "7" && n !== "2" && n !== "3"));
  check("pool: every number is from the hub's recap or SPC's next-risk result (nothing invented)", invented.length === 0, invented);
  check("pool: counts, watch number and NWS end time, watch area with 'includes', other alerts, next risk day, camera credit, what the stream is", ["counts", "watch", "watch-area", "other-alert", "next-risk", "credit", "about", "source"].every((k) => poolG.some((l) => l.kind === k)), poolG.map((l) => l.kind));
  check("pool: the watch line is the NWS name, number and end time exactly", poolG.some((l) => l.text === "The Tornado Watch number 612 is in effect until 9:00 PM Central."));
  check("pool: no warning's text in any bridge (no warning end time, no warning-only county)", poolG.concat(poolC).every((l) => !/4:45/.test(l.text) && !(/Tornado Warning/.test(l.text) && /until|includes/.test(l.text))));
  check("pool: Cheif gets no counts, watch or other-alert lines (Cheif only reads warnings; the guard blocks them)", !poolC.some((l) => fl.GALE_ONLY_KINDS.has(l.kind) || /\bWatch\b|alert counter/.test(l.text)) && poolC.length > 0);
  check("pool: Gale never gets a warning's safety action; Cheif may", !poolG.some((l) => /Get to your safe place now/.test(l.text)) && poolC.some((l) => /Get to your safe place now/.test(l.text)));
  const rp = fl.bridgePool({ speaker: "gale", recap: { ...recap, mode: "replay" }, nextRisk, mode: "replay" });
  check("pool in a replay: no live next-risk day, and it says replay", !rp.some((l) => l.kind === "next-risk") && rp.some((l) => /replay/i.test(l.text)));
  const said = new Map();
  let tt = 0;
  const seq = [];
  for (let i = 0; i < 30; i++) {
    const l = fl.pickBridge(poolG, said, { now: tt, noRepeatMs: 600_000, lastKind: seq.at(-1)?.kind });
    if (!l) break;
    said.set(l.text, tt);
    seq.push(l);
    tt += 5_000;
  }
  check("pool rotation: never the same line twice within the no-repeat window; then it is exhausted (null), not repeated", new Set(seq.map((l) => l.text)).size === seq.length && seq.length === poolG.length && fl.pickBridge(poolG, said, { now: tt, noRepeatMs: 600_000 }) === null);
  check("pool rotation: a line comes back after the window", !!fl.pickBridge(poolG, said, { now: tt + 600_000, noRepeatMs: 600_000 }));

  // c) the audio buffer
  {
    let t = 0;
    const b = fl.createAudioBuffer({ now: () => t });
    b.onEvent({ type: "voice.queued", id: "a", speaker: "gale", estMs: 10_000 });
    b.onEvent({ type: "voice.queued", id: "b", speaker: "gale", estMs: 6_000 });
    check("buffer: queued lines add up", b.aheadMs() === 16_000 && b.queuedCount() === 2);
    b.onEvent({ type: "voice.started", id: "a", speaker: "gale" });
    b.onEvent({ type: "voice.sentence", id: "a", index: 0, of: 2, durationMs: 4_000, restEstMs: 5_000 });
    t += 1_000;
    check("buffer: a playing line counts its real sentence length left plus the rest", b.aheadMs() === 3_000 + 5_000 + 6_000);
    b.onEvent({ type: "voice.done", id: "a" });
    b.onEvent({ type: "voice.queued", id: "runner-bridge-1", speaker: "gale", estMs: 3_000 });
    check("buffer: the runner's own lines are told apart from the presenter's", b.busy("gale", { presenterOnly: true }) && !b.busy("cheif"));
    b.onEvent({ type: "voice.stopped" });
    check("buffer: the operator's stop empties it", b.aheadMs() === 0);
  }

  // A runner with fake presenters, a fake hub that keeps a voice queue, and a fake clock.
  const fakeLink = (name) => {
    const l = { name, sent: [], idle: true, send: async (m, o = {}) => (l.sent.push({ m, o, body: (() => { try { return parseMessage(m).body; } catch { return {}; } })() }), { ok: true }), poll: async () => ({ ok: true }), isIdle: () => l.idle, status: () => ({}) };
    return l;
  };
  const mk = (over = {}) => {
    let t = 2_000_000;
    const calls = [];
    const logs = [];
    const cheif = fakeLink("cheif");
    const gale = fakeLink("gale");
    let onAir = "gale";
    const voice = { mode: "live", current: null, queue: [] };
    const runner = createShowRunner({
      director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
      sequences: false, // the front-line handoff path (SHOW_RUNNER_SEQUENCES=off); section 13 tests handoffs as locked sequences
      eve: { cheif, gale },
      now: () => t,
      mergeMs: 10,
      log: (m) => logs.push(m),
      setTimer: () => 0,
      clearTimer: () => {},
      switchOnAir: async (sp) => (calls.push(["onAir", sp]), (onAir = sp), { ok: true, onAir: sp }),
      hub: async (command, args, o = {}) => {
        { const sv = strictVisual(command, args); if (sv) return sv; }
        calls.push([command, args, !!o.admin]);
        if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, ...recap } };
        if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, ...voice } };
        if (command === "voice.template") return { ok: true, status: 200, body: { ok: true, id: "v-tpl", spokenText: "template" } };
        if (command === "voice.speak" && args.speaker !== onAir) return { ok: false, status: 409, body: { ok: false, error: `${args.speaker} is not on air` } };
        if (command === "alerts.fact") return { ok: false, status: 404, body: { ok: false } };
        return { ok: true, status: 200, body: { ok: true, id: args.id ?? "v1" } };
      },
      ...over,
    });
    runner.setOnAir("gale");
    return { runner, cheif, gale, calls, logs, voice, adv: (ms) => (t += ms), now: () => t };
  };
  const speaks = (calls) => calls.filter((c) => c[0] === "voice.speak").map((c) => c[1]);

  // d) bridges at a handoff, and the order the voice plays them in
  {
    const { runner, cheif, calls } = mk({ lookahead: false, bridgePool: false });
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    const sp = speaks(calls);
    const iG = calls.findIndex((c) => c[0] === "voice.speak" && c[1].speaker === "gale");
    const iS = calls.findIndex((c) => c[0] === "onAir" && c[1] === "cheif");
    const iC = calls.findIndex((c) => c[0] === "voice.speak" && c[1].speaker === "cheif");
    check("handoff: Gale's line, the air to Cheif, then Cheif's bridge, before Cheif's model is woken", iG >= 0 && iS > iG && iC > iS && sp.find((x) => x.speaker === "cheif")?.text === BRIDGE_LINES.warning && cheif.sent.length === 1, calls.map((c) => c[0] + ":" + (c[1]?.speaker ?? c[1])));
    const cb = sp.find((x) => x.speaker === "cheif");
    check("Cheif's bridge is a front (handoff) line with the admin key, no alertId (it reads nothing), a runner id", cb.handoff === true && calls[iC][2] === true && !cb.alertId && /^runner-bridge-/.test(cb.id));
    check("Cheif's wake message says the bridge is already on air", cheif.sent[0].body.handoff?.bridge === BRIDGE_LINES.warning && /don't repeat/.test(cheif.sent[0].body.handoff?.bridgeNote ?? ""));
  }
  {
    const { createVoiceService } = await import("../lib/voice/service.mjs").catch(() => ({}));
    if (createVoiceService) {
      const ev = [];
      let release;
      const v = createVoiceService({ mode: "dry-run", emit: (e, p) => ev.push([e, p]), play: () => new Promise((r) => (release = r)), log: () => {}, usage: { status: () => ({}), allows: () => true, record() {} } });
      v.speak({ speaker: "gale", text: "A long segment line. With a second sentence.", id: "seg" });
      v.speak({ speaker: "gale", text: "Queued normal line.", id: "normal" });
      v.speak({ speaker: "gale", text: "Cheif has a new warning.", front: true, id: "handoff" });
      v.speak({ speaker: "cheif", text: "Thanks, Gale. Here's the latest warning.", front: true, id: "bridge" });
      const q = v.status().queue.map((x) => x.id);
      check("voice: two handoff lines keep their order (Gale's handoff, then Cheif's bridge), ahead of normal lines", q.join(",") === "handoff,bridge,normal", q);
      const qd = ev.find((e) => e[0] === "voice.queued")?.[1];
      check("voice.queued carries a speech-length estimate for the look-ahead buffer", Number.isFinite(qd?.estMs) && qd.words === 8 && qd.estMs === 3200, qd);
      release?.();
    } else check("voice service importable", false);
  }
  {
    const { runner, gale, calls, adv } = mk({ lookahead: false, bridgePool: false, handbackMs: 8_000 });
    runner.setOnAir("cheif");
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    runner.onAlertEvent({ type: "voice.queued", id: "c1", speaker: "cheif", alertId: tor.id, alertKey: tor.key });
    await runner.tick(); // covered
    runner.onAlertEvent({ type: "voice.started", id: "c1", speaker: "cheif" });
    runner.onAlertEvent({ type: "voice.done", id: "c1", speaker: "cheif" });
    adv(9_000);
    await runner.tick();
    const sp = speaks(calls);
    const iBack = sp.findIndex((x) => x.speaker === "cheif" && x.text === "Gale, back to you.");
    const iBridge = sp.findIndex((x) => x.speaker === "gale" && x.text === BRIDGE_LINES.handback);
    check("handback: Cheif's line, the air to Gale, Gale's bridge 'Thanks, Cheif.', then Gale's cue (hold now 3 s by default, was 20 s)", iBack >= 0 && iBridge > iBack && gale.sent.at(-1)?.body.handback?.bridge === BRIDGE_LINES.handback, sp.map((x) => `${x.speaker}: ${x.text}`));
  }

  // e) a stalled warning turn: the template at 25 s, not after 2 x 120 s; the next warning is not blocked
  {
    const { runner, cheif, calls, adv, logs } = mk({ lookahead: false, bridgePool: false });
    runner.setOnAir("cheif");
    cheif.idle = false; // the model turn hangs
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    runner.onAlertEvent(svr);
    await runner.flushBatch();
    adv(24_000);
    await runner.tick();
    check("stalled Cheif turn: nothing before 25 s", !calls.some((c) => c[0] === "voice.template"));
    adv(2_000);
    await runner.tick();
    const tpl = calls.find((c) => c[0] === "voice.template");
    check("stalled Cheif turn: the hub reads the NWS template for the warning at 25 s (Cheif's voice)", tpl?.[1].alertId === tor.id && tpl[1].speaker === "cheif" && logs.some((l) => /stall: Cheif has no line for Tornado Warning 26 s after the cue: template read queued/.test(l)), logs.filter((l) => /stall/.test(l)));
    check("Cheif is told (steer) the template is on air, so it does not read it again", cheif.sent.some((x) => x.o.turnPolicy === "steer" && /template read for Tornado Warning is on air/.test(x.m)));
    await runner.tick();
    const n2 = cheif.sent.find((x) => x.body?.alerts?.[0]?.event === "Severe Thunderstorm Warning");
    check("the next warning goes to Cheif (steer) at once, though the stuck turn is still open", !!n2 && n2.o.turnPolicy === "steer");
  }
  {
    const { runner, cheif, calls, adv } = mk({ lookahead: false, bridgePool: false, stallMs: 0 });
    runner.setOnAir("cheif");
    cheif.idle = false;
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    adv(46_000);
    await runner.tick();
    check("no stall rule: a turn that never settles is reminded after 45 s (was 120 s)", cheif.sent.length === 2 && /Reminder/.test(parseMessage(cheif.sent[1].m).header));
    adv(46_000);
    await runner.tick();
    check("... and the template is read after the second 45 s (retry once, then fall back)", calls.some((c) => c[0] === "voice.template"));
  }

  // f) a stalled Gale turn does not block the air (fillers path): a grounded runner line, without the pool
  {
    const { runner, gale, calls, adv, logs } = mk({ lookahead: false, bridgePool: false, segments: false });
    await runner.brief({ from: "gale-meteorologist", visual: { same: true }, presenter: "gale", text: "Radar shows a line near Jasper.", priority: "queued" });
    await runner.tick(); // the briefing goes to Gale: a cue
    gale.idle = false; // and its turn hangs
    adv(26_000);
    await runner.tick();
    const g = speaks(calls).filter((x) => x.speaker === "gale" && /^runner-stall-/.test(x.id));
    check("a Gale turn open 25 s with no line: the runner says one grounded line in Gale's voice (filler not blocked by the open turn)", g.length === 1 && logs.some((l) => /stall: gale was cued/.test(l)), logs);
    check("that line is the hub's counter, NWS safety wording or what the stream is", /alert counter|Derecho|safe place|thunder/.test(g[0]?.text ?? ""), g[0]?.text);
  }

  // g) look-ahead cues and the bridge pool
  {
    const { runner, gale, calls, adv } = mk({});
    runner.onAlertEvent({ type: "voice.queued", id: "g1", speaker: "gale", estMs: 50_000 });
    runner.onAlertEvent({ type: "voice.started", id: "g1", speaker: "gale" });
    await runner.tick();
    check("look-ahead: no cue while 50 s of speech is queued", gale.sent.length === 0);
    adv(12_000);
    await runner.tick();
    const c = gale.sent[0];
    check("look-ahead: under 40 s left, Gale is cued for the next lines (queue, a few short sentences, about 30 s, in one speak call)", c?.body.lookahead === true && c.o.turnPolicy === "queue" && /3 or 4 short sentences in ONE speak call \(about 30 seconds/.test(c.body.cue) && c.body.buffer.secondsQueued === 38, c?.body);
    adv(3_000);
    await runner.tick();
    check("look-ahead: one cue at a time while the model writes", gale.sent.length === 1);
    // Scene policy (Outlook rule): the cued lines play after the 38 s already queued.
    const cuedTopic = c?.body.filler;
    check("scene policy: a look-ahead topic is not Gale's topic until the speech queued before it has played", runner.status().galeTopic !== cuedTopic || cuedTopic == null, { cuedTopic, now: runner.status().galeTopic });
    adv(36_000);
    check("... and is once it has (38 s later)", runner.status().galeTopic === cuedTopic && !!cuedTopic, { cuedTopic, now: runner.status().galeTopic });
    adv(-36_000);
    adv(33_000);
    await runner.tick();
    const b = speaks(calls).filter((x) => /^runner-pool-/.test(x.id));
    check("bridge pool: 2 s of speech left and nothing queued: one instant runner line in Gale's voice", b.length === 1 && b[0].speaker === "gale", speaks(calls));
    await runner.tick();
    check("bridge pool: not again while that bridge is queued", speaks(calls).filter((x) => /^runner-pool-/.test(x.id)).length === 1);
    runner.onAlertEvent({ type: "voice.queued", id: "g2", speaker: "gale", estMs: 30_000 });
    runner.onAlertEvent({ type: "voice.done", id: "g1", speaker: "gale" });
    adv(5_000);
    await runner.tick();
    check("look-ahead: the answered cue frees the next one when speech runs low again", gale.sent.length === 2);
    check("look-ahead: the model's answer time (36 s) is learnt: the next cue asks for more speech (50 s)", gale.sent[1]?.body.wantSeconds === 50 && /4 or 5 short sentences/.test(gale.sent[1].body.cue), gale.sent[1]?.body.wantSeconds);
  }
  {
    const { runner, gale, cheif, calls, adv } = mk({});
    runner.onAlertEvent(tor); // merge window open
    adv(1_000);
    await runner.tick();
    check("warnings first: no look-ahead cue to Gale while a warning waits", !gale.sent.some((x) => x.body.lookahead));
    await runner.flushBatch();
    for (const sp of speaks(calls)) runner.onAlertEvent({ type: "voice.done", id: sp.id, speaker: sp.speaker }); // the handoff lines played
    adv(1_000);
    await runner.tick();
    check("warnings first: Cheif gets the warning (steer); no look-ahead cue to Cheif while it is in flight", cheif.sent[0]?.body.type === "nws-alert" && !cheif.sent.some((x) => x.body.lookahead));
    const cb = speaks(calls).filter((x) => x.speaker === "cheif" && /^runner-pool-/.test(x.id));
    check("while Cheif's model writes the read, the air is bridged in Cheif's voice, never with the warning's text", cb.length >= 1 && cb.every((x) => !/4:45|Marion/.test(x.text)), cb.map((x) => x.text));
  }
  {
    const { runner, calls, adv } = mk({});
    runner.onAlertEvent({ type: "voice.stopped", current: null, dropped: [] });
    adv(10_000);
    await runner.tick();
    check("bridge pool: never during the operator's voice.stop hold", !speaks(calls).some((x) => /^runner-pool-/.test(x.id)));
    const f = mk({});
    f.runner.setFrozen(true);
    f.adv(10_000);
    await f.runner.tick();
    check("bridge pool: never while frozen (kill switch)", !speaks(f.calls).length && !f.gale.sent.length);
  }

  // h) the silence log
  {
    const { runner, adv, logs } = mk({ lookahead: false, bridgePool: false, fillers: false, segments: false });
    runner.onAlertEvent({ type: "voice.queued", id: "x", speaker: "gale" });
    runner.onAlertEvent({ type: "voice.started", id: "x", speaker: "gale" });
    runner.onAlertEvent({ type: "voice.done", id: "x", speaker: "gale" });
    adv(4_000);
    await runner.tick();
    check("silence log: nothing under 5 s", !logs.some((l) => /silence/.test(l)));
    adv(2_000);
    await runner.tick();
    check("silence log: a silence past 5 s is logged once, with its cause", logs.filter((l) => /silence 6 s so far: Gale idle on air/.test(l)).length === 1, logs);
    adv(4_000);
    runner.onAlertEvent({ type: "voice.started", id: "y", speaker: "gale" });
    check("silence log: when it ends, its length and cause", logs.some((l) => /silence gap 10 s ended by gale; cause: Gale idle on air/.test(l)) && runner.history().some((h) => h.kind === "silence-gap" && h.seconds === 10));
  }

  // j) every bridge-pool line passes the hub's speak guard on real replay data (both voices)
  {
    const { guardLine } = await import("../lib/voice/guard.mjs");
    const { syncSummary } = await import("../lib/alerts/in-view.mjs");
    const { pluralLabel } = await import("../lib/alerts/overlay-data.mjs");
    const evs = ticks.flat();
    const lastAt = Date.parse(evs.filter((e) => e.type === "alert.new").at(-1)?.at ?? "") || Date.now();
    const reg = createAlertRegistry({ now: () => lastAt });
    for (const e of evs.slice(0, Math.round(evs.length * 0.6))) reg.ingest(e);
    const act = reg.all({ includeEnded: false }).filter((x) => x.state === "active" || x.state === "expiring");
    const byEv = {};
    for (const x of act) byEv[x.emergencyLabel ?? x.event] = (byEv[x.emergencyLabel ?? x.event] ?? 0) + 1;
    const items = Object.entries(byEv).map(([event, count]) => ({ event, count, label: pluralLabel(event, count) }));
    const data = { counter: { items, totals: { all: act.length, warnings: act.filter((x) => /Warning$|Emergency$/.test(x.emergencyLabel ?? x.event)).length, watches: act.filter((x) => /Watch$/.test(x.event)).length } }, ticker: { items: [] } };
    const recapG = { mode: "replay", counts: items.map((i) => ({ label: i.label, count: i.count, event: i.event })), active: act.map((x) => ({ id: x.latestId ?? x.id, event: x.emergencyLabel ?? x.event, counties: (x.counties ?? []).map((c) => c.label), until: x.expires?.spoken ?? null, watchNumber: x.watchNumber ?? null })), inEffect: [] };
    const lines = [...fl.bridgePool({ speaker: "gale", recap: recapG, mode: "replay" }).map((l) => ["gale", l]), ...fl.bridgePool({ speaker: "cheif", recap: recapG, mode: "replay" }).map((l) => ["cheif", l]), ...Object.values(BRIDGE_LINES).map((t) => ["cheif", { kind: "handoff", text: t }])];
    const blocked = [];
    for (const [speaker, l] of lines) {
      const g = guardLine({ text: l.text, speaker, alertId: null, alertIds: [], synced: syncSummary(data), sheets: reg.all({ includeEnded: true }), get: (id) => reg.get(id), context: [], nowMs: lastAt });
      if (!g.ok) blocked.push({ speaker, text: l.text, blocks: g.blocks.map((b) => `${b.rule}: ${b.detail}`) });
    }
    check(`every bridge-pool and handoff line passes the speak guard on replay data (${lines.length} lines, ${act.length} alerts in effect)`, blocked.length === 0 && lines.length > 8, blocked);
  }

  // i) a 20-minute show: 30 s model turns, realistic speech lengths and Kokoro synthesis, two handoffs, two warnings.
  {
    const sim = await simulateShow({ minutes: 20, llmMs: 30_000, tor, svr, recap, nextRisk });
    const worst = Math.max(0, ...sim.gaps.map((g) => g.ms));
    console.log(`    simulated 20 min: ${sim.lines.presenter} presenter lines, ${sim.lines.bridge} bridge lines, ${sim.lines.template} template reads, handoffs ${sim.handoffs.join(", ")}; worst gap ${(worst / 1000).toFixed(1)} s; gaps over 3 s: ${sim.gaps.filter((g) => g.ms > 3000).length}`);
    check("20-minute simulated show: no silence over 5 s anywhere (30 s model turns, Kokoro 1.5 s synthesis)", worst <= 5_000, sim.gaps.sort((a, b) => b.ms - a.ms).slice(0, 5));
    check("the show had both handoffs both ways and both warnings read by Cheif", sim.handoffs.filter((h) => h === "gale->cheif").length === 2 && sim.handoffs.filter((h) => h === "cheif->gale").length >= 2 && sim.warningsRead.length === 2, { handoffs: sim.handoffs, read: sim.warningsRead });
    check("each warning started on air within 35 s of the alert", sim.warningsRead.every((w) => w.afterMs <= 35_000), sim.warningsRead);
    check("Gale never read a warning; no bridge line carried a warning's text", !sim.galeWarningLines && sim.bridgeTexts.every((x) => !/4:45|Tornado Warning for|Severe Thunderstorm Warning for/.test(x)));
    check("no bridge line repeated within 5 minutes (the default no-repeat window)", sim.bridgeRepeatWithin10Min === 0);
    check("the runner logged no silence over 5 s", !sim.logs.some((l) => /silence gap/.test(l)), sim.logs.filter((l) => /silence/.test(l)).slice(0, 5));
    const slow = await simulateShow({ minutes: 20, llmMs: 45_000, tor, svr, recap, nextRisk });
    const worstSlow = Math.max(0, ...slow.gaps.map((g) => g.ms));
    console.log(`    with 45 s model turns: worst gap ${(worstSlow / 1000).toFixed(1)} s, ${slow.lines.bridge} bridge lines, ${slow.logs.filter((l) => /pool exhausted/.test(l)).length} pool-exhausted logs`);
    check("slower model (45 s turns): still no silence over 5 s", worstSlow <= 5_000, slow.gaps.sort((a, b) => b.ms - a.ms).slice(0, 5));
    check("slower model: no bridge line repeated within 5 minutes either", slow.bridgeRepeatWithin10Min === 0);
  }
}

/**
 * A simulated show on a fake clock: the runner (continuous talk on), a hub
 * whose voice queue plays sentences at 400 ms a word +/-15 % with 1.5 s of
 * synthesis before each line (Kokoro), and two presenters whose model turns
 * take llmMs each and answer with one speak call. Returns every silence on
 * air after the first line.
 */
async function simulateShow({ minutes, llmMs, tor, svr, recap, nextRisk }) {
  let t = 5_000_000;
  const end = t + minutes * 60_000;
  const logs = [];
  const timers = [];
  let onAir = "gale";
  const handoffs = [];
  let runner;
  // --- the hub's voice queue
  const emit = (type, p) => runner.onAlertEvent({ type, ...p });
  const vq = [];
  let cur = null; // { item, synthEnd, sentenceEnd, idx }
  let seqN = 0;
  const factors = [0.85, 1.15, 1.0, 0.9, 1.1];
  const words = (s) => s.split(/\s+/).filter(Boolean).length;
  const linesCount = { presenter: 0, bridge: 0, template: 0 };
  const bridgeTexts = [];
  const bridgeSaid = [];
  let galeWarningLines = 0;
  const warningsRead = [];
  const alertAt = {};
  function speak({ speaker, text, priority = "normal", id, front = false, alertId = null, alertKey = null, template = false }) {
    const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
    const item = { id: id ?? `v${++seqN}`, speaker, priority, front, sentences, alertId, alertKey, template };
    if (front) {
      const i = vq.findIndex((q) => q.priority !== "urgent" && !q.front);
      i < 0 ? vq.push(item) : vq.splice(i, 0, item);
      if (cur && cur.item.priority !== "urgent") cur.cut = true;
    } else if (priority === "urgent") {
      const i = vq.findIndex((q) => q.priority !== "urgent");
      i < 0 ? vq.push(item) : vq.splice(i, 0, item);
      if (cur && cur.item.priority !== "urgent") cur.cut = true;
    } else vq.push(item);
    emit("voice.queued", { id: item.id, speaker, priority, alertId, alertKey, template, words: words(text), estMs: Math.max(400, words(text) * 400) });
    if (String(item.id).startsWith("runner-pool") || String(item.id).startsWith("runner-stall")) { linesCount.bridge++; bridgeTexts.push(text); bridgeSaid.push([t, text]); }
    else if (template) linesCount.template++;
    else if (!String(item.id).startsWith("runner-")) linesCount.presenter++;
    return { ok: true, id: item.id };
  }
  let playing = false;
  let lastSoundEnd = null;
  const gaps = [];
  function voiceStep() {
    if (!cur && vq.length) {
      const item = vq.shift();
      cur = { item, synthEnd: t + 1_500, sentenceEnd: null, idx: -1, cut: false };
    }
    if (!cur) return;
    if (cur.idx === -1 && t >= cur.synthEnd) {
      cur.idx = 0;
      emit("voice.started", { id: cur.item.id, speaker: cur.item.speaker, priority: cur.item.priority, alertId: cur.item.alertId, template: cur.item.template });
      if (cur.item.priority === "urgent" && cur.item.alertId) {
        const k = cur.item.alertKey ?? cur.item.alertId;
        if (alertAt[k] != null && !warningsRead.some((w) => w.key === k)) warningsRead.push({ key: k, afterMs: t - alertAt[k], template: cur.item.template });
      }
      startSentence();
    } else if (cur.idx >= 0 && t >= cur.sentenceEnd) {
      cur.idx++;
      if (cur.cut || cur.idx >= cur.item.sentences.length) {
        emit("voice.done", { id: cur.item.id, speaker: cur.item.speaker });
        playing = false;
        lastSoundEnd = t;
        cur = null;
        return voiceStep();
      }
      startSentence();
    }
  }
  function startSentence() {
    const s = cur.item.sentences[cur.idx];
    const ms = Math.round(Math.max(400, words(s) * 400) * factors[(seqN + cur.idx) % factors.length]);
    cur.sentenceEnd = t + ms;
    if (!playing && lastSoundEnd != null && t - lastSoundEnd > 0) gaps.push({ at: t, ms: t - lastSoundEnd, before: `${cur.item.speaker}: ${s.slice(0, 40)}` });
    playing = true;
    const rest = cur.item.sentences.slice(cur.idx + 1).reduce((n, x) => n + Math.max(400, words(x) * 400), 0);
    emit("voice.sentence", { id: cur.item.id, speaker: cur.item.speaker, index: cur.idx, of: cur.item.sentences.length, durationMs: ms, restEstMs: rest });
  }
  // --- presenters: one model turn at a time, llmMs each, one speak call at the end
  const mkPresenter = (name) => {
    const p = { name, q: [], turn: null };
    p.link = {
      name,
      send: async (m, o = {}) => {
        let body = {};
        try { body = parseMessage(m).body; } catch { body = { plain: m }; }
        if (o.turnPolicy === "steer" && p.turn && body.type === "nws-alert") p.q.unshift(body);
        else if (o.turnPolicy === "steer" && !p.turn) p.q.unshift(body);
        else if (o.turnPolicy === "steer") { /* joins the running turn: a note needs no words */ }
        else p.q.push(body);
        return { ok: true };
      },
      poll: async () => ({ ok: true }),
      isIdle: () => !p.turn && !p.q.length,
      status: () => ({}),
    };
    p.step = () => {
      if (!p.turn && p.q.length) p.turn = { body: p.q.shift(), endAt: t + llmMs };
      if (p.turn && t >= p.turn.endAt) {
        const b = p.turn.body;
        p.turn = null;
        const say = (text, extra = {}) => (onAir === name ? speak({ speaker: name, text, ...extra }) : null);
        if (b.type === "nws-alert" && b.priority === "warning") {
          if (name === "gale") galeWarningLines++;
          const a = b.alerts?.[0];
          say("A Tornado Warning for Marion County, Tennessee, until 4:45 PM Central. A tornado was indicated by radar near Jasper, moving east at 30 miles per hour. Get to your safe place now, the lowest floor, an interior room.", { priority: "urgent", alertId: b.alertId, alertKey: a?.key ?? null });
        } else if (b.type === "handoff" || b.plain) {
          // off air, or a note: no words
        } else if (b.type) {
          // the model answers with about the speech it was asked for (150 words a minute)
          const n = Math.round(((b.wantSeconds ?? 30) * 1000) / 400);
          const sent = [];
          for (let left = n; left > 0; left -= 16) sent.push(Array.from({ length: Math.min(16, left) }, (_, i) => (i ? "word" : "Here")).join(" ") + ".");
          say(sent.join(" "));
        }
      }
    };
    return p;
  };
  const cheif = mkPresenter("cheif");
  const gale = mkPresenter("gale");
  runner = createShowRunner({
    director: "off", // shot plans and map-follow have their own section (lib/show-runner/director.mjs)
    eve: { cheif: cheif.link, gale: gale.link },
    now: () => t,
    log: (m) => logs.push(m),
    mergeMs: 1_500,
    setTimer: (fn, ms) => (timers.push({ at: t + ms, fn }), timers.length),
    clearTimer: () => {},
    nextRisk: async () => nextRisk,
    switchOnAir: async (sp) => {
      handoffs.push(`${onAir}->${sp}`);
      onAir = sp;
      return { ok: true, onAir: sp };
    },
    hub: async (command, args = {}) => {
      { const sv = strictVisual(command, args); if (sv) return sv; }
      if (command === "voice.speak") {
        if (args.speaker !== onAir) return { ok: false, status: 409, body: { ok: false, error: "not on air" } };
        const r = speak({ speaker: args.speaker, text: args.text, id: args.id, front: !!args.handoff });
        return { ok: true, status: 200, body: { ok: true, id: r.id } };
      }
      if (command === "voice.template") {
        const ev = [tor, svr].find((e) => e.id === args.alertId);
        const r = speak({ speaker: "cheif", text: "The National Weather Service has issued a warning for this area. Take shelter now if you are in the warned area. Details follow on screen.", priority: "urgent", alertId: args.alertId, alertKey: ev?.key ?? null, template: true });
        return { ok: true, status: 200, body: { ok: true, id: r.id, spokenText: "template" } };
      }
      if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, mode: "live", current: cur ? { id: cur.item.id, speaker: cur.item.speaker } : null, queue: vq.map((q) => ({ id: q.id, speaker: q.speaker })) } };
      if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, ...recap } };
      if (command === "alerts.fact") return { ok: false, status: 404, body: { ok: false } };
      return { ok: true, status: 200, body: { ok: true } };
    },
  });
  runner.setOnAir("gale");
  const warnAt = [{ at: t + 5 * 60_000, evt: { ...clone(tor), mode: "live" } }, { at: t + 12 * 60_000, evt: { ...clone(svr), mode: "live" } }];
  let nextTick = t;
  for (; t <= end; t += 100) {
    for (const w of warnAt) if (!w.done && t >= w.at) { w.done = true; alertAt[w.evt.key] = t; runner.onAlertEvent(w.evt); }
    for (const tm of timers) if (!tm.done && t >= tm.at) { tm.done = true; await tm.fn(); }
    cheif.step();
    gale.step();
    voiceStep();
    if (t >= nextTick) {
      nextTick = t + 500;
      await runner.tick();
      await runner.idle();
    }
  }
  let rep = 0;
  for (let i = 0; i < bridgeSaid.length; i++) for (let j = i + 1; j < bridgeSaid.length; j++) if (bridgeSaid[j][1] === bridgeSaid[i][1] && bridgeSaid[j][0] - bridgeSaid[i][0] < 300_000) rep++;
  return { gaps, logs, handoffs, lines: linesCount, bridgeTexts, galeWarningLines, warningsRead, bridgeRepeatWithin10Min: rep };
}

// ---------------------------------------------------------------------------
console.log("\n13. Locked sequences in the runner: re-entry after a cut, the bank as one sequence, tool lists in every cue, handoff and handback");
{
  const { BRIDGE_LINES, HANDOFF_LINES } = await import("../lib/show-runner/policy.mjs");
  const { createSegmentBank } = await import("../lib/show-runner/segment-bank.mjs");
  const tor = clone(allEvents.find((e) => e.type === "alert.new" && e.event === "Tornado Warning" && e.areas.includes("Marion, TN")));
  const recap = {
    mode: "live",
    syncClock: "Mon 2026-12-14 4:00 PM CST (UTC-06:00)",
    counts: [{ label: "Tornado Warning", count: 1 }, { label: "Tornado Watch", count: 1 }],
    active: [
      { id: tor.id, event: "Tornado Warning", counties: ["Marion County, Tennessee"], until: "4:45 PM Central", expiresAt: "Mon 2026-12-14 4:45 PM CST (UTC-06:00)", willBeNear: [] },
      { id: "tw", event: "Tornado Watch", watchNumber: 612, counties: ["Marion County, Tennessee", "Grundy County, Tennessee"], until: "9:00 PM Central", expiresAt: "Mon 2026-12-14 9:00 PM CST (UTC-06:00)", willBeNear: [] },
    ],
    recentlyEnded: [],
    inEffect: [],
  };
  const fakeLink = (name) => {
    const l = { name, sent: [], idle: true, send: async (m, o = {}) => (l.sent.push({ m, o, body: (() => { try { return parseMessage(m).body; } catch { return null; } })() }), { ok: true }), poll: async () => ({ ok: true }), isIdle: () => l.idle, status: () => ({}) };
    return l;
  };
  // Modeled on section 12's mk(), with sequences on (the default) and a hub that takes voice.sequence.
  const mk = (over = {}) => {
    let t = 3_000_000;
    const calls = [];
    const logs = [];
    const cheif = fakeLink("cheif");
    const gale = fakeLink("gale");
    let onAir = "gale";
    const voice = { mode: "live", current: null, queue: [] };
    const runner = createShowRunner({
      director: "off",
      scenePolicy: "off",
      eve: { cheif, gale },
      now: () => t,
      mergeMs: 10,
      log: (m) => logs.push(m),
      setTimer: () => 0,
      clearTimer: () => {},
      switchOnAir: async (sp) => (calls.push(["onAir", sp]), (onAir = sp), { ok: true, onAir: sp }),
      hub: async (command, args, o = {}) => {
        { const sv = strictVisual(command, args); if (sv) return sv; }
        calls.push([command, args, !!o.admin]);
        if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, ...recap } };
        if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, ...voice } };
        if (command === "voice.template") return { ok: true, status: 200, body: { ok: true, id: "v-tpl", spokenText: "template" } };
        if (command === "voice.speak" && args.speaker !== onAir) return { ok: false, status: 409, body: { ok: false, error: `${args.speaker} is not on air` } };
        if (command === "voice.sequence") return { ok: true, status: 200, body: { ok: true, id: args.id, kind: args.kind, lines: args.lines.map((l, i) => ({ id: `${args.id}.${i + 1}`, speaker: l.speaker })) } };
        if (command === "alerts.fact") return { ok: false, status: 404, body: { ok: false } };
        return { ok: true, status: 200, body: { ok: true, id: args?.id ?? "v1" } };
      },
      ...over,
    });
    runner.setOnAir("gale");
    return { runner, cheif, gale, calls, logs, voice, adv: (ms) => (t += ms), now: () => t, onAir: () => onAir };
  };
  const seqCalls = (calls, kind) => calls.filter((c) => c[0] === "voice.sequence" && (!kind || c[1].kind === kind));
  const speaks = (calls) => calls.filter((c) => c[0] === "voice.speak").map((c) => c[1]);
  const quiet = { lookahead: false, bridgePool: false, fillers: false, segments: false };
  const cut = (over = {}) => ({ type: "voice.seq", id: "list-1", kind: "list", state: "cut-by-warning", owner: "gale", lines: 3, playedLines: 1, lineIds: ["list-1.1", "list-1.2", "list-1.3"], lineSpeakers: ["gale", "gale", "gale"], droppedLines: ["list-1.2", "list-1.3"], ...over });

  // a) re-entry after a cut sequence: the presenter on air is cued; the runner speaks itself after 12 s
  {
    const { runner, gale, cheif, calls, adv, logs } = mk(quiet);
    check("re-entry: default wait is 12 s", (await import("../lib/show-runner/runner.mjs")).RUNNER_DEFAULTS.reentryMs === 12_000);
    const src13 = readFile(join(ROOT, "scripts", "show-runner.mjs"), "utf8");
    check("sequences and the re-entry wait have env settings in scripts/show-runner.mjs (SHOW_RUNNER_SEQUENCES, SHOW_RUNNER_REENTRY_SECONDS)", /sequences:\s*\(env\.SHOW_RUNNER_SEQUENCES/.test(src13) && /reentryMs:\s*num\(env\.SHOW_RUNNER_REENTRY_SECONDS, 12\)/.test(src13));
    runner.onAlertEvent(cut());
    check("re-entry: the cut is logged with what was dropped", logs.some((l) => /seq list-1 kind=list cut-by-warning: 2 line\(s\) dropped/.test(l)), logs.slice(-3));
    await runner.tick();
    const cue = gale.sent.at(-1);
    check("re-entry: Gale (on air, the cut sequence's speaker) is cued once with turnPolicy queue; Cheif gets nothing", gale.sent.length === 1 && cue.o.turnPolicy === "queue" && cheif.sent.length === 0);
    check("re-entry cue: never resume, ONE speak call with lines[] and sequenceKind reentry, the count dropped, and a tool list", /Do not pick up where it stopped/.test(cue.m) && /sequenceKind "reentry"/.test(cue.m) && /2 line\(s\) were dropped/.test(cue.m) && /Tools that fit: obs_scene .*radar_view .*crew_point/.test(cue.m), cue.m);
    check("re-entry: nothing of the cut sequence is resumed by the runner", seqCalls(calls).length === 0 && speaks(calls).length === 0);
    adv(11_000);
    await runner.tick();
    check("re-entry: at 11 s the runner still waits for Gale", seqCalls(calls, "reentry").length === 0 && gale.sent.length === 1);
    adv(1_500);
    await runner.tick();
    const rs = seqCalls(calls, "reentry");
    check("re-entry: after 12 s with no line from Gale, the runner says one itself as a reentry sequence (admin, owner runner, Gale's voice)", rs.length === 1 && rs[0][2] === true && rs[0][1].owner === "runner" && rs[0][1].lines.length === 1 && rs[0][1].lines[0].speaker === "gale" && !/Tornado|until|Warning/.test(rs[0][1].lines[0].text), rs[0]?.[1]);
    check("re-entry: logged, and said once only", logs.some((l) => /re-entry: no line from gale in 12 s; the runner said one \(queued\)/.test(l)));
    adv(30_000);
    await runner.tick();
    check("re-entry: done after that (no second cue, no second runner line)", seqCalls(calls, "reentry").length === 1 && gale.sent.length === 1);
  }
  {
    const { runner, gale, calls, adv, logs } = mk(quiet);
    runner.onAlertEvent(cut());
    await runner.tick();
    adv(4_000);
    runner.onAlertEvent({ type: "voice.queued", id: "g-re", speaker: "gale", estMs: 4_000 });
    await runner.tick();
    adv(20_000);
    await runner.tick();
    check("re-entry: when Gale writes it, the runner says nothing", seqCalls(calls, "reentry").length === 0 && gale.sent.length === 1 && logs.some((l) => /re-entry: gale wrote it/.test(l)));
  }
  {
    const { runner, gale, cheif, calls, adv } = mk(quiet);
    runner.onAlertEvent(cut({ kind: "reentry", id: "re-1" }));
    runner.onAlertEvent(cut({ id: "full", droppedLines: [] }));
    await runner.tick();
    adv(13_000);
    await runner.tick();
    check("re-entry: a cut re-entry, or a cut with nothing dropped, gets no re-entry", gale.sent.length === 0 && cheif.sent.length === 0 && seqCalls(calls).length === 0);
  }
  {
    const { runner, gale, calls, adv, voice } = mk(quiet);
    runner.onAlertEvent(cut());
    voice.current = { id: "warn", speaker: "cheif" };
    await runner.tick();
    adv(13_000);
    await runner.tick();
    check("re-entry: waits while Cheif's warning read is still playing", gale.sent.length === 0 && seqCalls(calls).length === 0);
    voice.current = null;
    await runner.tick();
    check("re-entry: cued once the warning is read", gale.sent.length === 1 && /reentry/.test(gale.sent[0].m));
  }

  // b) a banked segment airs as one voice.sequence (pre-voiced, back to back)
  {
    let bt = 3_000_000;
    const bank = createSegmentBank({ now: () => bt, minSeconds: 2, targetSeconds: 40 });
    const audio = (ms) => ({ audioBase64: Buffer.from("x").toString("base64"), mime: "audio/wav", durationMs: ms });
    bank.add({ id: "b1", speaker: "gale", kind: "outlook", mode: "live", lines: [{ text: "Bank line one.", visual: { scene: "Outlook", spc: "day1" }, audio: audio(8_000), durationMs: 8_000 }, { text: "Bank line two.", visual: { same: true }, audio: audio(8_000), durationMs: 8_000 }, { text: "Bank line three.", visual: { same: true }, audio: audio(8_000), durationMs: 8_000 }] });
    const { runner, calls, logs } = mk({ ...quiet, segmentBank: bank, now: () => bt });
    await runner.tick();
    const bs = seqCalls(calls, "bank");
    check("bank: the segment airs as ONE voice.sequence kind bank (id bank-<segment>, admin, owner runner)", bs.length === 1 && bs[0][1].id === "bank-b1" && bs[0][2] === true && bs[0][1].owner === "runner", bs.map((c) => c[1].id));
    check("bank: all three lines in order, each with its pre-voiced audio (no TTS again)", bs[0]?.[1].lines.map((l) => l.text).join("|") === "Bank line one.|Bank line two.|Bank line three." && bs[0][1].lines.every((l) => l.speaker === "gale" && l.preSynthesized?.audioBase64));
    check("bank: no single voice.speak lines for it", speaks(calls).length === 0 && bank.list().length === 0 && logs.some((l) => /seq bank-b1 kind=bank lines=3 queued/.test(l)));
  }

  // c) handoff with sequences on: Gale's toss and Cheif's answer as one locked sequence, gate all
  let warnCue = null;
  {
    const { runner, cheif, gale, calls } = mk(quiet);
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    const hs = seqCalls(calls, "handoff");
    const iSeq = calls.findIndex((c) => c[0] === "voice.sequence" && c[1].kind === "handoff");
    const iAir = calls.findIndex((c) => c[0] === "onAir" && c[1] === "cheif");
    check("handoff: one voice.sequence kind handoff, gate all, admin, before the air goes to Cheif", hs.length === 1 && hs[0][1].gate === "all" && hs[0][2] === true && iSeq >= 0 && iAir > iSeq, calls.map((c) => c[0] + ":" + (c[1]?.kind ?? c[1]?.speaker ?? c[1])));
    check("handoff: lines are Gale's toss then Cheif's answer", hs[0]?.[1].lines.map((l) => `${l.speaker}:${l.text}`).join("|") === `gale:${HANDOFF_LINES.warning}|cheif:${BRIDGE_LINES.warning}`, hs[0]?.[1].lines);
    check("handoff: no separate front lines (handoff voice.speak / bridge) when the sequence is queued", !speaks(calls).some((s) => s.handoff));
    check("handoff: Cheif is woken once, and told the bridge is on air", cheif.sent.length === 1 && cheif.sent[0].body?.handoff?.bridge === BRIDGE_LINES.warning);
    check("handoff: Gale gets the off-air note with her line", gale.sent.some((s) => s.body?.type === "handoff" && s.o.turnPolicy === "steer"));
    warnCue = cheif.sent[0];
  }
  {
    // the sequence refused (voice.sequence answers 503): the old front lines still carry the handoff
    const calls2 = [];
    const { runner } = mk({ ...quiet, hub: async (command, args, o = {}) => {
        { const sv = strictVisual(command, args); if (sv) return sv; }
      calls2.push([command, args, !!o.admin]);
      if (command === "voice.sequence") return { ok: false, status: 503, body: { ok: false, error: "voice off" } };
      if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, ...recap } };
      if (command === "voice.status") return { ok: true, status: 200, body: { ok: true, mode: "live", current: null, queue: [] } };
      if (command === "alerts.fact") return { ok: false, status: 404, body: { ok: false } };
      return { ok: true, status: 200, body: { ok: true, id: args?.id ?? "v1" } };
    } });
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    const sp = speaks(calls2);
    check("handoff: a refused sequence falls back to Gale's front line and Cheif's bridge", sp.some((s) => s.speaker === "gale" && s.handoff && s.text === HANDOFF_LINES.warning) && sp.some((s) => s.speaker === "cheif" && s.text === BRIDGE_LINES.warning));
  }

  // d) handback with sequences on: Cheif's toss and Gale's answer, gate normal, then Gale's cue
  let handbackCue = null;
  {
    const { runner, gale, calls, adv, onAir } = mk({ ...quiet, handbackMs: 8_000 });
    runner.setOnAir("cheif");
    runner.onAlertEvent(tor);
    await runner.flushBatch();
    runner.onAlertEvent({ type: "voice.queued", id: "c1", speaker: "cheif", alertId: tor.id, alertKey: tor.key });
    await runner.tick();
    runner.onAlertEvent({ type: "voice.started", id: "c1", speaker: "cheif" });
    runner.onAlertEvent({ type: "voice.done", id: "c1", speaker: "cheif" });
    adv(9_000);
    await runner.tick();
    const hb = seqCalls(calls, "handback");
    const iSeq = calls.findIndex((c) => c[0] === "voice.sequence" && c[1].kind === "handback");
    const iAir = calls.findIndex((c) => c[0] === "onAir" && c[1] === "gale");
    check("handback: one voice.sequence kind handback, gate normal, before the air goes to Gale", hb.length === 1 && hb[0][1].gate === "normal" && iSeq >= 0 && iAir > iSeq && onAir() === "gale");
    check("handback: lines are Cheif's 'Gale, back to you.' then Gale's 'Thanks, Cheif.'", hb[0]?.[1].lines.map((l) => `${l.speaker}:${l.text}`).join("|") === `cheif:${HANDOFF_LINES.handback}|gale:${BRIDGE_LINES.handback}`, hb[0]?.[1].lines);
    check("handback: no separate handback / bridge voice.speak lines", !speaks(calls).some((s) => /^runner-(handback|bridge)-/.test(s.id ?? "")));
    handbackCue = gale.sent.at(-1);
    check("handback: Gale's cue (queued) says the bridge is already on air, don't repeat it", handbackCue?.o.turnPolicy === "queue" && handbackCue?.body?.handback?.bridge === BRIDGE_LINES.handback && /don't repeat/.test(handbackCue?.body?.handback?.bridgeNote ?? ""), handbackCue?.body);
  }

  // e) a tool list in every cue: every message that asks a presenter to speak carries tools (structured cues) or "Tools that fit" (plain cues)
  {
    const sentAll = [];
    // warning wake, handback cue (above), and a look-ahead run and filler run of a quiet stretch
    if (warnCue) sentAll.push(["warning", warnCue]);
    if (handbackCue) sentAll.push(["handback", handbackCue]);
    {
      const { runner, gale, adv } = mk({ bridgePool: false, segments: false, fillers: false, lookahead: true });
      for (let i = 0; i < 12; i++) { adv(5_000); await runner.tick(); }
      for (const s of gale.sent) sentAll.push(["lookahead", s]);
    }
    {
      const { runner, gale, adv } = mk({ bridgePool: false, segments: false, lookahead: false, fillers: true });
      for (let i = 0; i < 30; i++) { adv(5_000); await runner.tick(); }
      for (const s of gale.sent) sentAll.push(["filler", s]);
    }
    {
      const { runner, gale } = mk(quiet);
      runner.onAlertEvent(cut());
      await runner.tick();
      for (const s of gale.sent) sentAll.push(["reentry", s]);
    }
    const cues = sentAll.filter(([, s]) => !(s.body && s.body.type === "handoff"));
    const kinds = new Set(cues.map(([k]) => k));
    check("tool lists: cues seen for warning, handback, look-ahead, filler and re-entry", ["warning", "handback", "lookahead", "filler", "reentry"].every((k) => kinds.has(k)), [...kinds]);
    const missing = cues.filter(([, s]) => (s.body ? !(Array.isArray(s.body.tools) && s.body.tools.length > 0 && s.body.tools.every((x) => typeof x === "string" && x.length > 0)) : !/Tools that fit:/.test(s.m))).map(([k, s]) => `${k}: ${s.m.slice(0, 80)}`);
    check(`tool lists: every one of ${cues.length} cues lists its tools`, cues.length >= 5 && missing.length === 0, missing);
    check("tool lists: the warning cue points at the warning it is about", (warnCue?.body?.tools ?? []).some((x) => x.includes(`warning:${tor.id}`)) && (warnCue?.body?.tools ?? []).some((x) => /obs_scene Warning Focus/.test(x)), warnCue?.body?.tools);
  }
}

// ---------------------------------------------------------------------------
console.log("\n5. Agent folders: tools added, meteorologist instructions and skills untouched");
{
  const tools = (a) => readdirSync(join(ROOT, "agents", a, "agent", "tools"));
  const pres = ["cheif-presenter", "gale-presenter"];
  const met = ["cheif-meteorologist", "gale-meteorologist"];
  check("presenters have overlay_list, overlay_stage, overlay_take", pres.every((a) => ["overlay_list.ts", "overlay_stage.ts", "overlay_take.ts"].every((f) => tools(a).includes(f))));
  check("meteorologists have brief_presenter and lower_third, and no presenter overlay tools", met.every((a) => tools(a).includes("brief_presenter.ts") && tools(a).includes("lower_third.ts") && !tools(a).some((f) => f.startsWith("overlay_"))));
  check("presenters do not have lower_third (the meteorologists run the lower third)", pres.every((a) => !tools(a).includes("lower_third.ts")));
  check("presenters do not have brief_presenter", pres.every((a) => !tools(a).includes("brief_presenter.ts")));
  let changed = "";
  try {
    // The four show agents only (camera-scout, added later, has its own folder).
    const four = [...pres, ...met];
    changed = execFileSync("git", ["diff", "--name-only", "16d5936", "--", ...four.flatMap((a) => [`agents/${a}/agent/instructions.md`, `agents/${a}/agent/skills`])], { cwd: ROOT }).toString().trim();
  } catch {
    changed = "(git unavailable)";
  }
  // The presenters' instructions and skills changed on purpose after the 2026-12-20 rehearsals
  // (speak tool, fact sheets, the speak guard, handoffs; approved by Hussain). The
  // meteorologists' instructions and skills stay as they were at 16d5936.
  const presenterPaths = (f) => /^agents\/(cheif|gale)-presenter\/agent\/(instructions\.md|skills\/)/.test(f);
  // 2026-12-22 (approved by Hussain): the meteorologists run the lower third, so their
  // instructions.md gained a short lower-third section and briefing-writing one line.
  // 2026-12-27 (approved by Hussain): briefing-writing also gained the "On-air graphics" pointer to docs/DESIGN.md.
  // 2026-12-27 (approved by Hussain): the graphic tool: the instructions' overlay line allows it, and
  // briefing-writing gained "On-air graphics with graphic" plus references/on-air-graphics.md.
  // 2026-12-27 (approved by Hussain): the broadcast skill (every line's visual, scene rules) for all four crew agents.
  const lowerThirdPaths = (f) => /^agents\/(cheif|gale)-meteorologist\/agent\/(instructions\.md|skills\/briefing-writing\/SKILL\.md|skills\/briefing-writing\/references\/on-air-graphics\.md|skills\/broadcast\/SKILL\.md)$/.test(f);
  changed = changed.split("\n").filter((f) => f && !presenterPaths(f) && !lowerThirdPaths(f)).join("\n");
  check("no meteorologist instructions.md or skill changed since 16d5936 (beyond the approved lower-third lines)", changed === "", changed);
  check("presenters have the read-only alert_facts and active_recap tools", pres.every((a) => ["alert_facts.ts", "active_recap.ts", "speak.ts"].every((f) => tools(a).includes(f))));
  check("Gale has the read-only SPC and radar walk-through tools; Cheif does not need them", ["spc_outlook_summary.ts", "spc_discussions_summary.ts", "radar_walkthrough.ts"].every((f) => tools("gale-presenter").includes(f)));
  const { readFileSync: rf } = await import("node:fs");
  const speakSrc = pres.map((a) => rf(join(ROOT, "agents", a, "agent", "tools", "speak.ts"), "utf8"));
  check("both speak tools end the turn (no unheard text reply) and pass alertId to the guard", speakSrc.every((x) => /endsTurn: true/.test(x) && /alertId/.test(x)));
  check("Gale's speak tool has no urgent priority (only Cheif reads warnings)", !/"urgent"/.test(speakSrc[1]) && /"urgent"/.test(speakSrc[0]));
}

// ---------------------------------------------------------------------------
console.log("\n14. Broadcast cues: every line the runner queued in this file carried a visual");
{
  check("no runner line reached a hub without a valid visual (handoffs, handbacks, bridges, stalls, pool lines, re-entries, bank segments)", missingVisuals.length === 0, missingVisuals.slice(0, 5));
  const src = readFile(join(ROOT, "lib", "show-runner", "runner.mjs"), "utf8");
  const speakCalls = src.match(/hub\("voice\.(speak|sequence)"[^\n]*/g) ?? [];
  check("every voice.speak / voice.sequence call in the runner passes a visual (its own, or the default for its kind)", speakCalls.length >= 2 && speakCalls.every((l) => /visual|lines: cued/.test(l)), speakCalls);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
