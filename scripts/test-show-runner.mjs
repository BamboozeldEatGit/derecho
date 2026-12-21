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
import { overlayList, overlayStage, overlayTake, isDataOverlay } from "../lib/show-runner/overlays.mjs";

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
  const q1 = await runner.brief({ from: "cheif-meteorologist", presenter: "cheif", text: "Q1: queued note one.", priority: "queued" });
  const q2 = await runner.brief({ from: "cheif-meteorologist", presenter: "cheif", text: "Q2: queued note two.", priority: "queued" });
  await runner.tick();
  check("queued briefings wait while the presenter is busy", q1.ok && q1.delivery === "queued" && q2.position === 2 && cheif.received.length === 1, { q1, q2, n: cheif.received.length });
  const u = await runner.brief({ from: "gale-meteorologist", presenter: "gale", text: "U: urgent note.", priority: "urgent" });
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
  const uw = await runner.brief({ from: "gale-meteorologist", presenter: "gale", text: "W: warning detail from the tools.", priority: "urgent", warning: true, alertIds: ["urn:x"] });
  const cw = bodies(cheif).at(-1);
  check("urgent warning briefing from Gale's meteorologist goes to Cheif (through Cheif's queue) after a handoff", uw.ok && uw.target === "cheif" && uw.delivery === "sent" && onAirCalls.at(-1) === "cheif" && cw.body.handoff?.from === "gale" && cw.body.text === "W: warning detail from the tools.", { uw, body: cw?.body });
  check("Gale gets the handoff note", bodies(gale).some((x) => x.body.type === "handoff"));

  // Queued warning briefing from Gale's meteorologist targets Cheif.
  cheif.settleAll();
  gale.settleAll();
  await runner.tick();
  const qw = await runner.brief({ from: "gale-meteorologist", presenter: "gale", text: "QW: warning follow-up.", priority: "queued", warning: true });
  check("queued warning-class briefing is for Cheif", qw.ok && qw.target === "cheif");
  await runner.tick();
  check("and is delivered to Cheif when idle", bodies(cheif).at(-1).body.text === "QW: warning follow-up.");

  // Non-warning queued briefing from Gale's meteorologist goes to Gale.
  gale.settleAll();
  cheif.settleAll();
  await runner.tick();
  const qg = await runner.brief({ from: "gale-meteorologist", presenter: "gale", text: "QG: for Gale.", priority: "queued" });
  await runner.tick();
  check("queued routine briefing goes to the meteorologist's own presenter", qg.target === "gale" && bodies(gale).at(-1).body.text === "QG: for Gale.");

  // Cap and expiry: keep Cheif busy.
  await runner.tick();
  const busy = cheif.open() || (await cheifLink.send("[test] busy again", { turnPolicy: "queue" }), true);
  await runner.tick();
  const caps = [];
  for (let i = 0; i < 4; i++) caps.push(await runner.brief({ from: "cheif-meteorologist", presenter: "cheif", text: `C${i}`, priority: "queued" }));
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
      { id: "lower-third", name: "Lower third", animation: { enter: 20, leave: 20 }, props: [{ key: "headline", type: "string", default: "" }] },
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
    check("overlay_list (on air): editorial = registered minus data; data overlays listed read-only", list.ok && list.editorial.map((o) => o.id).join() === "lower-third" && ["radar", "alert-ticker", "alert-counter"].every((id) => list.dataOverlays.includes(id)), list);
    const sData = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "alert-counter" });
    const sRadar = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "radar", props: { view: "okc" } });
    check("overlay_stage refuses data overlays (alert counter, radar)", !sData.ok && sData.refused && !sRadar.ok && sRadar.refused, [sData, sRadar]);
    const sUnknown = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "made-up" });
    check("overlay_stage refuses an unregistered id", !sUnknown.ok && /Unknown overlay/.test(sUnknown.error));
    const s1 = await overlayStage(ctx("cheif"), { tab: "red", overlayId: "lower-third", props: { headline: "Test headline" }, idempotencyKey: "cheif-t-1" });
    check("overlay_stage stages an editorial overlay", s1.ok && s1.overlayId === "lower-third" && s1.enabled === true, s1);
    // Data overlays live (operator's doing): radar + counter go live through purple.
    await cmd("tab.stage", { tab: "purple", overlayId: "radar", props: { view: "national" } });
    await cmd("tab.stage", { tab: "purple", overlayId: "alert-counter" });
    const gp = await cmd("tab.go", { tab: "purple", animate: false });
    check("(setup) operator puts radar and the counter live", gp.ok, gp.body);
    await sleep(2100);
    const t1 = await overlayTake(ctx("cheif"), { tab: "red", animate: false, idempotencyKey: "cheif-t-2" });
    const st1 = await cmd("state.get");
    const live1 = st1.body.live.map((o) => o.id).sort();
    check("overlay_take takes the editorial tab live; data overlays stay exactly as they were", t1.ok && JSON.stringify(live1) === JSON.stringify(["alert-counter", "lower-third", "radar"]) && st1.body.liveOverlayProps.radar?.view === "national", { t1, live1, props: st1.body.liveOverlayProps });
    // A tab that would change a data overlay is refused.
    await cmd("tab.stage", { tab: "blue", overlayId: "lower-third", props: { headline: "B" } });
    await cmd("tab.stage", { tab: "blue", overlayId: "alert-ticker" });
    await sleep(2100);
    const tb = await overlayTake(ctx("cheif"), { tab: "blue" });
    await cmd("tab.stage", { tab: "yellow", overlayId: "lower-third", props: { headline: "Y" } });
    await cmd("tab.stage", { tab: "yellow", overlayId: "alert-counter", enabled: false });
    const ty = await overlayTake(ctx("cheif"), { tab: "yellow" });
    await cmd("tab.stage", { tab: "green", overlayId: "lower-third", props: { headline: "G" } });
    await cmd("tab.stage", { tab: "green", overlayId: "radar", props: { view: "dfw" } });
    const tg = await overlayTake(ctx("cheif"), { tab: "green" });
    const st2 = await cmd("state.get");
    check("overlay_take refuses a tab that would put a data overlay on air", !tb.ok && tb.refused && /alert-ticker \(would go on air\)/.test(tb.error), tb);
    check("... or take one off air", !ty.ok && ty.refused && /alert-counter \(would go off air\)/.test(ty.error), ty);
    check("... or change a data overlay's props (radar view)", !tg.ok && tg.refused && /radar \(props would change\)/.test(tg.error), tg);
    check("refused takes left live untouched", JSON.stringify(st2.body.live.map((o) => o.id).sort()) === JSON.stringify(live1) && st2.body.liveOverlayProps.radar?.view === "national");
    check("isDataOverlay is conservative (alert/radar/ticker/counter/bug ids)", isDataOverlay("alert-box") && isDataOverlay("bug-time") && isDataOverlay("severe-alert-crawl") && !isDataOverlay("lower-third"));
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
      body: JSON.stringify({ from: "gale-meteorologist", presenter: "gale", text: "Quiet-day note for Gale.", priority: "queued" }),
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
      eve: { cheif, gale },
      meteorologists: { gale: met },
      now: () => t,
      mergeMs: 10,
      handbackMs: 20_000,
      galeSegmentMs: 60_000,
      switchOnAir: async (sp) => (calls.push(["onAir", sp]), { ok: true, onAir: sp }),
      hub: async (command, args, o = {}) => {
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
console.log("\n5. Agent folders: tools added, meteorologist instructions and skills untouched");
{
  const tools = (a) => readdirSync(join(ROOT, "agents", a, "agent", "tools"));
  const pres = ["cheif-presenter", "gale-presenter"];
  const met = ["cheif-meteorologist", "gale-meteorologist"];
  check("presenters have overlay_list, overlay_stage, overlay_take", pres.every((a) => ["overlay_list.ts", "overlay_stage.ts", "overlay_take.ts"].every((f) => tools(a).includes(f))));
  check("meteorologists have brief_presenter and no overlay tools", met.every((a) => tools(a).includes("brief_presenter.ts") && !tools(a).some((f) => f.startsWith("overlay_"))));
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
  changed = changed.split("\n").filter((f) => f && !presenterPaths(f)).join("\n");
  check("no meteorologist instructions.md or skill changed since 16d5936", changed === "", changed);
  check("presenters have the read-only alert_facts and active_recap tools", pres.every((a) => ["alert_facts.ts", "active_recap.ts", "speak.ts"].every((f) => tools(a).includes(f))));
  check("Gale has the read-only SPC and radar walk-through tools; Cheif does not need them", ["spc_outlook_summary.ts", "spc_discussions_summary.ts", "radar_walkthrough.ts"].every((f) => tools("gale-presenter").includes(f)));
  const { readFileSync: rf } = await import("node:fs");
  const speakSrc = pres.map((a) => rf(join(ROOT, "agents", a, "agent", "tools", "speak.ts"), "utf8"));
  check("both speak tools end the turn (no unheard text reply) and pass alertId to the guard", speakSrc.every((x) => /endsTurn: true/.test(x) && /alertId/.test(x)));
  check("Gale's speak tool has no urgent priority (only Cheif reads warnings)", !/"urgent"/.test(speakSrc[1]) && /"urgent"/.test(speakSrc[0]));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
