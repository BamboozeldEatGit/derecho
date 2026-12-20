// Derecho radar replay mode: archived radar on the alert sync's replay clock.
// Plain JS (ESM) so the overlay and scripts/test-radar.mjs share it.
//
// In replay mode (`npm run dev:replay` sets NEXT_PUBLIC_RADAR_MODE=replay) the
// radar never asks for live frames. It asks the ingester for the archived
// frames at the sync's replay time (/radar/replay.json?at=...), accepts only
// archived replay frames at or before that time, and when there are none it
// shows its unavailable state. A rehearsal never puts live radar under replay
// alerts.

import { syncClockMs } from "../overlays/format.mjs";
import { LOOP_MAX_FRAMES } from "./loop.mjs";
import { HIDDEN_AFTER_SECONDS } from "./label.mjs";

export const REPLAY_FRAME_PREFIX = "/radar/replay/frames/";
export const LIVE_FRAME_PREFIX = "/radar/frames/";
/** How often the overlay asks for frames in replay (the clock runs at up to 10x). */
export const REPLAY_POLL_MS = 3_000;

/**
 * The radar's mode from its env flag. Anything but "replay" is live.
 * @param {string | null | undefined} value NEXT_PUBLIC_RADAR_MODE
 * @returns {"live" | "replay"}
 */
export function radarMode(value) {
  return String(value ?? "").trim().toLowerCase() === "replay" ? "replay" : "live";
}

/**
 * The replay clock (ms) from the alert sync's data, run forward at its rate
 * since this browser received it. Null unless the sync is itself replaying:
 * radar in replay mode never runs on the wall clock.
 * @param {any} data AlertOverlayData | null
 * @param {number} receivedAtMs
 * @param {number} nowMs
 * @returns {number | null}
 */
export function replayClockMs(data, receivedAtMs, nowMs) {
  if (!data || data.mode !== "replay" || data.status?.mode === "live") return null;
  return syncClockMs(data.bug, receivedAtMs, nowMs);
}

/**
 * Which ingester URL to ask for frames. Live: latest.json. Replay: the
 * archived frames at the replay clock, or null (ask nothing) without a clock.
 * @param {string} base ingester base URL
 * @param {"live" | "replay"} mode
 * @param {number | null} clockMs
 * @returns {string | null}
 */
export function radarFramesUrl(base, mode, clockMs) {
  if (mode !== "replay") return `${base}/radar/latest.json`;
  if (clockMs == null || !Number.isFinite(clockMs)) return null;
  const at = new Date(Math.floor(clockMs / 1000) * 1000).toISOString();
  return `${base}/radar/replay.json?at=${encodeURIComponent(at)}`;
}

/**
 * The frames to show at replay time `atMs`: valid at or before it and no more
 * than 30 min older, the newest 12, oldest first. Mirrors the ingester's
 * radar_core.select_replay_frames.
 * @template {{ validTimeUtc: string }} T
 * @param {T[]} frames
 * @param {number | null} atMs
 * @returns {T[]}
 */
export function selectReplayFrames(frames, atMs) {
  if (atMs == null || !Number.isFinite(atMs)) return [];
  const lo = atMs - HIDDEN_AFTER_SECONDS * 1000;
  return [...(frames ?? [])]
    .filter((f) => {
      const t = f && f.validTimeUtc ? Date.parse(f.validTimeUtc) : NaN;
      return Number.isFinite(t) && t > lo && t <= atMs;
    })
    .sort((a, b) => Date.parse(a.validTimeUtc) - Date.parse(b.validTimeUtc))
    .slice(-LOOP_MAX_FRAMES);
}

/**
 * Check an ingester answer in replay mode. Only archived replay frames, at or
 * before the replay clock, are accepted; anything else (a live answer, a live
 * frame URL, an empty set) is refused, and the overlay shows its unavailable
 * state with the reason.
 * @param {any} body the ingester's JSON
 * @param {number | null} clockMs
 * @returns {{ ok: true, latest: { frames: any[], newest: any, newestAgeSeconds: number | null } } | { ok: false, error: string }}
 */
export function acceptReplayFrames(body, clockMs) {
  if (clockMs == null) return { ok: false, error: "waiting for the replay clock" };
  if (!body || body.mode !== "replay") return { ok: false, error: "ingester is not serving replay frames" };
  const frames = Array.isArray(body.frames) ? body.frames : [];
  if (frames.some((f) => typeof f?.textureUrl !== "string" || !f.textureUrl.startsWith(REPLAY_FRAME_PREFIX))) {
    return { ok: false, error: "refused non-archived frames in replay" };
  }
  const chosen = selectReplayFrames(frames, clockMs);
  if (chosen.length === 0) return { ok: false, error: "no archived radar for this replay time" };
  const newest = chosen[chosen.length - 1];
  return { ok: true, latest: { frames: chosen, newest, newestAgeSeconds: Math.max(0, (clockMs - Date.parse(newest.validTimeUtc)) / 1000) } };
}
