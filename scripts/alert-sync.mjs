#!/usr/bin/env node
// Derecho alert sync: polls api.weather.gov/alerts/active (or replays a
// recorded snapshot set) and drives the data overlays through the hub.
// See docs/ALERT-SYNC.md.
//
//   npm run alerts:sync                       live (also started by npm run dev)
//   npm run alerts:replay                     the bundled Dec 14 2026 replay set
//   node scripts/alert-sync.mjs --replay DIR [--speed 10] [--loop] [--print]
//
// Env: NWS_USER_AGENT (required for live), ALERT_AREA (CONUS | ALL | "OK,TX"),
// ALERT_POLL_SECONDS (45), ALERT_TIMEZONE (America/Chicago), ALERT_SYNC_HUB_URL
// (http://localhost:3002), ALERT_SYNC_KEY (optional), ALERT_SYNC (off disables),
// ALERT_BOX_SECONDS (5; how long a new alert stays in the box, 0 = 10 minutes).

import { createWeatherClient } from "../lib/weather/http.mjs";
import { parseArea, activeAlertsUrlFor } from "../lib/alerts/area.mjs";
import { createLiveFeed, createReplayFeed, createReplayClock, loadReplaySet } from "../lib/alerts/feed.mjs";
import { createAlertSync } from "../lib/alerts/sync.mjs";
import { connectHub } from "../lib/alerts/hub-link.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : def;
};

const log = (m) => console.log(m);

if ((process.env.ALERT_SYNC || "").toLowerCase() === "off" && !flag("replay")) {
  log("[alerts] ALERT_SYNC=off: alert sync not started");
  // Stay alive quietly so `concurrently` does not treat this as a crash.
  setInterval(() => {}, 1 << 30);
} else {
  const area = parseArea(opt("area", process.env.ALERT_AREA));
  const timeZone = opt("tz", process.env.ALERT_TIMEZONE || "America/Chicago");
  const pollMs = Number(opt("poll", process.env.ALERT_POLL_SECONDS || 45)) * 1000;
  const replayDir = opt("replay", null);
  const print = flag("print");
  const hubUrl = process.env.ALERT_SYNC_HUB_URL || `http://localhost:${process.env.SOCKET_PORT || 3002}`;

  let feed;
  let now = () => Date.now();
  let speed = 1;
  let onTick;
  if (replayDir) {
    const set = loadReplaySet(replayDir);
    speed = Number(opt("speed", process.env.ALERT_REPLAY_SPEED || 1));
    const clock = createReplayClock({ startMs: set.snapshots[0].ms, speed });
    now = clock.now;
    feed = createReplayFeed({ set, clock, source: `replay:${set.manifest.title ?? replayDir}` });
    const loop = flag("loop");
    log(`[alerts] REPLAY ${set.manifest.title ?? replayDir}: ${set.snapshots.length} snapshots, ${set.snapshots[0].t} to ${set.snapshots[set.snapshots.length - 1].t}, speed x${speed}${loop ? ", looping" : ""}`);
    onTick = async () => {
      if (!feed.done()) return true;
      if (!loop) {
        log("[alerts] replay finished; the last snapshot stays published. Ctrl+C to exit.");
        return false;
      }
      log("[alerts] replay looping from the start");
      clock.restart();
      feed.reset();
      sync.reset();
      return true;
    };
  } else {
    const client = createWeatherClient();
    const url = activeAlertsUrlFor(area);
    feed = createLiveFeed({ client, url });
    log(`[alerts] LIVE ${url} every ~${pollMs / 1000}s (area ${area.name})`);
  }

  const hub = connectHub({ url: hubUrl, key: process.env.ALERT_SYNC_KEY || null, log });

  const sync = createAlertSync({
    feed,
    area,
    now,
    speed,
    pollMs,
    timeZone,
    alertBoxSeconds: process.env.ALERT_BOX_SECONDS != null && process.env.ALERT_BOX_SECONDS !== "" ? Number(process.env.ALERT_BOX_SECONDS) : undefined,
    onTick,
    log,
    publish(data) {
      hub.publish(data);
      const s = data.status;
      const counts = data.counter.items.map((i) => `${i.count} ${i.label}`).join(", ") || (data.counter.totals ? "no alerts" : "no data");
      log(`[alerts] ${data.mode} ${data.bug.label} ${data.bug.zone} | ${s.state}${s.error ? ` (${s.error})` : ""} | ${counts} | ticker ${data.ticker.items.length} | box ${data.box.queue.length}`);
      if (print) console.log(JSON.stringify(data, null, 2));
    },
    emit(event, payload) {
      if (event === "alert.known") {
        hub.emitKnown?.(payload);
        return;
      }
      if (event === "alert.update") {
        hub.emitUpdate(payload);
        return;
      }
      if (event === "alert.end") {
        hub.emitEnd(payload);
        log(`[alerts] alert.end (${payload.kind}, ${payload.reason}): ${payload.event} - ${(payload.endedAreas ?? []).join("; ")}${payload.mode === "replay" ? " (replay)" : ""}`);
        return;
      }
      hub.emitAlert(payload);
      log(`[alerts] ${event}: ${payload.emergencyLabel ?? payload.event} - ${payload.place ?? ""} ${payload.untilLabel ?? ""}${payload.box ? " [box]" : ""}${payload.mode === "replay" ? " (replay)" : ""}`);
    },
  });
  sync.start();

  const shutdown = () => {
    sync.stop();
    hub.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
