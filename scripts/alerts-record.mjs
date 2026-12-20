#!/usr/bin/env node
// Record live /alerts/active snapshots into a replay folder (byte-for-byte
// features, one snapshot per poll; unchanged polls are not stored twice).
//
//   NWS_USER_AGENT="Derecho (you@example.com)" npm run alerts:record -- --out recordings/2027-04-27 [--minutes 180] [--area CONUS]
//
// Keep recordings out of git unless they are small (recordings/ is gitignored).

import { createWeatherClient } from "../lib/weather/http.mjs";
import { parseArea, activeAlertsUrlFor, inArea } from "../lib/alerts/area.mjs";
import { createLiveFeed, createRecorder } from "../lib/alerts/feed.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const out = opt("out");
if (!out) {
  console.error("usage: npm run alerts:record -- --out DIR [--minutes 180] [--area CONUS] [--poll 45]");
  process.exit(2);
}
const area = parseArea(opt("area", process.env.ALERT_AREA));
const minutes = Number(opt("minutes", 180));
const pollMs = Number(opt("poll", 45)) * 1000;
const url = activeAlertsUrlFor(area);
const feed = createLiveFeed({ client: createWeatherClient(), url });
const rec = createRecorder(out, {
  title: opt("title", `Live recording ${new Date().toISOString()}`),
  source: `${url} (live recording, verbatim features)`,
  notes: "Recorded live with scripts/alerts-record.mjs.",
  area: area.name,
});

const stopAt = Date.now() + minutes * 60_000;
let last = [];
console.log(`[record] ${url} -> ${out} for ${minutes} min`);
while (Date.now() < stopAt) {
  let maxAge = 0;
  try {
    const r = await feed.fetch();
    maxAge = r.maxAgeSeconds ?? 0;
    if (r.status === 200) last = r.features.filter((f) => inArea(f, area));
    const n = rec.add(new Date().toISOString(), last);
    console.log(`[record] ${new Date().toISOString()} ${r.status} ${last.length} alerts (${n} distinct snapshots)`);
  } catch (e) {
    console.log(`[record] poll failed: ${e?.message ?? e} (nothing recorded for this poll)`);
  }
  await new Promise((r) => setTimeout(r, Math.max(pollMs, maxAge * 1000)));
}
console.log("[record] done");
