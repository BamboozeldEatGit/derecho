#!/usr/bin/env node
// Build a replay set from real archived NWS alerts (api.weather.gov/alerts,
// which only keeps recent messages: on 2026-12-19 the oldest were from 2026-12-12).
//
// Every feature in the set is a real NWS message, verbatim from the API. The
// snapshots are reconstructed: a message is in the snapshot at time T when it
// was sent at or before T, its `expires` is after T, and no message sent at or
// before T references it (that is how /alerts/active drops superseded
// messages). So the snapshots approximate what /alerts/active returned; they
// are not byte-for-byte captures. Use scripts/alerts-record.mjs for those.
//
//   NWS_USER_AGENT="Derecho (you@example.com)" node scripts/alerts-build-replay.mjs \
//     --start 2026-12-14T15:00:00Z --end 2026-12-14T21:00:00Z --step 2 \
//     --out test/fixtures/alerts/replay-2026-12-14 [--events "Tornado Warning,..."] [--lookback 12]

import { createWeatherClient } from "../lib/weather/http.mjs";
import { createRecorder } from "../lib/alerts/feed.mjs";
import { rmSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};

const DEFAULT_EVENTS = [
  "Tornado Warning",
  "Severe Thunderstorm Warning",
  "Flash Flood Warning",
  "Tornado Watch",
  "Severe Thunderstorm Watch",
  "Severe Weather Statement",
  "Flash Flood Statement",
];

const start = Date.parse(opt("start"));
const end = Date.parse(opt("end"));
const stepMin = Number(opt("step", 2));
const out = opt("out");
const lookbackH = Number(opt("lookback", 12));
const events = (opt("events") ? opt("events").split(",") : DEFAULT_EVENTS).map((s) => s.trim());
if (!start || !end || !out) {
  console.error("usage: --start ISO --end ISO --out DIR [--step minutes] [--events a,b] [--lookback hours]");
  process.exit(2);
}

const client = createWeatherClient();
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

async function fetchAll(event) {
  const feats = [];
  let url = `https://api.weather.gov/alerts?start=${iso(start - lookbackH * 3600_000)}&end=${iso(end)}&event=${encodeURIComponent(event)}&limit=500`;
  for (let page = 0; url && page < 50; page++) {
    const r = await client.getJson(url, { ttlMs: 0 });
    feats.push(...(r.data.features ?? []));
    const next = r.data.pagination?.next;
    url = next && (r.data.features ?? []).length ? next : null;
  }
  return feats;
}

const byId = new Map();
for (const e of events) {
  const f = await fetchAll(e);
  for (const x of f) byId.set(x.properties.id, x);
  console.log(`${e}: ${f.length}`);
}
const all = [...byId.values()].filter((f) => f.properties.status === "Actual");
const sentMs = (f) => Date.parse(f.properties.sent);
const expMs = (f) => Date.parse(f.properties.expires);

if (existsSync(out)) rmSync(out, { recursive: true });
const rec = createRecorder(out, {
  title: opt("title", `NWS alerts ${iso(start)} to ${iso(end)}`),
  source: "api.weather.gov/alerts (archived NWS messages, verbatim features)",
  notes:
    "Snapshots reconstructed from real archived NWS alert messages: a message is in the snapshot at T when sent <= T < expires and no message sent <= T references it. " +
    `Events: ${events.join(", ")}. Other alert types (winter, marine, advisories) were not included.`,
  area: "ALL",
});

let used = new Set();
for (let t = start; t <= end; t += stepMin * 60_000) {
  const sentBefore = all.filter((f) => sentMs(f) <= t);
  const referenced = new Set(sentBefore.flatMap((f) => (f.properties.references ?? []).map((r) => r.identifier)));
  const snap = sentBefore
    .filter((f) => expMs(f) > t && !referenced.has(f.properties.id))
    .sort((a, b) => sentMs(b) - sentMs(a));
  for (const f of snap) used.add(f.properties.id);
  rec.add(iso(t), snap);
}
console.log(`wrote ${rec.count()} snapshots, ${used.size} distinct alerts to ${out}`);
