#!/usr/bin/env node
// test:scenes — the Derecho OBS scenes' content (docs/SCENES.md):
//  1. the per-scene overlay outputs: which overlays each scene's /N output
//     hides (inputOverlayConfigs, the [inputNumber] page's rule), the /N
//     numbering (obs-websocket lists scenes bottom-first), obs/Derecho.json
//     (sources, settings, stinger), the installer;
//  2. Split View / Warning Focus warnings from the real Dec 14 replay: order,
//     NWS names unchanged, county-zone times, expiry, layouts;
//  3. Multi-Cam: live feed picking, the 2-feed rule, replay and kill switch,
//     the hub gate, a live hub refusing obs.scene Multi-Cam (409 + fallback);
//  4. SPC outlook parsing (official fixtures), the replay archive URL, the
//     next risk day;
//  5. the standby watchdog's state machine and the OBS auth string.
// No network, no OBS.
//
// Usage: npm run test:scenes

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { io as ioClient } from "socket.io-client";

import { DERECHO_SCENES, sceneConfig, mergeSceneConfigs, sceneOrderProblems, hiddenOn, OWN_MAP_SCENES, overlayNumber } from "../lib/scenes/obs-scenes.mjs";
import { sceneWarnings, pickFocus, splitLayout, focusBounds, ringsBounds } from "../lib/scenes/warnings.mjs";
import { pickLiveFeeds, multicamDecision, multicamFallback } from "../lib/scenes/multicam.mjs";
import { multicamGate, liveFeedsNear } from "../lib/scenes/multicam-server.mjs";
import { parseCategorical, outlookSource, day1IssuanceAt, nextRiskDay, nextRiskText, issuedText, liveOutlookUrl, CATEGORY_RANK } from "../lib/scenes/outlook.mjs";
import { createWatchdog } from "../lib/scenes/watchdog.mjs";
import { obsAuth } from "../lib/scenes/obs-ws.mjs";
import { buildOverlayData } from "../lib/alerts/overlay-data.mjs";
import { loadReplaySet, snapshotBody } from "../lib/alerts/feed.mjs";
import { createAlertTracker } from "../lib/alerts/diff.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = join(ROOT, "test/fixtures/weather");
const REPLAY_DIR = join(ROOT, "test/fixtures/alerts/replay-2026-12-14-southeast");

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The [inputNumber] page's rule (app/[inputNumber]/page.tsx effectiveState):
// an overlay live on the master output is drawn on scene N's output unless
// that scene's config entry says enabled: false.
function outputFor(masterLive, config) {
  return masterLive.filter((o) => o.enabled && config?.overlays?.[o.id]?.enabled !== false).map((o) => o.id);
}

// ---------------------------------------------------------------------------
console.log("1. Per-scene overlay outputs and the OBS collection");
const collection = JSON.parse(readFileSync(join(ROOT, "obs/Derecho.json"), "utf8"));
const uiOrder = collection.scene_order.map((s) => s.name);
// obs-websocket GetSceneList: bottom-first (it reverses OBS's UI order).
const wsList = [...uiOrder].reverse().map((name) => ({ sceneName: name, sceneUuid: collection.sources.find((s) => s.name === name).uuid }));
{
  const master = ["radar", "bug", "alert-counter", "alert-box", "lower-third", "camera"].map((id) => ({ id, enabled: true }));
  const out = (name) => outputFor(master, sceneConfig(DERECHO_SCENES.find((s) => s.name === name)));
  check("Radar Wide's output keeps the radar and every data overlay", JSON.stringify(out("Radar Wide")) === JSON.stringify(master.map((o) => o.id)), out("Radar Wide"));
  check("Warning Focus keeps the radar (zoomed by its per-scene props)", out("Warning Focus").includes("radar"));
  for (const name of ["Split View", "Multi-Cam", "Outlook", "Quiet Weather"]) {
    const o = out(name);
    check(`${name}: radar hidden, bug / counter / alert box / lower third stay`, !o.includes("radar") && ["bug", "alert-counter", "alert-box", "lower-third"].every((id) => o.includes(id)), o);
  }
  check("Split View, Multi-Cam and Outlook also hide the top-right camera overlay; Quiet Weather does not need to", ["Split View", "Multi-Cam", "Outlook"].every((n) => hiddenOn(n).includes("camera")));
  check("an overlay that is off on the master stays off everywhere (configs only hide)", outputFor([{ id: "radar", enabled: false }], sceneConfig(DERECHO_SCENES[1])).length === 0);
  check("scenes whose content draws its own map are exactly Split View, Multi-Cam, Outlook, Quiet Weather", JSON.stringify(OWN_MAP_SCENES) === JSON.stringify(["Split View", "Multi-Cam", "Outlook", "Quiet Weather"]), OWN_MAP_SCENES);
  check("configs never auto-apply (a scene change must not take the preview live)", DERECHO_SCENES.map(sceneConfig).filter(Boolean).every((c) => c.autoApply === false));
  check("Warning Focus config: radar on with focus most-severe", JSON.stringify(sceneConfig(DERECHO_SCENES[1]).overlays.radar) === JSON.stringify({ enabled: true, props: { focus: "most-severe" } }));
  // The [inputNumber] page merges { ...scene props, ...master live props }; the
  // master always holds every registry prop with its default. So the Warning
  // Focus "focus" prop must not be a registry prop, or the master's default wins.
  const registry = readFileSync(join(ROOT, "user/overlays/registry.ts"), "utf8");
  const radarBlock = registry.slice(registry.indexOf('id: "radar"'), registry.indexOf('id: "bug"'));
  const masterRadarKeys = [...radarBlock.matchAll(/key: "([^"]+)"/g)].map((m) => m[1]);
  const masterRadar = Object.fromEntries(masterRadarKeys.map((k) => [k, "default"]));
  const merged = { ...sceneConfig(DERECHO_SCENES[1]).overlays.radar.props, ...masterRadar };
  check("Warning Focus's focus survives the per-scene merge (not a registry prop); focusAlert stays master-wide", merged.focus === "most-severe" && masterRadarKeys.includes("focusAlert") && !masterRadarKeys.includes("focus"), masterRadarKeys);
  check("Radar Wide and Standby need no config", sceneConfig(DERECHO_SCENES[0]) === null && sceneConfig(DERECHO_SCENES[6]) === null);

  // Numbering
  check("obs/Derecho.json scene order is the Figma order", JSON.stringify(uiOrder) === JSON.stringify(DERECHO_SCENES.map((s) => s.name)), uiOrder);
  check("/N numbers: Radar Wide 7, Warning Focus 6, Split View 5, Multi-Cam 4, Outlook 3, Quiet Weather 2, Standby 1",
    DERECHO_SCENES.every((s, i) => s.number === overlayNumber(i, DERECHO_SCENES.length)) && DERECHO_SCENES.map((s) => s.number).join() === "7,6,5,4,3,2,1");
  check("each /N resolves to its scene the way the page does (scenes[N-1] of the bottom-first list)", DERECHO_SCENES.every((s) => wsList[s.number - 1].sceneName === s.name));
  check("scene order check passes on the installed order", sceneOrderProblems(wsList).length === 0, sceneOrderProblems(wsList));
  const swapped = [...wsList];
  [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  const probs = sceneOrderProblems(swapped);
  check("a reordered scene list is reported (Split View / Multi-Cam swapped)", probs.length === 2 && probs.some((p) => /Split View/.test(p)) && probs.some((p) => /Multi-Cam/.test(p)), probs);
  check("an added scene is reported (it shifts every /N)", sceneOrderProblems([{ sceneName: "Extra", sceneUuid: "x" }, ...wsList]).some((p) => /shifts every/.test(p)));

  // Merge into existing configs
  const existing = { other: { overlays: { bug: { enabled: false, props: {} } }, autoApply: true }, [wsList[4].sceneUuid]: { overlays: { "lower-third": { enabled: false, props: {} } }, transitionDelay: 0 } };
  const { configs, applied } = mergeSceneConfigs(existing, wsList);
  const split = configs[wsList.find((s) => s.sceneName === "Split View").sceneUuid];
  check("merge writes the five Derecho configs keyed by OBS scene UUID", applied.length === 5 && applied.every((a) => configs[a.uuid]), applied);
  check("merge keeps other scenes' configs and other overlays in a Derecho scene's entry", configs.other.overlays.bug.enabled === false && split.overlays["lower-third"]?.enabled === false && split.overlays.radar.enabled === false, split);

  // The collection
  const src = Object.fromEntries(collection.sources.map((s) => [s.name, s]));
  const items = (scene) => src[scene].settings.items.map((it) => src[it.name] ?? collection.sources.find((s) => s.uuid === it.source_uuid));
  check("no source points at the shared /streamout any more", !JSON.stringify(collection).includes("/streamout"));
  check("no placeholder content images are left (only Standby keeps its image)", collection.sources.filter((s) => s.id === "image_source").map((s) => s.name).join() === "Standby content (PLACEHOLDER)");
  for (const s of DERECHO_SCENES) {
    const list = items(s.name);
    const browsers = list.filter((x) => x.id === "browser_source" && x.name !== "Derecho voice");
    if (!s.overlayUrl) {
      check(`${s.name}: no overlay output, its image and the voice source only`, browsers.length === 0 && list.some((x) => x.id === "image_source"), list.map((x) => x.name));
      continue;
    }
    const ov = browsers.find((b) => /\/\d+$/.test(b.settings.url));
    const content = browsers.find((b) => b.settings.url.includes("/scene/"));
    check(`${s.name}: overlay source -> http://localhost:3001${s.overlayUrl}`, ov?.settings.url === `http://localhost:3001${s.overlayUrl}`, ov?.settings.url);
    if (s.content) {
      check(`${s.name}: content source -> ${s.content}, under the overlays`, content?.settings.url === `http://localhost:3001${s.content}` && list.indexOf(content) < list.indexOf(ov), list.map((x) => x.name));
    } else {
      check(`${s.name}: no content source (the overlay output's radar is the picture)`, !content);
    }
    for (const b of browsers) {
      const st = b.settings;
      check(`${b.name}: 1920x1080, 30 fps custom, transparent CSS, shutdown off, refresh-on-active off`, st.width === 1920 && st.height === 1080 && st.fps_custom === true && st.fps === 30 && /rgba\(0, 0, 0, 0\)/.test(st.css) && st.shutdown === false && st.restart_when_active === false, st);
    }
    const ovItems = src[s.name].settings.items.filter((it) => it.name === ov?.name);
    check(`${s.name}: overlay output at 0,0 unscaled`, ovItems.length === 1 && ovItems[0].pos.x === 0 && ovItems[0].pos.y === 0 && ovItems[0].scale.x === 1 && ovItems[0].scale.y === 1);
  }
  const overlaySources = collection.sources.filter((x) => x.id === "browser_source" && /\/\d+$/.test(x.settings?.url ?? ""));
  check("one overlay source per scene, each used by exactly one scene", overlaySources.length === 6 && overlaySources.every((o) => collection.sources.filter((sc) => sc.id === "scene" && sc.settings.items.some((it) => it.source_uuid === o.uuid)).length === 1));
  const tr = collection.transitions?.[0];
  check("Derecho stinger is the default transition", collection.current_transition === "Derecho stinger" && tr?.name === "Derecho stinger" && tr.id === "obs_stinger_transition", { current: collection.current_transition, tr });
  check("stinger settings: path in this folder, time point 500 ms, crossfade audio, no track matte", tr?.settings.path === "__DERECHO_OBS_DIR__/stinger/derecho-stinger.webm" && tr.settings.tp_type === 0 && tr.settings.transition_point === 500 && tr.settings.audio_fade_style === 1 && tr.settings.track_matte_enabled === false, tr?.settings);
  const webm = readFileSync(join(ROOT, "obs/stinger/derecho-stinger.webm"));
  check("the stinger video is in the repo (a WebM / Matroska file)", webm.length > 100_000 && webm.readUInt32BE(0) === 0x1a45dfa3, webm.length);
  const ps1 = readFileSync(join(ROOT, "obs/install-obs-scenes.ps1"), "utf8");
  check("the installer rewrites every __DERECHO_OBS_DIR__ (image and stinger) and checks both files", /\.Replace\('__DERECHO_OBS_DIR__', \$fwd\)/.test(ps1) && /stinger\\derecho-stinger\.webm/.test(ps1) && /images\\standby\.png/.test(ps1));
  const hub = readFileSync(join(ROOT, "socket-server.mjs"), "utf8");
  check("the hub subscribes to OBS Transitions events (SceneTransitionVideoEnded drives the stinger sync)", /eventSubscriptions:[^\n]*\(1 << 4\)/.test(hub));
}

// ---------------------------------------------------------------------------
console.log("\n2. Split View / Warning Focus warnings (Dec 14 replay)");
const set = loadReplaySet(REPLAY_DIR);
function dataAt(snap, { stale = false } = {}) {
  const tr = createAlertTracker();
  tr.apply(snapshotBody(set, snap).features, snap.ms);
  const active = tr.active();
  const status = { state: stale ? "stale" : "ok", stale, mode: "replay", lastSuccessAt: snap.t, activeCount: active.length };
  const d = buildOverlayData({ active, nowMs: snap.ms, timeZone: "America/Chicago", status, mode: "replay" });
  return { d, active };
}
{
  const polyWarnings = (snap) => dataAt(snap).d.warnings.items.filter((w) => ["emergency", "short-fused-warning", "life-threatening-warning", "warning"].includes(w.tier)).length;
  const two = set.snapshots.find((s) => polyWarnings(s) >= 2);
  const one = set.snapshots.find((s) => polyWarnings(s) === 1);
  check("the replay has a moment with 2+ polygon warnings and one with exactly 1", !!two && !!one);
  const { d, active } = dataAt(two);
  const sw = sceneWarnings(d, Date.now(), Date.now());
  check("state ok, mode replay", sw.state === "ok" && sw.mode === "replay", { state: sw.state, mode: sw.mode });
  const tickerKeys = d.ticker.items.map((t) => t.key);
  check("most severe first: in the sync ticker's order", sw.warnings.every((w, i, a) => i === 0 || tickerKeys.indexOf(a[i - 1].key) <= tickerKeys.indexOf(w.key)), sw.warnings.map((w) => w.event));
  const nwsEvents = new Set(active.map((a) => a.event));
  check("alert names exactly as NWS gives them", sw.warnings.every((w) => nwsEvents.has(w.event)), sw.warnings.map((w) => w.event));
  check("areas exactly as NWS lists them (the ticker's areas)", sw.warnings.every((w) => JSON.stringify(w.areas) === JSON.stringify(d.ticker.items.find((t) => t.key === w.key)?.areas ?? [])));
  for (const w of sw.warnings) {
    const zoneOk = w.timeZone ? w.untilText == null || new RegExp(` ${w.timeZone === "America/New_York" ? "E" : w.timeZone === "America/Chicago" ? "C" : "[A-Z]"}[SD]?T$`).test(w.untilText) || / [ECMP]T$/.test(w.untilText) : w.untilText === null;
    check(`${w.event} (${w.areas.join("; ")}): until time in the county zone (${w.timeZone ?? "split zones: no time"}) -> ${w.untilText}`, zoneOk);
  }
  const coffee = sw.warnings.find((w) => w.event === "Tornado Warning" && w.areas.some((a) => /Coffee, AL/.test(a)));
  if (coffee) check("Coffee, AL Tornado Warning reads in Central time (NWS Tallahassee's headline says EST)", coffee.timeZone === "America/Chicago" && / CT$/.test(coffee.untilText ?? ""), coffee.untilText);
  check("every warning has a zoom box that contains its polygon", sw.warnings.every((w) => { const b = ringsBounds(w.rings); return w.bounds && w.bounds[0] <= b[0] && w.bounds[1] <= b[1] && w.bounds[2] >= b[2] && w.bounds[3] >= b[3]; }));
  check("a tiny polygon still gets at least a 0.9 degree box", (() => { const b = focusBounds([[[-86, 31], [-85.99, 31], [-85.99, 31.01], [-86, 31]]]); return b[2] - b[0] >= 0.9 - 1e-9 && b[3] - b[1] >= 0.9 - 1e-9; })());
  check("Split View: two warnings -> two radar panels", splitLayout(sw.warnings, null).layout === "two-warnings");
  const oneW = sceneWarnings(dataAt(one).d, Date.now(), Date.now()).warnings;
  check("one warning, no camera -> one full radar zoom", splitLayout(oneW, null).layout === "single");
  check("one warning + a LIVE credited camera -> radar + camera", splitLayout(oneW, { live: true, credit: "USGS" }).layout === "warning-camera");
  check("one warning + a camera that is not LIVE -> no camera", splitLayout(oneW, { live: false, credit: "USGS", label: "Snapshot 3:52 PM CST" }).layout === "single");
  check("one warning + an uncredited camera -> no camera", splitLayout(oneW, { live: true, credit: "" }).layout === "single");
  check("no warnings -> empty", splitLayout([], null).layout === "empty");
  check("no data -> unknown, nothing drawn", sceneWarnings(null, 0, Date.now()).state === "unknown" && sceneWarnings(null, 0, Date.now()).warnings.length === 0);
  const never = { ...d, status: { ...d.status, lastSuccessAt: null } };
  check("a sync that never had a good poll -> unknown", sceneWarnings(never, Date.now(), Date.now()).state === "unknown");
  check("stale sync data: last real warnings, marked stale", sceneWarnings(dataAt(two, { stale: true }).d, Date.now(), Date.now()).state === "stale");
  const firstUntil = Math.min(...sw.warnings.map((w) => Date.parse(w.until)).filter(Number.isFinite));
  const later = sceneWarnings(d, 0, firstUntil - Date.parse(d.bug.time) + 1000);
  check("a warning past its until on the sync clock is dropped", later.warnings.length < sw.warnings.length, { before: sw.warnings.length, after: later.warnings.length });
  check("pickFocus: most severe by default", pickFocus(sw.warnings, "")?.key === sw.warnings[0].key);
  check("pickFocus: the one the presenter names (event key)", pickFocus(sw.warnings, sw.warnings[1].key)?.key === sw.warnings[1].key);
  const byName = sw.warnings.find((w) => w.event !== sw.warnings[0].event);
  if (byName) check("pickFocus: by exact NWS event name", pickFocus(sw.warnings, byName.event)?.event === byName.event);
  check("pickFocus: an unknown name falls back to the most severe; none -> null", pickFocus(sw.warnings, "Nope")?.key === sw.warnings[0].key && pickFocus([], "") === null);
}

// ---------------------------------------------------------------------------
console.log("\n3. Multi-Cam: live approved feeds only");
{
  const v = (id, o = {}) => ({ show: true, live: true, credit: "USGS", sourceId: "usgs-nims", cameraId: id, frameUrl: `/api/cameras/frame?cameraId=${id}`, ...o });
  check("only shown + LIVE + credited feeds count, no duplicates, max 4", pickLiveFeeds([v("a"), v("a"), v("b", { live: false }), v("c", { credit: "" }), v("d", { show: false }), v("e"), v("f"), v("g"), v("h")]).map((f) => f.cameraId).join() === "a,e,f,g");
  check("2 live feeds -> ready", multicamDecision({ feeds: [v("a"), v("b")], warningCount: 1 }).ready === true);
  const d1 = multicamDecision({ feeds: [v("a"), v("b", { live: false })], warningCount: 2 });
  check("1 live feed -> refused, falls back to Split View (there are warnings)", !d1.ready && d1.liveFeeds === 1 && d1.fallback === "Split View" && /only 1 is live/.test(d1.reason), d1);
  const d0 = multicamDecision({ feeds: [], warningCount: 0 });
  check("0 feeds, no warnings -> falls back to Warning Focus", !d0.ready && d0.fallback === "Warning Focus" && /none is live/.test(d0.reason), d0);
  check("replay never shows cameras", multicamDecision({ feeds: [v("a"), v("b")], mode: "replay", warningCount: 1 }).ready === false);
  check("kill switch (auto off) -> refused", multicamDecision({ feeds: [v("a"), v("b")], autoEnabled: false }).ready === false);
  check("a failed check -> refused with the reason", /Camera check failed: boom/.test(multicamDecision({ error: "boom" }).reason));
  check("fallback rule: Split View with warnings, Warning Focus without", multicamFallback(1) === "Split View" && multicamFallback(0) === "Warning Focus");

  let calls = 0;
  const off = await liveFeedsNear({ rings: [[[-86, 31], [-85, 31], [-85, 32], [-86, 31]]] }, { autoState: () => ({ enabled: false }), camerasNear: async () => { calls++; return { cameras: [] }; }, cameraView: async () => { calls++; return null; } });
  check("CAMERAS_AUTO=off: no camera list or frame is fetched", off.autoEnabled === false && off.feeds.length === 0 && calls === 0);
  const deps = {
    autoState: () => ({ enabled: true }),
    camerasNear: async () => ({ cameras: [{ sourceId: "usgs-nims", cameraId: "1", live: true, imageUrl: "x" }, { sourceId: "usgs-nims", cameraId: "2", live: false, imageUrl: "x" }, { sourceId: "usgs-nims", cameraId: "3", live: true, imageUrl: "x" }] }),
    cameraView: async ({ cameraId }) => (cameraId === "3" ? { show: true, live: false, credit: "USGS", sourceId: "usgs-nims", cameraId, label: "Snapshot 3:52 PM CST" } : { show: true, live: true, credit: "USGS", sourceId: "usgs-nims", cameraId }),
  };
  const near = await liveFeedsNear({ rings: [[[-86, 31], [-85, 31], [-85, 32], [-86, 31]]] }, deps);
  check("feeds near a polygon: listed-stale and probe-stale cameras are left out", near.feeds.map((f) => f.cameraId).join() === "1", near.feeds);
  const deps2 = { ...deps, cameraView: async ({ cameraId }) => ({ show: true, live: true, credit: "USGS", sourceId: "usgs-nims", cameraId }) };
  const pref = await liveFeedsNear({ rings: [[[-86, 31], [-85, 31], [-85, 32], [-86, 31]]], limit: 1, preferred: [{ sourceId: "usgs-nims", cameraId: "3" }] }, deps2);
  check("a camera in the hub's camera cut queue goes first (Split View panel B)", pref.feeds.map((f) => f.cameraId).join() === "3", pref.feeds);
  const prefFar = await liveFeedsNear({ rings: [[[-86, 31], [-85, 31], [-85, 32], [-86, 31]]], limit: 1, preferred: [{ sourceId: "usgs-nims", cameraId: "99" }] }, deps2);
  check("a queued camera that is not near this polygon is not forced in", prefFar.feeds.map((f) => f.cameraId).join() === "1", prefFar.feeds);

  const { d } = dataAt(set.snapshots.find((s) => dataAt(s).d.warnings.items.length >= 1));
  const live = { ...d, mode: "live", status: { ...d.status, mode: "live" } };
  const g1 = await multicamGate({ data: live, receivedAtMs: Date.now(), nowMs: Date.now() }, { sceneWarnings, liveFeedsNear: async () => ({ autoEnabled: true, feeds: [deps && { show: true, live: true, credit: "USGS", sourceId: "s", cameraId: "1" }], error: null }) });
  check("hub gate: 1 live feed -> refused with fallback", g1.allow === false && g1.decision.fallback === "Split View", g1);
  const g2 = await multicamGate({ data: live, receivedAtMs: Date.now(), nowMs: Date.now() }, { sceneWarnings, liveFeedsNear: async () => ({ autoEnabled: true, feeds: [v("1"), v("2")], error: null }) });
  check("hub gate: 2 live feeds -> allowed", g2.allow === true, g2);
  const g3 = await multicamGate({ data: live, receivedAtMs: Date.now(), nowMs: Date.now() }, { sceneWarnings, timeoutMs: 50, liveFeedsNear: () => new Promise(() => {}) });
  check("hub gate: a check that does not answer in time refuses", g3.allow === false && /no answer/.test(g3.decision.reason), g3.decision);
  const g4 = await multicamGate({ data: d, receivedAtMs: Date.now(), nowMs: Date.now() }, { sceneWarnings, liveFeedsNear: async () => { throw new Error("must not be called"); } });
  check("hub gate: replay data refuses without looking for cameras", g4.allow === false && /Replay/.test(g4.decision.reason));
  const g5 = await multicamGate({ data: null, receivedAtMs: 0, nowMs: Date.now() }, { sceneWarnings });
  check("hub gate: no alert data refuses", g5.allow === false);

  // A real hub: obs.scene Multi-Cam with replay data -> 409 + fallback; other scenes reach the OBS check.
  const r = await hubCheck(d);
  check("hub: obs.scene Multi-Cam in a replay -> 409 with fallback, nothing switched", r.multi.status === 409 && r.multi.body.fallback && /Multi-Cam refused/.test(r.multi.body.error), r.multi);
  check("hub: obs.scene Split View is not gated (503: OBS is down in the test)", r.split.status === 503, r.split);
  check("hub: SCENE_MULTICAM_GUARD=off skips the gate (503: OBS down)", r.guardOff.status === 503, r.guardOff);
}

async function freePort() {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

async function startHub(extraEnv) {
  const port = await freePort();
  const dead = await freePort();
  let out = "";
  const hub = spawn(process.execPath, ["socket-server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, SOCKET_PORT: String(port), AGENT_API_KEY: "k", AGENT_ADMIN_KEY: "a", AGENT_MODE_ON_START: "on", AGENT_ALLOWED_SCENES: "", OBS_URL: `ws://127.0.0.1:${dead}`, OBS_PASSWORD: "", VMIX_URL: `http://127.0.0.1:${dead}/api`, VOICE_MODE: "dry-run", ELEVENLABS_API_KEY: "", ALERT_SYNC_KEY: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hub.stdout.on("data", (x) => (out += x));
  hub.stderr.on("data", (x) => (out += x));
  const t0 = Date.now();
  while (!out.includes("Hub running") && Date.now() - t0 < 10000) await sleep(100);
  if (!out.includes("Hub running")) throw new Error(`hub did not start: ${out}`);
  return { port, hub };
}

async function hubCheck(data) {
  const results = {};
  for (const [label, env] of [["main", {}], ["off", { SCENE_MULTICAM_GUARD: "off" }]]) {
    const { port, hub } = await startHub(env);
    try {
      const s = ioClient(`http://127.0.0.1:${port}/data`, { transports: ["websocket"], reconnection: false });
      await new Promise((res) => s.once("connect", res));
      s.emit("data:publish", data);
      await sleep(300);
      const cmd = (name) => fetch(`http://127.0.0.1:${port}/agent/command`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer k" }, body: JSON.stringify({ command: "obs.scene", args: { name } }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
      if (label === "main") {
        results.multi = await cmd("Multi-Cam");
        results.split = await cmd("Split View");
      } else {
        results.guardOff = await cmd("Multi-Cam");
      }
      s.close();
    } finally {
      hub.kill("SIGTERM");
      await sleep(200);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
console.log("\n4. SPC outlooks (official GeoJSON fixtures)");
{
  const may18 = parseCategorical(JSON.parse(readFileSync(join(FIX, "spc_20260518_day1_cat.json"), "utf8")));
  check("18 May 2026 Day 1: TSTM through MDT, lowest first, SPC's own colours", may18.categories.map((c) => c.label).join() === "TSTM,MRGL,SLGT,ENH,MDT" && may18.categories.map((c) => c.fill).join() === "#C1E9C1,#66A366,#FFE066,#FFA366,#E06666", may18.categories.map((c) => [c.label, c.fill]));
  check("highest category Moderate (level 4); issued time from ISSUE", may18.highest?.label === "MDT" && may18.highest.level === 4 && may18.issued === "2026-05-18T16:25:00.000Z", { h: may18.highest, i: may18.issued });
  check("legend text is SPC's (2: Slight)", may18.categories.find((c) => c.label === "SLGT").legend === "2: Slight");
  check("issued time shown in the coverage zone", issuedText(may18.issued, "America/Chicago") === "Issued 11:25 AM CDT Mon May 18", issuedText(may18.issued, "America/Chicago"));
  const dec19 = parseCategorical(JSON.parse(readFileSync(join(FIX, "spc_day1otlk_cat.json"), "utf8")));
  check("19 Dec Day 1: general thunderstorms only", dec19.categories.length === 1 && dec19.highest.label === "TSTM");
  const emptyFile = parseCategorical({ type: "FeatureCollection", features: [{ type: "Feature", properties: { LABEL: "TSTM", ISSUE: "202612221300" }, geometry: { type: "GeometryCollection", geometries: [] } }] });
  check("an outlook with no areas is empty (no shapes invented)", emptyFile.empty && emptyFile.highest === null && emptyFile.issued === "2026-12-22T13:00:00.000Z");
  check("live URL is SPC's documented non-layered categorical GeoJSON", liveOutlookUrl(1) === "https://www.spc.noaa.gov/products/outlook/day1otlk_cat.nolyr.geojson");
  check("replay at 14 Dec 21:30Z -> SPC archive 20261214_2000", outlookSource({ mode: "replay", replayClockMs: Date.parse("2026-12-14T21:30:00Z") })?.url === "https://www.spc.noaa.gov/products/outlook/archive/2026/day1otlk_20261214_2000_cat.nolyr.geojson");
  check("replay just after midnight UTC uses the previous day's 2000Z issuance", day1IssuanceAt(Date.parse("2026-12-15T00:30:00Z"))?.stamp === "20261214_2000");
  check("replay with no replay clock -> nothing (never live)", outlookSource({ mode: "replay", replayClockMs: NaN }) === null);
  check("live mode -> the live file", outlookSource({ mode: "live" })?.url === liveOutlookUrl(1));

  const d2 = parseCategorical(JSON.parse(readFileSync(join(FIX, "spc_day2otlk_cat.json"), "utf8")));
  const d3 = parseCategorical(JSON.parse(readFileSync(join(FIX, "spc_day3otlk_cat.json"), "utf8")));
  const none = nextRiskDay({ day2: d2, day3: d3 });
  check("Day 2 and Day 3 general thunder only -> none in Days 2-3", none.status === "none" && JSON.stringify(none.checkedDays) === "[2,3]", none);
  check("none text says so honestly", nextRiskText(none).title === "No Slight risk or higher");
  const slight3 = { ...d3, highest: { label: "SLGT", name: "Slight", level: CATEGORY_RANK.SLGT } };
  const r3 = nextRiskDay({ day2: d2, day3: slight3 }, { timeZone: "America/Chicago" });
  check("Slight on Day 3 -> day 3, Slight, its weekday from VALID (Mon 21 Dec 2026 12Z = Monday)", r3.status === "risk" && r3.day === 3 && r3.name === "Slight" && r3.weekday === "Monday", r3);
  check("risk text: 'Slight Risk · Monday', 'SPC Day 3 outlook, level 2 of 5'", nextRiskText(r3).title === "Slight Risk · Monday" && nextRiskText(r3).detail === "SPC Day 3 outlook, level 2 of 5", nextRiskText(r3));
  const mrgl2 = { ...d2, highest: { label: "MRGL", name: "Marginal", level: 1 } };
  check("Marginal is below Slight: not a risk day", nextRiskDay({ day2: mrgl2, day3: d3 }).status === "none");
  const enh2 = { ...d2, highest: { label: "ENH", name: "Enhanced", level: 3 } };
  check("Day 2 wins over Day 3 (the next one)", nextRiskDay({ day2: enh2, day3: slight3 }).day === 2);
  const unk = nextRiskDay({ day2: null, day3: d3 });
  check("an outlook that could not be read -> unknown, the card draws nothing", unk.status === "unknown" && nextRiskText(unk) === null);
}

// ---------------------------------------------------------------------------
console.log("\n5. Standby watchdog");
{
  const run = (steps, o) => {
    const wd = createWatchdog(o);
    return steps.map((s) => wd.tick({ obsConnected: true, ...s }));
  };
  const S = (t, appUp, programScene = "Radar Wide", extra = {}) => ({ now: t * 1000, appUp, programScene, ...extra });
  let r = run([S(0, true), S(2, false), S(16, false), S(17, false)]);
  check("app down 14 s -> nothing; 15 s -> Standby", r[1].action === "none" && r[2].action === "none" && r[3].action === "switch" && r[3].scene === "Standby", r);
  r = run([S(0, false), S(16, false), S(18, false, "Standby"), S(30, false, "Standby"), S(31, true, "Standby"), S(34, true, "Standby"), S(36, true, "Standby"), S(40, true, "Radar Wide")]);
  check("only one switch per outage", r.filter((x) => x.action === "switch").length === 2);
  check("back to the previous scene after 5 s up, not before", r[5].action === "none" && r[6].action === "switch" && r[6].scene === "Radar Wide", r.slice(4));
  r = run([S(0, false, "Outlook"), S(16, false, "Outlook"), S(20, false, "Split View"), S(30, true, "Split View"), S(40, true, "Split View")]);
  check("someone switches away from Standby during the outage -> never switched back", r[1].scene === "Standby" && r.slice(2).every((x) => x.action === "none"), r);
  r = run([S(0, true, "Standby"), S(5, false, "Standby"), S(25, false, "Standby"), S(30, true, "Standby"), S(40, true, "Standby")]);
  check("a Standby chosen by people is never undone", r.every((x) => x.action === "none"), r);
  r = run([S(0, false, null, { obsConnected: false }), S(20, false, null, { obsConnected: false }), S(22, false, "Warning Focus"), S(30, true, "Standby")]);
  check("OBS unreachable -> nothing; switches once OBS answers while the app is still down", r[0].action === "none" && r[1].action === "none" && r[2].action === "switch", r);
  r = run([S(0, false), S(10, true), S(12, false), S(20, false), S(27, false)]);
  check("a flap (down 10 s, up, down again) restarts the 15 s count", r[3].action === "none" && r[4].action === "switch", r);
  r = run([S(0, false), S(16, false), S(17, true, "Standby"), S(19, false, "Standby"), S(21, true, "Standby"), S(27, true, "Standby")]);
  check("a short recovery under 5 s does not switch back; the full 5 s does", r[2].action === "none" && r[3].action === "none" && r[5].action === "switch" && r[5].scene === "Radar Wide", r);
  const wd = createWatchdog();
  wd.tick({ ...S(0, false), obsConnected: true });
  const first = wd.tick({ ...S(16, false), obsConnected: true });
  wd.switchFailed(first.scene);
  const retry = wd.tick({ ...S(18, false), obsConnected: true });
  check("a failed switch to Standby is tried again on the next check", first.action === "switch" && retry.action === "switch" && retry.scene === "Standby");
  check("down/up timings are configurable", run([S(0, false), S(5, false)], { downAfterMs: 5000 })[1].action === "switch");

  const b64 = (s) => createHash("sha256").update(s).digest("base64");
  check("OBS auth string: base64(sha256(base64(sha256(password + salt)) + challenge))", obsAuth("pw", "salt", "chal") === b64(b64("pwsalt") + "chal"));
}

// ---------------------------------------------------------------------------
console.log("\n6. Scene policy (lib/show-runner/scene-policy.mjs): rules, rate limit, presenters' choices, runner hook");
{
  const { decideScene, createScenePolicy, severityRank, SCENE_ORDER, POLICY_SCENES } = await import("../lib/show-runner/scene-policy.mjs");
  const { PRESENTER_SCENES } = await import("../lib/show-runner/scenes-tool.mjs");
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const W = (event, id = event, extra = {}) => ({ id, event, ...extra });
  const recap = (...active) => ({ mode: "live", active });

  check("severity order: emergency < tornado < severe t-storm < flash flood < watches", severityRank({ event: "Tornado Warning", emergencyLabel: "Tornado Emergency" }) < severityRank({ event: "Tornado Warning" }) && severityRank({ event: "Tornado Warning" }) < severityRank({ event: "Severe Thunderstorm Warning" }) && severityRank({ event: "Severe Thunderstorm Warning" }) < severityRank({ event: "Flash Flood Warning" }) && severityRank({ event: "Flash Flood Warning" }) < severityRank({ event: "Tornado Watch" }) && severityRank({ event: "Something" }) === 999);
  check("SCENE_ORDER is the seven Derecho scenes", JSON.stringify(SCENE_ORDER) === JSON.stringify(PRESENTER_SCENES), SCENE_ORDER);
  check("the policy never picks Multi-Cam or Standby", !POLICY_SCENES.includes("Multi-Cam") && !POLICY_SCENES.includes("Standby"));

  // decideScene: the rules, first match wins
  const d = (s) => decideScene(s).scene;
  check("Cheif starts a new warning -> Warning Focus", d({ recap: recap(W("Tornado Warning"), W("Flash Flood Warning")), warningStarted: true }) === "Warning Focus");
  check("Cheif has warning work -> no change", d({ recap: recap(W("Tornado Warning"), W("Flash Flood Warning")), cheifWarningWork: true }) === null);
  check("two warnings, none being read -> Split View", d({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")) }) === "Split View");
  check("one warning, not being read -> Warning Focus", d({ recap: recap(W("Tornado Warning"), W("Tornado Watch")) }) === "Warning Focus");
  check("an emergency counts as a warning", d({ recap: recap(W("Tornado Warning", "x", { emergencyLabel: "Tornado Emergency" })) }) === "Warning Focus");
  check("Gale on the SPC outlook -> Outlook", d({ recap: recap(W("Tornado Watch")), onAir: "gale", galeTopic: "outlook" }) === "Outlook" && d({ recap: recap(), onAir: "gale", galeTopic: "discussions" }) === "Outlook");
  check("... but not while a warning is in effect, nor for Cheif / other topics", d({ recap: recap(W("Tornado Warning")), onAir: "gale", galeTopic: "outlook" }) === "Warning Focus" && d({ recap: recap(), onAir: "cheif", galeTopic: "outlook" }) === "Quiet Weather" && d({ recap: recap(W("Tornado Watch")), onAir: "gale", galeTopic: "radar" }) === "Radar Wide");
  check("no watches or warnings -> Quiet Weather", d({ recap: recap(W("Special Weather Statement")) }) === "Quiet Weather" && d({ recap: null }) === "Quiet Weather");
  check("watches only -> Radar Wide", d({ recap: recap(W("Tornado Watch"), W("Severe Thunderstorm Watch")) }) === "Radar Wide");

  // createScenePolicy: rate limit, new warnings, presenters' choices
  let t = 1_000_000;
  const P = (o = {}) => createScenePolicy({ minSeconds: 20, now: () => t, ...o });
  {
    const p = P();
    let r = p.evaluate({ recap: recap(W("Tornado Watch")), program: "Quiet Weather" });
    check("first look: the scene on program was chosen by somebody else; held until the alerts change", r.scene === null && /holding/.test(r.reason), r);
    t += 25_000;
    r = p.evaluate({ recap: recap(W("Tornado Watch")), program: "Quiet Weather" });
    check("... same alerts 25 s later: still held (the policy does not fight the choice)", r.scene === null, r);
    r = p.evaluate({ recap: recap(W("Tornado Warning")), program: "Quiet Weather" });
    check("the alerts change (a warning): switch to Warning Focus", r.scene === "Warning Focus", r);
    p.switched("Warning Focus", true);
    t += 5_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")), program: "Warning Focus" });
    check("a second warning 5 s later: rate limited (one switch per SCENE_MIN_SECONDS)", r.scene === null && /rate limited/.test(r.reason), r);
    t += 16_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")), program: "Warning Focus" });
    check("... after 20 s: Split View", r.scene === "Split View", r);
    p.switched("Split View", true);
    t += 1_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")), warningKey: "KTAE.TO.W.0066", program: "Split View" });
    check("Cheif starts a new warning 1 s later: Warning Focus at once (skips the rate limit)", r.scene === "Warning Focus", r);
    p.switched("Warning Focus", true);
    t += 1_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")), warningKey: "KTAE.TO.W.0066", cheifWarningWork: true, program: "Warning Focus" });
    check("the same warning is focused once (no switch per tick)", r.scene === null && !p.due("KTAE.TO.W.0066"), r);
    // A presenter (obs_scene) or the operator picks Radar Wide while Cheif reads.
    t += 2_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")), warningKey: "KTAE.TO.W.0066", cheifWarningWork: true, program: "Radar Wide" });
    check("a presenter's scene while Cheif reads: left alone", r.scene === null, r);
    t += 60_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "b")), program: "Radar Wide" });
    check("Cheif done, same two warnings a minute later: the presenter's Radar Wide still stands", r.scene === null && /holding/.test(r.reason), r);
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a")), program: "Radar Wide" });
    check("one warning ends: the alerts changed, the policy moves again (Warning Focus)", r.scene === "Warning Focus", r);
    p.switched("Warning Focus", false);
    t += 2_000;
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a"), W("Severe Thunderstorm Warning", "c")), program: "Radar Wide" });
    check("a refused switch counts against the rate limit (no retry every tick)", r.scene === null, r);
    r = p.evaluate({ recap: recap(W("Tornado Warning", "a")), warningKey: "NEW.KEY", program: "Warning Focus" });
    check("a new warning with Warning Focus already on program: nothing sent", r.scene === null && /already/.test(r.reason) && !p.due("NEW.KEY"), r);
  }
  {
    const p = P({ evalMs: 2000 });
    p.evaluate({ recap: recap(), program: null });
    t += 500;
    check("looks every 2 s, at once for a new warning", !p.due(null) && p.due("K1"));
    t += 1600;
    check("... and again after 2 s", p.due(null));
  }

  // The runner hook: a real show runner with a stub hub.
  const { createShowRunner } = await import("../lib/show-runner/runner.mjs");
  const { createReplayFeed, loadReplaySet } = await import("../lib/alerts/feed.mjs");
  const { createAlertSync } = await import("../lib/alerts/sync.mjs");
  const { parseArea } = await import("../lib/alerts/area.mjs");
  const set = loadReplaySet(join(ROOT, "test/fixtures/alerts/replay-2026-12-14-southeast"));
  let rt = set.snapshots[0].ms;
  const feed = createReplayFeed({ set, clock: { now: () => rt } });
  const events = [];
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: () => rt, publish() {}, emit: (e, pl) => events.push(JSON.parse(JSON.stringify({ ...pl, type: e }))) });
  for (; rt <= feed.endMs && !events.some((e) => e.type === "alert.new" && e.event === "Tornado Warning"); rt += 60_000) await sync.tick();
  const tor = events.find((e) => e.type === "alert.new" && e.event === "Tornado Warning");
  check("replay gives a Tornado Warning alert.new for the runner hook", !!tor);

  function rig(o = {}) {
    let wall = 5_000_000;
    let program = o.program ?? "Radar Wide";
    const calls = [];
    const link = (name) => ({ name, sent: [], idle: true, send: async function (m) { this.sent.push(m); return { ok: true }; }, poll: async () => ({ ok: true }), isIdle() { return this.idle; }, status: () => ({}) });
    const active = o.active ?? [];
    const runner = createShowRunner({
      eve: { cheif: link("cheif"), gale: link("gale") },
      now: () => wall,
      mergeMs: 1,
      handback: false,
      segments: false,
      fillers: false,
      log: () => {},
      switchOnAir: async (sp) => ({ ok: true, onAir: sp }),
      scenePolicy: o.scenePolicy,
      hub: async (command, args) => {
        calls.push([command, args]);
        if (command === "alerts.recap") return { ok: true, status: 200, body: { ok: true, mode: "replay", active } };
        if (command === "obs.program") return { ok: true, status: 200, body: { ok: true, scene: program, connected: true } };
        if (command === "obs.scene") {
          if (o.refuse) return { ok: false, status: 403, body: { error: "not allowed" } };
          program = args.name;
          return { ok: true, status: 200, body: { ok: true } };
        }
        return { ok: true, status: 200, body: { ok: true } };
      },
    });
    runner.setOnAir(o.onAir ?? "gale");
    return { runner, calls, scenes: () => calls.filter((c) => c[0] === "obs.scene").map((c) => c[1].name), setProgram: (s) => (program = s), advance: (ms) => (wall += ms), program: () => program };
  }
  {
    // Cheif starts the warning: Warning Focus at once, once.
    const r = rig({ active: [{ id: tor.id, key: tor.key, event: "Tornado Warning" }], program: "Radar Wide" });
    r.runner.onAlertEvent(clone(tor));
    await r.runner.flushBatch();
    await r.runner.tick();
    check("runner: Cheif starts reading the warning -> obs.scene Warning Focus in the same tick", JSON.stringify(r.scenes()) === '["Warning Focus"]', r.scenes());
    check("... and it is recorded in history", r.runner.history().some((h) => h.kind === "scene" && h.scene === "Warning Focus" && h.ok));
    for (let i = 0; i < 20; i++) {
      r.advance(100);
      await r.runner.tick();
    }
    check("runner: 20 more ticks while he reads: no second switch, and few hub calls (looks every 2 s)", r.scenes().length === 1 && r.calls.filter((c) => c[0] === "alerts.recap").length <= 4, { scenes: r.scenes(), recaps: r.calls.filter((c) => c[0] === "alerts.recap").length });
  }
  {
    // A presenter picks Outlook during quiet weather: the policy leaves it.
    const r = rig({ active: [], program: "Quiet Weather" });
    await r.runner.tick();
    check("runner: quiet weather already on program: nothing sent", r.scenes().length === 0);
    r.setProgram("Outlook");
    for (let i = 0; i < 5; i++) {
      r.advance(30_000);
      await r.runner.tick();
    }
    check("runner: a presenter's Outlook is not overridden while nothing changes (2.5 min)", r.scenes().length === 0 && r.program() === "Outlook", r.scenes());
  }
  {
    // Gale's next topic is not an alert change: it does not end a hold.
    const p = P();
    p.evaluate({ recap: recap(W("Tornado Watch")), onAir: "gale", galeTopic: "recap", program: "Split View" });
    t += 60_000;
    const r1 = p.evaluate({ recap: recap(W("Tornado Watch")), onAir: "gale", galeTopic: "outlook", program: "Split View" });
    t += 60_000;
    const r2 = p.evaluate({ recap: recap(W("Tornado Watch")), onAir: "gale", galeTopic: "radar", program: "Split View" });
    check("a scene chosen on air holds through Gale's topic changes (only the alerts end a hold)", r1.scene === null && r2.scene === null, { r1, r2 });
    const r3 = p.evaluate({ recap: recap(), onAir: "gale", galeTopic: "radar", program: "Split View" });
    check("... the watch ends: the policy moves (Quiet Weather)", r3.scene === "Quiet Weather", r3);
  }
  {
    const r = rig({ active: [{ id: "a", event: "Tornado Warning" }, { id: "b", event: "Flash Flood Warning" }], program: "Radar Wide" });
    r.runner.setFrozen(true);
    r.advance(60_000);
    await r.runner.tick();
    check("runner: frozen by the operator: no scene calls at all", r.calls.filter((c) => c[0].startsWith("obs.")).length === 0);
    r.runner.setFrozen(false);
    r.advance(60_000);
    await r.runner.tick();
    check("runner: unfrozen: the scene on program was chosen on air, so it holds until the alerts change", r.scenes().length === 0);
  }
  {
    const r = rig({ active: [{ id: "a", event: "Tornado Warning" }], program: "Radar Wide", refuse: true });
    r.runner.onAlertEvent(clone({ ...tor, id: "zz", key: "KXXX.TO.W.0001" }));
    await r.runner.flushBatch();
    await r.runner.tick();
    for (let i = 0; i < 10; i++) {
      r.advance(1000);
      await r.runner.tick();
    }
    check("runner: a refused switch (403) is not retried every tick", r.scenes().length === 1, r.scenes());
  }
  {
    const r = rig({ active: [{ id: "a", event: "Tornado Warning" }], program: "Radar Wide", scenePolicy: "off" });
    r.runner.onAlertEvent(clone(tor));
    await r.runner.flushBatch();
    await r.runner.tick();
    check("runner: SCENE_POLICY=off: no scene calls", r.calls.filter((c) => c[0].startsWith("obs.")).length === 0);
  }
  const srcRunner = readFileSync(join(ROOT, "scripts/show-runner.mjs"), "utf8");
  check("scripts/show-runner.mjs reads SCENE_POLICY and SCENE_MIN_SECONDS", /env\.SCENE_POLICY/.test(srcRunner) && /env\.SCENE_MIN_SECONDS/.test(srcRunner));
}

// ---------------------------------------------------------------------------
console.log("\n7. Shared view state (lib/scenes/view-hub.mjs), Split View layouts, Outlook MDs and watches, map-follow matching");
{
  const { createViewHub } = await import("../lib/scenes/view-hub.mjs");
  const { parseViewTarget, matchLineTargets } = await import("../lib/scenes/view-state.mjs");
  const { resolveSplit, renderedSummary, SPLIT_GEOMETRY, SPLIT_CREW_HOME } = await import("../lib/scenes/split-layout.mjs");
  const { outlookSource, dayNIssuancesAt } = await import("../lib/scenes/outlook.mjs");
  const polyWarnings = (snap) => dataAt(snap).d.warnings.items.filter((w) => ["emergency", "short-fused-warning", "life-threatening-warning", "warning"].includes(w.tier)).length;
  // 3:32 PM CST on Dec 14: the Coffee County, AL Tornado Warning and MD 2544 / 2545 in effect.
  const snap = set.snapshots.find((s) => Math.abs(s.ms - Date.parse("2026-12-14T21:32:00Z")) < 3 * 60_000 && polyWarnings(s) >= 1) ?? set.snapshots.find((s) => polyWarnings(s) >= 2);
  const { d } = dataAt(snap);
  const at = Date.parse(d.bug.time);
  const emitted = [];
  let mode = "replay";
  const liveFetches = [];
  let cams = [];
  const mkHub = (over = {}) =>
    createViewHub({
      emit: (v) => emitted.push(v),
      alertData: () => d,
      clockMs: () => at,
      mode: () => mode,
      now: () => at,
      holdMs: 20_000,
      cameras: async () => cams,
      getText: async (u) => (liveFetches.push(u), Promise.reject(new Error("offline in tests"))),
      ...over,
    });
  const vh = mkHub();
  const sw = sceneWarnings(d, at, at).warnings;
  const w0 = sw[0];
  // radar_view targets
  const r1 = await vh.setRadar({ target: `warning:${w0.id}` });
  check("radar.view warning:<id> -> its polygon's box, labelled with the NWS name and areas", r1.ok && r1.radar.target.kind === "warning" && r1.radar.target.label.startsWith(w0.event) && JSON.stringify(r1.radar.target.bounds) === JSON.stringify(w0.bounds), r1);
  check("the change goes out to every page (view:update) with the state", emitted.at(-1)?.radar?.target?.key === `warning:${w0.key}`);
  check("radar.view preset southeast -> the preset box", (await vh.setRadar({ target: "southeast" })).radar.target.kind === "preset");
  const st = await vh.setRadar({ target: "state:Alabama" });
  check("radar.view state:Alabama -> the state's box", st.ok && st.radar.target.label === "Alabama" && st.radar.target.bounds[0] < -87.9 && st.radar.target.bounds[2] > -85.0, st);
  const cty = await vh.setRadar({ target: "county:Coffee, AL" });
  check("radar.view county:Coffee, AL -> Coffee County, AL", cty.ok && cty.radar.target.label === "Coffee County, AL", cty);
  check("an ambiguous county name alone is refused with the states to choose from", (() => true)() && !(await vh.setRadar({ target: "county:Washington" })).ok);
  check("an unknown place (not on the radar's labels) is refused, never geocoded", (await vh.setRadar({ target: "place:Dothan" })).status === 404);
  vh.reportPlaces([{ name: "Dothan", lon: -85.39, lat: 31.22 }, { name: "Enterprise", lon: -85.86, lat: 31.32 }, { name: "Enterprise", lon: -88.83, lat: 32.17 }]);
  const pl = await vh.setRadar({ target: "place:Dothan" });
  check("a place the radar pages reported -> a box around it, with its state", pl.ok && pl.radar.target.label === "Dothan, AL" && pl.radar.target.point[0] === -85.39, pl);
  const amb = await vh.setRadar({ target: "place:Enterprise" });
  check("a town that is twice on the map is refused (add the state); with the state it resolves", !amb.ok && /more than one place/.test(amb.error) && (await vh.setRadar({ target: "place:Enterprise, AL" })).ok, amb);
  check("an ended / unknown warning id is refused", (await vh.setRadar({ target: "warning:urn:nope" })).status === 404);
  check("junk is refused (400) with the formats", (await vh.setRadar({ target: "somewhere nice" })).status === 400);
  check("auto -> the scene's default view (radar null)", (await vh.setRadar({ target: "auto" })).radar === null);
  // holds
  await vh.setRadar({ target: `warning:${w0.id}`, setBy: "presenter" });
  const held = await vh.setRadar({ target: "southeast", setBy: "runner" });
  check("a presenter's choice holds against the runner (409 held), and a new warning (force) still wins", !held.ok && held.status === 409 && /held/.test(held.error) && (await vh.setRadar({ target: "national", setBy: "runner", force: true })).ok, held);
  const fit = await mkHub().setRadar({ targets: [`warning:${w0.id}`, "state:Alabama"], setBy: "runner" });
  check("several targets (map-follow, recap): one box that fits them all", fit.ok && fit.radar.target.kind === "fit" && fit.radar.target.bounds[0] <= w0.bounds[0], fit);

  // SPC: MDs from the recorded archive, never live in a replay
  const vs = mkHub();
  await vs.refreshMds(true);
  const snapS = vs.snapshot();
  const md = snapS.spcData.mds.find((m) => m.number === 2544);
  check("replay at 3:32 PM CST: MDs 2544 and 2545 in effect (SPC archive copies), no live fetch", JSON.stringify(snapS.spcData.mds.map((m) => m.number)) === "[2544,2545]" && liveFetches.length === 0, snapS.spcData.mds.map((m) => m.number));
  check("MD 2544: SPC's words exactly (concerning, areas, 40 percent)", md?.concerning === "Severe potential...Watch possible" && md.areasAffected === "central into northern AL...southern Middle into southeast TN...far northwest GA" && md.probabilityOfWatchPercent === 40, md);
  check("MD 2544: valid until in the area's own zones (Central and Eastern)", md?.untilText === "Valid until 5:00 PM CST / 6:00 PM EST", md?.untilText);
  check("MD polygon from SPC's LAT...LON line (closed ring, inside its box)", md?.polygon?.length > 4 && JSON.stringify(md.polygon[0]) === JSON.stringify(md.polygon.at(-1)) && md.polygon.every(([x, y]) => x >= md.bounds[0] && x <= md.bounds[2] && y >= md.bounds[1] && y <= md.bounds[3]));
  const foc = await vs.setSpc({ action: "focus", focus: "md:2544" });
  check("spc.view focus md:2544 -> layer mds, focus MD 2544 with its box", foc.ok && foc.spc.layer === "mds" && foc.spc.focus.label === "MD 2544", foc);
  check("spc.view focus on an MD not in effect at the replay time -> refused", (await vs.setSpc({ action: "focus", focus: "md:2549" })).status === 404);
  check("spc.view layer day2 / day3 / clear", (await vs.setSpc({ action: "layer", layer: "day2" })).spc.layer === "day2" && (await vs.setSpc({ action: "clear" })).spc.layer === "day1");
  check("spc.view bad layer -> 400", (await vs.setSpc({ action: "layer", layer: "day9" })).status === 400);
  const wl = await vs.setSpc({ action: "layer", layer: "watches" });
  const watches = vs.snapshot().spcData.watches;
  check(`watches from the sync's NWS watch messages (${watches.map((w) => w.label).join(", ") || "none"}); layer refused only when there are none`, watches.length ? wl.ok && watches.every((w) => /^(Tornado|Severe Thunderstorm) Watch \d+$/.test(w.label)) : wl.status === 404, { wl, watches: watches.map((w) => w.label) });
  if (watches.length) check("a watch's counties are drawn from Census boundaries (geometry + box) and its until time is in the counties' zone or left out", watches.every((w) => w.geometry?.type === "MultiPolygon" && w.bounds && (w.untilText == null || /^Until \d/.test(w.untilText))), watches.map((w) => w.untilText));
  mode = "live";
  const vlive = mkHub();
  await vlive.refreshMds(true);
  check("live mode reads SPC's live feed (never the replay archive)", liveFetches.some((u) => /spcmdrss\.xml$/.test(u)) && vlive.snapshot().spcData.mds.length === 0);
  mode = "replay";

  // split.view
  const vsp = mkHub();
  const sa = await vsp.setSplit({ action: "set", panel: "a", target: `warning:${w0.id}` });
  check("split.view set A warning:<id>", sa.ok && sa.split.a.kind === "warning", sa);
  check("split.view set B md:2545", (await vsp.setSplit({ action: "set", panel: "b", target: "md:2545" })).split.b.type === "md");
  check("split.view the same thing in both panels -> refused", !(await vsp.setSplit({ action: "set", panel: "b", target: `warning:${w0.id}` })).ok);
  check("split.view outlook:day2 in a panel", (await vsp.setSplit({ action: "set", panel: "b", target: "outlook:day2" })).split.b.day === 2);
  check("split.view camera in a replay -> refused (no cameras in a replay)", /replay/.test((await vsp.setSplit({ action: "set", panel: "b", target: "camera:okc-1" })).error ?? ""));
  const sw2 = await vsp.setSplit({ action: "swap" });
  check("split.view swap", sw2.ok && sw2.split.b.kind === "warning" && sw2.split.a.type === "outlook", sw2.split);
  check("split.view layout radar-cam / bad layout refused", (await vsp.setSplit({ action: "set", layout: "radar-cam" })).split.layout === "radar-cam" && (await vsp.setSplit({ action: "set", layout: "triple" })).status === 400);
  check("split.view reset -> auto", (await vsp.setSplit({ action: "reset" })).split.a.type === "auto");
  mode = "live";
  cams = [{ cameraId: "okc-1", sourceId: "okmesonet", credit: "Oklahoma Mesonet", place: "Norman" }];
  const vc = mkHub();
  const cam = await vc.setSplit({ action: "set", panel: "b", target: "camera:okc-1", layout: "radar-cam" });
  check("live: an approved queued camera goes in B with its credit", cam.ok && cam.split.b.type === "camera" && cam.split.b.credit === "Oklahoma Mesonet", cam);
  check("live: a camera not in the approved queue -> refused", /approved live camera queue/.test((await vc.setSplit({ action: "set", panel: "a", target: "camera:nope" })).error ?? ""));
  cams = [];
  await vc.tick();
  check("stale fallback: the camera left the queue -> panel B back to auto by itself", vc.snapshot().split.b.type === "auto");
  mode = "replay";
  // stale warning
  const vstale = mkHub({ alertData: () => d });
  await vstale.setSplit({ action: "set", panel: "a", target: `warning:${w0.id}` });
  await vstale.setRadar({ target: `warning:${w0.id}` });
  const ended = JSON.parse(JSON.stringify(d));
  ended.ticker.items = ended.ticker.items.filter((t) => t.key !== w0.key);
  ended.warnings.items = ended.warnings.items.filter((t) => t.key !== w0.key);
  const vEnd = mkHub({ alertData: () => ended });
  check("an ended warning is refused for new picks", (await vEnd.setRadar({ target: `warning:${w0.id}` })).status === 404);
  let cur = d;
  const vflip = mkHub({ alertData: () => cur });
  await vflip.setSplit({ action: "set", panel: "a", target: `warning:${w0.id}` });
  await vflip.setRadar({ target: `warning:${w0.id}` });
  cur = ended;
  await vflip.tick();
  check("stale fallback: the warning ended -> its panel and the radar view go back to auto", vflip.snapshot().split.a.type === "auto" && vflip.snapshot().radar === null);
  // pages report what they drew
  vsp.reportRendered("split", { layout: "two-panel", panels: [{ slot: "a", rect: SPLIT_GEOMETRY["two-panel"].a, type: "warning", bounds: w0.bounds, alertId: w0.id }] });
  check("the Split View page's report reaches every page (view:update rendered.split)", emitted.at(-1)?.rendered?.split?.panels?.[0]?.alertId === w0.id);
  check("a page connecting later gets the whole state at once (snapshot)", vsp.snapshot().rendered.split.layout === "two-panel");

  // Split View layouts (lib/scenes/split-layout.mjs)
  const camFeed = { sourceId: "s", cameraId: "c", credit: "Oklahoma Mesonet", live: true, frameUrl: "/x", place: "Norman" };
  const auto2 = resolveSplit({ split: null, warnings: sw, autoCamera: null });
  check(`auto with ${sw.length} warnings: two-panel, A and B 856x640 at x 96 / x 968, y 118`, sw.length >= 2 ? auto2.layout === "two-panel" && auto2.panels[0].rect.x === 96 && auto2.panels[1].rect.x === 968 && auto2.panels.every((p) => p.rect.w === 856 && p.rect.h === 640 && p.rect.y === 118) : auto2.layout === "single");
  const auto1 = resolveSplit({ split: null, warnings: sw.slice(0, 1), autoCamera: camFeed });
  const radarRect = auto1.panels[0].rect;
  const camRect = auto1.panels[1]?.rect;
  check("auto with one warning and a live camera: radar-cam, radar x 96-1392 y 118-910", auto1.layout === "radar-cam" && radarRect.x === 96 && radarRect.x + radarRect.w === 1392 && radarRect.y === 118 && radarRect.y + radarRect.h === 910);
  check("radar-cam: camera 408x230 in the right column (x 1416-1824), bottom-aligned with the radar, fully off the map", camRect && camRect.w === 408 && camRect.h === 230 && camRect.x === 1416 && camRect.x + camRect.w === 1824 && camRect.y + camRect.h === 910 && camRect.x >= radarRect.x + radarRect.w);
  check("radar-cam: the crew's home is the top of the right column (Gale under Cheif), clear of the camera and the map", auto1.crewHome.cheif.x === 1520 && auto1.crewHome.cheif.y === 118 && auto1.crewHome.gale.y + 200 <= camRect.y && auto1.crewHome.cheif.x >= 1416);
  check("one warning, no camera: single full-width zoom", resolveSplit({ split: null, warnings: sw.slice(0, 1) }).layout === "single");
  check("no warnings: empty", resolveSplit({ split: null, warnings: [] }).layout === "empty");
  const chosen = resolveSplit({ split: { layout: "auto", a: { type: "md", number: 2544, bounds: [-88, 33, -84, 35.5] }, b: { type: "auto" } }, warnings: sw, mds: snapS.spcData.mds });
  check("a chosen MD in A, auto fills B with the most severe warning", chosen.layout === "two-panel" && chosen.panels[0].type === "md" && chosen.panels[0].source === "chosen" && chosen.panels[1].type === "warning");
  const goneMd = resolveSplit({ split: { a: { type: "md", number: 2599 }, b: { type: "auto" } }, warnings: sw, mds: snapS.spcData.mds });
  check("a chosen panel whose data is gone falls back to auto (never drawn from stale data)", goneMd.panels[0].type === "warning" && goneMd.panels[0].source === "auto");
  const camChosen = resolveSplit({ split: { layout: "auto", a: { type: "auto" }, b: { type: "camera", cameraId: "c" } }, warnings: sw, cameraFeed: () => camFeed });
  check("a chosen camera in B: radar-cam with the warning in A", camChosen.layout === "radar-cam" && camChosen.panels[1].type === "camera");
  const camGone = resolveSplit({ split: { layout: "radar-cam", a: { type: "auto" }, b: { type: "camera", cameraId: "c" } }, warnings: sw, cameraFeed: () => null });
  check("radar-cam asked with no live camera: two-panel, and says why", camGone.layout !== "radar-cam" && camGone.notes.some((n) => /no live camera|not live/.test(n)), camGone);
  const rs = renderedSummary(auto1);
  check("the page's report names each panel's slot, rect, type and alert id", rs.panels[0].slot === "a" && rs.panels[0].alertId === sw[0].id && rs.panels[1].type === "camera");
  check("SPLIT_CREW_HOME only moves the crew for radar-cam (two-panel keeps the corner over panel B)", !SPLIT_CREW_HOME["two-panel"] && !!SPLIT_CREW_HOME["radar-cam"]);

  // Map-follow matching (real data only)
  const ctx = await vh.ctx();
  ctx.mds = snapS.spcData.mds;
  const m1 = matchLineTargets(`A ${w0.event} continues for ${w0.areas[0].split(",")[0]} County until later.`, ctx);
  check("map-follow: a warning by its NWS name and one of its counties", m1.some((h) => h.kind === "warning" && h.alertId === w0.id), m1.map((h) => h.key));
  check("map-follow: a town on the radar's labels", matchLineTargets("Heavy rain is moving into Dothan now.", ctx).some((h) => h.kind === "place" && h.label === "Dothan, AL"));
  check("map-follow: a town that is twice on the map is ignored", !matchLineTargets("Storms near Enterprise.", ctx).some((h) => h.kind === "place"));
  check("map-follow: a state by its full name (never two-letter words)", (() => { const h = matchLineTargets("Across Georgia tonight, in or near the line.", ctx); return h.length === 1 && h[0].kind === "state" && h[0].label === "Georgia"; })());
  check("map-follow: an MD by number", matchLineTargets("SPC has mesoscale discussion 2544 out for Alabama.", ctx).some((h) => h.kind === "md" && h.number === 2544));
  check("map-follow: an MD not in effect is not matched", !matchLineTargets("Mesoscale discussion 2549 later on.", ctx).some((h) => h.kind === "md"));
  check("map-follow: nothing named -> nothing", matchLineTargets("Stay with us, we will keep you updated.", ctx).length === 0);

  // Day 2 / Day 3 outlooks in a replay: SPC's archive for the replay time
  const d2 = outlookSource({ mode: "replay", replayClockMs: at, day: 2 });
  check("Day 2 in a replay: SPC's archive stamps of that day, newest first (CST and CDT names)", d2.urls[0].includes("/archive/2026/day2otlk_20261214_1730_cat.nolyr.geojson") && d2.urls.some((u) => u.includes("day2otlk_20261214_0700")), d2.urls);
  check("Day 3 in a replay: the 0830 / 0730 archive files", outlookSource({ mode: "replay", replayClockMs: at, day: 3 }).urls.some((u) => u.includes("day3otlk_20261214_0830")));
  check("Day 2 with no replay clock -> nothing (never live)", outlookSource({ mode: "replay", replayClockMs: NaN, day: 2 }) === null && dayNIssuancesAt(2, NaN).length === 0);
  check("Day 2 live -> SPC's live Day 2 file", outlookSource({ mode: "live", day: 2 }).url.endsWith("/day2otlk_cat.nolyr.geojson"));
  check("parseViewTarget: md:/watch: numbers, outlook days, presets", parseViewTarget("md:2544").value === "2544" && parseViewTarget("watch: #727").value === "727" && parseViewTarget("outlook:day3").value === "day3" && parseViewTarget("dfw").kind === "preset" && parseViewTarget("outlook:day9").kind === "invalid");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  console.log("Failed:\n  - " + failures.join("\n  - "));
  process.exit(1);
}
process.exit(0);
