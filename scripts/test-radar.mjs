// test:radar — Derecho radar engine v1 test suite.
//
// Covers:
//   • a clear failure when there is no Next build
//   • palette.json: one shared file, colours and breakpoints match the spec,
//     and palette.ts / ingest.py / this test all read it
//   • dBZ → colour and transparency, in JS and in the real Python ingester
//     (radar_core.py: below 5 dBZ and no-data are alpha 0)
//   • the ingester never uses the clock for a frame with no GRIB valid time
//   • staleness: 9 min normal, 11 min delayed, 31 min hidden
//   • the label is exactly "Updated <h:mm AM/PM> <zone>"
//   • loop timing: 12 frames × 0.4 s, last frame held 1.5 s
//   • hub: radar.status / radar.snapshot (200 / 503 / 401)
//   • snapshot through the Next route → radar.status 200, no key in the browser
//   • overlays.list includes radar with props; live.patch view/loop
//   • replay mode: frames picked by the alert sync's replay clock, no live
//     fetch in replay, label = the frame's valid time, missing archived
//     frame → the unavailable state, in JS and in the real ingester
//     (radar_core.select_replay_frames, ingest.py /radar/replay.json), and
//     the snapshot route refuses a snapshot from the other mode
//   • basemap (lib/radar/basemap.mjs): the OpenFreeMap / PMTiles / off style
//     is valid style-spec, credit line present and placed clear of the other
//     overlays, layer order basemap < radar < lines < warnings < labels, no
//     mint / radar / alert colour in the map, self-hosted Geist glyphs, the
//     plain-border fallback when tiles fail, Mercator rows for the radar
//   • label declutter (lib/radar/labels.mjs): major cities always, smaller
//     places only under an echo (≥ 12 drawn px in the 17x17 px square, from a
//     per-frame pixel mask) or inside a warning, hold over the last 3 frames,
//     250 ms standard-eased fade
//
// Starts the hub and Next.js on test ports. No .env, no downloaded data,
// no frame files on disk.

import { spawn, spawnSync } from "child_process";
import { readFileSync, existsSync, readdirSync, statSync } from "fs";
import { join } from "path";

// ---------------------------------------------------------------------------
// 0. Needs a production build: fail clearly, before anything else runs.
// ---------------------------------------------------------------------------
if (!existsSync(".next/BUILD_ID")) {
  console.error("✗ test:radar needs a production build and none was found (.next/BUILD_ID is missing).");
  console.error("  Run `npm run build` first, then `npm run test:radar`.");
  process.exit(1);
}

const { io: socketIo } = await import("socket.io-client");
const { formatUpdatedLabel, radarStaleness, frameAgeSeconds } = await import("../lib/radar/label.mjs");
const { loopFrames, loopStep, FRAME_MS, HOLD_LAST_MS, LOOP_MAX_FRAMES } = await import("../lib/radar/loop.mjs");

// ---------------------------------------------------------------------------
// Load shared palette (lib/radar/palette.json)
// ---------------------------------------------------------------------------

const PALETTE_PATH = "./lib/radar/palette.json";
if (!existsSync(PALETTE_PATH)) {
  console.error(`✗ palette.json not found at ${PALETTE_PATH}`);
  process.exit(1);
}

const palette = JSON.parse(readFileSync(PALETTE_PATH, "utf8"));
const COLOURS = palette.colours;
const BREAKPOINTS = palette.breakpoints;
const LEVELS = palette.levels;

function dBZToLevel(dbz) {
  if (dbz === null || dbz === undefined || !Number.isFinite(dbz)) return undefined;
  if (dbz < BREAKPOINTS[0][0]) return undefined;
  for (let i = 0; i < BREAKPOINTS.length; i++) {
    const [lo, hi] = BREAKPOINTS[i];
    if (hi === null) {
      if (dbz >= lo) return i;
    } else if (dbz >= lo && dbz < hi) return i;
  }
  return BREAKPOINTS.length - 1;
}

function levelToColour(level) {
  return COLOURS[LEVELS[level]];
}

function hexToRgba(hex) {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 255];
}

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ ${msg}`);
  }
}

function assertEq(actual, expected, msg) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${msg} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
}

// ---------------------------------------------------------------------------
// 1. Palette.json validity, and every consumer reads the one file
// ---------------------------------------------------------------------------
console.log("1. Palette.json");

assert(palette.colours.trace === "#2C8977", "trace colour");
assert(palette.colours.light === "#4ADB94", "light colour");
assert(palette.colours.moderate === "#76BC1F", "moderate colour");
assert(palette.colours.heavy === "#FADE4E", "heavy colour");
assert(palette.colours.veryHeavy === "#FF9D36", "very-heavy colour");
assert(palette.colours.intense === "#F84C41", "intense colour");
assert(palette.colours.severe === "#E8179B", "severe colour");
assert(palette.colours.extreme === "#C48CFF", "extreme colour");
assert(palette.colours.hail === "#F4EFFF", "hail colour");
assertEq(BREAKPOINTS.map((b) => b[0]), [5, 15, 25, 35, 45, 50, 55, 60, 65], "breakpoints 5/15/25/35/45/50/55/60/65+");
assert(BREAKPOINTS[BREAKPOINTS.length - 1][1] === null, "last breakpoint is open-ended (hail)");
assertEq(LEVELS, ["trace", "light", "moderate", "heavy", "veryHeavy", "intense", "severe", "extreme", "hail"], "levels in order");

const paletteTs = readFileSync("lib/radar/palette.ts", "utf8");
const coreSrc = readFileSync("radar/ingester/radar_core.py", "utf8");
const ingestSrc = readFileSync("radar/ingester/ingest.py", "utf8");
const mrmsSrc = readFileSync("radar/ingester/mrms.py", "utf8");
const fetchReplaySrc = readFileSync("radar/ingester/fetch_replay.py", "utf8");
const dockerfile = readFileSync("radar/ingester/Dockerfile", "utf8");
assert(/from\s+["']@\/lib\/radar\/palette\.json["']/.test(paletteTs), "palette.ts imports lib/radar/palette.json");
assert(coreSrc.includes('"lib" / "radar" / "palette.json"'), "radar_core.py reads lib/radar/palette.json");
assert(/from radar_core import/.test(ingestSrc) && /from radar_core import quantize_dbz, render_png/.test(mrmsSrc), "ingest.py and mrms.py use radar_core's palette mapping");
assert(dockerfile.includes("COPY lib/radar/palette.json"), "Dockerfile copies the shared palette into the image");
const hexRe = /#[0-9A-Fa-f]{6}\b/;
assert(!hexRe.test(coreSrc) && !hexRe.test(ingestSrc) && !hexRe.test(mrmsSrc) && !hexRe.test(fetchReplaySrc), "no hard-coded colours in the ingester");
assert(dockerfile.includes("mrms.py") && dockerfile.includes("fetch_replay.py") && readFileSync("radar/ingester/Dockerfile.dockerignore", "utf8").includes("!radar/ingester/fetch_replay.py"), "Dockerfile ships mrms.py and fetch_replay.py");
assert(readFileSync("package.json", "utf8").includes("-p 127.0.0.1:8077:8077"), "radar:ingest publishes on 127.0.0.1 only");

// ---------------------------------------------------------------------------
// 2. Palette breakpoints → colours / transparency (JS)
// ---------------------------------------------------------------------------
console.log("\n2. Palette breakpoints");

assert(dBZToLevel(null) === undefined, "null dBZ → undefined (no-data)");
assert(dBZToLevel(undefined) === undefined, "undefined dBZ → undefined (no-data)");
assert(dBZToLevel(NaN) === undefined, "NaN dBZ → undefined (no-data)");
assert(dBZToLevel(4.9) === undefined, "4.9 dBZ → undefined (below 5, transparent)");
assert(dBZToLevel(5) === 0, "5 dBZ → trace (level 0)");
assert(dBZToLevel(14.9) === 0, "14.9 dBZ → trace (level 0)");
assert(dBZToLevel(15) === 1, "15 dBZ → light (level 1)");
assert(dBZToLevel(24.9) === 1, "24.9 dBZ → light (level 1)");
assert(dBZToLevel(25) === 2, "25 dBZ → moderate (level 2)");
assert(dBZToLevel(64.9) === 7, "64.9 dBZ → extreme (level 7)");
assert(dBZToLevel(65) === 8, "65 dBZ → hail (level 8)");
assert(dBZToLevel(100) === 8, "100 dBZ → hail (level 8, open-ended)");

assert(levelToColour(0) === COLOURS.trace, "level 0 → trace colour");
assert(levelToColour(8) === COLOURS.hail, "level 8 → hail colour");

// ---------------------------------------------------------------------------
// 2b. The real ingester (radar_core.py): colour, transparency, valid time
// ---------------------------------------------------------------------------
console.log("\n2b. Ingester colour mapping (Python)");

function findPython() {
  const candidates = [process.env.RADAR_PYTHON, "python3", "python"].filter(Boolean);
  for (const py of candidates) {
    const r = spawnSync(py, ["-c", "import numpy, PIL"], { encoding: "utf8" });
    if (r.status === 0) return py;
  }
  return null;
}

const py = findPython();
if (!py) {
  console.warn("  ⚠ skipped: no Python with numpy and Pillow found (pip install numpy Pillow, or set RADAR_PYTHON)");
} else {
  const script = `
import io, json, sys
sys.path.insert(0, "radar/ingester")
import numpy as np
from PIL import Image
import radar_core as rc
vals = [float("nan"), -999.0, 4.9, 5, 14.9, 15, 25, 35, 45, 50, 55, 60, 64.9, 65, 80]
idx = rc.quantize_dbz(np.array([vals], dtype=np.float32))
png = rc.render_png(idx)
px = np.array(Image.open(io.BytesIO(png)).convert("RGBA"))[0].tolist()
nat = rc.valid_time_from_coords({"valid_time": np.datetime64("NaT")})
none = rc.valid_time_from_coords({})
ok = rc.valid_time_from_coords({"valid_time": np.datetime64("2026-12-19T22:18:00")})
grid, bounds = rc.normalise_grid(np.zeros((2, 3)), np.array([20.0, 21.0]), np.array([230.0, 231.0, 232.0]))
print(json.dumps({"px": px, "nat": nat is None, "none": none is None,
  "ok": ok.isoformat() if ok else None, "bounds": bounds, "palette": str(rc.PALETTE_PATH)}))
`;
  const r = spawnSync(py, ["-c", script], { encoding: "utf8" });
  if (r.status !== 0) {
    assert(false, `radar_core.py ran (${(r.stderr || "").trim().split("\n").pop()})`);
  } else {
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    const T = [0, 0, 0, 0];
    const C = (k) => hexToRgba(COLOURS[k]);
    const expected = [T, T, T, C("trace"), C("trace"), C("light"), C("moderate"), C("heavy"), C("veryHeavy"),
      C("intense"), C("severe"), C("extreme"), C("extreme"), C("hail"), C("hail")];
    const names = ["NaN", "-999", "4.9", "5", "14.9", "15", "25", "35", "45", "50", "55", "60", "64.9", "65", "80"];
    names.forEach((n, i) => assertEq(out.px[i], expected[i], `ingester PNG pixel for ${n} dBZ`));
    assert(out.palette.replace(/\\/g, "/").endsWith("lib/radar/palette.json"), "ingester loaded lib/radar/palette.json");
    assert(out.nat && out.none, "no GRIB valid time (missing or NaT) → None, so the frame is skipped");
    assert(out.ok === "2026-12-19T22:18:00+00:00", "GRIB valid time kept as UTC");
    assertEq(out.bounds, [-130.5, 19.5, -127.5, 21.5], "0–360° longitudes normalised, bounds at cell edges");
  }
}
assert(/except NoValidTime/.test(ingestSrc) && /except NoValidTime/.test(fetchReplaySrc) && !/datetime\.now\(/.test(mrmsSrc.split("def decode_grib2")[1].split("\ndef ")[0]),
  "decode_grib2 skips frames with no valid time and never reads the clock");

// ---------------------------------------------------------------------------
// 3. Staleness rules (lib/radar/label.mjs, used by the overlay)
// ---------------------------------------------------------------------------
console.log("\n3. Staleness rules");

assert(radarStaleness(9 * 60) === "normal", "9 min → normal");
assert(radarStaleness(11 * 60) === "delayed", "11 min → delayed (>10 min)");
assert(radarStaleness(31 * 60) === "hidden", "31 min → hidden (>30 min)");
assert(radarStaleness(10 * 60) === "normal", "10:00 → not delayed (exactly 10 min, not over)");
assert(radarStaleness(30 * 60) === "delayed", "30:00 → not hidden (exactly 30 min, not over)");
assert(radarStaleness(30 * 60 + 1) === "hidden", "30:01 → hidden");
assert(radarStaleness(null) === "none", "no frame → none");
assert(frameAgeSeconds("2026-12-19T22:00:00Z", Date.parse("2026-12-19T22:11:00Z")) === 660, "age from the GRIB valid time");

// ---------------------------------------------------------------------------
// 4. Updated label format: "Updated <h:mm AM/PM> <zone>"
// ---------------------------------------------------------------------------
console.log("\n4. Updated label format");

assertEq(formatUpdatedLabel("2026-12-19T22:18:00Z", "America/Chicago"), "Updated 4:18 PM CST", "Chicago winter");
assertEq(formatUpdatedLabel("2026-07-04T15:05:00Z", "America/Chicago"), "Updated 10:05 AM CDT", "Chicago summer");
assertEq(formatUpdatedLabel("2026-12-20T05:07:00Z", "America/New_York"), "Updated 12:07 AM EST", "just after midnight Eastern");
assertEq(formatUpdatedLabel("2026-12-19T19:00:00Z", "America/Denver"), "Updated 12:00 PM MST", "noon Mountain");
assert(formatUpdatedLabel(null) === null && formatUpdatedLabel("not a date") === null, "no valid time → no label");
const localLabel = formatUpdatedLabel(new Date().toISOString());
assert(/^Updated \d{1,2}:\d{2} (AM|PM) \S+$/.test(localLabel ?? ""), `local zone label (got "${localLabel}")`);
const overlaySrc = readFileSync("user/overlays/radar/RadarOverlay.tsx", "utf8");
assert(overlaySrc.includes("formatUpdatedLabel") && overlaySrc.includes("radarStaleness"), "overlay uses the tested label and staleness code");

// ---------------------------------------------------------------------------
// 4b. Loop timing
// ---------------------------------------------------------------------------
console.log("\n4b. Loop timing");

assert(LOOP_MAX_FRAMES === 12 && FRAME_MS === 400 && HOLD_LAST_MS === 1500, "12 frames × 0.4 s, hold 1.5 s");
const fake = Array.from({ length: 14 }, (_, i) => ({ validTimeUtc: new Date(Date.UTC(2026, 11, 19, 22, i * 2)).toISOString() })).reverse();
const lf = loopFrames(fake);
assert(lf.length === 12, "keeps 12 frames");
assert(lf[0].validTimeUtc < lf[11].validTimeUtc && lf[11].validTimeUtc === fake[0].validTimeUtc, "oldest first, ends on the newest");
let t = 0;
let i = 0;
const seq = [];
for (let n = 0; n < 12; n++) {
  const s = loopStep(i, 12);
  seq.push(i);
  t += s.delayMs;
  i = s.next;
}
assertEq(seq, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], "steps through every frame, no interpolated frames");
assert(t === 11 * 400 + 1500 && i === 0, "one cycle is 11 × 0.4 s + 1.5 s hold, then restarts");
assert(/useState\(0\)/.test(overlaySrc) && /setFrameIndex\(next\)/.test(overlaySrc), "frame index kept in React state");

// ---------------------------------------------------------------------------
// 4c. Warnings layer: the alert sync's data only, never a browser NWS fetch
// ---------------------------------------------------------------------------
console.log("\n4c. Warnings layer (alert sync data, replay-safe)");
{
  const { radarWarnings, drawOrder, STALE_ALPHA } = await import("../lib/radar/warnings.mjs");
  const { STALE_STYLE } = await import("../lib/overlays/format.mjs");
  const { loadReplaySet, createReplayFeed } = await import("../lib/alerts/feed.mjs");
  const { createAlertSync } = await import("../lib/alerts/sync.mjs");
  const { parseArea } = await import("../lib/alerts/area.mjs");

  // No browser fetch of api.weather.gov; the layer reads the sync like the other data overlays.
  assert(!/api\.weather\.gov/.test(overlaySrc), "radar overlay never references api.weather.gov");
  assert(/useOverlayData\(\)/.test(overlaySrc) && /radarWarnings\(/.test(overlaySrc), "radar overlay reads warnings from the alert sync (useOverlayData → radarWarnings)");
  const fetchUrls = [...overlaySrc.matchAll(/fetch\(([^,)]+)/g)].map((m) => m[1].trim());
  assertEq(fetchUrls.sort(), ["SNAPSHOT_ROUTE", "framesUrl", "productUrl"].sort(), "the overlay's only fetches are the ingester (radarFramesUrl, productFramesUrl for weather products) and the snapshot route");
  assert(/const productUrl = productFramesUrl\(RADAR_BASE_URL,/.test(overlaySrc), "the product fetch is the ingester's /radar/product.json (lib/radar/products.mjs)");

  // Look unchanged: same tier colours, no new UI on the map.
  const typesSrc = readFileSync("user/overlays/radar/types.ts", "utf8");
  for (const [sev, hex] of [["Extreme", "#C48CFF"], ["Severe", "#E8179B"], ["Moderate", "#F84C41"], ["Minor", "#FF9D36"]]) {
    assert(new RegExp(`case "${sev}":\\s*return "${hex}"`).test(typesSrc), `warning colour ${sev} → ${hex} unchanged`);
  }
  assert(/default:\s*return "#FADE4E"/.test(typesSrc), "warning colour default → #FADE4E unchanged");
  assert(/ctx\.lineWidth = 2\.5/.test(overlaySrc) && /alertTierColour\(alert\.severity\)/.test(overlaySrc), "polygons still 2.5 px outlines in the tier colour");
  assert(STALE_ALPHA === STALE_STYLE.opacity, "stale polygons dim to the other overlays' stale opacity");

  // Real replay: run the sync over the Dec 14 2026 set and read what it publishes.
  const set = loadReplaySet("test/fixtures/alerts/replay-2026-12-14-southeast");
  const coffeeId = Object.keys(set.alerts).find((id) => {
    const p = set.alerts[id].properties;
    return p.event === "Tornado Warning" && p.messageType === "Alert" && /Coffee, AL/.test(p.areaDesc ?? "");
  });
  assert(!!coffeeId, "replay set has the Coffee County AL tornado warning");
  const coffee = set.alerts[coffeeId];
  const issued = Date.parse(coffee.properties.sent);
  let tNow = set.snapshots[0].ms;
  const clock = { now: () => tNow };
  const feed = createReplayFeed({ set, clock });
  let last = null;
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: clock.now, publish: (d) => (last = d) });
  const seen = [];
  let coffeeData = null;
  for (; tNow <= feed.endMs + 60_000; tNow += 60_000) {
    await sync.tick();
    seen.push(last);
    if (!coffeeData && tNow >= issued + 60_000) coffeeData = last;
  }
  const allIds = new Set(Object.keys(set.alerts));
  assert(seen.every((d) => d.mode === "replay"), "every publish in the replay is mode replay");
  assert(seen.every((d) => d.warnings.items.every((w) => allIds.has(w.id))), "replay polygons only ever come from the replay set");
  const geomOf = (id) => set.alerts[id].geometry;
  assert(seen.every((d) => d.warnings.items.every((w) => geomOf(w.id) && JSON.stringify(w.polygons[0]) === JSON.stringify(geomOf(w.id).coordinates[0]))), "each polygon is the NWS geometry, unchanged");
  const zoneOnly = seen.find((d) => d.ticker.items.some((t) => set.alerts[t.id] && !set.alerts[t.id].geometry));
  assert(!!zoneOnly && zoneOnly.ticker.items.filter((t) => set.alerts[t.id] && !set.alerts[t.id].geometry).every((t) => !zoneOnly.warnings.items.some((w) => w.id === t.id)), "zone-based alerts without NWS geometry are active but get no polygon (never guessed)");

  const live = coffeeData && radarWarnings(coffeeData, 1_000, 1_000);
  const cw = live?.alerts.find((a) => /Coffee/.test(set.alerts[a.id]?.properties.areaDesc ?? ""));
  assert(live?.state === "ok" && live.mode === "replay", "replay data → state ok, mode replay", live && { state: live.state, mode: live.mode });
  assert(!!cw && cw.event === "Tornado Warning" && cw.severity === "Extreme", "Coffee County AL tornado warning polygon is on the radar during the replay", cw);
  const cancelledAt = Date.parse(Object.values(set.alerts).find((f) => f.properties.messageType === "Cancel" && /Coffee, AL/.test(f.properties.areaDesc ?? "") && f.properties.event === "Tornado Warning").properties.sent);
  const after = seen.find((d) => Date.parse(d.bug.time) >= cancelledAt + 120_000);
  assert(!!after && !radarWarnings(after, 0, 0).alerts.some((a) => /Coffee, AL/.test(set.alerts[a.id]?.properties.areaDesc ?? "") && a.event === "Tornado Warning"), "Coffee polygon gone once NWS cancelled it");

  // Data states, as the other data overlays.
  assertEq(radarWarnings(null, 0, 0), { state: "unknown", mode: null, alerts: [] }, "no data → no polygons (unknown)");
  const never = { ...coffeeData, status: { ...coffeeData.status, lastSuccessAt: null, state: "error", stale: true } };
  assert(radarWarnings(never, 0, 0).alerts.length === 0 && radarWarnings(never, 0, 0).state === "unknown", "sync never had a good poll → no polygons");
  const stale = { ...coffeeData, status: { ...coffeeData.status, stale: true, state: "stale" } };
  const st = radarWarnings(stale, 1_000, 1_000);
  assert(st.state === "stale" && st.alerts.length === live.alerts.length, "stale sync data → the last real polygons, marked stale (drawn dimmed)");
  const noMode = { ...coffeeData, mode: undefined };
  assert(radarWarnings(noMode, 0, 0).alerts.length === 0, "data without a live/replay mode → no polygons");

  // Expiry on the sync clock (replay time runs at its rate), not the browser clock.
  const until = Date.parse(cw.until);
  const bugMs = Date.parse(coffeeData.bug.time);
  const rate = coffeeData.bug.rate;
  const before = radarWarnings(coffeeData, 0, Math.max(0, (until - bugMs) / rate - 1_000));
  const past = radarWarnings(coffeeData, 0, (until - bugMs) / rate + 1_000);
  assert(before.alerts.some((a) => a.id === cw.id) && !past.alerts.some((a) => a.id === cw.id), "an alert past its until on the sync clock is dropped before the next poll");

  // Draw order: most severe last (on top).
  const ord = drawOrder([{ severity: "Extreme" }, { severity: "Minor" }, { severity: "Unknown" }, { severity: "Severe" }]).map((a) => a.severity);
  assertEq(ord, ["Unknown", "Minor", "Severe", "Extreme"], "most severe drawn last");
}

// ---------------------------------------------------------------------------
// 4d. Replay mode: archived radar on the alert sync's replay clock
// ---------------------------------------------------------------------------
console.log("\n4d. Replay mode (archived frames on the replay clock)");
{
  const { radarMode, replayClockMs, radarFramesUrl, selectReplayFrames, acceptReplayFrames, REPLAY_FRAME_PREFIX } = await import("../lib/radar/replay.mjs");

  // Real MRMS file times around the Coffee County AL tornado warning (2026-12-14 21:32Z).
  const stamps = ["205839", "210039", "210241", "210437", "210639", "210841", "211040", "211238", "211439", "211639", "211836", "212042",
    "212241", "212441", "212642", "212838", "213037", "213237", "213442", "213639"];
  const iso = (hms) => `2026-12-14T${hms.slice(0, 2)}:${hms.slice(2, 4)}:00Z`; // cfgrib keeps whole minutes
  const replayFrames = stamps.map((hms) => ({
    id: `MRMS_MergedReflectivityQCComposite_00.50_20261214-${hms}`,
    validTimeUtc: iso(hms),
    textureUrl: `/radar/replay/frames/MRMS_MergedReflectivityQCComposite_00.50_20261214-${hms}.png`,
    bounds: [-130, 20, -60, 55],
  }));
  const at = Date.parse("2026-12-14T21:32:50Z");

  // Mode flag.
  assert(radarMode("replay") === "replay" && radarMode(" REPLAY ") === "replay", "NEXT_PUBLIC_RADAR_MODE=replay → replay");
  assert(radarMode(undefined) === "live" && radarMode("") === "live" && radarMode("live") === "live", "unset or anything else → live");

  // The replay clock is the alert sync's clock, and only while the sync replays.
  const replayData = { mode: "replay", status: { mode: "replay" }, bug: { time: "2026-12-14T21:30:00Z", rate: 10 } };
  assert(replayClockMs(replayData, 1_000, 13_000) === Date.parse("2026-12-14T21:32:00Z"), "replay clock = sync bug time + elapsed × rate (12 s at 10x = 2 min)");
  assert(replayClockMs({ ...replayData, mode: "live", status: { mode: "live" } }, 0, 0) === null, "live sync data → no replay clock (never the wall clock)");
  assert(replayClockMs(null, 0, 0) === null, "no sync data → no replay clock");

  // No live fetch in replay.
  const base = "http://localhost:8077";
  assert(radarFramesUrl(base, "live", null) === `${base}/radar/latest.json`, "live asks latest.json");
  const ru = radarFramesUrl(base, "replay", at);
  assert(ru === `${base}/radar/replay.json?at=${encodeURIComponent("2026-12-14T21:32:50.000Z")}`, `replay asks replay.json at the replay clock (got ${ru})`);
  assert(radarFramesUrl(base, "replay", null) === null, "replay without a replay clock asks nothing (no live fallback)");
  assert(!/latest\.json/.test(ru), "the replay URL is never latest.json");
  assert(!/\/radar\/latest\.json|RADAR_LATEST_URL/.test(overlaySrc), "the overlay has no direct latest.json URL (only through radarFramesUrl)");
  assert(/radarFramesUrl\(RADAR_BASE_URL, RADAR_MODE, clock\)/.test(overlaySrc) && /acceptReplayFrames\(body, clock\)/.test(overlaySrc), "the overlay picks its URL with radarFramesUrl and checks replay answers with acceptReplayFrames");
  assert(/NEXT_PUBLIC_RADAR_MODE/.test(overlaySrc), "the overlay reads NEXT_PUBLIC_RADAR_MODE");

  // Frame selection by replay clock.
  const sel = selectReplayFrames(replayFrames, at);
  assert(sel.length === 12, `12 frames at 21:32:50 (got ${sel.length})`);
  assert(sel[sel.length - 1].validTimeUtc === "2026-12-14T21:32:00Z", "newest frame = the last one at or before the replay clock (21:32Z)");
  assert(sel.every((f) => Date.parse(f.validTimeUtc) <= at), "no frame from after the replay clock (no future radar)");
  assert(sel[0].validTimeUtc === "2026-12-14T21:10:00Z", "oldest first, the 12 newest");
  assert(selectReplayFrames(replayFrames, Date.parse("2026-12-14T21:01:00Z")).map((f) => f.validTimeUtc).join() === "2026-12-14T20:58:00Z,2026-12-14T21:00:00Z", "at the replay's first minute: only what existed then");
  assert(selectReplayFrames(replayFrames, Date.parse("2026-12-14T22:07:00Z")).length === 0, "nothing within 30 min of the replay clock → no frames");
  assert(selectReplayFrames(replayFrames, Date.parse("2026-12-14T20:50:00Z")).length === 0, "replay clock before the archive → no frames");
  assert(selectReplayFrames(replayFrames, null).length === 0, "no clock → no frames");

  // The label is the frame's valid time, not the replay clock or the wall clock.
  const ok = acceptReplayFrames({ mode: "replay", frames: replayFrames }, Date.parse("2026-12-14T21:33:30Z"));
  assert(ok.ok === true, "archived replay frames are accepted");
  const newestValid = ok.ok ? ok.latest.newest.validTimeUtc : null;
  assertEq(formatUpdatedLabel(newestValid, "America/New_York"), "Updated 4:32 PM EST", "southeast label = newest frame's valid time (21:32Z) in Eastern");
  assertEq(formatUpdatedLabel(newestValid, "America/Chicago"), "Updated 3:32 PM CST", "Central label = the same frame valid time");
  assert(ok.ok && Math.round(ok.latest.newestAgeSeconds) === 90, "frame age is against the replay clock (90 s), not the wall clock");
  assert(ok.ok && radarStaleness(ok.latest.newestAgeSeconds) === "normal", "a current archived frame is not 'Delayed' just because it is old on the wall clock");
  assert(/frameAgeSeconds\(newest\?\.validTimeUtc \?\? null, ageClockMs\)/.test(overlaySrc) && /formatUpdatedLabel\(newest\?\.validTimeUtc/.test(overlaySrc), "overlay ages frames on the replay clock and labels the newest frame's valid time");

  // Never live tiles in replay: a live answer or live frame URLs are refused.
  const liveAnswer = { frames: [{ ...replayFrames[17], textureUrl: "/radar/frames/x.png" }], newest: null, newestAgeSeconds: 0 };
  assert(!acceptReplayFrames(liveAnswer, at).ok, "a live latest.json answer is refused in replay");
  assert(!acceptReplayFrames({ mode: "replay", frames: [{ ...replayFrames[17], textureUrl: "/radar/frames/x.png" }] }, at).ok, "a live frame URL is refused in replay");
  assert(replayFrames.every((f) => f.textureUrl.startsWith(REPLAY_FRAME_PREFIX)), "replay frames live under /radar/replay/frames/");

  // Missing archived frame → the unavailable state.
  const miss = acceptReplayFrames({ mode: "replay", frames: [] }, at);
  assert(miss.ok === false && /no archived radar/.test(miss.error), `no archived frame → refused with a reason (${miss.error})`);
  const noClock = acceptReplayFrames({ mode: "replay", frames: replayFrames }, null);
  assert(noClock.ok === false, "no replay clock → nothing shown");
  assert(/setLatest\(null\);\s*\n\s*setError\(checked\.error\)/.test(overlaySrc), "overlay clears the radar and shows its error chip when replay frames are missing (never keeps or swaps in live frames)");

  // dev:replay puts the radar in replay mode.
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert(/node scripts\/next-dev\.mjs --radar-replay/.test(pkg.scripts["dev:replay"]), "npm run dev:replay starts Next with --radar-replay");
  assert(!/radar-replay/.test(pkg.scripts.dev), "npm run dev stays live");
  const nextDev = readFileSync("scripts/next-dev.mjs", "utf8");
  assert(/NEXT_PUBLIC_RADAR_MODE = "replay"/.test(nextDev) && /RADAR_MODE = "replay"/.test(nextDev), "--radar-replay sets NEXT_PUBLIC_RADAR_MODE and RADAR_MODE");
  assert(/-v derecho-radar-replay:\/app\/replay/.test(pkg.scripts["radar:ingest"]) && /fetch_replay\.py/.test(pkg.scripts["radar:fetch-replay"]), "radar:ingest mounts the replay volume; radar:fetch-replay fills it");

  // The real ingester: same selection, and /radar/replay.json never serves live frames.
  if (!py) {
    console.warn("  ⚠ Python replay checks skipped: no Python with numpy and Pillow");
  } else {
    const pyScript = `
import json, sys
sys.path.insert(0, "radar/ingester")
from radar_core import select_replay_frames, parse_utc
frames = json.loads(sys.stdin.read())
out = {}
for at in ["2026-12-14T21:32:50Z", "2026-12-14T21:01:00Z", "2026-12-14T22:07:00Z", "2026-12-14T20:50:00Z"]:
    out[at] = [f["validTimeUtc"] for f in select_replay_frames(frames, parse_utc(at), 12, 30)]
print(json.dumps(out))
`;
    const r = spawnSync(py, ["-c", pyScript], { input: JSON.stringify(replayFrames), encoding: "utf8" });
    if (r.status !== 0) assert(false, `radar_core.select_replay_frames ran (${(r.stderr || "").trim().split("\n").pop()})`);
    else {
      const out = JSON.parse(r.stdout.trim().split("\n").pop());
      for (const [a, got] of Object.entries(out)) {
        assertEq(got, selectReplayFrames(replayFrames, Date.parse(a)).map((f) => f.validTimeUtc), `ingester picks the same frames as the overlay at ${a}`);
      }
    }

    const hasFlask = spawnSync(py, ["-c", "import flask, requests"], { encoding: "utf8" }).status === 0;
    if (!hasFlask) {
      console.warn("  ⚠ ingester HTTP replay checks skipped: this Python lacks flask/requests (pip install -r radar/ingester/requirements.txt, or set RADAR_PYTHON)");
    } else {
      const { mkdtempSync, writeFileSync: wf, mkdirSync, rmSync } = await import("fs");
      const { tmpdir } = await import("os");
      const root = mkdtempSync(join(tmpdir(), "derecho-radar-"));
      const rdir = join(root, "replay");
      const ldir = join(root, "frames");
      mkdirSync(rdir);
      mkdirSync(ldir);
      const png1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      for (const f of replayFrames) {
        wf(join(rdir, `${f.id}.png`), png1);
        wf(join(rdir, `${f.id}.meta.json`), JSON.stringify({ product: "MergedReflectivityQCComposite_00.50", validTimeUtc: f.validTimeUtc, sourceKey: `CONUS/x/${f.id}.grib2.gz`, bounds: f.bounds, projection: "latlon", width: 1, height: 1, encoding: "png", archived: true }));
      }
      // A "live" frame in the live directory, valid at the replay time: it must never come back on the replay route.
      wf(join(ldir, "LIVE.png"), png1);
      wf(join(ldir, "LIVE.meta.json"), JSON.stringify({ validTimeUtc: "2026-12-14T21:32:30Z", sourceKey: "live", bounds: [-130, 20, -60, 55], width: 1, height: 1 }));
      const httpScript = `
import json, sys, os
sys.path.insert(0, "radar/ingester")
import ingest
ingest.frames_index.append({"id": "LIVE", "validTimeUtc": "2026-12-14T21:32:30Z", "sourceKey": "live", "textureUrl": "/radar/frames/LIVE.png", "metaUrl": "/radar/frames/LIVE.meta.json", "width": 1, "height": 1, "bounds": [-130, 20, -60, 55]})
c = ingest.app.test_client()
def get(u):
    r = c.get(u)
    return {"status": r.status_code, "json": r.get_json(silent=True)}
out = {
  "ok": get("/radar/replay.json?at=2026-12-14T21:32:50Z"),
  "missing": get("/radar/replay.json?at=2026-12-14T22:07:00Z"),
  "noat": get("/radar/replay.json"),
  "png": c.get("/radar/replay/frames/${replayFrames[17].id}.png").status_code,
  "livepng": c.get("/radar/replay/frames/LIVE.png").status_code,
  "trav": c.get("/radar/replay/frames/..%2Fframes%2FLIVE.png").status_code,
  "health": get("/healthz")["json"],
}
print(json.dumps(out))
`;
      const h = spawnSync(py, ["-c", httpScript], { encoding: "utf8", env: { ...process.env, RADAR_REPLAY_DIR: rdir, RADAR_FRAMES_DIR: ldir, RADAR_LIVE: "off", RADAR_PALETTE_PATH: PALETTE_PATH } });
      if (h.status !== 0) assert(false, `ingester replay route ran (${(h.stderr || "").trim().split("\n").pop()})`);
      else {
        const o = JSON.parse(h.stdout.trim().split("\n").pop());
        const frames = o.ok.json?.frames ?? [];
        assert(o.ok.status === 200 && o.ok.json.mode === "replay", "GET /radar/replay.json?at=… → 200, mode replay");
        assert(frames.length === 12 && frames.every((f) => f.textureUrl.startsWith("/radar/replay/frames/")), "12 archived frames, all under /radar/replay/frames/");
        assert(!frames.some((f) => f.id === "LIVE"), "the live frame at the same time is never served in replay");
        assert(o.ok.json.newest.validTimeUtc === "2026-12-14T21:32:00Z" && Math.round(o.ok.json.newestAgeSeconds) === 50, "newest = 21:32Z, aged against the replay clock (50 s)");
        assert(acceptReplayFrames(o.ok.json, at).ok, "the overlay accepts the ingester's replay answer");
        assert(o.missing.status === 404 && (o.missing.json?.frames ?? []).length === 0, "no archived frame for the time → 404 with no frames");
        assert(!acceptReplayFrames(o.missing.json, Date.parse("2026-12-14T22:07:00Z")).ok, "… and the overlay shows its unavailable state");
        assert(o.noat.status === 400, "no replay time → 400");
        assert(o.png === 200 && o.livepng === 404 && o.trav === 404, "replay frame files come from the replay directory only");
        assert(o.health?.live === false && o.health?.replayFrames === replayFrames.length, "RADAR_LIVE=off: no live polling; healthz counts the archived frames");
      }
      rmSync(root, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// 4e. Basemap: OpenFreeMap vector tiles under the radar (lib/radar/basemap.mjs)
// ---------------------------------------------------------------------------
console.log("\n4e. Basemap (OpenFreeMap / PMTiles / plain borders)");
{
  const bm = await import("../lib/radar/basemap.mjs");
  const { validateStyleMin } = await import("@maplibre/maplibre-gl-style-spec");
  const ORIGIN = "http://localhost:3001";
  const cfgOfm = bm.basemapConfig(undefined, undefined);
  const cfgPm = bm.basemapConfig("pmtiles", "");
  const cfgOff = bm.basemapConfig("off", "");
  const styleOfm = bm.buildRadarStyle({ config: cfgOfm, origin: ORIGIN });
  const stylePm = bm.buildRadarStyle({ config: cfgPm, origin: ORIGIN });
  const styleOff = bm.buildRadarStyle({ config: cfgOff, origin: ORIGIN });
  const styleFallback = bm.applyFallback(styleOfm);

  // Config
  assertEq(cfgOfm, { mode: "openfreemap", url: "https://tiles.openfreemap.org/planet" }, "default basemap: OpenFreeMap public instance TileJSON");
  assertEq(cfgPm, { mode: "pmtiles", url: "/radar/basemap/us.pmtiles" }, "pmtiles mode defaults to /radar/basemap/us.pmtiles");
  assertEq(bm.basemapConfig("PMTiles", "http://localhost:8078/us.pmtiles"), { mode: "pmtiles", url: "http://localhost:8078/us.pmtiles" }, "pmtiles mode takes any URL");
  assertEq(bm.basemapConfig("off", "x"), { mode: "off", url: null }, "off: no basemap tiles (plain borders)");
  assertEq(bm.basemapConfig("something-else", ""), cfgOfm, "unknown mode falls back to the public instance");
  assert(styleOfm.sources[bm.BASEMAP_SOURCE].url === "https://tiles.openfreemap.org/planet", "OpenFreeMap style reads the public TileJSON");
  assert(stylePm.sources[bm.BASEMAP_SOURCE].url === `pmtiles://${ORIGIN}/radar/basemap/us.pmtiles`, "PMTiles style reads pmtiles://<absolute url>");
  assert(!styleOff.sources[bm.BASEMAP_SOURCE] && !styleOff.glyphs, "off: no OpenFreeMap source and no glyphs requested");

  // The style is valid MapLibre style spec
  for (const [name, s] of [["openfreemap", styleOfm], ["pmtiles", stylePm], ["off", styleOff], ["fallback", styleFallback]]) {
    const errs = validateStyleMin(s);
    assert(errs.length === 0, `style (${name}) passes MapLibre style-spec validation${errs.length ? ": " + errs.map((e) => e.message).join("; ") : ""}`);
  }
  assert(styleOfm.glyphs === `${ORIGIN}/radar/glyphs/{fontstack}/{range}.pbf`, "glyphs are self-hosted (same origin)");

  // Glyphs: Geist as MapLibre SDF ranges, every range present, licence alongside
  for (const font of Object.values(bm.LABEL_FONTS)) {
    const dir = join("public", "radar", "glyphs", font);
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".pbf")) : [];
    assert(files.length === 256, `${font}: all 256 glyph ranges present (got ${files.length})`);
    const latin = existsSync(join(dir, "0-255.pbf")) ? readFileSync(join(dir, "0-255.pbf")) : Buffer.alloc(0);
    assert(latin.length > 20000 && latin.includes(Buffer.from(font)), `${font}: 0-255 range holds Latin glyphs under its own fontstack name`);
  }
  assert(existsSync("public/radar/glyphs/OFL.txt"), "Geist OFL licence ships with the glyphs");
  const usedFonts = new Set(styleOfm.layers.flatMap((l) => l.layout?.["text-font"] ?? []));
  assert([...usedFonts].every((f) => Object.values(bm.LABEL_FONTS).includes(f)), `labels only use the self-hosted Geist stacks (${[...usedFonts].join(", ")})`);

  // Attribution
  assert(bm.OPENFREEMAP_ATTRIBUTION === "OpenFreeMap © OpenMapTiles Data from OpenStreetMap", "attribution text is exactly OpenFreeMap's required line");
  assert(styleOfm.sources[bm.BASEMAP_SOURCE].attribution === bm.OPENFREEMAP_ATTRIBUTION && stylePm.sources[bm.BASEMAP_SOURCE].attribution === bm.OPENFREEMAP_ATTRIBUTION, "both tile sources carry the attribution");
  for (const st of ["loading", "ok"]) {
    const t = bm.attributionText(st);
    assert(t.includes("© OpenMapTiles") && t.includes("OpenStreetMap") && t.includes("NOAA MRMS"), `on-screen credit (${st}) names OpenMapTiles, OpenStreetMap and NOAA MRMS`);
  }
  for (const st of ["fallback", "off", "2d"]) {
    const t = bm.attributionText(st);
    assert(t.includes("US Census") && t.includes("NOAA MRMS") && !t.includes("OpenStreetMap"), `on-screen credit (${st}) names the Census borders and NOAA MRMS`);
  }
  const overlaySrc = readFileSync("user/overlays/radar/RadarOverlay.tsx", "utf8");
  assert(/data-radar-attribution/.test(overlaySrc) && /attributionText\(/.test(overlaySrc), "the radar overlay always renders the credit line");
  assert(/attributionControl:\s*false/.test(overlaySrc), "MapLibre's interactive attribution button is off (the overlay draws the credit itself)");
  const attrClass = overlaySrc.match(/data-radar-attribution\s+className="([^"]+)"/)?.[1] ?? "";
  assert(/\bbottom-4\b/.test(attrClass) && /\bright-4\b/.test(attrClass), "credit sits bottom right (16 px in)");
  // 1920x1080 frame: the credit is ≤ 26 px tall at bottom 16 → y 1038–1064.
  const ltSrc = readFileSync("user/overlays/lower-third/LowerThirdOverlay.tsx", "utf8");
  const ltTop = Number(ltSrc.match(/data-overlay="lower-third"[^>]*top:\s*(\d+)/)?.[1]);
  const ltH = Number(ltSrc.match(/data-overlay="lower-third"[^>]*height:\s*(\d+)/)?.[1]);
  assert(Number.isFinite(ltTop) && ltTop + ltH <= 1080 - 16 - 26, `credit clears the lower third (lower third ends at y ${ltTop + ltH}, credit starts at y ${1080 - 16 - 26})`);
  const bugSrc = readFileSync("user/overlays/bug/BugOverlay.tsx", "utf8");
  assert(/left:\s*96/.test(bugSrc) && /top:\s*964/.test(bugSrc), "bug stays bottom left (x 96, y 964–1004), away from the bottom-right credit");
  assert(/className="absolute bottom-4 left-4/.test(overlaySrc), "Updated label stays bottom left");

  // Layer order: basemap < radar < lines < warnings < labels
  const order = bm.BASEMAP_GROUPS;
  for (const [name, s] of [["openfreemap", styleOfm], ["off", styleOff], ["fallback", styleFallback]]) {
    const groups = s.layers.map((l) => bm.layerGroup(l.id));
    assert(groups.every((g) => g !== "unknown"), `every layer (${name}) has a group`);
    const idx = groups.map((g) => order.indexOf(g));
    assert(idx.every((v, i) => i === 0 || v >= idx[i - 1]), `layer order (${name}) is ${order.join(" < ")} (${groups.join(",")})`);
  }
  const ids = styleOfm.layers.map((l) => l.id);
  const at = (id) => ids.indexOf(id);
  assert(at("road-major") < at(bm.RADAR_LAYER) && at("water") < at(bm.RADAR_LAYER), "land, water and roads are under the radar");
  assert(at(bm.RADAR_LAYER) < at("state-osm") && at("state-osm") < at(bm.WARNINGS_LAYER), "borders over the radar, warnings over the borders");
  assert(ids.filter((id) => id.startsWith("label-")).every((id) => at(id) > at(bm.WARNINGS_LAYER)), "place labels are above the radar and the warnings");
  const radarLayer = styleOfm.layers.find((l) => l.id === bm.RADAR_LAYER);
  assert(radarLayer.paint["raster-resampling"] === "nearest" && radarLayer.paint["raster-fade-duration"] === 0, "radar raster: nearest sampling (palette steps exact), no fade");
  const labelLayers = styleOfm.layers.filter((l) => l.type === "symbol");
  assert(labelLayers.length >= 4 && labelLayers.every((l) => l.paint["text-halo-width"] >= 1.5 && l.paint["text-halo-color"] === bm.BASEMAP_COLOURS.halo), "every label has a dark halo (≥ 1.5 px) to read over radar colours");
  const lw = (id) => styleOfm.layers.find((l) => l.id === id).paint["line-width"];
  const widthAt = (expr, z) => { if (typeof expr === "number") return expr; const stops = expr.slice(3); let v = stops[1]; for (let i = 0; i < stops.length; i += 2) if (z >= stops[i]) v = stops[i + 1]; return v; };
  const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255); };
  assert(lum(bm.BASEMAP_COLOURS.state) > lum(bm.BASEMAP_COLOURS.county) && widthAt(lw("state-osm"), 6) > widthAt(lw("county-census"), 6), "state borders brighter and wider than county lines");
  const towns = styleOfm.layers.find((l) => l.id === "label-town");
  const villages = styleOfm.layers.find((l) => l.id === "label-village");
  assert(towns.minzoom >= 6 && villages.minzoom > towns.minzoom, `towns from z${towns.minzoom}, villages from z${villages.minzoom}`);

  // Colour rules: no mint, no radar colour, no alert colour; neutral/forest only
  const colours = [];
  const walk = (v) => { if (typeof v === "string") { if (/^#[0-9a-f]{3,8}$/i.test(v) || /^(rgb|hsl)a?\(/i.test(v)) colours.push(v.toUpperCase()); } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
  for (const s of [styleOfm, styleOff, styleFallback]) for (const l of s.layers) { walk(l.paint ?? {}); walk(l.layout ?? {}); }
  const MINT = ["#EAFCF0", "#D8FAE5", "#B5F6CF", "#86ECB3", "#4ADB94", "#34C17C", "#229E66", "#177C52", "#115B3E", "#09402C", "#07281D"];
  const ALERT = ["#5CD0EA", "#FAD03E", "#FA8927", "#F54842", "#E724AB"];
  const RADAR = Object.values(palette.colours).map((c) => c.toUpperCase());
  const typesSrc = readFileSync("user/overlays/radar/types.ts", "utf8");
  const TIER = [...typesSrc.matchAll(/return "(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1].toUpperCase());
  assert(colours.length >= 10 && colours.every((c) => c.startsWith("#")), `style colours are plain hex (${colours.length} found)`);
  assert(!colours.some((c) => MINT.includes(c)), "no mint anywhere in the map style");
  assert(!colours.some((c) => RADAR.includes(c) || TIER.includes(c) || ALERT.includes(c)), "no radar or alert colour in the map style (weather colours only for weather)");
  const okl = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const [r, g, b] = [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return Math.hypot(A, B);
  };
  const vivid = colours.filter((c) => okl(c) > 0.06);
  assert(vivid.length === 0, `every map colour is a muted neutral/forest (OKLCH chroma ≤ 0.06)${vivid.length ? ": " + vivid.join(",") : ""}`);
  const warn = styleOfm.layers.find((l) => l.id === bm.WARNINGS_LAYER);
  assertEq(warn.paint["line-color"], ["get", "colour"], "warning outlines take their tier colour from the data");
  const gj = bm.warningsGeoJSON([{ id: "a", event: "Tornado Warning", severity: "Severe", polygon: [[-86, 31], [-85.8, 31], [-85.8, 31.3]] }], (s) => (s === "Severe" ? "#E8179B" : "#000000"), true, 0.4);
  const f0 = gj.features[0];
  assert(f0.properties.colour === "#E8179B" && f0.properties.opacity === 0.4 && f0.geometry.coordinates.length === 4 && JSON.stringify(f0.geometry.coordinates[0]) === JSON.stringify(f0.geometry.coordinates[3]), "warnings GeoJSON: tier colour, stale dimming, closed ring");

  // Fallback: tiles fail → plain borders, radar keeps drawing
  let h = bm.initialBasemapHealth(cfgOfm);
  assert(h.status === "loading", "basemap starts loading");
  assert(bm.basemapHealth(h, { type: "error", tile: false }).status === "fallback", "TileJSON / PMTiles header failure → fallback");
  let e = h;
  for (let i = 0; i < bm.BASEMAP_MAX_TILE_ERRORS - 1; i++) e = bm.basemapHealth(e, { type: "error", tile: true });
  assert(e.status === "loading", `${bm.BASEMAP_MAX_TILE_ERRORS - 1} failed tiles with none loaded: keep trying`);
  e = bm.basemapHealth(e, { type: "error", tile: true });
  assert(e.status === "fallback", `${bm.BASEMAP_MAX_TILE_ERRORS} failed tiles with none loaded → fallback`);
  let ok = bm.basemapHealth(h, { type: "tile" });
  for (let i = 0; i < 10; i++) ok = bm.basemapHealth(ok, { type: "error", tile: true });
  assert(ok.status === "ok", "a few failed tiles after others loaded keep the basemap");
  assert(bm.basemapHealth(h, { type: "timeout" }).status === "fallback", `no tile by ${bm.BASEMAP_TIMEOUT_MS / 1000} s → fallback`);
  assert(bm.basemapHealth(bm.basemapHealth(h, { type: "tile" }), { type: "timeout" }).status === "ok", "timeout after tiles loaded: no change");
  assert(bm.basemapHealth(bm.basemapHealth(h, { type: "timeout" }), { type: "tile" }).status === "fallback", "once fallen back, stays on plain borders (no flapping on air)");
  assert(bm.initialBasemapHealth(cfgOff).status === "off", "off mode never waits on tiles");
  const vis = (s, id) => s.layers.find((l) => l.id === id)?.layout?.visibility ?? "visible";
  const osmIds = bm.osmLayerIds(styleOfm);
  assert(osmIds.length >= 8 && osmIds.every((id) => vis(styleFallback, id) === "none"), `fallback hides every OpenFreeMap layer (${osmIds.length})`);
  assert(vis(styleFallback, "state-census") === "visible" && vis(styleFallback, "nation-census") === "visible" && styleFallback.layers.find((l) => l.id === "county-census").maxzoom === 24, "fallback shows the Census state, national and county lines");
  assert(vis(styleOfm, "state-census") === "none" && vis(styleOfm, "nation-census") === "none", "with tiles, the Census state lines stay hidden (no double borders)");
  for (const [name, s] of [["fallback", styleFallback], ["off", styleOff]]) {
    assert(vis(s, bm.RADAR_LAYER) === "visible" && vis(s, bm.WARNINGS_LAYER) === "visible" && s.layers[0].id === "land", `${name}: keeps the land, the radar layer and the warnings`);
  }
  assert(/hasWebGL\(\)/.test(overlaySrc) && /setRenderer\("2d"\)/.test(overlaySrc) && /drawBasemap\(ctx/.test(overlaySrc), "no WebGL / MapLibre: the overlay draws the plain 2D radar with Census borders");
  assert(/fallbackChanges\(/.test(overlaySrc) && /dispatchHealth\(\{ type: "error"/.test(overlaySrc) && /type: "timeout"/.test(overlaySrc), "the overlay feeds tile errors and the timeout into the fallback");
  assert(existsSync("app/api/radar/maplibre-worker/route.ts"), "MapLibre's worker is served same-origin (no CDN)");

  // Radar in Web Mercator: rows land on their true latitude
  const fb = [-130, 20, -60, 55];
  const view = [-90, 28, -78, 37];
  const plan = bm.mercatorRowPlan(fb, view, 1920, 1080, 7000, 3500);
  assert(Math.abs(plan.dx) < 1e-9 && Math.abs(plan.dw - 1920) < 1e-9 && Math.abs(plan.sx - 4000) < 1e-6 && Math.abs(plan.sw - 1200) < 1e-6, "columns: the view's longitudes, 0.01° per texture pixel");
  const yTop = bm.mercatorY(37), yBot = bm.mercatorY(28);
  const rowOfLat = (lat) => Math.floor(((yTop - bm.mercatorY(lat)) / (yTop - yBot)) * 1080);
  const j = rowOfLat(31.4);
  assert(Math.abs(plan.rows[j] - Math.floor(((55 - 31.4) / 35) * 3500)) <= 1, `31.4°N draws at its Mercator row (row ${j} → texture row ${plan.rows[j]})`);
  const mid = plan.rows[540];
  const linearMid = Math.floor(((55 - 32.5) / 35) * 3500);
  assert(mid !== linearMid && mid < linearMid, "rows are not linear in latitude (Mercator, not plate carrée)");
  assert(plan.rows.every((r, i) => i === 0 || r >= plan.rows[i - 1]), "rows run north to south without jumps back");
  const outside = bm.mercatorRowPlan(fb, [-60, 50, -50, 60], 100, 100, 7000, 3500);
  assert(outside.dw === 0, "a view outside the frame draws nothing");
  const north = bm.mercatorRowPlan(fb, [-80, 50, -70, 60], 100, 100, 7000, 3500);
  assert(north.rows[0] === -1 && north.rows[99] >= 0, "rows north of the frame stay empty (-1)");
  assertEq(bm.boundsToCoords([-90, 28, -78, 37]), [[-90, 37], [-78, 37], [-78, 28], [-90, 28]], "image corners: NW, NE, SE, SW");
}

// ---------------------------------------------------------------------------
// 4f. Place labels follow the echoes (lib/radar/labels.mjs)
// ---------------------------------------------------------------------------
console.log("\n4f. Label declutter (towns only under echoes)");
{
  const lb = await import("../lib/radar/labels.mjs");
  const bm = await import("../lib/radar/basemap.mjs");
  const style = bm.buildRadarStyle({ config: bm.basemapConfig(undefined, undefined), origin: "http://localhost:3001" });
  const layer = (id) => style.layers.find((l) => l.id === id);

  // Major cities: class city, rank ≤ MAJOR_CITY_MAX_RANK, straight from the tiles, always on
  assert(lb.MAJOR_CITY_MAX_RANK === 6, `major city = OpenMapTiles class city, rank ≤ ${lb.MAJOR_CITY_MAX_RANK}`);
  assert(lb.isMajorCity({ class: "city", rank: 2 }) && lb.isMajorCity({ class: "city", rank: 6 }), "Atlanta (rank 2) and Birmingham (rank 6) are major cities");
  assert(!lb.isMajorCity({ class: "city", rank: 7 }) && lb.isSmallPlace({ class: "city", rank: 7 }), "Dothan (city, rank 7) is a smaller place");
  assert(lb.isSmallPlace({ class: "town", rank: 7 }) && lb.isSmallPlace({ class: "village", rank: 12 }) && !lb.isSmallPlace({ class: "state", rank: 1 }) && lb.isSmallPlace({ class: "city" }), "towns, villages and unranked cities are small places; states are not");
  assertEq(layer("label-city").filter, lb.MAJOR_CITY_FILTER, "the always-on city layer reads only major cities from the tiles");
  assert(layer("label-city").source === bm.BASEMAP_SOURCE && !layer("label-city").paint["text-opacity"], "major cities: tile source, no fade, never hidden by the declutter");
  for (const id of bm.PLACES_LAYERS) {
    const l = layer(id);
    assert(l && l.source === bm.PLACES_SOURCE && JSON.stringify(l.paint["text-opacity"]) === JSON.stringify(["coalesce", ["feature-state", "o"], 0]), `${id}: from the declutter's places source, faded by feature-state`);
  }
  assertEq(layer("label-city-small").layout, layer("label-city").layout, "smaller cities keep the city label style (same layout)");
  assert(layer("label-city-small").paint["text-color"] === layer("label-city").paint["text-color"], "smaller cities keep the city label colour");
  assert(style.sources[bm.PLACES_SOURCE]?.type === "geojson", "places source is GeoJSON (filled by the overlay)");
  const styleOff = bm.buildRadarStyle({ config: bm.basemapConfig("off", ""), origin: "http://localhost:3001" });
  assert(!styleOff.sources[bm.PLACES_SOURCE] && !styleOff.layers.some((l) => l.id.startsWith("label-")), "off: no places source and no labels (nothing changes)");
  const fbStyle = bm.applyFallback(style);
  assert(bm.PLACES_LAYERS.every((id) => fbStyle.layers.find((l) => l.id === id).layout.visibility === "none"), "fallback hides the small-place labels with the rest of the basemap");

  // Echo mask: one bit per pixel where alpha > 0 (≥ 5 dBZ), counted in the 17x17 px square
  const W = 64, H = 32;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const paint = (x, y, px = rgba) => { px[(y * W + x) * 4 + 3] = 255; };
  for (let y = 4; y < 12; y++) for (let x = 40; x < 48; x++) paint(x, y); // a cell of rain at x 40-47, y 4-11
  const mask = lb.echoMask(rgba, W, H);
  let drawn = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) drawn += lb.echoCount(mask, x, y, 0);
  assert(mask.width === W && mask.height === H && drawn === 64 && lb.echoCount(mask, 44, 8, 3) === 49, "mask: one bit per drawn pixel, only where an echo is drawn");
  assert(lb.echoNear(mask, 44, 8, 0, 1) && lb.echoNear(mask, 44, 8), "echo right under a place");
  assert(lb.echoNear(mask, 34, 8) && !lb.echoNear(mask, 30, 8), `edge of a cell: echo within ${lb.ECHO_SAMPLE_RADIUS_PX} px counts, beyond it does not`);
  assert(lb.echoCount(mask, 32, 8) === 8 && lb.echoCount(mask, 31, 8) === 0 && lb.echoCount(mask, 31.6, 8) === 8, "the square is exactly ±8 px around the place's pixel (a column at +8 counts, +9 does not)");
  assert(!lb.echoNear(mask, 10, 20) && !lb.echoNear(null, 44, 8), "no echo far away, no mask = no echo");
  const speck = new Uint8ClampedArray(W * H * 4);
  speck[(20 * W + 10) * 4 + 3] = 255; speck[(21 * W + 10) * 4 + 3] = 255; // two stray pixels
  assert(lb.ECHO_MIN_PIXELS === 12 && !lb.echoNear(lb.echoMask(speck, W, H), 10, 20), `a stray speck (2 px) is not rain: needs ${lb.ECHO_MIN_PIXELS} drawn px within the radius`);
  // Gadsden regression (14 Dec replay, 21:28Z frame): rain 1-3 px outside the
  // square, which a 4x4-block mask counted (it read a 20x20 box shifted off the
  // place), must not name a dry town; 4 px inside the square is not enough either.
  const edge = new Uint8ClampedArray(W * H * 4);
  for (let y = 2; y < 20; y++) for (let x = 18; x < 20; x++) paint(x, y, edge); // 36 px just left of the square
  for (let y = 8; y < 12; y++) paint(20, y, edge); // 4 px inside its left edge
  const edgeMask = lb.echoMask(edge, W, H);
  assert(lb.echoCount(edgeMask, 27.7, 10.8) === 4 && !lb.echoNear(edgeMask, 27.7, 10.8), "rain just outside the 17x17 square does not count (Gadsden false label)");
  assert(lb.echoNear(edgeMask, 26.7, 10.8), "the same rain counts once it is inside the square");
  const clear = lb.echoMask(new Uint8ClampedArray(W * H * 4), W, H);

  // The rule
  const city = { id: 1, class: "city", rank: 2, lon: -84.4, lat: 33.7, x: 5, y: 5 };
  const wet = { id: 2, class: "town", rank: 7, lon: -85.5, lat: 31.3, x: 44, y: 8 };
  const dry = { id: 3, class: "village", rank: 12, lon: -85.0, lat: 30.0, x: 10, y: 24 };
  const warned = { id: 4, class: "town", rank: 11, lon: -86.0, lat: 31.4, x: 12, y: 26 };
  const smallCity = { id: 5, class: "city", rank: 7, lon: -85.4, lat: 31.2, x: 46, y: 6 };
  const places = [city, wet, dry, warned, smallCity];
  const polygon = [[-86.2, 31.2], [-85.8, 31.2], [-85.8, 31.6], [-86.2, 31.6]];
  const show = (o) => [...lb.visiblePlaces({ places, ...o })].sort();
  assertEq(show({ masks: [mask], frameIndex: 0 }), [1, 2, 5], "city always; town and smaller city under the echo shown; dry village hidden");
  assertEq(show({ masks: [clear], frameIndex: 0 }), [1], "no echo anywhere: only the major city");
  assertEq(show({ masks: [clear], frameIndex: 0, warnings: [polygon] }), [1, 4], "town inside a warning polygon shown with no echo there");
  assertEq(show({ masks: [], frameIndex: -1 }), [1], "radar not on screen (stale / no frames): only the major city");
  assertEq(show({ masks: [], frameIndex: -1, warnings: [polygon] }), [1, 4], "warning towns stay even with the radar off");
  assert(lb.pointInPolygon(-86, 31.4, polygon) && !lb.pointInPolygon(-85, 31.4, polygon), "point in polygon");

  // Hysteresis: shown while any of the last ECHO_HOLD_FRAMES frames had an echo
  assert(lb.ECHO_HOLD_FRAMES === 3, "hold: the last 3 loop frames");
  assertEq(lb.holdWindow(5), [3, 4, 5], "window = the frame on screen and the two before it");
  assertEq(lb.holdWindow(0), [0], "first frame of the loop: just itself");
  const seq = [clear, mask, clear, clear, clear, mask, clear, mask, clear, clear, clear, clear];
  const wetShown = seq.map((_, i) => lb.visiblePlaces({ places: [wet], masks: seq, frameIndex: i }).has(2));
  assertEq(wetShown, [false, true, true, true, false, true, true, true, true, true, false, false], "town appears with the first wet frame and leaves after 3 dry frames in a row");
  let flips = 0;
  for (let i = 1; i < wetShown.length; i++) if (wetShown[i] !== wetShown[i - 1]) flips++;
  const rawFlips = seq.reduce((n, m, i) => n + (i > 0 && (m === mask) !== (seq[i - 1] === mask) ? 1 : 0), 0);
  assert(flips < rawFlips, `hysteresis: ${flips} label changes for ${rawFlips} on/off changes of the echo`);
  const pending = [mask, null, clear];
  assert(lb.visiblePlaces({ places: [dry], masks: pending, frameIndex: 2, previous: new Set([3]) }).has(3) && !lb.visiblePlaces({ places: [dry], masks: pending, frameIndex: 2, previous: new Set() }).has(3), "a frame mask not ready yet: keep each label as it was");

  // Fade: 250 ms, standard easing cubic-bezier(0.4, 0, 0.2, 1)
  assert(lb.LABEL_FADE_MS >= 200 && lb.LABEL_FADE_MS <= 300, `fade ${lb.LABEL_FADE_MS} ms`);
  assertEq(lb.LABEL_FADE_EASING, [0.4, 0, 0.2, 1], "fade easing = Derecho standard (as the bug)");
  assert(lb.fadeOpacity(0, 1, 0, 0) === 0 && lb.fadeOpacity(0, 1, 0, lb.LABEL_FADE_MS) === 1 && lb.fadeOpacity(1, 0, 0, 1000) === 0, "fade runs from 0 to 1 (and back) over the fade time");
  const half = lb.fadeOpacity(0, 1, 0, lb.LABEL_FADE_MS / 2);
  assert(half > 0.6 && half < 0.9, `standard easing: past halfway at mid-fade (${half.toFixed(2)})`);

  // Features from the tiles → GeoJSON with ids for feature-state
  const feat = { id: 94056133, properties: { class: "town", rank: 7, name: "Douglas", "name:en": "Douglas" }, geometry: { type: "Point", coordinates: [-82.85, 31.5] } };
  const pl = lb.placeFromFeature(feat);
  assert(pl && pl.id === 94056133 && pl.lon === -82.85 && lb.placeFromFeature({ ...feat, properties: { class: "city", rank: 3 } }) === null, "places from tile features keep the OSM id; major cities are not declutter places");
  const gj = lb.placesGeoJSON([{ ...pl, x: 0, y: 0 }]);
  assert(gj.features[0].id === 94056133 && gj.features[0].properties.name === "Douglas" && !("x" in gj.features[0].properties), "places GeoJSON: numeric ids for feature-state, names for the label");

  // The overlay wires it: masks from the prepared frame, not readPixels; fades on feature-state
  const ov = readFileSync("user/overlays/radar/RadarOverlay.tsx", "utf8");
  assert(/echoMask\(ctx\.getImageData/.test(ov) && !/readPixels/.test(ov), "echo masks come from each prepared frame once, never readPixels per frame");
  assert(/visiblePlaces\(/.test(ov) && /setFeatureState\(\{ source: PLACES_SOURCE/.test(ov) && /requestAnimationFrame/.test(ov), "overlay applies the rule each loop step and fades with feature-state");
}

// ---------------------------------------------------------------------------
// 5. Start hub + Next.js, then test HTTP endpoints
// ---------------------------------------------------------------------------
console.log("\n5. Hub + Next.js HTTP endpoints");

const HUB_PORT = 3099;
const NEXT_PORT = 3098;
const AGENT_API_KEY = "test-agent-key-7f3a9c";
const ADMIN_KEY = "a";

// The browser bundle must never contain the agent key name or a key value.
function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith(".js")) out.push(p);
  }
  return out;
}
const leaks = walk(".next/static").filter((f) => readFileSync(f, "utf8").includes("AGENT_API_KEY"));
assert(leaks.length === 0, `no AGENT_API_KEY in the browser bundle${leaks.length ? ` (found in ${leaks[0]})` : ""}`);

const children = [];

// Start hub
const hub = spawn("node", ["socket-server.mjs"], {
  env: {
    ...process.env,
    SOCKET_PORT: String(HUB_PORT),
    NEXT_PUBLIC_APP_URL: `http://localhost:${NEXT_PORT}`,
    AGENT_API_KEY,
    AGENT_ADMIN_KEY: ADMIN_KEY,
    AGENT_LIVE_PATCH_ALLOW: JSON.stringify({ radar: ["view", "loop", "warnings", "product"] }),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
hub.on("error", () => {});
children.push(hub);

// Start Next.js (production build). The snapshot route reads the key server-side.
const next = spawn("node", ["node_modules/next/dist/bin/next", "start", "-p", String(NEXT_PORT)], {
  env: { ...process.env, PORT: String(NEXT_PORT), AGENT_API_KEY, RADAR_HUB_URL: `http://localhost:${HUB_PORT}` },
  stdio: ["ignore", "pipe", "pipe"],
});
next.on("error", () => {});
children.push(next);

let hubReady = false;
let nextReady = false;
const readyPromise = new Promise((resolve) => {
  hub.stdout.on("data", (d) => {
    const msg = d.toString();
    if (msg.includes("Hub running on port")) hubReady = true;
    if (hubReady && nextReady) resolve();
  });
  next.stdout.on("data", (d) => {
    const msg = d.toString();
    if (/Ready in|started on port|Server listening|compile successfully/i.test(msg)) nextReady = true;
    if (hubReady && nextReady) resolve();
  });
  setTimeout(() => resolve(), 30000);
});

await readyPromise;

// Give the hub time to fetch the overlay schema from Next.js (it retries every 10 s). Wait until the
// hub has it rather than a fixed 15 s: on a slow machine `next start` serves its first route late
// and the checks below then failed on timing alone. Still at most 90 s; the checks are unchanged.
{
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 5000));
  while (Date.now() - t0 < 90_000) {
    const r = await fetch(`http://localhost:${HUB_PORT}/agent/command`, { method: "POST", headers: { Authorization: `Bearer ${AGENT_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ command: "overlays.list" }) }).then((x) => x.json()).catch(() => null);
    if ((r?.overlays ?? []).some((o) => o.id === "radar")) break;
    await new Promise((res) => setTimeout(res, 1000));
  }
}

async function hubReq(path, opts = {}) {
  const url = `http://localhost:${HUB_PORT}${path}`;
  const headers = {};
  if (opts.key) headers.Authorization = `Bearer ${opts.key}`;
  if (opts.body) headers["Content-Type"] = "application/json";
  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers,
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });
  let body;
  try {
    body = await res.json();
  } catch {
    body = await res.text();
  }
  return { status: res.status, body };
}

// Connect via socket.io default namespace to enable agent mode (local operator style, no key)
const client = socketIo(`http://localhost:${HUB_PORT}`);
await new Promise((resolve, reject) => {
  client.on("connect", resolve);
  client.on("connect_error", reject);
  setTimeout(() => reject(new Error("socket connect timeout")), 5000);
});

await new Promise((resolve, reject) => {
  client.emit("agent:set-enabled", true, (resp) => {
    if (resp && resp.ok) resolve();
    else reject(new Error("failed to enable agent mode: " + JSON.stringify(resp)));
  });
  setTimeout(() => reject(new Error("agent:set-enabled timeout")), 5000);
});

// 5a. radar.status with no snapshot → 503
console.log("  5a. radar.status no snapshot → 503");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "radar.status", args: { view: "national" } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 503, `radar.status no snapshot → 503 (got ${r.status})`);
  assert(r.body.ok === false, "radar.status no snapshot → ok:false");
}

// 5b. overlays.list includes radar
console.log("  5b. overlays.list includes radar → 200");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "overlays.list" },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `overlays.list → 200 (got ${r.status})`);
  const overlays = r.body.overlays ?? [];
  const radar = overlays.find((o) => o.id === "radar");
  assert(!!radar, "radar overlay in overlays.list");
  if (radar) {
    const propKeys = (radar.props ?? []).map((p) => p.key);
    assert(propKeys.includes("view"), "radar has view prop");
    assert(propKeys.includes("loop"), "radar has loop prop");
    assert(propKeys.includes("warnings"), "radar has warnings prop");
    assert(propKeys.includes("product"), "radar has product prop");
    assert(radar.priority === 0, "radar priority 0 (lowest)");
  }
}

// 5c. radar.snapshot (post fake) → 200
console.log("  5c. radar.snapshot post → 200");
{
  const fakeMeta = {
    view: "national",
    bounds: [-125, 24, -66, 50],
    product: "reflectivity",
    newestValidTimeUtc: new Date().toISOString(),
    ageSeconds: 60,
    stale: false,
    hidden: false,
    warningsShown: true,
    frameCount: 12,
    capturedAt: new Date().toISOString(),
  };
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: {
      command: "radar.snapshot",
      args: { view: "national", meta: fakeMeta, image: "data:image/png;base64,iVBORw0KGgo=" },
    },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `radar.snapshot → 200 (got ${r.status})`);
  assert(r.body.ok === true, "radar.snapshot → ok:true");
}

// 5d. radar.status after snapshot → 200 with metadata
console.log("  5d. radar.status after snapshot → 200 with metadata");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "radar.status", args: { view: "national" } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `radar.status → 200 (got ${r.status})`);
  assert(r.body.ok === true, "radar.status → ok:true");
  assert(r.body.view === "national", "radar.status → view=national");
  assert(r.body.meta.ageSeconds === 60, "radar.status → ageSeconds=60");
}

// 5e. radar.snapshot image URL → 200
console.log("  5e. radar snapshot image → 200");
{
  const res = await fetch(`http://localhost:${HUB_PORT}/agent/radar/snapshot/national`, {
    headers: { Authorization: `Bearer ${AGENT_API_KEY}` },
  });
  assert(res.status === 200, `snapshot image → 200 (got ${res.status})`);
}

// 5f. radar.status without key → 401
console.log("  5f. radar.status without key → 401");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "radar.status", args: { view: "national" } },
  });
  assert(r.status === 401, `radar.status no key → 401 (got ${r.status})`);
}

// 5g. live.patch radar view → 200 (allowed)
console.log("  5g. live.patch radar view → 200 (allowed)");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "live.patch", args: { overlayId: "radar", props: { view: "southeast" } } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `live.patch radar view → 200 (got ${r.status})`);
  assert(r.body.ok === true, "live.patch radar view → ok:true");
}

// 5h. live.patch radar loop → 200 (loop IS in the allowlist per spec)
console.log("  5h. live.patch radar loop → 200 (allowed)");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "live.patch", args: { overlayId: "radar", props: { loop: false } } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `live.patch radar loop → 200 (got ${r.status})`);
  assert(r.body.ok === true, "live.patch radar loop → ok:true");
}

// 5i. Snapshot through the Next route (server adds the key and args.view) → radar.status 200
console.log("  5i. snapshot via /api/radar/snapshot → radar.status 200");
{
  // A real 1×1 PNG.
  const png1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const meta = {
    view: "dfw",
    bounds: [-97.5, 32.2, -96.2, 33.2],
    product: "reflectivity",
    newestValidTimeUtc: new Date(Date.now() - 120_000).toISOString(),
    ageSeconds: 120,
    stale: false,
    hidden: false,
    warningsShown: true,
    frameCount: 12,
    capturedAt: new Date().toISOString(),
  };
  const routeRes = await fetch(`http://localhost:${NEXT_PORT}/api/radar/snapshot`, {
    method: "POST",
    headers: { "content-type": "application/json" }, // no key from the browser side
    body: JSON.stringify({ view: "dfw", meta, image: png1x1 }),
  });
  const routeBody = await routeRes.json().catch(() => ({}));
  assert(routeRes.status === 200 && routeBody.ok === true, `route → hub radar.snapshot 200 (got ${routeRes.status} ${JSON.stringify(routeBody).slice(0, 120)})`);

  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "radar.status", args: { view: "dfw" } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `radar.status dfw after route snapshot → 200 (got ${r.status})`);
  assert(r.body.meta?.view === "dfw" && r.body.meta?.ageSeconds === 120, "radar.status carries the posted meta");

  const img = await fetch(`http://localhost:${HUB_PORT}/agent/radar/snapshot/dfw`, {
    headers: { Authorization: `Bearer ${AGENT_API_KEY}` },
  });
  assert(img.status === 200 && (img.headers.get("content-type") || "").startsWith("image/png"), "hub serves the snapshot as image/png");

  const bad = await fetch(`http://localhost:${NEXT_PORT}/api/radar/snapshot`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ view: "atlantis", meta }),
  });
  assert(bad.status === 400, `route refuses an unknown view → 400 (got ${bad.status})`);

  // Live server: a replay snapshot is never passed to the agents as live.
  const replayMeta = { ...meta, radarMode: "replay", replayClockUtc: "2026-12-14T21:32:50.000Z", newestValidTimeUtc: "2026-12-14T21:32:00Z", ageSeconds: 50 };
  const liveRefuse = await fetch(`http://localhost:${NEXT_PORT}/api/radar/snapshot`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ view: "dfw", meta: replayMeta, image: png1x1 }),
  });
  assert(liveRefuse.status === 409, `live route refuses a replay snapshot → 409 (got ${liveRefuse.status})`);
}

// 5j. Replay-mode server (RADAR_MODE=replay, as npm run dev:replay sets): only replay snapshots reach the agents.
console.log("  5j. snapshot route in replay mode");
{
  const REPLAY_NEXT_PORT = 3097;
  const nextReplay = spawn("node", ["node_modules/next/dist/bin/next", "start", "-p", String(REPLAY_NEXT_PORT)], {
    env: { ...process.env, PORT: String(REPLAY_NEXT_PORT), AGENT_API_KEY, RADAR_HUB_URL: `http://localhost:${HUB_PORT}`, RADAR_MODE: "replay" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  nextReplay.on("error", () => {});
  children.push(nextReplay);
  await new Promise((resolve) => {
    nextReplay.stdout.on("data", (d) => /Ready in|started on port|Server listening/i.test(d.toString()) && resolve());
    setTimeout(resolve, 30000);
  });
  const png1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const base = { view: "southeast", bounds: [-90, 28, -78, 37], product: "reflectivity", stale: false, hidden: false, warningsShown: true, warningsMode: "replay", frameCount: 12, capturedAt: new Date().toISOString() };
  const post = (meta) => fetch(`http://localhost:${REPLAY_NEXT_PORT}/api/radar/snapshot`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ view: "southeast", meta, image: png1x1 }),
  });
  const liveSnap = await post({ ...base, newestValidTimeUtc: new Date().toISOString(), ageSeconds: 30 });
  assert(liveSnap.status === 409, `replay route refuses a live snapshot → 409 (got ${liveSnap.status})`);
  const rs = await post({ ...base, radarMode: "replay", replayClockUtc: "2026-12-14T21:32:50.000Z", newestValidTimeUtc: "2026-12-14T21:32:00Z", ageSeconds: 50 });
  assert(rs.status === 200, `replay route passes a replay snapshot → 200 (got ${rs.status})`);
  const st = await hubReq("/agent/command", { method: "POST", body: { command: "radar.status", args: { view: "southeast" } }, key: AGENT_API_KEY });
  assert(st.status === 200 && st.body.meta?.radarMode === "replay" && st.body.meta?.replayClockUtc === "2026-12-14T21:32:50.000Z" && st.body.meta?.newestValidTimeUtc === "2026-12-14T21:32:00Z",
    "radar.status tells the agents it is replay radar, the replay time and the frame's valid time");
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);

try { client.disconnect(); } catch {}

// Stop the child servers. On Windows, killing them triggers an internal
// Node.js assertion, so leave them to the OS there.
if (process.platform !== "win32") {
  for (const c of children) {
    try { c.kill("SIGTERM"); } catch {}
  }
}

process.exit(failed > 0 ? 1 : 0);
