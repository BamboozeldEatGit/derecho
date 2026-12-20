// Alert feeds for the sync: the live api.weather.gov poll and the replay of a
// recorded snapshot set. Both answer fetch() with the same shape:
//   { status: 200, features, updated, fetchedAt, source, maxAgeSeconds }
//   { status: 304, fetchedAt, source, maxAgeSeconds }      nothing changed
// and throw on failure (the sync turns that into stale status).
//
// Replay set format (a folder):
//   manifest.json   { format: "derecho-alert-replay/1", title, source, notes,
//                     area, end, snapshots: [{ t: ISO time, ids: [alert ids] }] }
//   alerts.json.gz  gzipped JSON object { [alert id]: GeoJSON feature }
// Each snapshot is the /alerts/active body at time t: the features with those
// ids, in that order. Features are stored once, and a poll identical to the one
// before is not stored again (it holds until the next change; `end` is the time
// of the last poll), so a long recording stays small.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { WeatherError } from "../weather/http.mjs";

export const REPLAY_FORMAT = "derecho-alert-replay/1";

/**
 * Live feed: conditional GETs of /alerts/active through the shared weather client.
 * @param {{ client: any, url: string }} o
 */
export function createLiveFeed({ client, url }) {
  let etag = null;
  let lastModified = null;
  return {
    mode: "live",
    source: url,
    async fetch() {
      const r = await client.getConditional(url, { etag, lastModified });
      if (r.etag) etag = r.etag;
      if (r.lastModified) lastModified = r.lastModified;
      if (r.status === 304) return { status: 304, fetchedAt: r.fetchedAt, source: url, maxAgeSeconds: r.maxAgeSeconds };
      let data;
      try {
        data = JSON.parse(r.body);
      } catch {
        throw new WeatherError("Alert feed was not valid JSON", { source: url, kind: "parse" });
      }
      if (!data || !Array.isArray(data.features)) {
        throw new WeatherError("Alert feed has no features array", { source: url, kind: "parse" });
      }
      return {
        status: 200,
        features: data.features,
        updated: data.updated ?? null,
        fetchedAt: r.fetchedAt,
        source: url,
        maxAgeSeconds: r.maxAgeSeconds,
      };
    },
  };
}

/** Load a replay set from a folder. */
export function loadReplaySet(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (manifest.format !== REPLAY_FORMAT) throw new Error(`${dir}: not a ${REPLAY_FORMAT} replay set`);
  const alerts = JSON.parse(gunzipSync(readFileSync(join(dir, "alerts.json.gz"))).toString("utf8"));
  const snapshots = [...manifest.snapshots]
    .map((s) => ({ ...s, ms: Date.parse(s.t) }))
    .sort((a, b) => a.ms - b.ms);
  for (const s of snapshots) {
    for (const id of s.ids) if (!alerts[id]) throw new Error(`${dir}: snapshot ${s.t} lists ${id}, which is not in alerts.json.gz`);
  }
  return { manifest, alerts, snapshots };
}

/** The FeatureCollection body for one snapshot. */
export function snapshotBody(set, snap) {
  return {
    type: "FeatureCollection",
    features: snap.ids.map((id) => set.alerts[id]),
    title: set.manifest.title ?? "Replay",
    updated: snap.t,
  };
}

/**
 * A replay clock: starts at startMs and runs `speed` times real time.
 * @param {{ startMs: number, speed?: number, realNow?: () => number }} o
 */
export function createReplayClock({ startMs, speed = 1, realNow = () => Date.now() }) {
  let base = realNow();
  let start = startMs;
  return {
    now: () => start + (realNow() - base) * speed,
    speed,
    restart(ms = startMs) {
      base = realNow();
      start = ms;
    },
  };
}

/**
 * Replay feed: answers with the latest snapshot at or before the clock.
 * @param {{ set: any, clock: { now: () => number }, source?: string }} o
 */
export function createReplayFeed({ set, clock, source = "replay" }) {
  let lastIndex = -1;
  const first = set.snapshots[0]?.ms ?? 0;
  const last = Math.max(set.snapshots[set.snapshots.length - 1]?.ms ?? 0, Date.parse(set.manifest.end ?? "") || 0);
  return {
    mode: "replay",
    source,
    startMs: first,
    endMs: last,
    done: () => clock.now() > last,
    reset() {
      lastIndex = -1;
    },
    async fetch() {
      const now = clock.now();
      let idx = -1;
      for (let i = 0; i < set.snapshots.length; i++) if (set.snapshots[i].ms <= now) idx = i;
      if (idx < 0) idx = 0;
      const fetchedAt = new Date(now).toISOString();
      if (idx === lastIndex) return { status: 304, fetchedAt, source, maxAgeSeconds: null };
      lastIndex = idx;
      const body = snapshotBody(set, set.snapshots[idx]);
      return { status: 200, features: body.features, updated: body.updated, fetchedAt, source, maxAgeSeconds: null, snapshotIndex: idx };
    },
  };
}

function writeManifest(dir, manifest) {
  const { snapshots, ...head } = manifest;
  const lines = snapshots.map((x) => "  " + JSON.stringify(x));
  const text = JSON.stringify(head, null, 1).replace(/\n}$/, `,\n "snapshots": [\n${lines.join(",\n")}\n ]\n}`);
  writeFileSync(join(dir, "manifest.json"), text + "\n");
}

/**
 * Recorder: writes snapshots into a replay folder as they arrive.
 * @param {string} dir
 * @param {{ title?: string, source?: string, notes?: string, area?: string }} meta
 */
export function createRecorder(dir, meta = {}) {
  mkdirSync(dir, { recursive: true });
  let manifest = { format: REPLAY_FORMAT, ...meta, snapshots: [] };
  let alerts = {};
  if (existsSync(join(dir, "manifest.json"))) {
    const set = loadReplaySet(dir);
    manifest = set.manifest;
    alerts = set.alerts;
  }
  return {
    add(t, features) {
      const ids = [];
      for (const f of features) {
        const id = f?.properties?.id ?? f?.id;
        if (!id) continue;
        alerts[id] = f;
        ids.push(id);
      }
      const prev = manifest.snapshots[manifest.snapshots.length - 1];
      const same = prev && prev.ids.length === ids.length && prev.ids.every((x, i) => x === ids[i]);
      if (!same) manifest.snapshots.push({ t, ids });
      manifest.end = t;
      writeFileSync(join(dir, "alerts.json.gz"), gzipSync(JSON.stringify(alerts)));
      writeManifest(dir, manifest);
      return manifest.snapshots.length;
    },
    count: () => manifest.snapshots.length,
  };
}
