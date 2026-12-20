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
const dockerfile = readFileSync("radar/ingester/Dockerfile", "utf8");
assert(/from\s+["']@\/lib\/radar\/palette\.json["']/.test(paletteTs), "palette.ts imports lib/radar/palette.json");
assert(coreSrc.includes('"lib" / "radar" / "palette.json"'), "radar_core.py reads lib/radar/palette.json");
assert(/from radar_core import/.test(ingestSrc), "ingest.py uses radar_core's palette mapping");
assert(dockerfile.includes("COPY lib/radar/palette.json"), "Dockerfile copies the shared palette into the image");
const hexRe = /#[0-9A-Fa-f]{6}\b/;
assert(!hexRe.test(coreSrc) && !hexRe.test(ingestSrc), "no hard-coded colours in the ingester");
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
assert(/except NoValidTime/.test(ingestSrc) && !/datetime\.now\([^)]*\)\s*$/m.test(ingestSrc.split("def decode_grib2")[1].split("def ")[0]),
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
  assertEq(fetchUrls.sort(), ["RADAR_LATEST_URL", "SNAPSHOT_ROUTE"].sort(), "the overlay's only fetches are the ingester and the snapshot route");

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

// Give the hub time to fetch the overlay schema from Next.js (retries every 10s)
await new Promise((r) => setTimeout(r, 15000));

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
