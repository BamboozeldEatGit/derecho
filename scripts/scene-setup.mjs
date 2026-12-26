#!/usr/bin/env node
// Derecho scene setup (docs/SCENES.md): puts the app in OBS mode and writes
// the per-scene overlay configs (inputOverlayConfigs, the same entries the
// /inputs page edits) for the Derecho scenes:
//   Split View, Multi-Cam:   radar and camera off on that scene's output
//   Outlook:                 radar and camera off
//   Quiet Weather:           radar off
//   Warning Focus:           radar on with focus "most-severe"
// It goes through the hub exactly like a browser does: it reads the hub's
// state (state:update) and OBS scene list (obs:state), merges the configs,
// and sends the state back (state:update), so every open page adopts it.
//
// Needs: the hub running, OBS connected to the hub, and the operator UI
// (http://localhost:3001) opened at least once since the hub started (the hub
// only holds the state a browser gave it; this script refuses to write over
// the hub's empty default state).
//
// Usage: npm run scenes:setup [-- --dry-run]

import { io } from "socket.io-client";
import { mergeSceneConfigs, sceneOrderProblems, DERECHO_SCENES } from "../lib/scenes/obs-scenes.mjs";

const HUB = process.env.SCENES_HUB_URL || `http://localhost:${process.env.SOCKET_PORT || 3002}`;
const DRY = process.argv.includes("--dry-run");

function fail(msg) {
  console.error(`scene setup: ${msg}`);
  process.exit(1);
}

const socket = io(HUB, { transports: ["websocket"], reconnection: false, timeout: 5000 });
let state = null;
let obs = null;
const timer = setTimeout(() => fail(`no answer from the hub at ${HUB} in 8 s (is it running?)`), 8000);

socket.on("connect_error", (e) => fail(`cannot reach the hub at ${HUB}: ${e.message}`));
socket.on("state:update", (s) => {
  if (state == null) state = s;
  maybeRun();
});
socket.on("obs:state", (s) => {
  obs = s;
  maybeRun();
});

let ran = false;
function maybeRun() {
  if (ran || state == null || obs == null) return;
  ran = true;
  clearTimeout(timer);
  try {
    run();
  } finally {
    setTimeout(() => {
      socket.close();
      process.exit(process.exitCode ?? 0);
    }, 500);
  }
}

function run() {
  if (!obs.connected) fail("the hub is not connected to OBS (Settings -> OBS, or OBS_URL / OBS_PASSWORD)");
  const scenes = obs.scenes ?? [];
  const problems = sceneOrderProblems(scenes);
  console.log("OBS scenes as the app numbers them (/N):");
  scenes.forEach((s, i) => console.log(`  /${i + 1}  ${s.sceneName}`));
  if (problems.length) {
    console.error("The Derecho scene order does not match obs/Derecho.json:");
    for (const p of problems) console.error(`  - ${p}`);
    fail("fix the scene order in OBS (or re-install obs/Derecho.json), then run this again");
  }
  if (!Array.isArray(state?.live) || state.live.length === 0 || !state.previewTabs) {
    fail("the hub has no app state yet: open http://localhost:3001 once (the operator UI), then run this again");
  }
  const radarLive = state.live.some((o) => o.id === "radar" && o.enabled);
  if (!radarLive) console.warn("  note: the radar is not live on the master output; Radar Wide and Warning Focus draw only the radar. Put radar live in /controls (Take) before going on air.");
  const { configs, applied } = mergeSceneConfigs(state.inputOverlayConfigs, scenes);
  for (const a of applied) console.log(`  ${a.scene}: ${a.overlays.join(", ")} (${a.uuid})`);
  const next = { ...state, broadcastMode: "obs", inputOverlayConfigs: configs };
  if (DRY) {
    console.log("--dry-run: nothing sent.");
    return;
  }
  socket.emit("state:update", next);
  socket.emit("config:update", { broadcastMode: "obs" });
  console.log(`Sent: broadcastMode "obs" and ${applied.length} scene configs. Overlay sources:`);
  for (const s of DERECHO_SCENES) if (s.overlayUrl) console.log(`  ${s.name.padEnd(14)} http://localhost:3001${s.overlayUrl}${s.content ? `   content: http://localhost:3001${s.content}` : ""}`);
}
