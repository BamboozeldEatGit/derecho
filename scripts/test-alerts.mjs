#!/usr/bin/env node
// test:alerts — the alert sync: area filter, conditional fetch, diffing,
// expiry, the overlay data shape, failure -> stale, replay, and the hub side
// (/data namespace, alert.new, alerts.get, the tab.go neutral rule with
// browser-shaped tabs). Uses the real Dec 14 2026 replay set under
// test/fixtures/alerts/ (every alert there is a real NWS message). No network.
//
// Usage: npm run test:alerts

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { io as ioClient } from "socket.io-client";

import { createWeatherClient, maxAgeOf } from "../lib/weather/http.mjs";
import { parseArea, inArea, activeAlertsUrlFor, CONUS } from "../lib/alerts/area.mjs";
import { createAlertTracker, isCancel } from "../lib/alerts/diff.mjs";
import { createLiveFeed, createReplayFeed, createReplayClock, loadReplaySet, snapshotBody } from "../lib/alerts/feed.mjs";
import { buildOverlayData, pluralLabel, headlineZone, formatInZone, eventKeyOf, BOX_EVENTS, untilLabel } from "../lib/alerts/overlay-data.mjs";
import { createAlertSync } from "../lib/alerts/sync.mjs";
import { mapAlert } from "../lib/weather/alerts.mjs";
import { outerRings } from "../lib/alerts/polygons.mjs";
import { buildFactSheet, refreshFactSheet, localTimeZone, statusOf, templateRead, splitPlaceList } from "../lib/alerts/fact-sheet.mjs";
import { createAlertRegistry } from "../lib/alerts/registry.mjs";
import { factSourceOf } from "../lib/alerts/diff.mjs";
import { mergeSegmentSheets } from "../lib/alerts/segments.mjs";
import { endMessage } from "../lib/show-runner/policy.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPLAY_DIR = join(ROOT, "test/fixtures/alerts/replay-2026-12-14-southeast");
const ENV = { NWS_USER_AGENT: "Derecho test (test@example.com)" };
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
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 600)}` : ""}`);
  }
}

const set = loadReplaySet(REPLAY_DIR);
const allFeatures = Object.values(set.alerts);
/** A real feature from the replay set by VTEC fragment, e.g. "NEW.KHUN.TO.W.0021". */
function byVtec(fragment, landOnly = false) {
  const f = allFeatures.find(
    (x) =>
      (x.properties.parameters?.VTEC ?? []).some((v) => v.includes(fragment)) &&
      (!landOnly || (x.properties.geocode?.UGC ?? []).some((u) => /^[A-Z]{2}[CZ]\d{3}$/.test(u) && !/^(GM|AM|AN|PZ|PK|PH|LM|LE|LH|LO|LS|SL)Z/.test(u))),
  );
  if (!f) throw new Error(`no feature with VTEC ${fragment} in the replay set`);
  return f;
}
const sent = (f) => Date.parse(f.properties.sent);

// ---------------------------------------------------------------------------
console.log("1. Area filter");
{
  const conus = parseArea(undefined);
  check("default area is CONUS (48 states + DC)", conus.name === "CONUS" && conus.states.length === 49 && !conus.states.includes("AK") && !conus.states.includes("HI"), conus);
  check("ALL has no filter", parseArea("all").states === null);
  check('"ok, tx" -> OK,TX', JSON.stringify(parseArea("ok, tx").states) === '["OK","TX"]');
  let threw = false;
  try {
    parseArea("nowhere");
  } catch {
    threw = true;
  }
  check("an area with no state codes throws", threw);
  const al = byVtec("NEW.KHUN.TO.W.0021");
  check("Jackson, AL warning is in CONUS", inArea(al, conus));
  check("Jackson, AL warning is not in OK,TX", !inArea(al, parseArea("OK,TX")));
  const marine = { properties: { geocode: { UGC: ["GMZ850", "AMZ550"] } } };
  check("a marine-only alert is not in CONUS", !inArea(marine, conus));
  check("CONUS live URL asks for the states", activeAlertsUrlFor(conus) === `https://api.weather.gov/alerts/active?area=${CONUS.join(",")}`);
  check("ALL live URL has no area", activeAlertsUrlFor(parseArea("ALL")) === "https://api.weather.gov/alerts/active");
}

// ---------------------------------------------------------------------------
console.log("\n2. Conditional fetch (shared weather client)");
{
  const calls = [];
  let n = 0;
  const fetchFn = async (url, init) => {
    calls.push(init.headers);
    n++;
    if (n === 1) return new Response('{"features":[]}', { status: 200, headers: { etag: 'W/"abc"', "last-modified": "Sun, 20 Dec 2026 01:30:15 GMT", "cache-control": "public, max-age=5, s-maxage=5" } });
    return new Response(null, { status: 304, headers: { etag: 'W/"abc"', "cache-control": "public, max-age=5" } });
  };
  const c = createWeatherClient({ fetch: fetchFn, env: ENV, retryDelayMs: 0 });
  const feed = createLiveFeed({ client: c, url: "https://api.weather.gov/alerts/active" });
  const r1 = await feed.fetch();
  const r2 = await feed.fetch();
  check("first poll 200 with features", r1.status === 200 && Array.isArray(r1.features), r1);
  check("User-Agent from NWS_USER_AGENT", calls[0]["User-Agent"] === ENV.NWS_USER_AGENT, calls[0]);
  check("second poll sends If-None-Match", calls[1]["If-None-Match"] === 'W/"abc"', calls[1]);
  check("second poll sends If-Modified-Since", calls[1]["If-Modified-Since"] === "Sun, 20 Dec 2026 01:30:15 GMT", calls[1]);
  check("304 -> status 304, no features", r2.status === 304 && !r2.features, r2);
  check("max-age read from Cache-Control", r1.maxAgeSeconds === 5 && maxAgeOf("no-cache") === null && maxAgeOf("public, s-maxage=9, max-age=30") === 30);

  let k = 0;
  const flaky = async () => (++k === 1 ? new Response("oops", { status: 503 }) : new Response('{"features":[],"updated":"2026-12-20T01:30:00+00:00"}', { status: 200 }));
  const r3 = await createLiveFeed({ client: createWeatherClient({ fetch: flaky, env: ENV, retryDelayMs: 0 }), url: "u://x" }).fetch().catch((e) => e);
  check("one retry on 5xx", r3.status === 200 && k === 2, r3);
  let j = 0;
  const notFound = async () => {
    j++;
    return new Response('{"title":"Not Found"}', { status: 404 });
  };
  const r4 = await createLiveFeed({ client: createWeatherClient({ fetch: notFound, env: ENV, retryDelayMs: 0 }), url: "https://api.weather.gov/x" }).fetch().catch((e) => e);
  check("no retry on 4xx, throws", r4 instanceof Error && j === 1, String(r4));
  const r5 = await createLiveFeed({ client: createWeatherClient({ fetch: async () => new Response("<html>", { status: 200 }), env: ENV, retryDelayMs: 0 }), url: "https://api.weather.gov/x" }).fetch().catch((e) => e);
  check("non-JSON body throws (never parsed into fake data)", r5 instanceof Error, String(r5));
  const r6 = await createLiveFeed({ client: createWeatherClient({ fetch: fetchFn, env: {}, retryDelayMs: 0 }), url: "https://api.weather.gov/x" }).fetch().catch((e) => e);
  check("missing NWS_USER_AGENT throws a config error", r6 instanceof Error && /NWS_USER_AGENT/.test(r6.message), String(r6));
}

// ---------------------------------------------------------------------------
console.log("\n3. Diffing by alert id (real NWS messages, Huntsville TO.W.0021 and friends)");
{
  const tNew = byVtec("NEW.KHUN.TO.W.0021");
  const tCon = allFeatures.find((f) => f.properties.parameters?.VTEC?.[0]?.includes("CON.KHUN.TO.W.0021") && (f.properties.references ?? []).some((r) => r.identifier === tNew.properties.id));
  const tExp = byVtec("EXP.KHUN.TO.W.0021");
  const watch = byVtec("NEW.KTBW.TO.A.0728", true);
  const now0 = sent(tNew) + 1000;

  const tr = createAlertTracker();
  let ch = tr.apply([watch], now0);
  check("first snapshot is the baseline (initial, no new)", ch.baseline && ch.initial.length === 1 && ch.new.length === 0, ch);

  ch = tr.apply([watch, tNew], now0);
  check("Alert message -> new", ch.new.length === 1 && ch.new[0].id === tNew.properties.id && ch.new[0].event === "Tornado Warning", ch.new.map((a) => a.id));

  ch = tr.apply([watch, tNew], now0 + 1000);
  check("same snapshot again -> no changes", !ch.new.length && !ch.updated.length && !ch.cancelled.length && !ch.expired.length, ch);

  ch = tr.apply([watch, tCon], sent(tCon) + 1000);
  check("Update (CON) -> updated, replaces the original", ch.updated.length === 1 && ch.updated[0].replaces.includes(tNew.properties.id), ch.updated);
  check("superseded original is not reported expired", ch.expired.length === 0, ch.expired);
  check("active set still 2 (watch + updated warning)", tr.active().length === 2, tr.active().map((a) => a.id));

  ch = tr.apply([watch, tCon], sent(tCon) + 2000);
  check("feed listing both again does not resurrect the original", tr.active().length === 2 && !ch.new.length);

  const tExpMapped = mapAlert(tExp);
  check("EXP message counts as a cancellation", isCancel(tExpMapped), tExpMapped.vtec);
  ch = tr.apply([watch, tExp], sent(tExp) + 1000);
  check("EXP update -> cancelled; warning leaves the active set", ch.cancelled.length >= 1 && tr.active().length === 1, { ch, active: tr.active().map((a) => a.event) });

  // A real Cancel message (messageType "Cancel").
  const cNew = byVtec("NEW.KTAE.TO.W.0066");
  const cCan = allFeatures.find((f) => f.properties.messageType === "Cancel" && f.properties.parameters?.VTEC?.[0]?.includes("KTAE.TO.W.0066"));
  const tr2 = createAlertTracker();
  tr2.apply([], sent(cNew) - 1000);
  tr2.apply([cNew], sent(cNew) + 1000);
  if (cCan) {
    ch = tr2.apply([cCan], sent(cCan) + 1000);
    check("Cancel message -> cancelled, nothing active", ch.cancelled.length >= 1 && tr2.active().length === 0, ch);
  } else {
    // The archive may have superseded the first message with an update before the cancel.
    check("Cancel message present in the replay set (KTAE.TO.W.0066)", false, "not found");
  }

  // Expiry by the clock, and an alert dropped from the feed without a cancel.
  const tr3 = createAlertTracker();
  tr3.apply([], now0);
  tr3.apply([tNew], now0);
  const until = Date.parse(mapAlert(tNew).until);
  ch = tr3.tick(until - 1000);
  check("before until: still active", tr3.active().length === 1 && ch.expired.length === 0);
  ch = tr3.tick(until + 1000);
  check("after until: expired (reason ended)", ch.expired.length === 1 && ch.expired[0].reason === "ended" && tr3.active().length === 0, ch.expired);
  ch = tr3.apply([tNew], until + 2000);
  check("an expired alert still listed by the feed does not come back", tr3.active().length === 0 && ch.new.length === 0);

  const tr4 = createAlertTracker();
  tr4.apply([], now0);
  tr4.apply([tNew], now0);
  ch = tr4.apply([], now0 + 60_000);
  check("alert gone from the feed before its end -> expired (reason dropped)", ch.expired.length === 1 && ch.expired[0].reason === "dropped", ch.expired);

  const testMsg = clone(tNew);
  testMsg.properties.status = "Test"; // a copy marked Test, to check the filter
  testMsg.properties.id = testMsg.properties.id + ".test";
  const tr5 = createAlertTracker();
  tr5.apply([], now0);
  ch = tr5.apply([testMsg], now0);
  check("status Test messages are ignored", ch.new.length === 0 && tr5.active().length === 0);
}

// ---------------------------------------------------------------------------
console.log("\n4. Overlay data shape");
{
  // Snapshot with the most alerts.
  const big = [...set.snapshots].sort((a, b) => b.ids.length - a.ids.length)[0];
  const tr = createAlertTracker();
  tr.apply(snapshotBody(set, big).features, big.ms);
  const status = { state: "ok", stale: false, lastSuccessAt: big.t };
  const d = buildOverlayData({ active: tr.active(), nowMs: big.ms, timeZone: "America/Chicago", status, mode: "replay" });
  const nwsEvents = new Set(snapshotBody(set, big).features.map((f) => f.properties.event));
  check("top-level keys", ["version", "mode", "generatedAt", "status", "counter", "ticker", "box", "bug"].every((k) => k in d), Object.keys(d));
  check("counter shows at most 3 types", d.counter.items.length >= 1 && d.counter.items.length <= 3, d.counter.items);
  check("counter events are NWS event names, unchanged", d.counter.byEvent.every((c) => nwsEvents.has(c.event)), d.counter.byEvent);
  check("counter items: event, count, label, tier", d.counter.items.every((c) => typeof c.count === "number" && c.count > 0 && c.label && c.tier), d.counter.items);
  check("counter most severe first (warnings before watches)",
    d.counter.items.findIndex((c) => c.tier === "watch") === -1 || d.counter.items.findIndex((c) => c.tier === "watch") > d.counter.items.findIndex((c) => /warning|emergency/.test(c.tier)), d.counter.items);
  check("a watch spread over several offices counts once", (d.counter.byEvent.find((c) => c.event === "Tornado Watch")?.count ?? 0) <= new Set(tr.active().filter((a) => a.event === "Tornado Watch").map(eventKeyOf)).size, d.counter.byEvent);
  check("totals add up", d.counter.totals.all === d.counter.totals.warnings + d.counter.totals.watches + d.counter.totals.advisories + d.counter.totals.statements, d.counter.totals);
  check("ticker items carry event, place, untilLabel, text", d.ticker.items.length > 0 && d.ticker.items.every((t) => t.event && t.place && t.text.startsWith(t.emergencyLabel ?? t.event)), d.ticker.items[0]);
  check("ticker until labels use the NWS zone (EST/CST)", d.ticker.items.every((t) => !t.untilLabel || /^Until \d{1,2}:\d{2} [AP]M (EST|CST|EDT|CDT)$/.test(t.untilLabel) || t.untilLabel === "Until further notice"), d.ticker.items.map((t) => t.untilLabel));
  check("bug time from the sync clock", d.bug.time === new Date(big.ms).toISOString() && /^\d{1,2}:\d{2} [AP]M$/.test(d.bug.label) && d.bug.zone === "CST", d.bug);
  check("plural labels keep NWS capitals", pluralLabel("Tornado Warning", 2) === "Tornado Warnings" && pluralLabel("Tornado Watch", 3) === "Tornado Watches" && pluralLabel("Winter Weather Advisory", 2) === "Winter Weather Advisories" && pluralLabel("Tornado Warning", 1) === "Tornado Warning");
  check("headline zone parsed", headlineZone("Tornado Warning issued December 14 at 6:24PM CST until December 14 at 7:00PM CST by NWS Huntsville AL") === "CST");
  check("until label uses the county's zone, not the office's headline zone (Coffee, AL by NWS Tallahassee)", untilLabel({ areaDesc: "Coffee, AL", until: "2026-12-14T17:15:00-05:00", headline: "Tornado Warning issued December 14 at 4:32PM EST until December 14 at 5:15PM EST by NWS Tallahassee FL" }, "America/Chicago") === "Until 4:15 PM CST");
  check("until label in a split-zone state keeps the NWS headline zone", untilLabel({ areaDesc: "Pinellas, FL", until: "2026-12-14T19:00:00-05:00", headline: "Tornado Warning issued December 14 at 6:38PM EST until December 14 at 7:00PM EST by NWS Tampa Bay Ruskin FL" }, "America/Chicago") === "Until 7:00 PM EST");
  check("format in NWS zone", formatInZone("2026-12-15T01:00:00Z", "CST") === "7:00 PM CST" && formatInZone("2026-12-15T01:00:00Z", "EST") === "8:00 PM EST");

  // Empty feed: zero, not missing.
  const empty = buildOverlayData({ active: [], nowMs: big.ms, timeZone: "America/Chicago", status: { state: "ok", stale: false, lastSuccessAt: big.t }, mode: "live" });
  check("empty feed: counter hidden, zero totals, empty ticker", empty.counter.visible === false && empty.counter.items.length === 0 && empty.counter.totals.all === 0 && empty.ticker.items.length === 0, empty.counter);
  // Never had data: unknown, not zero.
  const none = buildOverlayData({ active: [], nowMs: big.ms, timeZone: "America/Chicago", status: { state: "error", stale: true, lastSuccessAt: null }, mode: "live" });
  check("no data yet: totals null (unknown, not zero), ticker empty", none.counter.totals === null && none.counter.visible === false && none.ticker.items.length === 0, none.counter);
}

// ---------------------------------------------------------------------------
console.log("\n4b. Radar warning polygons (NWS geometry, carried by the sync)");
{
  const sq = [[-86, 31], [-85.9, 31], [-85.9, 31.1], [-86, 31]];
  check("Polygon -> its outer ring", JSON.stringify(outerRings({ type: "Polygon", coordinates: [sq, [[0, 0], [1, 0], [1, 1]]] })) === JSON.stringify([sq]));
  check("MultiPolygon -> each outer ring", outerRings({ type: "MultiPolygon", coordinates: [[sq], [sq]] }).length === 2);
  check("no geometry (zone-based alert) -> none", outerRings(null).length === 0 && outerRings(undefined).length === 0);
  check("points, lines and broken rings -> none", outerRings({ type: "Point", coordinates: [1, 2] }).length === 0 && outerRings({ type: "Polygon", coordinates: [[[0, 0], [1, 1]]] }).length === 0 && outerRings({ type: "Polygon", coordinates: [[[0, "x"], [1, null], [2, 2]]] }).length === 0);

  const big = [...set.snapshots].sort((a, b) => b.ids.length - a.ids.length)[0];
  const feats = snapshotBody(set, big).features;
  const tr = createAlertTracker();
  tr.apply(feats, big.ms);
  const status = { state: "ok", stale: false, lastSuccessAt: big.t };
  const d = buildOverlayData({ active: tr.active(), nowMs: big.ms, timeZone: "America/Chicago", status, mode: "replay" });
  const withGeom = tr.active().filter((a) => feats.find((f) => f.properties.id === a.id)?.geometry);
  const noGeom = tr.active().filter((a) => !feats.find((f) => f.properties.id === a.id)?.geometry);
  check("overlay data has warnings.items", Array.isArray(d.warnings?.items), Object.keys(d));
  check("one item per active alert with NWS geometry", d.warnings.items.length === withGeom.length && withGeom.length > 0, { items: d.warnings.items.length, withGeom: withGeom.length });
  check("zone-based alerts (no geometry) are left out", noGeom.length > 0 && noGeom.every((a) => !d.warnings.items.some((w) => w.id === a.id)), noGeom.length);
  check("polygons are the NWS geometry, unchanged", d.warnings.items.every((w) => JSON.stringify(w.polygons) === JSON.stringify(outerRings(feats.find((f) => f.properties.id === w.id).geometry))));
  check("items carry id, key, event, severity, tier, until", d.warnings.items.every((w) => w.id && w.key && w.event && w.severity && w.tier && "until" in w), d.warnings.items[0]);
  const none = buildOverlayData({ active: tr.active(), nowMs: big.ms, timeZone: "America/Chicago", status: { state: "error", stale: true, lastSuccessAt: null }, mode: "replay" });
  check("no good poll yet: no polygons", none.warnings.items.length === 0);
  check("weather tools' mapAlert stays geometry-free (agents get no polygons)", !("polygons" in mapAlert(feats[0])));
}

// ---------------------------------------------------------------------------
console.log("\n5. Failure -> stale, backoff, Cache-Control");
{
  const watch = byVtec("NEW.KTBW.TO.A.0728", true);
  let t = sent(watch) + 1000;
  let mode = "ok";
  const feed = {
    mode: "live",
    source: "test",
    async fetch() {
      if (mode === "fail") throw new Error("HTTP 503 from api.weather.gov");
      if (mode === "304") return { status: 304, maxAgeSeconds: 90 };
      return { status: 200, features: [watch], updated: new Date(t).toISOString(), maxAgeSeconds: 5 };
    },
  };
  const published = [];
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: () => t, publish: (d) => published.push(d), pollMs: 45_000 });
  let { data } = await sync.tick();
  check("good poll: state ok, not stale", data.status.state === "ok" && !data.status.stale, data.status);
  check("good poll: 1 Tornado Watch", data.counter.items[0]?.event === "Tornado Watch" && data.counter.items[0]?.count === 1, data.counter.items);
  check("delay respects poll interval when max-age is short", sync.nextDelay(5) === 45_000);
  check("delay respects a longer Cache-Control max-age", sync.nextDelay(90) === 90_000);

  mode = "fail";
  t += 45_000;
  ({ data } = await sync.tick());
  check("failed poll: stale indicator on", data.status.stale === true && data.status.state === "stale" && /503/.test(data.status.error), data.status);
  check("failed poll: last real values kept, nothing invented", data.counter.items[0]?.count === 1 && data.counter.totals.all === 1, data.counter);
  check("backoff after 1 failure = poll interval", sync.nextDelay(null) === 45_000);
  t += 45_000;
  await sync.tick();
  check("backoff after 2 failures doubles", sync.nextDelay(null) === 90_000);
  t += 90_000;
  await sync.tick();
  check("backoff capped at 120 s", sync.nextDelay(null) === 120_000);

  mode = "304";
  t += 120_000;
  ({ data } = await sync.tick());
  check("304 after failures: fresh again (ok, not stale)", data.status.state === "ok" && !data.status.stale && data.status.error === null, data.status);

  const never = createAlertSync({
    feed: { mode: "live", source: "x", fetch: async () => { throw new Error("Network error: ENOTFOUND"); } },
    area: parseArea("CONUS"),
    now: () => t,
    publish: () => {},
  });
  ({ data } = await never.tick());
  check("never-succeeded feed: state error, stale, counts unknown", data.status.state === "error" && data.status.stale && data.counter.totals === null && data.status.activeCount === null, data.status);
}

// ---------------------------------------------------------------------------
console.log("\n6. Replay (Dec 14 2026 set) and alert.new");
{
  check("replay set loads: snapshots and alerts", set.snapshots.length > 10 && allFeatures.length > 20, { s: set.snapshots.length, a: allFeatures.length });
  check("replay set features are NWS messages (urn:oid ids, api.weather.gov urls)", allFeatures.every((f) => f.properties.id.startsWith("urn:oid:2.49.0.1.840") && String(f.id).startsWith("https://api.weather.gov/alerts/")));
  let t = set.snapshots[0].ms;
  const clock = { now: () => t };
  const feed = createReplayFeed({ set, clock });
  const r0 = await feed.fetch();
  const r1 = await feed.fetch();
  check("replay: first fetch 200, same time again 304", r0.status === 200 && r1.status === 304);
  feed.reset();
  const events = [];
  let last;
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: clock.now, publish: (d) => (last = d), emit: (e, p) => events.push({ e, ...p }) });
  const boxSeen = new Set();
  for (; t <= feed.endMs + 60_000; t += 60_000) {
    await sync.tick();
    for (const b of last.box.queue) boxSeen.add(b.id);
  }
  const newEvents = events.filter((x) => x.e === "alert.new");
  check("replay emits alert.new events", newEvents.length > 5, newEvents.length);
  check("every alert.new is marked mode replay", newEvents.every((x) => x.mode === "replay"));
  check("alert.new events have the structured fields", newEvents.every((x) => x.type === "alert.new" && x.id && x.event && x.tier && Array.isArray(x.areas) && "untilLabel" in x && typeof x.box === "boolean"), newEvents[0]);
  check("box only for Tornado / Severe Thunderstorm / Flash Flood Warnings (or emergencies)", newEvents.every((x) => x.box === (BOX_EVENTS.includes(x.event) || !!x.emergencyLabel)), newEvents.map((x) => [x.event, x.box]));
  check("no alert.new for alerts already active at the start", !newEvents.some((x) => snapshotBody(set, set.snapshots[0]).features.some((f) => f.properties.id === x.id)));
  check("no duplicate alert.new per alert id", new Set(newEvents.map((x) => x.id)).size === newEvents.length);
  check("box queue filled during the replay", boxSeen.size > 0, boxSeen.size);
  check("feed.done() after the last snapshot", feed.done());

  const rc = createReplayClock({ startMs: 1000, speed: 10, realNow: (() => { let r = 0; return () => (r += 100); })() });
  check("replay clock runs at speed", rc.now() === 2000 && rc.now() === 3000);
}


// ---------------------------------------------------------------------------
console.log("\n6b. Fact sheets (built in code from the NWS text) and alert.end");
{
  let t = set.snapshots[0].ms;
  const clock = { now: () => t };
  const feed = createReplayFeed({ set, clock });
  const events = [];
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: clock.now, publish: () => {}, emit: (e, p) => events.push({ e, ...clone(p) }) });
  for (; t <= feed.endMs + 60_000; t += 60_000) await sync.tick();
  const nu = events.filter((x) => x.e === "alert.new" || x.e === "alert.update");
  check("every alert.new / alert.update carries a fact sheet (id, key, status, counties with state)", nu.length > 10 && nu.every((x) => x.factSheet?.id === x.id && x.factSheet.key === x.key && ["new", "update"].includes(x.factSheet.status) && x.factSheet.counties.every((c) => c.label)), nu.find((x) => !x.factSheet));
  const coffee = nu.find((x) => x.e === "alert.new" && x.areas.includes("Coffee, AL")).factSheet;
  check("Coffee County, AL: the county's zone (Central), not the Tallahassee office's headline zone", coffee.timeZone === "America/Chicago" && coffee.expires.local === "4:15 PM CST" && coffee.expires.spoken === "4:15 PM Central", coffee.expires);
  check("Coffee: counties with state, NWS area text", coffee.counties[0].label === "Coffee County, Alabama" && coffee.areaText.startsWith("Southern Coffee County in southeastern Alabama"));
  check("Coffee: the exact place list from the alert text, in order", JSON.stringify(coffee.places) === JSON.stringify(["New Brockton", "Turner Crossroads", "Goodman", "Enterprise Municipal A/P", "Lucile", "Battens Crossroads", "Central City"]), coffee.places);
  check("Coffee: hazard, source, impact and motion as NWS states them; detection radar indicated", coffee.hazard === "Tornado." && coffee.source === "Radar indicated rotation." && /^Flying debris will be dangerous/.test(coffee.impact) && coffee.motion === "moving east at 10 mph" && coffee.detection === "radar indicated", coffee);
  const marion = nu.find((x) => x.e === "alert.new" && x.event === "Tornado Warning" && x.areas.includes("Marion, TN")).factSheet;
  check("Marion, TN (a split state): the zone NWS wrote in the text (CST)", marion.timeZone === "America/Chicago" && marion.expires.local === "7:45 PM CST");
  check("Marion: 'will be near' times in order, in the county's zone", JSON.stringify(marion.willBeNearAll.map((n) => [n.places.join("+"), n.local])) === JSON.stringify([["South Pittsburg+Kimball", "7:05 PM CST"], ["Jasper", "7:10 PM CST"], ["Whitwell", "7:30 PM CST"]]), marion.willBeNearAll);
  check("Marion: confirmed tornado = observed (this message)", marion.detection === "observed" && marion.source === "Law enforcement confirmed tornado.");
  check("Marion: place list keeps NWS's own names ('Haletown (guild)')", marion.places.includes("Haletown (guild)") && marion.places[0] === "South Pittsburg");
  const at721 = refreshFactSheet(marion, Date.parse("2026-12-15T01:21:00Z"));
  check("on the sync clock, 'will be near' times that have passed are removed", JSON.stringify(at721.willBeNear.map((n) => n.local)) === JSON.stringify(["7:30 PM CST"]) && at721.pastNearRemoved === 2 && at721.state === "active", at721.willBeNear);
  check("after its end time the sheet says expired", refreshFactSheet(marion, Date.parse("2026-12-15T01:46:00Z")).state === "expired");
  const upd = nu.find((x) => x.e === "alert.update" && x.areas.includes("Marion, TN") && x.event === "Tornado Warning" && Date.parse(x.sent) === Date.parse("2026-12-15T01:06:00Z"))?.factSheet;
  check("the 7:06 PM update: status update, radar indicated per the current update", upd?.status === "update" && upd.detection === "radar indicated", upd?.detection);
  const watch = nu.find((x) => x.e === "alert.new" && x.event === "Tornado Watch").factSheet;
  check("Tornado Watch 728: counties and the city list exactly as NWS lists them (no Orlando, no Kissimmee)", watch.watchNumber === 728 && watch.places.length === 34 && watch.places.includes("Winter Springs") && !watch.places.includes("Orlando") && !watch.places.includes("Kissimmee") && watch.places.filter((p) => p === "Sanford").length === 1 && watch.timeZone === "America/New_York", watch.places);
  check("NWS lists split on commas and the final 'and' only", JSON.stringify(splitPlaceList("Pinellas Park, West And East Lealman, and Gandy.")) === JSON.stringify(["Pinellas Park", "West And East Lealman", "Gandy"]));
  check("severity rank: tornado warning before severe thunderstorm warning", marion.rank < nu.find((x) => x.event === "Severe Thunderstorm Warning").factSheet.rank);

  const ends = events.filter((x) => x.e === "alert.end");
  const coffeeEnd = ends.find((x) => x.areas.includes("Coffee, AL"));
  check("alert.end: the Coffee cancel (CAN) at 3:57 PM CST, kind cancel", coffeeEnd?.kind === "cancel" && coffeeEnd.reason === "cancelled" && Date.parse(coffeeEnd.sent) === Date.parse("2026-12-14T21:57:00Z") && coffeeEnd.factSheet.status === "cancel" && coffeeEnd.factSheet.state === "cancelled", coffeeEnd);
  const marionExp = ends.find((x) => x.key === "KMRX.TO.W.0012");
  check("alert.end: NWS's EXP for Marion ('will be allowed to expire') is kind expire, said in the county zone", marionExp?.kind === "expire" && marionExp.factSheet.expires.spoken === "7:45 PM Central" && /allowed to expire/.test(marionExp.factSheet.end.text), marionExp?.factSheet?.end);
  check("every alert.end carries a fact sheet and an event key; none in the baseline", ends.length >= 8 && ends.every((x) => x.factSheet && x.key && x.mode === "replay") && !ends.some((x) => Date.parse(x.at) <= set.snapshots[0].ms));
  // The baseline (alerts in effect when the sync starts) is not announced, but the hub's registry must know it.
  const known = events.filter((x) => x.e === "alert.known");
  const t0 = set.snapshots[0].ms;
  check("baseline: one alert.known per event in effect at the start (facts, mode replay), and no alert.new for them", known.length >= 3 && known.every((x) => x.factSheet?.key === x.key && x.mode === "replay" && Date.parse(x.at) === t0) && new Set(known.map((x) => x.key)).size === known.length && !events.some((x) => x.e === "alert.new" && Date.parse(x.at) === t0), known.map((x) => x.event + " " + x.areas.join("; ")));
  check("baseline alert.known includes the Wilkes, NC Flash Flood Warning and the Tornado Watch for Brevard, FL", known.some((x) => x.event === "Flash Flood Warning" && x.areas.includes("Wilkes, NC")) && known.some((x) => x.event === "Tornado Watch" && x.areas.includes("Brevard, FL")), known.map((x) => x.areas));
  {
    let kn = t0;
    const kreg = createAlertRegistry({ now: () => kn });
    for (const x of known) kreg.ingest({ ...x, type: "alert.known" });
    const wilkes = known.find((x) => x.areas.includes("Wilkes, NC"));
    check("registry: an alert.known is held (the guard can check lines about it)", kreg.get(wilkes.id)?.key === wilkes.key && kreg.active().some((x) => x.key === wilkes.key));
    const later = events.find((x) => x.e !== "alert.known" && x.key === wilkes.key);
    if (later) {
      kn = Date.parse(later.at);
      kreg.ingest({ ...later, type: later.e });
      kreg.ingest({ ...wilkes, type: "alert.known" });
      check("registry: a late alert.known never replaces a newer update or end", kreg.get(wilkes.key)?.latestId === later.factSheet.id);
    }
  }
  check("statusOf: NEW / CON / CAN / EXP", ["new", "update", "cancel", "expire"].every((k) => events.some((x) => x.factSheet?.status === k)));
  check("localTimeZone: state table first, then the zone in the NWS text, never the headline", localTimeZone({ areas: ["Coffee, AL"], description: "Until 415 PM CST" }) === "America/Chicago" && localTimeZone({ areas: ["Pinellas, FL"], description: "* Until 715 PM EST." }) === "America/New_York" && localTimeZone({ areas: ["Marion, TN"], description: "" }) === null);

  // The hub's registry: latest state per event, by any id, partial cancels.
  let now = set.snapshots[0].ms;
  const reg = createAlertRegistry({ now: () => now });
  for (const x of events) {
    now = Date.parse(x.at);
    reg.ingest({ ...x, type: x.e });
  }
  const firstId = nu.find((x) => x.key === "KMRX.TO.W.0012").id;
  now = Date.parse("2026-12-15T01:21:00Z");
  const g = reg.get(firstId);
  check("registry: any id of an event gives its latest state (superseded marked)", g && g.superseded && g.latestId !== firstId && g.key === "KMRX.TO.W.0012", g && { latestId: g.latestId, superseded: g.superseded });
  check("registry: 'will be near' times from every update of the event are kept for the guard", g.nearHistory.some((n) => n.local === "7:05 PM CST") && g.nearHistory.some((n) => n.local === "7:25 PM CST"));
  now = Date.parse("2026-12-15T01:58:00Z");
  const sv = reg.get("KOHX.SV.W.0149");
  check("registry: Van Buren cancelled but Cumberland and White continue -> not ended by the partial cancel", ["active", "expiring"].includes(sv?.state) && sv.counties.every((c) => c.county !== "Van Buren") && sv.partialEnds.length === 1, sv && { state: sv.state, counties: sv.counties.map((c) => c.county), partial: sv.partialEnds });
  check("registry: Coffee is cancelled", reg.get(coffee.id).state === "cancelled");
  check("template read for a cancelled warning says it was cancelled", /has cancelled the Tornado Warning for Coffee County, Alabama/.test(templateRead(reg.get(coffee.id))));
}


// ---------------------------------------------------------------------------
console.log("\n6c. Events issued in parts by several offices (Tornado Watch 728: NWS Melbourne + NWS Tampa Bay)");
{
  // The real Dec 14 replay. NWS Melbourne issued its part of watch 728 at 5:44 PM CST (Brevard, Lake,
  // Orange, Osceola, Seminole, Volusia), NWS Tampa Bay its part at 5:46 PM (Hardee, Hillsborough,
  // Manatee, Pasco, Pinellas, Polk + DeSoto, Sarasota). At 8:00 PM Melbourne cancelled Lake and Volusia
  // and continued the rest; Tampa Bay changed nothing. Rehearsal v2's hub then held only Melbourne's four.
  let t = set.snapshots[0].ms;
  const clock = { now: () => t };
  const feed = createReplayFeed({ set, clock });
  const events = [];
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: clock.now, publish: () => {}, emit: (e, p) => events.push({ e, ...clone(p) }) });
  let now = set.snapshots[0].ms;
  const reg = createAlertRegistry({ now: () => now });
  const ticker = new Map();
  const W = "TO.A.0728";
  const countiesAt = async (iso) => {
    for (; t <= Date.parse(iso); t += 30_000) {
      const n0 = events.length;
      const { data } = await sync.tick();
      for (const x of events.slice(n0)) {
        now = Date.parse(x.at);
        reg.ingest({ ...x, type: x.e });
      }
      ticker.set(iso, data.ticker.items.find((i) => i.key === W));
    }
    now = Date.parse(iso);
    const g = reg.get(W);
    return g ? g.counties.map((c) => c.county).sort() : null;
  };
  const MLB = ["Brevard", "Lake", "Orange", "Osceola", "Seminole", "Volusia"];
  const TBW = ["DeSoto", "Hardee", "Hillsborough", "Manatee", "Pasco", "Pinellas", "Polk", "Sarasota"];
  const MLB_AFTER = ["Brevard", "Orange", "Osceola", "Seminole"];
  const at545 = await countiesAt("Mon 2026-12-14 5:45 PM CST (UTC-06:00)");
  check("5:45 PM: the hub holds NWS Melbourne's part (6 counties)", JSON.stringify(at545) === JSON.stringify(MLB), at545);
  const at550 = await countiesAt("Mon 2026-12-14 5:50 PM CST (UTC-06:00)");
  check("5:50 PM: NWS Tampa Bay's part is added: the hub holds the union (14 counties)", JSON.stringify(at550) === JSON.stringify([...MLB, ...TBW].sort()), at550);
  const added = events.find((x) => x.e === "alert.update" && x.key === W && x.segmentAdded);
  check("the added part goes out as one alert.update marked segmentAdded, not as a new alert", !!added && events.filter((x) => x.e === "alert.new" && x.key === W).length === 1 && added.senderName === "NWS Tampa Bay Ruskin FL", added && { sender: added.senderName, areas: added.areas });
  check("its fact sheet lists each office's part", (added?.factSheet.segments ?? []).map((g) => g.senderName).includes("NWS Melbourne FL") && added.factSheet.segments.map((g) => g.senderName).includes("NWS Tampa Bay Ruskin FL"), added?.factSheet.segments);
  check("the union keeps each part's NWS city list (Tampa Bay's cities added to Melbourne's 34)", added.factSheet.places.length > 34 && added.factSheet.places.includes("Winter Springs") && added.factSheet.places.some((p) => /Tampa|Lakeland|Sarasota|Bradenton|Clearwater/.test(p)), added.factSheet.places.length);
  check("another office's marine zones are not added as counties", added.factSheet.counties.every((c) => c.state === "FL"));
  const at805 = await countiesAt("Mon 2026-12-14 8:05 PM CST (UTC-06:00)");
  check("8:05 PM: Melbourne's update changes only Melbourne's counties; Tampa Bay's 8 stay (12 counties)", JSON.stringify(at805) === JSON.stringify([...MLB_AFTER, ...TBW].sort()), at805);
  check("8:05 PM: the watch is still active on the hub", reg.get(W).state === "active");
  const upd800 = events.find((x) => x.e === "alert.update" && x.key === W && !x.segmentAdded && Date.parse(x.sent) === Date.parse("Mon 2026-12-14 8:00 PM CST (UTC-06:00)"));
  check("the 8:00 PM update's own fact sheet is the union too (Melbourne's 4 + Tampa Bay's 8)", JSON.stringify(upd800?.factSheet.counties.map((c) => c.county).sort()) === JSON.stringify([...MLB_AFTER, ...TBW].sort()), upd800?.factSheet.counties.map((c) => c.county));
  const end800 = events.find((x) => x.e === "alert.end" && x.key === W);
  check("Melbourne's cancel of Lake and Volusia is a partial end: only those counties, the rest stays", end800?.kind === "cancel" && JSON.stringify(end800.endedAreas) === JSON.stringify(["Lake, FL", "Volusia, FL"]) && end800.partial === true && end800.remainingAreas.includes("Hillsborough, FL") && end800.remainingAreas.includes("Brevard, FL") && !end800.remainingAreas.includes("Lake, FL"), end800 && { ended: end800.endedAreas, partial: end800.partial, remaining: end800.remainingAreas });
  check("the registry records it as a partial end of the watch", reg.get(W).partialEnds.some((p) => p.counties.map((c) => c.county).join() === "Lake,Volusia"));
  const tk = ticker.get("Mon 2026-12-14 8:05 PM CST (UTC-06:00)");
  check("the ticker shows the same union (it always grouped every part)", tk && ["Brevard, FL", "Hillsborough, FL", "Sarasota, FL"].every((a) => tk.areas.includes(a)) && !tk.areas.includes("Lake, FL"), tk?.areas);
  const endMsg = endMessage({ evt: end800, factSheet: end800.factSheet, onAir: "gale" });
  check("the runner's end message says the watch remains in effect for the other counties", /remains in effect for .*Hillsborough, FL/.test(endMsg) && /cancelled the Tornado Watch for Lake, FL; Volusia, FL/.test(endMsg), endMsg.slice(-400));

  // Same-office partial cancel still works (KOHX.SV.W.0149: Van Buren cancelled, Cumberland and White continue).
  for (; t <= feed.endMs + 60_000; t += 30_000) {
    const n0 = events.length;
    await sync.tick();
    for (const x of events.slice(n0)) {
      now = Date.parse(x.at);
      reg.ingest({ ...x, type: x.e });
    }
  }
  const vb = events.find((x) => x.e === "alert.end" && x.key === "KOHX.SV.W.0149" && x.kind === "cancel");
  check("Van Buren's cancel is partial (Cumberland and White remain)", vb?.partial === true && JSON.stringify(vb.remainingAreas) === JSON.stringify(["Cumberland, TN", "White, TN"]), vb && { partial: vb.partial, remaining: vb.remainingAreas });
  const vbEnd = events.find((x) => x.e === "alert.end" && x.key === "KOHX.SV.W.0149" && x.kind === "expire");
  check("the last part's expiry is a whole end (nothing remains)", vbEnd?.partial === false && vbEnd.remainingAreas.length === 0);
  const single = events.filter((x) => x.e === "alert.new" && /Warning$/.test(x.event));
  check("a warning issued in one message is unchanged (its sheet has one segment)", single.length > 5 && single.every((x) => x.factSheet.segments?.length >= 1 && x.factSheet.id === x.id));

  // mergeSegmentSheets on its own: the primary leads, other parts add counties once.
  const a = { id: "a", status: "update", counties: [{ area: "Brevard, FL", county: "Brevard", state: "FL", label: "Brevard County, Florida" }], places: ["Cocoa"], text: "A" };
  const b = { id: "b", status: "new", counties: [{ area: "Polk, FL", county: "Polk", state: "FL", label: "Polk County, Florida" }, { area: "Brevard, FL", county: "Brevard", state: "FL", label: "Brevard County, Florida" }, { area: "Tampa Bay waters", county: "Tampa Bay waters", state: null, label: "Tampa Bay waters" }], places: ["Lakeland", "cocoa"], text: "B" };
  const m = mergeSegmentSheets(a, [b]);
  check("mergeSegmentSheets: union of counties (no repeats, no other part's marine zone), primary's id and status", m.id === "a" && m.status === "update" && m.counties.map((c) => c.county).join() === "Brevard,Polk" && m.places.join() === "Cocoa,Lakeland" && m.segments.length === 2);
}

// ---------------------------------------------------------------------------
console.log("\n7. Hub: /data namespace, alerts.get, alert.new, tab.go with browser-shaped tabs");
await hubTests();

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

async function hubTests() {
  const SCHEMA = {
    overlays: [
      { id: "radar", name: "Radar", animation: { enter: 50, leave: 50 }, props: [{ key: "view", type: "string", default: "national" }] },
      { id: "alert-ticker", name: "Alert ticker", animation: { enter: 50, leave: 50 }, props: [] },
      { id: "alert-counter", name: "Alert counter", animation: { enter: 50, leave: 50 }, props: [] },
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
  const HUB = `http://127.0.0.1:${hubPort}`;
  let out = "";
  let exited = false;
  const hub = spawn(process.execPath, ["socket-server.mjs"], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      SOCKET_PORT: String(hubPort),
      AGENT_API_KEY: "k",
      AGENT_ADMIN_KEY: "a",
      ALERT_SYNC_KEY: "sync-key",
      NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${mockPort}`,
      OBS_URL: `ws://127.0.0.1:${deadPort}`,
      VMIX_URL: `http://127.0.0.1:${deadPort}/api`,
      VOICE_MODE: "off",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hub.stdout.on("data", (d) => (out += d));
  hub.stderr.on("data", (d) => (out += d));
  hub.on("exit", () => (exited = true));
  const sockets = [];
  let syncProc = null;
  try {
    const t0 = Date.now();
    while (!out.includes("Hub running") && !exited && Date.now() - t0 < 10000) await sleep(100);
    if (!out.includes("Hub running")) throw new Error(`hub did not start:\n${out}`);
    await sleep(1500); // overlay schema load

    const connect = (path, auth = {}) =>
      new Promise((resolve) => {
        const s = ioClient(`${HUB}${path}`, { auth, transports: ["websocket"], reconnection: false });
        sockets.push(s);
        s.once("connect", () => resolve({ ok: true, s }));
        s.once("connect_error", (e) => resolve({ ok: false, error: e.message, s }));
        setTimeout(() => resolve({ ok: false, error: "timeout", s }), 3000);
      });
    const cmd = (command, args) =>
      fetch(`${HUB}/agent/command`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer k" },
        body: JSON.stringify({ command, ...(args ? { args } : {}) }),
      }).then(async (r) => ({ status: r.status, body: await r.json() }));

    const bad = await connect("/data", { token: "wrong" });
    check("/data rejects a wrong ALERT_SYNC_KEY", !bad.ok, bad.error);
    const good = await connect("/data", { token: "sync-key" });
    check("/data accepts ALERT_SYNC_KEY", good.ok, good.error);
    const ui = await connect("/");
    const agent = await connect("/agent", { token: "k" });
    check("operator and /agent sockets connect", ui.ok && agent.ok);
    ui.s.emit("agent:set-enabled", true);
    await sleep(300);

    const uiData = [];
    ui.s.on("data:update", (d) => uiData.push(d));
    const uiAlerts = [];
    ui.s.on("alert.new", (e) => uiAlerts.push(e));
    const agentEvents = [];
    agent.s.on("agent.event", (e) => agentEvents.push(e));

    // Publish real data built from the replay set.
    const snap = set.snapshots[Math.floor(set.snapshots.length / 2)];
    const tr = createAlertTracker();
    tr.apply(snapshotBody(set, snap).features, snap.ms);
    const data = buildOverlayData({ active: tr.active(), nowMs: snap.ms, timeZone: "America/Chicago", status: { state: "ok", stale: false, lastSuccessAt: snap.t, mode: "replay" }, mode: "replay" });
    good.s.emit("data:publish", data);
    good.s.emit("data:publish", { nonsense: true }); // ignored
    await sleep(400);
    check("hub sends data:update to the operator namespace", uiData.length === 1 && uiData[0].counter && uiData[0].mode === "replay", uiData.length);
    const late = await connect("/");
    const lateData = await new Promise((r) => {
      late.s.once("data:update", r);
      setTimeout(() => r(null), 1500);
    });
    // (the cached copy is sent on connect; it may arrive before the listener on a fast machine)
    const r = await cmd("alerts.get");
    check("alerts.get returns the cached data", r.status === 200 && r.body.data?.version === 1 && r.body.data?.generatedAt === data.generatedAt, r.body);
    check("late browser gets cached data (or alerts.get shows it is cached)", lateData?.version === 1 || r.body.data?.version === 1);

    const evt = { type: "alert.new", id: "urn:test", event: "Tornado Warning", tier: "short-fused-warning", box: true, areas: [], mode: "replay" };
    good.s.emit("data:alert.new", evt);
    await sleep(300);
    check("alert.new forwarded to /agent as agent.event", agentEvents.some((e) => e.type === "alert.new" && e.id === "urn:test"), agentEvents);
    check("alert.new forwarded to browsers", uiAlerts.some((e) => e.id === "urn:test"));

    // Fact sheets through the hub: alerts.fact / alerts.recap / alerts.clock, alert.end forwarded.
    const cf = allFeatures.find((f) => JSON.stringify(f.properties.parameters.VTEC).includes("KTAE.TO.W.0066") && f.properties.messageType === "Alert");
    const cfa = { ...mapAlert(cf), factSource: factSourceOf(cf) };
    const fs = buildFactSheet(cfa, { nowMs: Date.parse(cfa.sent), mode: "replay" });
    good.s.emit("data:alert.new", { type: "alert.new", id: cfa.id, key: fs.key, event: cfa.event, tier: "short-fused-warning", areas: ["Coffee, AL"], mode: "replay", factSheet: fs });
    await sleep(300);
    const clk = await cmd("alerts.clock");
    check("alerts.clock: the sync's clock and mode (replay)", clk.status === 200 && clk.body.mode === "replay" && Math.abs(Date.parse(clk.body.syncClock) - Date.parse(data.bug.time)) < 60_000 * 30, clk.body);
    const f1 = await cmd("alerts.fact", { id: cfa.id });
    check("alerts.fact: the fact sheet by id, without the raw text or the headline zone", f1.status === 200 && f1.body.factSheet.expires.spoken === "4:15 PM Central" && f1.body.factSheet.places.length === 7 && !("text" in f1.body.factSheet) && !("headline" in f1.body.factSheet), f1.body);
    const f404 = await cmd("alerts.fact", { id: "urn:nope" });
    check("alerts.fact: unknown id -> 404", f404.status === 404);
    const blocked = await cmd("voice.speak", { visual: { same: true }, speaker: "cheif", text: "Tornado Warning for Coffee County, Alabama until 5:15 PM Eastern.", priority: "urgent", alertId: cfa.id });
    check("voice.speak through the hub: a line in the office's zone is blocked before any audio (422 + fact sheet)", blocked.status === 422 && blocked.body.blocked && blocked.body.reasons?.[0]?.rule === "zone" && blocked.body.factSheet?.expires?.spoken === "4:15 PM Central", blocked.body);
    const { readFileSync: rfs, existsSync: ex } = await import("node:fs");
    const glog = join(ROOT, "logs", "guard.log");
    check("every block is logged (logs/guard.log)", ex(glog) && rfs(glog, "utf8").includes("5:15 PM Eastern"));
    check("the block is also an agent.event (voice.blocked)", agentEvents.some((e) => e.type === "voice.blocked" && e.speaker === "cheif"));
    const ctx = await cmd("guard.context", { text: "SPC: slight risk across the central Florida Peninsula", source: "spc", speaker: "gale" });
    check("guard.context stores a text for the speak guard", ctx.status === 200 && ctx.body.size >= 1, ctx.body);
    // The sync's own alerts in effect (v2 rehearsal: the registry's list was empty while the counter showed alerts).
    const syn = await cmd("alerts.synced", { bounds: [-90, 28, -78, 37] });
    check("alerts.synced: the sync's alerts in effect (its ticker), with the radar view's polygons marked", syn.status === 200 && syn.body.known && syn.body.inEffect.length === data.ticker.items.length && syn.body.inEffect.length > 0 && Array.isArray(syn.body.inView) && syn.body.totals?.all === data.counter.totals.all, syn.body);
    const rcIn = await cmd("alerts.recap", { endedWithinMinutes: 0 });
    check("alerts.recap carries inEffect: every alert the sync has in effect, fact sheet or not", rcIn.status === 200 && rcIn.body.inEffect.length === data.ticker.items.length && rcIn.body.inEffect.every((x) => x.id && x.event && Array.isArray(x.areas)), rcIn.body.inEffect);
    const noAl = await cmd("voice.speak", { visual: { same: true }, speaker: "cheif", text: "No alerts to report from this radar view." });
    check("voice.speak through the hub: 'no alerts' while the sync has alerts in effect is blocked", noAl.status === 422 && noAl.body.reasons?.some((r) => r.rule === "no-alerts"), noAl.body);
    await sleep(1500); // the agent command rate limit: leave the later checks their budget
    good.s.emit("data:alert.end", { type: "alert.end", kind: "cancel", reason: "cancelled", id: cfa.id, key: fs.key, event: cfa.event, areas: ["Coffee, AL"], endedAreas: ["Coffee, AL"], mode: "replay", factSheet: buildFactSheet(cfa, { status: "cancel", nowMs: Date.parse(cfa.sent) + 25 * 60_000 }) });
    await sleep(300);
    check("alert.end forwarded to /agent as agent.event", agentEvents.some((e) => e.type === "alert.end" && e.id === cfa.id && e.kind === "cancel"));
    const f2 = await cmd("alerts.fact", { id: cfa.id });
    check("after the cancel, alerts.fact says cancelled", f2.body.state === "cancelled" && f2.body.factSheet.status === "cancel", f2.body.state);
    const rc = await cmd("alerts.recap", { endedWithinMinutes: 240 });
    check("alerts.recap: counts are the sync's counter; ended alerts listed", rc.status === 200 && JSON.stringify(rc.body.counts.map((c) => c.count)) === JSON.stringify(data.counter.items.map((i) => i.count)) && rc.body.recentlyEnded.some((x) => x.id === cfa.id), rc.body);

    // Browser-shaped state: every tab lists every overlay as enabled:false; ticker + counter live.
    const ids = SCHEMA.overlays.map((o) => o.id);
    const tabs = {};
    for (const id of ["green", "yellow", "blue", "purple", "red"]) {
      tabs[id] = { id, name: id, color: "", overlays: ids.map((x) => ({ id: x, enabled: false, offsetX: 0, offsetY: 0 })), overlayProps: Object.fromEntries(ids.map((x) => [x, {}])), nextSourceKey: null };
    }
    ui.s.emit("state:update", {
      preview: ids.map((x) => ({ id: x, enabled: false, offsetX: 0, offsetY: 0 })),
      live: ids.map((x) => ({ id: x, enabled: x !== "radar", offsetX: 0, offsetY: 0 })),
      liveOverlayProps: { "alert-ticker": {}, "alert-counter": {}, radar: { view: "national" } },
      previewOverlayProps: {},
      keybinds: {},
      inputOverlayConfigs: {},
      previewTabs: tabs,
      activePreviewTab: "green",
      broadcastMode: "obs",
    });
    await sleep(300);
    let s = await cmd("tab.stage", { tab: "green", overlayId: "radar", props: { view: "southeast" } });
    check("tab.stage green / radar -> 200", s.status === 200, s);
    s = await cmd("tab.go", { tab: "green", animate: false });
    check("tab.go green -> 200", s.status === 200, s);
    let st = await cmd("state.get");
    let live = (st.body.live || []).map((o) => o.id).sort();
    check("data overlays survive tab.go (browser tabs list them as enabled:false)", JSON.stringify(live) === JSON.stringify(["alert-counter", "alert-ticker", "radar"]), live);
    check("radar took the scene's props", st.body.liveOverlayProps?.radar?.view === "southeast", st.body.liveOverlayProps);
    await sleep(2100);
    s = await cmd("tab.stage", { tab: "red", overlayId: "alert-ticker", enabled: false });
    check("tab.stage red / alert-ticker enabled:false -> 200", s.status === 200, s);
    s = await cmd("tab.go", { tab: "red", animate: false });
    st = await cmd("state.get");
    live = (st.body.live || []).map((o) => o.id).sort();
    check("a scene that explicitly turns the ticker off removes only the ticker", JSON.stringify(live) === JSON.stringify(["alert-counter", "radar"]), live);

    // End to end: the real sync script in replay mode publishes through the hub.
    const seen = [];
    ui.s.on("data:update", (d) => seen.push(d));
    syncProc = spawn(process.execPath, ["scripts/alert-sync.mjs", "--replay", REPLAY_DIR, "--speed", "600"], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, ALERT_SYNC_HUB_URL: HUB, ALERT_SYNC_KEY: "sync-key" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let syncOut = "";
    syncProc.stdout.on("data", (d) => (syncOut += d));
    syncProc.stderr.on("data", (d) => (syncOut += d));
    const t1 = Date.now();
    while (seen.filter((d) => d.mode === "replay" && d.status.state === "ok").length < 3 && Date.now() - t1 < 15000) await sleep(200);
    const okSeen = seen.filter((d) => d.mode === "replay" && d.status.state === "ok");
    check("alert-sync.mjs --replay publishes through the hub", okSeen.length >= 3, syncOut.slice(-800));
    check("replayed bug time is replay time (Dec 14 2026), not now", okSeen.every((d) => d.bug.time.startsWith("2026-12-1")), okSeen.map((d) => d.bug.time));
  } finally {
    if (syncProc) syncProc.kill("SIGTERM");
    for (const s of sockets) {
      try {
        s.close();
      } catch {}
    }
    hub.kill("SIGTERM");
    await Promise.race([new Promise((r) => hub.once("exit", r)), sleep(2000)]);
    if (!exited) hub.kill("SIGKILL");
    await new Promise((r) => mock.close(() => r()));
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
