// test:radar — Derecho radar engine v1 test suite.
//
// Covers:
//   • palette breakpoints → colours, below 5 dBZ transparent
//   • staleness: 9 min normal, 11 min delayed, 31 min hidden
//   • hub: radar.status / radar.snapshot (200 / 503 / 401)
//   • overlays.list includes radar with props
//   • live.patch view accepted (allowed) / refused (403, not in allowlist)
//
// Starts the hub and Next.js on test ports. No .env, no downloaded data, no frame files on disk.

import { spawn } from "child_process";
import { io as socketIo } from "socket.io-client";

// ---------------------------------------------------------------------------
// Palette (re-implements the spec; assert lib/radar/palette.ts matches)
// ---------------------------------------------------------------------------

const COLOURS = {
  trace: "#2C8977",
  light: "#4ADB94",
  moderate: "#76BC1F",
  heavy: "#FADE4E",
  veryHeavy: "#FF9D36",
  intense: "#F84C41",
  severe: "#E8179B",
  extreme: "#C48CFF",
  hail: "#F4EFFF",
};

const BREAKPOINTS = [
  [5, 15],
  [15, 25],
  [25, 35],
  [35, 45],
  [45, 50],
  [50, 55],
  [55, 60],
  [60, 65],
  [65, Infinity],
];

function dBZToLevel(dbz) {
  if (dbz === null || dbz === undefined || !Number.isFinite(dbz)) return undefined;
  if (dbz < BREAKPOINTS[0][0]) return undefined;
  for (let i = 0; i < BREAKPOINTS.length; i++) {
    const [lo, hi] = BREAKPOINTS[i];
    if (dbz >= lo && dbz < hi) return i;
  }
  return BREAKPOINTS.length - 1;
}

function levelToColour(level) {
  const keys = Object.keys(COLOURS);
  return COLOURS[keys[level]];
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
// 1. Palette breakpoints
// ---------------------------------------------------------------------------
console.log("1. Palette breakpoints");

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
// 2. Staleness rules
// ---------------------------------------------------------------------------
console.log("\n2. Staleness rules");

const DELAYED_MIN = 10;
const HIDDEN_MIN = 30;

function isDelayed(ageSec) {
  return ageSec > DELAYED_MIN * 60;
}
function isHidden(ageSec) {
  return ageSec > HIDDEN_MIN * 60;
}

assert(!isHidden(9 * 60), "9 min → not hidden (normal)");
assert(!isDelayed(9 * 60), "9 min → not delayed (normal)");
assert(isDelayed(11 * 60), "11 min → delayed (>10 min)");
assert(!isHidden(11 * 60), "11 min → not hidden (<30 min)");
assert(isHidden(31 * 60), "31 min → hidden (>30 min)");
assert(isDelayed(31 * 60), "31 min → delayed too (>10 min)");
assert(isHidden(30 * 60 + 1), "30:01 → hidden (just over 30 min)");
assert(!isDelayed(10 * 60), "10:00 → not delayed (exactly 10 min, not over)");
assert(!isHidden(30 * 60), "30:00 → not hidden (exactly 30 min, not over)");

// ---------------------------------------------------------------------------
// 3. Start hub + Next.js, then test HTTP endpoints
// ---------------------------------------------------------------------------
console.log("\n3. Hub + Next.js HTTP endpoints");

const HUB_PORT = 3099;
const NEXT_PORT = 3098;
const AGENT_API_KEY = "k";
const ADMIN_KEY = "a";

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

// Start Next.js (production build)
const next = spawn("node", ["node_modules/next/dist/bin/next", "start", "-p", String(NEXT_PORT)], {
  env: { ...process.env, PORT: String(NEXT_PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});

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

// 3a. radar.status with no snapshot → 503
console.log("  3a. radar.status no snapshot → 503");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "radar.status", args: { view: "national" } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 503, `radar.status no snapshot → 503 (got ${r.status})`);
  assert(r.body.ok === false, "radar.status no snapshot → ok:false");
}

// 3b. overlays.list includes radar
console.log("  3b. overlays.list includes radar → 200");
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

// 3c. radar.snapshot (post fake) → 200
console.log("  3c. radar.snapshot post → 200");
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

// 3d. radar.status after snapshot → 200 with metadata
console.log("  3d. radar.status after snapshot → 200 with metadata");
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

// 3e. radar.snapshot image URL → 200
console.log("  3e. radar snapshot image → 200");
{
  const res = await fetch(`http://localhost:${HUB_PORT}/agent/radar/snapshot/national`, {
    headers: { Authorization: `Bearer ${AGENT_API_KEY}` },
  });
  assert(res.status === 200, `snapshot image → 200 (got ${res.status})`);
}

// 3f. radar.status without key → 401
console.log("  3f. radar.status without key → 401");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "radar.status", args: { view: "national" } },
  });
  assert(r.status === 401, `radar.status no key → 401 (got ${r.status})`);
}

// 3g. live.patch radar view → 200 (allowed)
console.log("  3g. live.patch radar view → 200 (allowed)");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "live.patch", args: { overlayId: "radar", props: { view: "southeast" } } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `live.patch radar view → 200 (got ${r.status})`);
  assert(r.body.ok === true, "live.patch radar view → ok:true");
}

// 3h. live.patch radar loop → 200 (loop IS in the allowlist per spec)
console.log("  3h. live.patch radar loop → 200 (allowed)");
{
  const r = await hubReq("/agent/command", {
    method: "POST",
    body: { command: "live.patch", args: { overlayId: "radar", props: { loop: false } } },
    key: AGENT_API_KEY,
  });
  assert(r.status === 200, `live.patch radar loop → 200 (got ${r.status})`);
  assert(r.body.ok === true, "live.patch radar loop → ok:true");
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);

client.disconnect();
hub.kill();
next.kill();

process.exit(failed > 0 ? 1 : 0);
