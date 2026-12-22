// Camera cut queue (Hussain, 2026-12-22: "if scout finds camera showing what
// is happening, add to queue so presenters can cut to camera and react").
//
// The hub keeps it. camera-scout's camera_recommend reaches the show runner
// (POST /brief, from camera-scout, with the cameras' ids); the runner asks
// the hub to enqueue them (`cameras.enqueue`). The hub never takes a model's
// word for anything: each camera is re-checked here the way the camera
// overlay is (lib/cameras/auto.mjs onAirCheck: kill switch, an allowed /
// allowed_with_attribution verdict with a verified quote, terms re-checked,
// the camera in its source's current list, a still image) and its frame is
// probed now (LIVE only on a fresh frame). Only then, and only near a warning
// in effect (inside its polygon or within MULTICAM_RADIUS_MI), is it queued.
//
// An entry expires when its warning ends (or its until time passes on the
// sync clock), when its frame goes stale, or when the cameras are switched
// off. Never in a replay: the cameras are live now, not the archived storm.

import { distanceMi, bearingDeg, compass } from "./geo.mjs";

export const CAMERA_QUEUE_CAP = 8;
export const CAMERA_QUEUE_RADIUS_MI = 40; // the same reach as Multi-Cam (lib/scenes/multicam.mjs)

const idOf = (sourceId, cameraId) => `${sourceId}/${cameraId}`;

/** Point in a [lon, lat] ring (ray casting). */
export function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

/**
 * How a camera sits relative to one warning polygon: inside, or the distance
 * (mi) to the polygon's nearest vertex, and the bearing from the polygon's
 * centre (16-point compass). Rings are [lon, lat].
 */
export function relateToWarning(lat, lon, rings) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(rings) || !rings.length) return null;
  const inside = rings.some((r) => Array.isArray(r) && r.length >= 3 && pointInRing(lon, lat, r));
  let min = Infinity;
  let sx = 0, sy = 0, n = 0;
  for (const r of rings) for (const [x, y] of r ?? []) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    min = Math.min(min, distanceMi(lat, lon, y, x));
    sx += x;
    sy += y;
    n++;
  }
  if (!n) return null;
  const cLat = sy / n;
  const cLon = sx / n;
  const fromCentreMi = distanceMi(cLat, cLon, lat, lon);
  return {
    inside,
    distanceMi: inside ? 0 : Math.round(min * 10) / 10,
    fromCentreMi: Math.round(fromCentreMi * 10) / 10,
    bearingFromCentre: fromCentreMi < 0.5 ? null : compass(bearingDeg(cLat, cLon, lat, lon)),
  };
}

/** The nearest warning in effect to a camera (warnings from lib/scenes/warnings.mjs sceneWarnings), within radiusMi. */
export function nearestWarning(lat, lon, warnings, radiusMi = CAMERA_QUEUE_RADIUS_MI, preferKey = null) {
  let best = null;
  for (const w of warnings ?? []) {
    const rel = relateToWarning(lat, lon, w.rings);
    if (!rel || rel.distanceMi > radiusMi) continue;
    const score = rel.distanceMi - (preferKey && (w.key === preferKey || w.id === preferKey) ? 0.05 : 0);
    if (!best || score < best.score) best = { warning: w, rel, score };
  }
  return best;
}

/**
 * The queue itself: pure, the hub owns the one instance.
 * @param {{ now?: () => number, cap?: number }} [o]
 */
export function createCameraQueue({ now = () => Date.now(), cap = CAMERA_QUEUE_CAP } = {}) {
  /** @type {Map<string, any>} */
  const entries = new Map();

  function expiryOf(e) {
    const frameEnd = Date.parse(e.frameTime ?? "") + (e.staleMinutes ?? 0) * 60_000;
    const warnEnd = Date.parse(e.warning?.until ?? "");
    const cands = [];
    if (Number.isFinite(frameEnd)) cands.push({ at: frameEnd, because: "frame-stale" });
    if (Number.isFinite(warnEnd)) cands.push({ at: warnEnd, because: "warning-ended" });
    cands.sort((a, b) => a.at - b.at);
    return cands[0] ?? { at: null, because: null };
  }

  /**
   * Add or refresh one verified camera. The caller (the hub) has already
   * checked the licence, the live frame and the warning; this only keeps it.
   */
  function add(e) {
    const id = idOf(e.sourceId, e.cameraId);
    const prev = entries.get(id);
    const t = new Date(now()).toISOString();
    const next = { ...(prev ?? {}), ...e, id, addedAt: prev?.addedAt ?? t, updatedAt: t, cutAt: prev?.cutAt ?? null, cutVia: prev?.cutVia ?? null };
    // A vision note is kept only with the frame time it describes.
    if (!e.shows) {
      next.shows = prev?.shows ?? null;
      next.showsFrameTime = prev?.showsFrameTime ?? null;
    }
    const ex = expiryOf(next);
    next.expiresAt = ex.at != null ? new Date(ex.at).toISOString() : null;
    next.expiresBecause = ex.because;
    entries.delete(id); // re-insert: newest last
    entries.set(id, next);
    while (entries.size > cap) entries.delete(entries.keys().next().value);
    return { ok: true, added: !prev, updated: !!prev, entry: next };
  }

  /**
   * Drop what is no longer true. warningKeys: keys (and ids) of warnings in
   * effect on the sync clock; syncNowMs: the sync clock (warning until times);
   * autoEnabled false or mode replay clears everything.
   * @returns {{ id: string, reason: string }[]}
   */
  function prune({ warningKeys = null, autoEnabled = true, mode = "live", syncNowMs = null } = {}) {
    const removed = [];
    const t = now();
    for (const [id, e] of entries) {
      let reason = null;
      if (!autoEnabled) reason = "cameras-off";
      else if (mode === "replay") reason = "replay";
      else if (warningKeys && !warningKeys.has(e.warning?.key) && !warningKeys.has(e.warning?.id)) reason = "warning-ended";
      else {
        const until = Date.parse(e.warning?.until ?? "");
        const clock = Number.isFinite(syncNowMs) ? syncNowMs : t;
        if (Number.isFinite(until) && until <= clock) reason = "warning-ended";
        const frameEnd = Date.parse(e.frameTime ?? "") + (e.staleMinutes ?? 0) * 60_000;
        if (!reason && (!Number.isFinite(frameEnd) || frameEnd <= t)) reason = "frame-stale";
      }
      if (reason) {
        entries.delete(id);
        removed.push({ id, reason });
      }
    }
    return removed;
  }

  return {
    add,
    prune,
    remove(id, reason = "removed") {
      const had = entries.delete(id);
      return had ? [{ id, reason }] : [];
    },
    get: (id) => entries.get(id) ?? null,
    find: (sourceId, cameraId) => entries.get(idOf(sourceId, cameraId)) ?? null,
    /** Newest first, nearest to its warning first among equals. */
    list() {
      return [...entries.values()].reverse().sort((a, b) => (a.distanceMi ?? 99) - (b.distanceMi ?? 99));
    },
    markCut(id, via) {
      const e = entries.get(id);
      if (!e) return null;
      e.cutAt = new Date(now()).toISOString();
      e.cutVia = via;
      return e;
    },
    size: () => entries.size,
    clear() {
      const ids = [...entries.keys()];
      entries.clear();
      return ids.map((id) => ({ id, reason: "cleared" }));
    },
  };
}

/**
 * The hub's check before a camera may join the queue. deps: onAirCheck and
 * probeFrame from lib/cameras/auto.mjs (injectable for tests).
 * @param {{ sourceId: string, cameraId: string, shows?: string, frameTime?: string, alertId?: string }} c
 * @param {{ mode: string, warnings: any[], autoEnabled: boolean }} s
 * @returns {Promise<{ ok: boolean, reasons: string[], entry?: any }>}
 */
export async function verifyForQueue(c, { mode, warnings, autoEnabled }, deps) {
  const sourceId = typeof c?.sourceId === "string" ? c.sourceId.trim() : "";
  const cameraId = c?.cameraId == null ? "" : String(c.cameraId).trim();
  if (!sourceId || !cameraId) return { ok: false, reasons: ["sourceId and cameraId are required"] };
  if (mode === "replay") return { ok: false, reasons: ["Replay rehearsal: live cameras are never queued (they show today, not the archived storm)."] };
  if (!autoEnabled) return { ok: false, reasons: ["Camera auto-approval is off (CAMERAS_AUTO=off or the Settings toggle)."] };
  const check = await deps.onAirCheck({ sourceId, cameraId });
  if (!check?.ok) return { ok: false, reasons: check?.reasons?.length ? check.reasons : ["not usable on air"] };
  const verdict = check.source?.verdict;
  if (verdict !== "allowed" && verdict !== "allowed_with_attribution") return { ok: false, reasons: [`verdict ${verdict ?? "none"} is not allowed`] };
  if (!check.source?.quote) return { ok: false, reasons: ["no verified licence quote"] };
  const credit = typeof check.source?.attribution === "string" ? check.source.attribution.trim() : "";
  if (!credit) return { ok: false, reasons: ["no attribution"] };
  const probe = await deps.probeFrame(check.source, check.camera);
  if (!probe?.ok || probe.live !== true) return { ok: false, reasons: [`frame not live: ${probe?.reason ?? probe?.label ?? "no fresh frame"}`] };
  const lat = Number(check.camera.lat);
  const lon = Number(check.camera.lon);
  const near = nearestWarning(lat, lon, warnings, CAMERA_QUEUE_RADIUS_MI, c.alertId ?? null);
  if (!near) return { ok: false, reasons: [`not within ${CAMERA_QUEUE_RADIUS_MI} mi of a warning in effect`] };
  const w = near.warning;
  // A vision note from camera-scout is kept only for the frame it saw (its frameTime), never as "now".
  const shows = typeof c.shows === "string" && c.shows.trim() && typeof c.frameTime === "string" && c.frameTime.trim() ? String(c.shows).slice(0, 200) : null;
  return {
    ok: true,
    reasons: [],
    entry: {
      sourceId: check.source.id,
      cameraId: check.camera.id,
      name: check.camera.name,
      source: check.source.name,
      credit,
      verdict,
      termsUrl: check.source.termsUrl ?? null,
      lat,
      lon,
      warning: { key: w.key, id: w.id, event: w.event, areas: w.areas, until: w.until, untilText: w.untilText ?? null },
      inside: near.rel.inside,
      distanceMi: near.rel.distanceMi,
      fromCentreMi: near.rel.fromCentreMi,
      bearingFromCentre: near.rel.bearingFromCentre,
      frameTime: probe.frameTime,
      staleMinutes: probe.staleMinutes ?? null,
      label: probe.label,
      live: true,
      shows,
      showsFrameTime: shows ? String(c.frameTime).slice(0, 40) : null,
    },
  };
}

/** What the queue looks like to a presenter or a page (no lat/lon noise, ready to cut). */
export function publicEntry(e) {
  return {
    id: e.id,
    sourceId: e.sourceId,
    cameraId: e.cameraId,
    place: e.name,
    source: e.source,
    credit: e.credit,
    warning: e.warning,
    inside: e.inside,
    distanceMi: e.distanceMi,
    bearingFromCentre: e.bearingFromCentre,
    frameTime: e.frameTime,
    label: e.label,
    expiresAt: e.expiresAt,
    expiresBecause: e.expiresBecause,
    addedAt: e.addedAt,
    cutAt: e.cutAt,
    cutVia: e.cutVia,
    ...(e.shows ? { visionNote: { shows: e.shows, frameTime: e.showsFrameTime, by: "camera-scout camera_snapshot" } } : {}),
  };
}
