// test:forecast - the pre-recorded forecast's safety and scheduling rules.
// No network, no Chrome, no TTS, no live services.
//   1. number / temperature / place traceability
//   2. live voice guard blocks invented values before audio
//   3. timeline has no overlapping speech and fixed 30 fps frames
//   4. fail-soft source outages drop visuals/places and record why
//   5. date and city-local time-zone naming (Sunday, Dec 27, 2026)
//
// Usage: npm run test:forecast

import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { guardLine } from "../lib/voice/guard.mjs";
import { forecastCities } from "../lib/forecast/cities.mjs";
import {
  dateLong,
  dateShort,
  forecastDates,
  localClockLabel,
  localDateInZone,
  outlookDayPrefers,
  weekdayLong,
} from "../lib/forecast/dates.mjs";
import {
  buildTimeline,
  checkScriptLines,
  parseScriptMarkdown,
  traceDataFromSources,
} from "../lib/forecast/timeline.mjs";
import { validateTextTrace } from "../lib/forecast/trace.mjs";
import { fetchLatestMrms, mrmsLabel } from "../lib/forecast/radar.mjs";
import { encodePcm16Wav, mixScheduledWavs } from "../lib/forecast/audio.mjs";

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e?.stack ?? e}`);
  }
}
async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e?.stack ?? e}`);
  }
}

console.log("Forecast traceability / guard / timeline / fail-soft / dates");

const city3 = [
  { date: "2026-12-27", dateShort: "Sunday, Dec 27", dayName: "Sunday", high: 58, low: 34, precip: 0, condition: "Sunny" },
  { date: "2026-12-28", dateShort: "Monday, Dec 28", dayName: "Monday", high: 60, low: 36, precip: 0, condition: "Sunny" },
  { date: "2026-12-29", dateShort: "Tuesday, Dec 29", dayName: "Tuesday", high: 59, low: 39, precip: 0, condition: "Partly Sunny" },
];

const sources = {
  forecastDate: "2026-12-27",
  dateLong: "Sunday, December 27, 2026",
  generatedAt: "2026-12-26T23:00:00.000Z",
  scriptGeneratedAt: "2026-12-26T23:00:00.000Z",
  attribution: "NWS / SPC / NOAA MRMS / US Census Bureau",
  numbers: [
    { id: "forecast-date", kind: "date", value: "2026-12-27", display: "Sunday, December 27, 2026", tokens: ["2026", "12", "27"] },
    { id: "dallas-high-0", kind: "temperature", value: 58, display: "58\u00b0F", tokens: ["58"] },
    { id: "dallas-low-0", kind: "temperature", value: 34, display: "34\u00b0F", tokens: ["34"] },
    { id: "dallas-pop-0", kind: "percent", value: 0, display: "0%", tokens: ["0"] },
    { id: "outlook-day", kind: "day", value: 2, display: "Day 2", tokens: ["2"] },
  ],
  places: [
    { id: "dallas", names: ["Dallas", "Texas", "Dallas, Texas", "Dallas, TX"], usedInScript: true },
    { id: "carolinas", names: ["the coastal Carolinas", "coastal Carolinas", "Carolinas"], usedInScript: true },
  ],
  categories: [],
  conditions: [{ value: "Sunny" }],
  times: [],
  outlook: {
    day: 2,
    severe: true,
    category: "Marginal Risk",
    label: "MRGL",
    riskArea: "portions of the coastal Carolinas",
    riskAreaExact: "PORTIONS OF THE COASTAL CAROLINAS",
    timing: "Sunday night",
    summary: "Some strong to locally severe storms could occur near coastal South and North Carolina Sunday night.",
    headline: "...THERE IS A MARGINAL RISK OF SEVERE THUNDERSTORMS FOR PORTIONS OF THE COASTAL CAROLINAS...",
  },
  dropped: [],
};

const brief = { evidence: [], cheifRequired: false, outlook: null };

const renderData = {
  date: "2026-12-27",
  dateLong: "Sunday, December 27, 2026",
  dateShort: "Sunday, Dec 27",
  generatedAt: "2026-12-26T23:00:00.000Z",
  outlook: {
    ok: true,
    day: 2,
    categories: [
      {
        label: "MRGL",
        level: 1,
        fill: "#7fb36a",
        stroke: "#7fb36a",
        geometry: { type: "Polygon", coordinates: [[[-81.2, 30.8], [-79.5, 34.2], [-76.4, 35.3], [-76.0, 36.2], [-78.5, 33.2], [-80.5, 30.4], [-81.2, 30.8]]] },
      },
    ],
  },
  outlookBrief: {
    day: 2,
    severe: true,
    category: "Marginal Risk",
    riskArea: "portions of the coastal Carolinas",
    timing: "Sunday night",
    summary: "Some strong to locally severe storms could occur near coastal South and North Carolina Sunday night.",
  },
  cities: [
    { id: "dallas-tx", name: "Dallas, TX", city: "Dallas", state: "TX", stateName: "Texas", lat: 32.7767, lon: -96.797, office: "FWD", timeZone: "America/Chicago", updated: "2026-12-26T23:00:00.000Z", updatedLabel: "5:00 PM CST", days: city3 },
    { id: "atlanta-ga", name: "Atlanta, GA", city: "Atlanta", state: "GA", stateName: "Georgia", lat: 33.749, lon: -84.388, office: "FFC", timeZone: "America/New_York", updated: "2026-12-26T23:00:00.000Z", updatedLabel: "6:00 PM EST", days: city3.map((d) => ({ ...d, high: d.high + 2, low: d.low + 1 })) },
  ],
  cheifRequired: false,
  headline: "Marginal Risk Sunday night for portions of the coastal Carolinas",
  attribution: "NWS / SPC / NOAA MRMS / US Census Bureau",
};

test("number traceability accepts sourced temperatures and percentages", () => {
  const data = traceDataFromSources({ sources, brief });
  const ok = validateTextTrace("Dallas, Texas: Sunday sunny, high 58\u00b0F, low 34\u00b0F, 0% chance of precipitation.", data);
  assert.equal(ok.ok, true, ok.errors.join("; "));
});

test("number traceability rejects an invented temperature and percentage", () => {
  const data = traceDataFromSources({ sources, brief });
  const bad = validateTextTrace("Dallas, Texas: Sunday sunny, high 72\u00b0F, 44% chance.", data);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /untraceable number/);
  assert.match(bad.errors.join(" "), /72|44/);
});

test("voice guard blocks an invented locative place", () => {
  const detail = renderData.cities.map((c) => `${c.city}, ${c.stateName}`).join(". ");
  const result = guardLine({
    text: "Storms are possible near Atlantis tonight.",
    speaker: "gale",
    context: [detail],
    nowMs: Date.parse("2026-12-26T23:00:00Z"),
  });
  assert.equal(result.ok, false);
  assert.ok(result.blocks.some((b) => b.rule === "place" && /Atlantis/.test(b.detail)));
});

test("checkScriptLines fails before audio on guard-blocked invented values", () => {
  const badLines = [
    { section: "cold_open", speaker: "Gale", text: "Sunday brings severe storms near Atlantis with 95% chance." },
  ];
  const checked = checkScriptLines({ lines: badLines, sources, renderData, brief, nowMs: Date.parse("2026-12-26T23:00:00Z") });
  assert.equal(checked.ok, false);
  const joined = checked.errors.join(" | ");
  assert.match(joined, /guard blocked \(place\)/);
  assert.match(joined, /untraceable number/);
});

test("checkScriptLines passes a fully traced and guard-safe line", () => {
  const good = [
    { section: "city_forecasts", speaker: "Gale", text: "Dallas, Texas: Sunday sunny, high 58\u00b0F, low 34\u00b0F, 0% chance of precipitation." },
  ];
  const checked = checkScriptLines({ lines: good, sources, renderData, brief, nowMs: Date.parse("2026-12-26T23:00:00Z") });
  assert.equal(checked.ok, true, checked.errors.join("; "));
});

const timelineLines = [
  { section: "cold_open", speaker: "Gale", text: "Sunday, December 27 brings a Marginal Risk of severe thunderstorms near the coastal Carolinas." },
  { section: "severe_outlook", speaker: "Gale", text: "SPC Day 2 calls for a Marginal Risk across portions of the coastal Carolinas." },
  { section: "severe_outlook", speaker: "Gale", text: "Storms are possible Sunday night near the coast." },
  { section: "big_picture", speaker: "Gale", text: "A shortwave moves across the southern Plains." },
  { section: "big_picture", speaker: "Gale", text: "Rain develops near the Great Lakes." },
  { section: "big_picture", speaker: "Gale", text: "High pressure holds over Texas." },
  { section: "city_forecasts", speaker: "Gale", text: "Dallas, Texas: Sunday sunny, high 58\u00b0F, low 34\u00b0F, 0% chance of precipitation." },
  { section: "city_forecasts", speaker: "Gale", text: "Monday sunny, high 60\u00b0F, low 36\u00b0F, 0% chance of precipitation." },
  { section: "city_forecasts", speaker: "Gale", text: "Atlanta, Georgia: Sunday rain showers, high 47\u00b0F, low 37\u00b0F, 98% chance of precipitation." },
  { section: "wrap", speaker: "Gale", text: "Thanks for watching Derecho." },
];
const durations = [11000, 15000, 14000, 12000, 12000, 12000, 8000, 8000, 10000, 5000];
const radarOk = {
  ok: true,
  label: "MRMS Reflectivity \u00b7 23:26 UTC \u00b7 Dec 26",
  validTime: "2026-12-26T23:26:03.000Z",
  fetchedAt: "2026-12-26T23:30:00.000Z",
  sourceUrl: "https://mapservices.weather.noaa.gov/",
  field: "idp_validtime",
  image: "/forecast/2026-12-27/radar/latest.png",
  coords: [[-130, 55], [-60, 55], [-60, 20], [-130, 20]],
};
const radarDown = { ok: false, error: "HTTP 503", sourceUrl: "https://mapservices.weather.noaa.gov/" };

test("timeline uses fixed 30 fps frames, no overlapping speech, and <= 30 s shots", () => {
  const t = buildTimeline({ lines: timelineLines, renderData, radar: radarOk, audioDurationsMs: durations });
  assert.equal(t.fps, 30);
  assert.equal(t.width, 1920);
  assert.equal(t.height, 1080);
  assert.equal(t.durationFrames, Math.ceil(t.durationMs / (1000 / 30) - 1e-6));
  assert.ok(t.lines.length === timelineLines.length);
  for (let i = 0; i < t.lines.length; i++) {
    const line = t.lines[i];
    assert.ok(line.startMs < line.endMs, `line ${i + 1} has positive duration`);
    if (i > 0) {
      assert.ok(line.startMs >= t.lines[i - 1].endMs + 290, `line ${i + 1} leaves a gap after line ${i}`);
    }
  }
  for (let i = 0; i < t.shots.length; i++) {
    const shot = t.shots[i];
    assert.equal(shot.startFrame + shot.frames, shot.endFrame);
    assert.ok(shot.frames > 0);
    assert.ok(shot.durationMs <= 30_000 + 1e-6, `shot ${shot.id} (${shot.kind}) is ${shot.durationMs} ms`);
    if (i > 0) assert.equal(shot.startFrame, t.shots[i - 1].endFrame, "shots are contiguous");
  }
  assert.equal(t.shots[0].startFrame, 0);
  assert.equal(t.shots[t.shots.length - 1].endFrame, t.durationFrames);
  assert.ok(t.mapMoves.length >= 1, "outlook wide -> risk is a map move");
  let previousMove = null;
  for (const move of t.mapMoves) {
    assert.ok(move.holdMs >= 4000, "map state holds >= 4 s");
    if (previousMove != null) assert.ok(move.atMs - previousMove >= 6000, "map moves are >= 6 s apart");
    previousMove = move.atMs;
  }
});

test("visual plan reuses Outlook, Radar Wide, Split View and Quiet Weather", () => {
  const t = buildTimeline({ lines: timelineLines, renderData, radar: radarOk, audioDurationsMs: durations });
  const kinds = new Set(t.shots.map((s) => s.kind));
  for (const kind of ["title-card", "outlook", "radar-wide", "split-view", "quiet", "city-card", "end-card"]) {
    assert.ok(kinds.has(kind), `missing ${kind}`);
  }
  assert.equal(t.shots.filter((s) => s.kind === "outlook" && s.focus === "risk").length, 1);
  assert.equal(t.shots.filter((s) => s.kind === "city-card").length, 2);
  assert.deepEqual(t.droppedVisuals, []);
  assert.equal(t.radar.ok, true);
  assert.equal(t.radar.observed, true);
});

test("no voice overlap: audio mixer throws on overlapping clips", () => {
  const one = encodePcm16Wav(Buffer.alloc(24000 * 2 * 0.25, 1));
  assert.throws(
    () => mixScheduledWavs({ clips: [{ wav: one, startMs: 0 }, { wav: one, startMs: 150 }], totalDurationMs: 1000 }),
    /Voice overlap detected/,
  );
  const ok = mixScheduledWavs({ clips: [{ wav: one, startMs: 0 }, { wav: one, startMs: 300 }], totalDurationMs: 1000 });
  assert.equal(ok.totalSamples, 24000);
  assert.equal(ok.wav.subarray(0, 4).toString("ascii"), "RIFF");
});

test("fail-soft: no MRMS frame -> fallback visual, dropped visual recorded, no radar shots", () => {
  const t = buildTimeline({ lines: timelineLines, renderData, radar: radarDown, audioDurationsMs: durations });
  assert.equal(t.radar.ok, false);
  assert.equal(t.droppedVisuals.length, 1);
  assert.equal(t.droppedVisuals[0].section, "big_picture");
  assert.match(t.droppedVisuals[0].reason, /HTTP 503/);
  assert.ok(t.shots.some((s) => s.kind === "big-picture-fallback"));
  assert.ok(!t.shots.some((s) => ["radar-wide", "split-view", "quiet"].includes(s.kind)));
});

await testAsync("fail-soft: MRMS fetch returns ok:false and writes radar.json without throwing", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "forecast-radar-down-"));
  try {
    const meta = await fetchLatestMrms({
      outDir: dir,
      date: "2026-12-27",
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }),
      nowMs: Date.parse("2026-12-26T23:30:00Z"),
    });
    assert.equal(meta.ok, false);
    assert.match(meta.error, /HTTP 503/);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "radar.json"), "utf8"));
    assert.equal(saved.ok, false);
    assert.match(saved.error, /HTTP 503/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

await testAsync("MRMS fetch records the latest observed valid time and never marks it as forecast", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "forecast-radar-ok-"));
  try {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1200)]);
    const geometry = { rings: [[[-14471533.8, 2273003.1], [-14471533.8, 7361866.1], [-6677940.1, 7361866.1], [-6677940.1, 2273003.1], [-14471533.8, 2273003.1]]] };
    const fetchImpl = async (url) => {
      if (String(url).includes("/query?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ features: [{ attributes: { idp_validtime: Date.parse("2026-12-26T23:26:03Z"), idp_filedate: 1, idp_ingestdate: 2 }, geometry }] }),
        };
      }
      return { ok: true, status: 200, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) };
    };
    const meta = await fetchLatestMrms({ outDir: dir, date: "2026-12-27", fetchImpl, nowMs: Date.parse("2026-12-26T23:30:00Z") });
    assert.equal(meta.ok, true);
    assert.equal(meta.observed, true);
    assert.equal(meta.forecast, false);
    assert.equal(meta.validTime, "2026-12-26T23:26:03.000Z");
    assert.equal(meta.label, "MRMS Reflectivity \u00b7 23:26 UTC \u00b7 Dec 26");
    assert.ok(meta.coords[0][0] < -129 && meta.coords[1][0] > -61);
    assert.ok(fs.existsSync(path.join(dir, "radar", "latest.png")));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "radar.json"), "utf8"));
    assert.equal(saved.forecast, false);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("fail-soft: unknown FORECAST_CITIES entry is dropped, never guessed", () => {
  const result = forecastCities({ FORECAST_CITIES: "Dallas, TX; Atlantis, ZZ" });
  assert.deepEqual(result.cities.map((c) => c.id), ["dallas-tx"]);
  assert.equal(result.dropped.length, 1);
  assert.equal(result.dropped[0].name, "Atlantis, ZZ");
  const none = forecastCities({ FORECAST_CITIES: "Atlantis, ZZ" });
  assert.equal(none.cities.length, 0);
  assert.equal(none.dropped.length, 1);
});

test("date naming uses Sunday for 2026-12-27", () => {
  assert.equal(dateLong("2026-12-27"), "Sunday, December 27, 2026");
  assert.equal(dateShort("2026-12-27"), "Sunday, Dec 27");
  assert.equal(weekdayLong("2026-12-27"), "Sunday");
  assert.deepEqual(forecastDates("2026-12-27", 3), ["2026-12-27", "2026-12-28", "2026-12-29"]);
  assert.equal(mrmsLabel(Date.parse("2026-12-26T23:26:03Z")), "MRMS Reflectivity \u00b7 23:26 UTC \u00b7 Dec 26");
});

test("city local timezones: same UTC instant is Dec 27 in Chicago, Dec 28 in New York", () => {
  const instant = "2026-12-28T05:30:00Z";
  assert.equal(localDateInZone(instant, "America/Chicago"), "2026-12-27");
  assert.equal(localDateInZone(instant, "America/Denver"), "2026-12-27");
  assert.equal(localDateInZone(instant, "America/New_York"), "2026-12-28");
  assert.match(localClockLabel(instant, "America/Chicago"), /^11:30 PM (CST|GMT-6)$/);
  assert.match(localClockLabel(instant, "America/New_York"), /^12:30 AM (EST|GMT-5)$/);
  const defaults = forecastCities({}).cities;
  assert.equal(defaults.length, 7);
  assert.ok(defaults.some((c) => c.id === "dallas-tx"));
  assert.ok(defaults.some((c) => c.id === "atlanta-ga"));
  assert.ok(Number.isFinite(defaults.find((c) => c.id === "dallas-tx").lat));
  assert.equal(outlookDayPrefers("2026-12-27", Date.parse("2026-12-26T23:00:00Z")).preferred, 2);
});

test("script.md parser round-trips sections, speakers and lines", () => {
  const md = [
    "# Derecho Forecast",
    "",
    "## Script",
    "",
    "### Cold open",
    "",
    "**Gale:** Hello there.",
    "",
    "### Wrap / sign-off",
    "",
    "**Cheif:** Good night.",
    "",
    "## Generation",
    "",
    "- Meteorologist: test",
  ].join("\n");
  assert.deepEqual(parseScriptMarkdown(md), [
    { section: "cold_open", speaker: "Gale", text: "Hello there." },
    { section: "wrap", speaker: "Cheif", text: "Good night." },
  ]);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
