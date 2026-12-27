// test:forecast - the pre-recorded forecast show's safety and scheduling rules.
// No network, no Chrome, no TTS, no live services: every source is a fixture.
//   1. traceability: every spoken and drawn number is a registered, sourced fact
//   2. the guard blocks invented values (number, temperature, %, place, time) before audio
//   3. timeline: no overlapping voice, no gap of 400 ms or more, whole 30 fps frames
//   4. fail-soft: a failed source drops its section and says why, never fills in
//   5. zone naming: days and times in each place's own zone; split states never guessed
//   6. crew rules: Cheif reads warnings / severe parts only; Gale forecasts, watches, counts
//
// Usage: npm run test:forecast

import assert from "node:assert/strict";
import { guardLine } from "../lib/voice/guard.mjs";
import { forecastCities } from "../lib/forecast/cities.mjs";
import { dateLong, dateShort, forecastDates, localClockLabel, localDateInZone, outlookDayPrefers, weekdayLong } from "../lib/forecast/dates.mjs";
import { validateTextTrace } from "../lib/forecast/trace.mjs";
import { encodePcm16Wav, mixScheduledWavs } from "../lib/forecast/audio.mjs";
import { gatherShowData, localWhen, normalizeAlert, parseWpcDiscussion, riverFacts, zoneAbbr } from "../lib/forecast/show/gather.mjs";
import { writeShow, speakableHeadline, titleFromHeadline } from "../lib/forecast/show/writer.mjs";
import { checkLine, checkShow, traceAdapter } from "../lib/forecast/show/check.mjs";
import { buildPlan, verifyPlan, verifyCamera, MAX_GAP_MS, FRAME_MS, GAP_SECTION_MS, MOVE_SPACING_MS, MIN_HOLD_MS, MAX_STILL_MS } from "../lib/forecast/show/plan.mjs";
import { buildSourcesJson, buildYoutubeTxt, scriptMarkdown, youtubeTitle } from "../lib/forecast/show/outputs.mjs";
import { numberTokens } from "../lib/forecast/show/facts.mjs";
import { contrast, headlineLines, headlineWords, thumbnailSpec, topAlert } from "../lib/forecast/show/thumbnail.mjs";
import { capPauses, trimSilence } from "../lib/forecast/show/pauses.mjs";
import { HIGHS_MAP_CITIES, EAST_COAST_CITIES } from "../lib/forecast/show/places.mjs";

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e?.stack ?? e}`);
  }
}

// ------------------------------------------------------------------ fixtures
const NOW = Date.parse("2026-12-27T16:00:00Z");
const ZONES = { TX: "America/Chicago", OK: "America/Chicago", MO: "America/Chicago", TN: "America/Chicago", IL: "America/Chicago", MN: "America/Chicago", NE: "America/Chicago", LA: "America/Chicago", ND: "America/Chicago", GA: "America/New_York", NC: "America/New_York", VA: "America/New_York", DC: "America/New_York", PA: "America/New_York", NY: "America/New_York", MA: "America/New_York", ME: "America/New_York", FL: "America/New_York", MI: "America/Detroit", CO: "America/Denver", UT: "America/Denver", MT: "America/Denver", NM: "America/Denver", ID: "America/Boise", AZ: "America/Phoenix", NV: "America/Los_Angeles", CA: "America/Los_Angeles", OR: "America/Los_Angeles", WA: "America/Los_Angeles" };
const OFFSET = { "America/Chicago": "-06:00", "America/New_York": "-05:00", "America/Detroit": "-05:00", "America/Denver": "-07:00", "America/Boise": "-07:00", "America/Phoenix": "-07:00", "America/Los_Angeles": "-08:00" };
const ALL_PLACES = [...forecastCities({}).cities, ...HIGHS_MAP_CITIES, ...EAST_COAST_CITIES];
const placeFor = (lat, lon) => ALL_PLACES.find((c) => Math.abs(c.lat - lat) < 0.001 && Math.abs(c.lon - lon) < 0.001);

function periodsFor(place) {
  const tz = ZONES[place.state];
  const off = OFFSET[tz];
  const seed = place.city.length;
  const out = [];
  let n = 1;
  for (const date of forecastDates("2026-12-28", 6)) {
    const hi = 40 + ((seed * 7 + n) % 30);
    out.push({ number: n++, name: weekdayLong(date), startTime: `${date}T06:00:00${off}`, isDaytime: true, temperature: hi, probabilityOfPrecipitation: { value: (seed * 3 + n) % 2 ? 10 : 60 }, shortForecast: n % 3 ? "Sunny" : "Rain Likely", windSpeed: "5 to 10 mph", windDirection: "S", detailedForecast: "x" });
    out.push({ number: n++, name: `${weekdayLong(date)} Night`, startTime: `${date}T18:00:00${off}`, isDaytime: false, temperature: hi - 18, probabilityOfPrecipitation: { value: 20 }, shortForecast: "Mostly Clear", windSpeed: "5 mph", windDirection: "S", detailedForecast: "x" });
  }
  return out;
}

const SPC_TEXT = `000
ACUS02 KWNS 270656
SWODY2

Day 2 Convective Outlook
NWS Storm Prediction Center Norman OK
1254 AM CST Sun Dec 27 2026

Valid 281200Z - 291200Z

...NO SEVERE THUNDERSTORM AREAS FORECAST...

...SUMMARY...
Severe thunderstorms are unlikely Monday.

...Synopsis...
A few thunderstorms may occur across the coastal Northeast.

..Guyer.. 12/27/2026
`;
const WPC_TEXT = `000
FXUS01 KWBC 270827
PMDSPD

Short Range Forecast Discussion
NWS Weather Prediction Center College Park MD
327 AM EST Sun Dec 27 2026

Valid 12Z Sun Dec 27 2026 - 12Z Tue Dec 29 2026

...Strong nor'easter to impact the Mid-Atlantic and New England
Sunday night to Tuesday with heavy rain and strong winds...

...Dry weather for the Plains on Monday...

A low pressure system will explosively intensify tonight as it reaches coastal North Carolina. This will include the I-95 urban corridor along with major cities including Philadelphia, New York City, and Boston. As much as 1 to 3 inches of rain with locally higher amounts are expected. WPC is maintaining a Slight Risk (level 2/4) of excessive rainfall for the Mid-Atlantic tonight into Monday morning.

$$
`;
const poly = (lon, lat, d = 0.4) => ({ type: "Polygon", coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] });
const ALERTS = {
  type: "FeatureCollection",
  features: [
    { id: "a1", geometry: null, properties: { id: "a1", "@id": "https://api.weather.gov/alerts/a1", event: "Flood Watch", areaDesc: "Wake; Durham", senderName: "NWS Raleigh NC", sent: "2026-12-27T09:00:00-05:00", ends: "2026-12-28T19:00:00-05:00", expires: "2026-12-27T21:00:00-05:00", geocode: { SAME: ["037183", "037063"] }, headline: "Flood Watch", description: "" } },
    { id: "a2", geometry: poly(-74.3, 40.9, 0.05), properties: { id: "a2", "@id": "https://api.weather.gov/alerts/a2", event: "Flood Warning", areaDesc: "Essex, NJ; Passaic, NJ", senderName: "NWS Mount Holly NJ", sent: "2026-12-27T09:00:00-05:00", ends: null, expires: "2026-12-27T22:45:00-05:00", geocode: { SAME: ["034013", "034031"] }, headline: "Flood Warning", description: "...The Flood Warning continues for the following rivers in New Jersey... * WHAT...Minor flooding is occurring. * WHERE...Passaic River at Little Falls. * WHEN...Until further notice. At 9:00 AM EST Sunday the stage was 9.5 feet. Flood stage is 7.0 feet. The river is expected to rise to a crest of 9.6 feet early Monday morning." } },
    { id: "a3", geometry: poly(-85, 30.5), properties: { id: "a3", "@id": "https://api.weather.gov/alerts/a3", event: "Flood Warning", areaDesc: "Jackson, FL", senderName: "NWS Tallahassee FL", sent: "2026-12-27T09:00:00-05:00", ends: "2026-12-29T12:00:00-05:00", geocode: { SAME: ["012063"] }, headline: "Flood Warning", description: "* WHERE...Chipola River at Marianna. At 8:00 AM CST Sunday the stage was 24.1 feet. Flood stage is 18.0 feet." } },
    { id: "a4", geometry: null, properties: { id: "a4", "@id": "https://api.weather.gov/alerts/a4", event: "Coastal Flood Watch", areaDesc: "Southern Fairfield", senderName: "NWS Upton NY", sent: "2026-12-27T09:00:00-05:00", ends: "2026-12-29T07:00:00-05:00", geocode: { SAME: ["009001"] }, headline: "Coastal Flood Watch", description: "" } },
  ],
};

function fixtureFetch({ fail = [] } = {}) {
  const calls = [];
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const impl = async (url) => {
    calls.push(url);
    if (fail.some((f) => (f instanceof RegExp ? f.test(url) : url.includes(f)))) return res(503, "unavailable");
    let m;
    if ((m = url.match(/\/points\/(-?[\d.]+),(-?[\d.]+)$/))) {
      const p = placeFor(Number(m[1]), Number(m[2]));
      if (!p) return res(404, {});
      return res(200, { properties: { forecast: `https://api.weather.gov/gridpoints/T/1,1/forecast?c=${p.id}`, timeZone: ZONES[p.state], gridId: "TST" } });
    }
    if ((m = url.match(/forecast\?c=(.+)$/))) {
      const p = ALL_PLACES.find((c) => c.id === m[1]);
      return res(200, { properties: { updateTime: "2026-12-27T09:00:00+00:00", periods: periodsFor(p) } });
    }
    if (url.includes("day2otlk_cat")) return res(200, { type: "FeatureCollection", features: [{ type: "Feature", geometry: poly(-121, 39, 2), properties: { LABEL: "TSTM", LABEL2: "General Thunderstorms Risk", fill: "#C1E9C1", stroke: "#55BB55", VALID: "202612281200", EXPIRE: "202612291200" } }] });
    if (url.includes("day1otlk_cat")) return res(200, { type: "FeatureCollection", features: [{ type: "Feature", geometry: poly(-80, 35), properties: { LABEL: "TSTM", LABEL2: "General Thunderstorms Risk", fill: "#C1E9C1", stroke: "#55BB55", VALID: "202612271200", EXPIRE: "202612281200" } }] });
    if (url.endsWith("/products/types/SWO/locations/DY2")) return res(200, { "@graph": [{ id: "spc2" }] });
    if (url.endsWith("/products/types/SWO/locations/DY1")) return res(200, { "@graph": [{ id: "spc1" }] });
    if (url.endsWith("/products/spc2") || url.endsWith("/products/spc1")) return res(200, { issuanceTime: "2026-12-27T06:56:00+00:00", productText: SPC_TEXT });
    if (url.endsWith("/products/types/PMD/locations/SPD")) return res(200, { "@graph": [{ id: "wpc" }] });
    if (url.endsWith("/products/wpc")) return res(200, { issuanceTime: "2026-12-27T08:27:00+00:00", productText: WPC_TEXT });
    if (url.includes("Day2_Latest.geojson")) return res(200, { type: "FeatureCollection", features: [{ type: "Feature", geometry: poly(-75, 39.5, 1), properties: { OUTLOOK: "Slight (At Least 15%)", PRODUCT: "Day 2 Excessive Rainfall Potential Forecast", VALID_TIME: "12Z 12/28/26 - 12Z 12/29/26", ISSUE_TIME: "2026-12-27 07:37:00", START_TIME: "2026-12-28 12:00:00" } }] });
    if (url.includes("/alerts/active")) return res(200, ALERTS);
    return res(404, "no fixture");
  };
  impl.calls = calls;
  return impl;
}

const env = { NWS_USER_AGENT: "Derecho tests (test@example.com)" };
const gather = (edition = "national", opts = {}) => gatherShowData({ date: "2026-12-28", edition, env, nowMs: NOW, fetchImpl: fixtureFetch(opts) });

console.log("Forecast show: traceability / guard / timeline / fail-soft / zones / crew");

// ------------------------------------------------------------------ 1. traceability
const nat = await gather("national");
const natSegs = writeShow(nat);

await test("traceability: every line and every drawn number passes trace + live voice guard", () => {
  const r = checkShow(natSegs, nat.registry, { nowMs: NOW });
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.ok(r.lines >= 20, `only ${r.lines} lines`);
});

await test("traceability: every digit in every line belongs to a fact the line cites, with an official URL", () => {
  for (const s of natSegs) for (const l of s.lines) {
    const tokens = new Set(l.facts.flatMap((id) => nat.registry.get(id)?.tokens ?? []));
    for (const t of numberTokens(l.text)) assert.ok(tokens.has(t), `"${t}" in "${l.text}" is not in its cited facts`);
    for (const id of l.facts) assert.match(nat.registry.get(id).source.url, /^(https:\/\/(api\.weather\.gov|www\.spc\.noaa\.gov|www\.wpc\.ncep\.noaa\.gov|www\.weather\.gov|mapservices\.weather\.noaa\.gov)\/)/, id);
  }
});

await test("traceability: sources.json lists every cited and drawn fact with its source", () => {
  const src = buildSourcesJson({ data: nat, segments: natSegs });
  const ids = new Set(src.facts.map((f) => f.id));
  for (const l of src.lines) for (const id of l.facts) assert.ok(ids.has(id), `sources.json is missing ${id}`);
  const highs = natSegs.find((s) => s.id === "highs").visual.items;
  for (const h of highs) assert.ok(ids.has(h.fact), `drawn high ${h.city} missing from sources.json`);
  const cities = natSegs.find((s) => s.id === "cities").visual.cities;
  for (const c of cities) assert.ok(ids.has(c.day.facts.high) && ids.has(c.day.facts.low));
  for (const f of src.facts) assert.ok(f.source?.url && f.source?.field, `${f.id} has no url/field`);
});

await test("traceability: exact SPC category name and section order", () => {
  const order = natSegs.map((s) => s.id);
  assert.deepEqual(order, ["intro", "cold_open", "highs", "outlook", "big_picture", "cities", "five_day", "wrap"]);
  const o = natSegs.find((s) => s.id === "outlook");
  assert.ok(o.lines.some((l) => l.text.includes("General Thunderstorms Risk")));
  assert.ok(natSegs.find((s) => s.id === "wrap").lines.some((l) => /subscribe/i.test(l.text)));
  assert.ok(natSegs.find((s) => s.id === "cities").visual.cities.some((c) => c.id === "austin-tx"), "Austin, TX is a default city");
});

// ------------------------------------------------------------------ 2. guard blocks invented values
const cityLine = () => natSegs.find((s) => s.id === "cities").lines.find((l) => l.city);
await test("guard: an invented temperature fails the run before audio", () => {
  const l = cityLine();
  const bad = { ...l, text: l.text.replace(/high of \d+/, "high of 99") };
  const r = checkLine(bad, nat.registry, { nowMs: NOW, section: "cities" });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /no cited fact supports: 99/);
  const segs = natSegs.map((s) => (s.id === "cities" ? { ...s, lines: s.lines.map((x) => (x === l ? bad : x)) } : s));
  assert.equal(checkShow(segs, nat.registry, { nowMs: NOW }).ok, false);
});

await test("guard: an invented percentage, place and number word are blocked", () => {
  const l = cityLine();
  const r1 = checkLine({ ...l, text: `${l.text} There's a 45% chance of storms.` }, nat.registry, { nowMs: NOW });
  assert.match(r1.errors.join(" "), /45/);
  const r2 = checkLine({ ...l, text: "Storms are possible near Atlantis Falls tonight." }, nat.registry, { nowMs: NOW });
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(" "), /Atlantis/);
  const r3 = checkLine({ speaker: "gale", text: "Here's the nine-day look.", facts: [] }, nat.registry, { nowMs: NOW });
  assert.match(r3.errors.join(" "), /nine/);
});

await test("guard: a cited fact that does not exist is rejected", () => {
  const r = checkLine({ speaker: "gale", text: "Dallas hits 61.", facts: ["city:dallas-tx:2026-12-28:made-up"] }, nat.registry, { nowMs: NOW });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /unknown fact/);
});

await test("guard: a drawn number that differs from its fact is rejected", () => {
  const segs = natSegs.map((s) => (s.id === "highs" ? { ...s, visual: { ...s.visual, items: s.visual.items.map((h, i) => (i === 0 ? { ...h, high: h.high + 5 } : h)) } } : s));
  const r = checkShow(segs, nat.registry, { nowMs: NOW });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /draws \d+ but fact/);
});

await test("guard: live voice guard blocks an invented locative place (lib/voice/guard.mjs)", () => {
  const result = guardLine({ text: "Storms are possible near Atlantis tonight.", speaker: "gale", context: ["Dallas, Texas"], nowMs: NOW });
  assert.equal(result.ok, false);
  assert.ok(result.blocks.some((b) => b.rule === "place" && /Atlantis/.test(b.detail)));
});

await test("guard: trace accepts sourced values and rejects invented ones (lib/forecast/trace.mjs)", () => {
  const adapter = traceAdapter(nat.registry);
  const dallas = nat.cities.find((c) => c.id === "dallas-tx").days[0];
  assert.equal(validateTextTrace(`Dallas, Texas: high ${dallas.high}°F.`, adapter).ok, true);
  const bad = validateTextTrace("Dallas, Texas: high 121°F.", adapter);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /121/);
});

// ------------------------------------------------------------------ 3. timeline
const durations = natSegs.flatMap((s) => s.lines).map((l, i) => 1800 + ((i * 377) % 4200));
const plan = buildPlan({ segments: natSegs, durationsMs: durations, data: nat });

await test("timeline: no overlapping voice and every gap under 400 ms", () => {
  assert.equal(verifyPlan(plan).ok, true, verifyPlan(plan).errors.join("; "));
  for (let i = 1; i < plan.lines.length; i++) {
    const gap = plan.lines[i].startMs - plan.lines[i - 1].endMs;
    assert.ok(gap >= 0, `overlap before line ${i + 1}`);
    assert.ok(gap < MAX_GAP_MS, `gap ${gap} ms before line ${i + 1}`);
  }
});

await test("timeline: fixed 30 fps, lines start on frame boundaries, segments in order", () => {
  assert.equal(plan.fps, 30);
  assert.equal(plan.durationFrames, Math.round(plan.durationMs / FRAME_MS));
  for (const l of plan.lines) assert.ok(Math.abs(l.startMs / FRAME_MS - Math.round(l.startMs / FRAME_MS)) < 1e-6);
  for (let i = 1; i < plan.segments.length; i++) assert.ok(plan.segments[i].startMs >= plan.segments[i - 1].startMs);
  assert.ok(plan.lines[0].startMs > 2500, "the cold open starts after the sting's hit");
  assert.ok(plan.lowerThirds.every((lt) => lt.endMs > lt.startMs && ["gale", "cheif"].includes(lt.speaker)));
});

await test("timeline: verifyPlan catches an overlap and a long gap", () => {
  const bad = structuredClone({ ...plan, basemap: null });
  bad.lines[3].startMs = bad.lines[2].endMs - 50;
  bad.lines[6].startMs = bad.lines[5].endMs + 450;
  const v = verifyPlan(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /overlap/.test(e)));
  assert.ok(v.errors.some((e) => /gap of 450/.test(e)));
});

await test("timeline: a segment change leaves room for clip edges under 400 ms", () => {
  assert.ok(GAP_SECTION_MS <= 300, `segment gap ${GAP_SECTION_MS} ms`);
  const changes = plan.lines.slice(1).filter((l, i) => l.seg !== plan.lines[i].seg);
  assert.ok(changes.length >= 5);
  for (const l of changes) {
    const prev = plan.lines[l.index - 1];
    assert.ok(l.startMs - prev.endMs <= GAP_SECTION_MS + FRAME_MS, `segment gap before line ${l.index + 1}`);
  }
});

await test("camera: one move per 6 s, every move holds 4 s, no map picture sits past the still limit", () => {
  const v = verifyCamera(plan);
  assert.equal(v.ok, true, v.errors.join("; "));
  assert.ok(plan.cameraKeys.some((k) => k.kind === "drift"), "long holds get a gentle push");
  for (const s of plan.segments) {
    const ks = plan.cameraKeys.filter((k) => k.seg === s.id);
    for (let i = 1; i < ks.length; i++) {
      assert.ok(ks[i].t - ks[i - 1].t >= MOVE_SPACING_MS - 1, `${s.id} moves too close`);
      assert.ok(ks[i].t - (ks[i - 1].t + ks[i - 1].dur) >= MIN_HOLD_MS - 1, `${s.id} hold too short`);
    }
    if (ks.length) {
      const ends = ks.map((k, i) => (ks[i + 1]?.t ?? s.endMs - 200) - (k.t + k.dur));
      assert.ok(Math.max(...ends) <= MAX_STILL_MS + 1, `${s.id} holds ${Math.max(...ends)} ms`);
    }
  }
});

await test("camera: verifyCamera catches moves too close together and a frozen map", () => {
  const bad = structuredClone({ ...plan, basemap: null });
  const seg = bad.cameraKeys.find((k) => k.kind !== "enter")?.seg;
  const ks = bad.cameraKeys.filter((k) => k.seg === seg);
  bad.cameraKeys.push({ ...ks[0], t: ks[0].t + 2000, kind: "line" });
  bad.cameraKeys.sort((a, b) => a.t - b.t);
  assert.match(verifyCamera(bad).errors.join(" "), /apart/);
  const frozen = structuredClone({ ...plan, basemap: null });
  frozen.cameraKeys = frozen.cameraKeys.filter((k) => k.kind === "enter");
  assert.match(verifyCamera(frozen).errors.join(" "), /sits still/);
});

await test("voice: pauses inside a clip are capped under 400 ms, edges trimmed, speech kept", () => {
  const sr = 24000;
  const tone = (ms) => Int16Array.from({ length: (sr * ms) / 1000 }, (_, i) => Math.round(8000 * Math.sin(i / 3)) || 4000);
  const quiet = (ms) => new Int16Array((sr * ms) / 1000);
  const parts = [quiet(200), tone(500), quiet(460), tone(400), quiet(150), tone(300), quiet(300)];
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  const out = new Int16Array(capPauses(trimSilence(Buffer.from(all.buffer), sr), sr).buffer.slice(0));
  let run = 0;
  let longest = 0;
  let loud = 0;
  for (const v of out) {
    if (Math.abs(v) < 184) run++;
    else { longest = Math.max(longest, run); run = 0; loud++; }
  }
  assert.ok((longest / sr) * 1000 < 300, `longest inner pause ${((longest / sr) * 1000).toFixed(0)} ms`);
  assert.equal(loud, parts.filter((_, i) => i % 2).reduce((n, p) => n + p.filter((v) => Math.abs(v) >= 184).length, 0), "every speech sample survives");
  const sec = out.length / sr; // 1.2 s of speech + the 150 ms pause + the 460 ms pause cut to 280 ms + 2 x 30 ms edges
  assert.ok(Math.abs(sec - 1.69) < 0.01, `clip is ${sec.toFixed(3)} s`);
});

await test("timeline: the audio mixer refuses overlapping clips", () => {
  const pcm = Buffer.alloc(24000 * 2 * 1);
  const wav = encodePcm16Wav(pcm, 24000);
  assert.throws(() => mixScheduledWavs({ clips: [{ wav, startMs: 0 }, { wav, startMs: 500 }], totalDurationMs: 3000 }), /overlap/i);
});

// ------------------------------------------------------------------ 4. fail-soft
await test("fail-soft: SPC outage drops the outlook segment and records why", async () => {
  const d = await gather("national", { fail: [/spc\.noaa\.gov/, /SWO\/locations/] });
  assert.equal(d.outlook, null);
  assert.ok(d.dropped.some((x) => x.section === "severe_outlook"));
  const segs = writeShow(d);
  assert.ok(!segs.some((s) => s.id === "outlook"));
  assert.ok(!segs.some((s) => s.lines.some((l) => /Storm Prediction Center|SPC/.test(l.text))), "no SPC claim without SPC data");
  { const r = checkShow(segs, d.registry, { nowMs: NOW }); assert.equal(r.ok, true, r.errors.join("\n")); }
});

await test("fail-soft: WPC outage drops the big picture, the show still checks", async () => {
  const d = await gather("national", { fail: ["/products/types/PMD"] });
  assert.equal(d.wpc, null);
  assert.ok(d.dropped.some((x) => x.section === "big_picture"));
  const segs = writeShow(d);
  assert.ok(!segs.some((s) => s.id === "big_picture"));
  { const r = checkShow(segs, d.registry, { nowMs: NOW }); assert.equal(r.ok, true, r.errors.join("\n")); }
});

await test("fail-soft: one city's NWS failure drops that city only", async () => {
  const d = await gather("national", { fail: ["c=austin-tx"] });
  assert.ok(!d.cities.some((c) => c.id === "austin-tx"));
  assert.equal(d.cities.length, 6);
  assert.ok(d.dropped.some((x) => x.section === "city_forecasts" && x.scope === "Austin, TX"));
  { const r = checkShow(writeShow(d), d.registry, { nowMs: NOW }); assert.equal(r.ok, true, r.errors.join("\n")); }
});

await test("fail-soft: unknown FORECAST_CITIES entry is dropped, never guessed", () => {
  const result = forecastCities({ FORECAST_CITIES: "Dallas, TX; Atlantis, ZZ" });
  assert.deepEqual(result.cities.map((c) => c.id), ["dallas-tx"]);
  assert.equal(result.dropped.length, 1);
  assert.equal(result.dropped[0].name, "Atlantis, ZZ");
  assert.equal(forecastCities({ FORECAST_CITIES: "Atlantis, ZZ" }).cities.length, 0);
});

await test("fail-soft: no NWS_USER_AGENT means every NWS section is dropped, not invented", async () => {
  const d = await gatherShowData({ date: "2026-12-28", edition: "national", env: {}, nowMs: NOW, fetchImpl: fixtureFetch() });
  assert.equal(d.cities.length, 0);
  assert.ok(d.dropped.every((x) => x.reason));
  { const r = checkShow(writeShow(d), d.registry, { nowMs: NOW }); assert.equal(r.ok, true, r.errors.join("\n")); }
});

// ------------------------------------------------------------------ 5. zone naming
await test("zones: the same instant is Dec 27 in Chicago and Dec 28 in New York", () => {
  const instant = "2026-12-28T05:30:00Z";
  assert.equal(localDateInZone(instant, "America/Chicago"), "2026-12-27");
  assert.equal(localDateInZone(instant, "America/New_York"), "2026-12-28");
  assert.match(localClockLabel(instant, "America/Chicago"), /^11:30 PM (CST|GMT-6)$/);
  assert.equal(zoneAbbr("America/Chicago", "2026-12-28"), "CST");
  assert.equal(zoneAbbr("America/New_York", "2026-12-28"), "EST");
});

await test("zones: city cards carry each city's own zone and local day names", () => {
  const atl = nat.cities.find((c) => c.id === "atlanta-ga");
  const dal = nat.cities.find((c) => c.id === "dallas-tx");
  assert.equal(atl.zone, "EST");
  assert.equal(dal.zone, "CST");
  assert.deepEqual(atl.days.map((d) => d.dayName), ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
});

await test("zones: alert end times use the state's zone; split-zone states are never guessed", () => {
  const nc = normalizeAlert(ALERTS.features[0]);
  assert.equal(nc.timeZone, "America/New_York");
  assert.equal(nc.endsLocal, "7 PM EST Monday");
  const fl = normalizeAlert(ALERTS.features[2]);
  assert.equal(fl.timeZone, null, "Florida spans two zones");
  assert.equal(fl.endsLocal, null);
  const nj = normalizeAlert(ALERTS.features[1]);
  assert.equal(nj.untilFurtherNotice, true, "no 'ends' means until further notice, never the message expiry");
  assert.equal(localWhen("2026-12-28T13:30:00Z", "America/Chicago"), "7:30 AM CST Monday");
});

await test("zones: a clock time without its zone, or not in a cited fact, is blocked", () => {
  const r = checkLine({ speaker: "gale", text: "The Flood Watch runs until 7 PM Monday.", facts: [] }, nat.registry, { nowMs: NOW });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /without a time zone/);
});

await test("dates: Monday for 2026-12-28, Sunday for 2026-12-27", () => {
  assert.equal(dateLong("2026-12-28"), "Monday, December 28, 2026");
  assert.equal(dateShort("2026-12-27"), "Sunday, Dec 27");
  assert.equal(weekdayLong("2026-12-28"), "Monday");
  assert.equal(outlookDayPrefers("2026-12-28", NOW).preferred, 2);
});

// ------------------------------------------------------------------ 6. crew rules + flooding edition
const ec = await gather("east-coast-flooding");
const ecSegs = writeShow(ec);

await test("flooding edition: checks clean, exact NWS names, local expiry, safety and wrap", () => {
  const r = checkShow(ecSegs, ec.registry, { nowMs: NOW });
  assert.equal(r.ok, true, r.errors.join("\n"));
  const all = ecSegs.flatMap((s) => s.lines.map((l) => l.text)).join(" ");
  assert.match(all, /Flood Watches cover parts of North Carolina, until 7 PM EST Monday/);
  assert.match(all, /turn around, don't drown/i);
  assert.ok(ecSegs.some((s) => s.id === "rivers"));
  assert.ok(ecSegs.some((s) => s.id === "rainfall" && s.lines.some((l) => l.text.includes("Slight (At Least 15%)"))));
});

await test("crew: Cheif reads only warnings, Gale never reads a warning's end time", () => {
  for (const s of ecSegs) for (const l of s.lines) {
    if (l.speaker === "cheif") assert.match(l.text, /Warning/, `Cheif line outside warnings: ${l.text}`);
    if (l.speaker === "gale") assert.doesNotMatch(l.text, /Warning[^.]*\b\d{1,2}(:\d{2})? (AM|PM)\b/, l.text);
  }
  const gale = checkLine({ speaker: "gale", text: "A Flood Warning is in effect until 7 PM EST Monday.", facts: ["alert:a1:ends"] }, ec.registry, { nowMs: NOW });
  assert.equal(gale.ok, false);
  const cheif = checkLine({ speaker: "cheif", text: "Flood Watches cover parts of North Carolina.", facts: ["alert:a1:event"] }, ec.registry, { nowMs: NOW });
  assert.equal(cheif.ok, false);
  assert.match(cheif.errors.join(" "), /watch/i);
  const pron = checkLine({ speaker: "gale", text: "Cheif says he will be back.", facts: [] }, ec.registry, { nowMs: NOW });
  assert.match(pron.errors.join(" "), /gendered pronoun/);
});

await test("crew: national edition has no Cheif lines when SPC has no severe category", () => {
  assert.ok(natSegs.every((s) => s.lines.every((l) => l.speaker === "gale")));
});

await test("parsers: WPC headlines, river readings and speakable headline stay verbatim", () => {
  const w = parseWpcDiscussion(WPC_TEXT);
  assert.equal(w.issuedLine, "327 AM EST Sun Dec 27 2026");
  assert.equal(w.headlines.length, 2);
  const r = riverFacts(ALERTS.features[1].properties.description);
  assert.equal(r.stage, "9.5 feet");
  assert.equal(r.flood, "7.0 feet");
  assert.equal(r.crest, "9.6 feet");
  assert.equal(speakableHeadline(w.headlines[0]), "a strong nor'easter will impact the Mid-Atlantic and New England Sunday night to Tuesday, bringing heavy rain and strong winds");
  assert.ok(titleFromHeadline(w.headlines[0]).length <= 64);
});

await test("outputs: script.md has every line; youtube.txt has chapters from 0:00 and sources", () => {
  const md = scriptMarkdown({ data: nat, segments: natSegs });
  for (const s of natSegs) for (const l of s.lines) assert.ok(md.includes(l.text));
  const yt = buildYoutubeTxt({ data: nat, plan, segments: natSegs });
  assert.match(yt, /\n0:00 /);
  assert.match(yt, /api\.weather\.gov/);
  const title = yt.split("\n")[0].replace(/^Title: /, "");
  assert.ok(title.length < 60, `title too long: ${title}`);
  assert.equal(title, "Nor'easter + Monday forecast (Dec 28)");
  assert.equal(youtubeTitle({ data: { ...nat, edition: "east-coast-flooding" }, plan }), "East Coast flooding: Monday, Dec 28");
});

await test("thumbnail: top alert by NWS priority, official colour, dark text with contrast, story words, legend in priority order", () => {
  assert.equal(topAlert(["Flood Watch", "Flood Warning", "Winter Storm Warning", "Winter Storm Watch"]), "Winter Storm Warning");
  assert.equal(topAlert(["Coastal Flood Watch", "Flood Warning", "Flood Watch"]), "Flood Warning");
  assert.equal(topAlert([]), null);
  assert.equal(headlineWords({ title: "Strong nor'easter hits the Mid-Atlantic and New England", edition: "national" }), "NOR'EASTER");
  assert.deepEqual(headlineLines("NOR'EASTER"), ["NOR'", "EASTER"]);
  assert.deepEqual(headlineLines(headlineWords({ title: "East Coast flooding", edition: "east-coast-flooding" })), ["EAST COAST", "FLOODING"]);
  const spec = thumbnailSpec({ plan, visible: [{ event: "Flood Watch", color: "#2E8B57" }, { event: "Winter Storm Warning", color: "#FF69B4" }], topEvent: "Winter Storm Warning" });
  assert.equal(spec.bg, "#FF69B4");
  assert.equal(spec.text, "#011B16");
  assert.ok(contrast(spec.bg, spec.text) >= 4.5);
  assert.deepEqual(spec.legend.map((l) => l.event), ["Winter Storm Warning", "Flood Watch"]);
  assert.equal(spec.tag.text, "MONDAY · DEC 28");
  assert.equal(spec.headlineSize, 164);
  assert.deepEqual(spec.crew, ["gale"]);
  assert.ok(!JSON.stringify(spec.legend).includes("#4ADB94"), "no mint on the map legend");
  const none = thumbnailSpec({ plan, visible: [], topEvent: null });
  assert.equal(none.bg, "#011B16");
  assert.equal(none.text, "#FFFFFF");
  assert.equal(none.tag.bg, "#4ADB94");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
