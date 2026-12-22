// Live public cameras for the Split View (panel B) and Multi-Cam scenes.
//
// The rules are camera-scout's (docs/CAMERA-SCOUT.md), reused, never loosened:
//  - only sources whose cached verdict is allowed / allowed_with_attribution,
//    re-checked on their terms page (lib/cameras/auto.mjs onAirCheck);
//  - the CAMERAS_AUTO=off kill switch (or the Settings toggle) shows nothing;
//  - the credit line comes from the cache and is always drawn;
//  - LIVE only on a fresh frame (probeFrame); a stale frame is not a live feed;
//  - replay rehearsals never show cameras: they are live now, not the
//    archived storm.
// Multi-Cam goes on air only with 2 or more live approved feeds; otherwise it
// says so and names the fallback scene.

export const MULTICAM_MIN_FEEDS = 2;
export const MULTICAM_MAX_FEEDS = 4;
export const MULTICAM_RADIUS_MI = 40;

/**
 * Pick up to `max` distinct live feeds from camera view models (each from
 * cameraView: { show, live, credit, sourceId, cameraId, ... }).
 */
export function pickLiveFeeds(views, max = MULTICAM_MAX_FEEDS) {
  const out = [];
  const seen = new Set();
  for (const v of views ?? []) {
    if (!v || v.show !== true || v.live !== true) continue;
    if (typeof v.credit !== "string" || !v.credit.trim()) continue;
    const id = `${v.sourceId}/${v.cameraId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Where to go instead of Multi-Cam: Split View when there is any warning to
 * zoom on, Warning Focus otherwise (the regional radar).
 */
export function multicamFallback(warningCount) {
  return warningCount > 0 ? "Split View" : "Warning Focus";
}

/**
 * Can Multi-Cam go on air?
 * @param {{ feeds?: any[], mode?: string|null, autoEnabled?: boolean, warningCount?: number, error?: string|null }} [s]
 * @returns {{ ready: boolean, liveFeeds: number, reason: string|null, fallback: string|null }}
 */
export function multicamDecision({ feeds = [], mode = "live", autoEnabled = true, warningCount = 0, error = null } = {}) {
  const fb = multicamFallback(warningCount);
  if (mode === "replay") return { ready: false, liveFeeds: 0, reason: "Replay rehearsal: live cameras are never shown in a replay.", fallback: fb };
  if (!autoEnabled) return { ready: false, liveFeeds: 0, reason: "Cameras are off (CAMERAS_AUTO=off or the Settings toggle).", fallback: fb };
  if (error) return { ready: false, liveFeeds: 0, reason: `Camera check failed: ${error}`, fallback: fb };
  const n = pickLiveFeeds(feeds).length;
  if (n >= MULTICAM_MIN_FEEDS) return { ready: true, liveFeeds: n, reason: null, fallback: null };
  return {
    ready: false,
    liveFeeds: n,
    reason: `Multi-Cam needs ${MULTICAM_MIN_FEEDS} or more live approved camera feeds; ${n === 0 ? "none is" : "only 1 is"} live now.`,
    fallback: fb,
  };
}

export const MULTICAM_SCENE = "Multi-Cam";
