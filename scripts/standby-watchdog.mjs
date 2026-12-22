#!/usr/bin/env node
// Auto Standby (docs/SCENES.md): its own process, beside the app and the hub.
// Every STANDBY_CHECK_MS it asks the app (GET /api/health on Next.js) and the
// hub (its Socket.io handshake); if either has not answered for
// STANDBY_DOWN_SECONDS (15) it switches OBS to "Standby", and when both answer
// again for STANDBY_UP_SECONDS (5) it switches back to the scene it left.
// It talks to OBS directly (obs-websocket, OBS_URL / OBS_PASSWORD), so it
// works while the hub is down. It never fights scene changes made by people or
// presenters (lib/scenes/watchdog.mjs).
//
// Usage: npm run standby:watchdog        STANDBY_WATCHDOG=off to idle

import { createWatchdog } from "../lib/scenes/watchdog.mjs";
import { createObsClient } from "../lib/scenes/obs-ws.mjs";

const env = process.env;
const APP_URL = (env.STANDBY_APP_URL || "http://localhost:3001").replace(/\/+$/, "");
const HUB_URL = (env.STANDBY_HUB_URL || `http://localhost:${env.SOCKET_PORT || 3002}`).replace(/\/+$/, "");
const OBS_URL = env.OBS_URL || "ws://localhost:4455";
const OBS_PASSWORD = env.OBS_PASSWORD || "";
const STANDBY_SCENE = env.STANDBY_SCENE || "Standby";
const CHECK_MS = Math.max(1000, Number(env.STANDBY_CHECK_MS) || 2000);
const DOWN_MS = Math.max(5, Number(env.STANDBY_DOWN_SECONDS) || 15) * 1000;
const UP_MS = Math.max(1, Number(env.STANDBY_UP_SECONDS) || 5) * 1000;

const log = (...a) => console.log(`[standby ${new Date().toISOString()}]`, ...a);

if (String(env.STANDBY_WATCHDOG || "").toLowerCase() === "off") {
  log("STANDBY_WATCHDOG=off: not watching.");
  setInterval(() => {}, 1 << 30);
} else {
  run();
}

async function reachable(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000), cache: "no-store" });
    return r.ok;
  } catch {
    return false;
  }
}

async function run() {
  const wd = createWatchdog({ standbyScene: STANDBY_SCENE, downAfterMs: DOWN_MS, upAfterMs: UP_MS });
  let obs = null;
  let lastUp = null;
  log(`watching ${APP_URL}/api/health and ${HUB_URL}; OBS ${OBS_URL}; Standby after ${DOWN_MS / 1000} s down`);
  for (;;) {
    const [app, hub] = await Promise.all([reachable(`${APP_URL}/api/health`), reachable(`${HUB_URL}/socket.io/?EIO=4&transport=polling`)]);
    const appUp = app && hub;
    if (appUp !== lastUp) {
      log(appUp ? "app and hub reachable" : `unreachable: ${[!app && "app", !hub && "hub"].filter(Boolean).join(", ")}`);
      lastUp = appUp;
    }
    let programScene = null;
    try {
      if (!obs || !obs.connected) {
        obs?.close();
        obs = createObsClient(OBS_URL, OBS_PASSWORD);
        await obs.connect();
        log("connected to OBS");
      }
      programScene = await obs.programScene();
    } catch (e) {
      if (obs?.connected === false) obs = null;
      programScene = null;
      if (e?.message) log(`OBS: ${e.message}`);
    }
    const r = wd.tick({ now: Date.now(), appUp, obsConnected: !!programScene, programScene });
    if (r.action === "switch") {
      try {
        await obs.setProgramScene(r.scene);
        log(`switched OBS to "${r.scene}" (${r.reason})`);
      } catch (e) {
        log(`could not switch to "${r.scene}": ${e?.message ?? e}`);
        wd.switchFailed(r.scene);
      }
    }
    await new Promise((res) => setTimeout(res, CHECK_MS));
  }
}
