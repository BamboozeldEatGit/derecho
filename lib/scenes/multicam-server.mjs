// Server side of the scene cameras (lib/scenes/multicam.mjs has the rules):
// finding live approved feeds near a polygon with camera-scout's checks, and
// the hub's obs.scene gate for Multi-Cam. Node only (it reaches lib/cameras,
// which reads the cache file and fetches terms pages, camera lists, frames).

import { multicamDecision, pickLiveFeeds, MULTICAM_MAX_FEEDS, MULTICAM_RADIUS_MI } from "./multicam.mjs";

/**
 * Live approved feeds near a storm polygon, checked the way the camera
 * overlay is checked. Server only (fetches terms pages, camera lists, frames).
 * @param {{ rings: [number, number][][] | null, limit?: number, radiusMi?: number, preferred?: { sourceId: string, cameraId: string }[] }} input
 * @param {{ camerasNear?: Function, cameraView?: Function, autoState?: Function }} deps injectable for tests
 */
export async function liveFeedsNear({ rings, limit = MULTICAM_MAX_FEEDS, radiusMi = MULTICAM_RADIUS_MI, preferred = [] }, deps = {}, o = {}) {
  const lib = deps.camerasNear && deps.cameraView && deps.autoState ? deps : await import("../cameras/index.mjs");
  const auto = lib.autoState(o);
  if (!auto.enabled) return { autoEnabled: false, feeds: [], error: null };
  if (!Array.isArray(rings) || rings.length === 0) return { autoEnabled: true, feeds: [], error: null };
  let near;
  try {
    near = await lib.camerasNear({ polygon: { type: "Polygon", coordinates: rings.map((r) => r.map(([x, y]) => [x, y])) }, radiusMi, limit: 12 }, o);
  } catch (e) {
    return { autoEnabled: true, feeds: [], error: e?.message ?? String(e) };
  }
  // Cameras in the hub's camera cut queue (already checked near this warning) go first, then the nearest others.
  const nearCams = (near?.cameras ?? []).filter((c) => c.live && c.imageUrl);
  const pref = (Array.isArray(preferred) ? preferred : []).filter((p) => p && p.sourceId && p.cameraId).map((p) => nearCams.find((c) => c.sourceId === p.sourceId && String(c.cameraId) === String(p.cameraId))).filter(Boolean);
  const candidates = [...pref, ...nearCams.filter((c) => !pref.includes(c))].slice(0, 8);
  const views = [];
  for (const c of candidates) {
    try {
      const v = await lib.cameraView({ sourceId: c.sourceId, cameraId: c.cameraId }, o);
      if (v?.show) views.push({ ...v, distanceMi: c.distanceMi, bearingFromStorm: c.bearingFromStorm });
    } catch {
      // a camera that fails its check is simply not offered
    }
    if (pickLiveFeeds(views, limit).length >= limit) break;
  }
  return { autoEnabled: true, feeds: pickLiveFeeds(views, limit), error: null };
}

export const MULTICAM_GUARD_TIMEOUT_MS = 12_000;

/**
 * The hub's obs.scene gate for Multi-Cam: from the alert sync's data, the
 * most severe warning's polygon, then live approved feeds near it.
 * { allow, decision }. A check that cannot finish in time refuses (it cannot
 * prove 2 live feeds).
 * @param {{ data: any, receivedAtMs: number, nowMs: number }} s
 * @param {{ sceneWarnings: Function, liveFeedsNear?: Function, timeoutMs?: number }} deps
 */
export async function multicamGate({ data, receivedAtMs, nowMs }, { sceneWarnings, liveFeedsNear: near = liveFeedsNear, timeoutMs = MULTICAM_GUARD_TIMEOUT_MS } = {}) {
  const sw = sceneWarnings(data, receivedAtMs, nowMs);
  const mode = sw.mode ?? "live";
  const warningCount = sw.warnings.length;
  if (sw.state === "unknown") {
    return { allow: false, decision: { ready: false, liveFeeds: 0, reason: "No alert data yet: cannot find cameras near a warning.", fallback: "Warning Focus" } };
  }
  if (mode === "replay") return { allow: false, decision: multicamDecision({ mode, warningCount }) };
  const top = sw.warnings[0];
  if (!top) return { allow: false, decision: { ready: false, liveFeeds: 0, reason: "No active warning with a polygon to find cameras near.", fallback: "Warning Focus" } };
  let r;
  try {
    r = await Promise.race([
      near({ rings: top.rings, limit: MULTICAM_MAX_FEEDS }),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs)),
    ]);
  } catch (e) {
    return { allow: false, decision: multicamDecision({ feeds: [], warningCount, error: e?.message ?? String(e) }) };
  }
  const decision = multicamDecision({ feeds: r.feeds, mode, autoEnabled: r.autoEnabled, warningCount, error: r.error });
  return { allow: decision.ready, decision };
}
