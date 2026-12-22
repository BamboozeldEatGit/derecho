// Scene content: which active warnings the scene pages zoom on (Split View,
// Warning Focus), from the alert sync's own data (the same feed as every data
// overlay; in a replay only the replay's alerts). Nothing here fetches.
//
// Order: the sync's ticker is "one per event through watches, most severe
// first" (docs/ALERT-SYNC.md), so its order is the severity order. A warning
// polygon (warnings.items) is joined to its ticker item by the event key for
// its areas; the ticker never carries geometry and warnings.items never carry
// areas.
//
// Labels: the event name exactly as NWS gives it, the areas as NWS lists them
// ("Coffee, AL"), and the until time in the counties' own zone (by state,
// areasTimeZone). When the areas span zones (or a split state) the time is
// left out rather than guessed.

import { dataState, syncClockMs, formatInIana } from "../overlays/format.mjs";
import { areasTimeZone, TIER_NAMES } from "../alerts/overlay-data.mjs";

export const SEVERITY_RANK = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };

/** Tiers that count as warnings for the scene pages (watches and lower are zone-based or not zoom-worthy). */
export const WARNING_TIERS = ["emergency", "short-fused-warning", "life-threatening-warning", "warning"];

/** Bounding box [w, s, e, n] of one or more [lon, lat] rings. */
export function ringsBounds(rings) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const ring of rings ?? []) {
    for (const pt of ring ?? []) {
      const [lon, lat] = pt ?? [];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/**
 * A zoom box around a warning: the polygon's box padded on every side, at
 * least `minSpanDeg` tall and wide so a small polygon still shows towns
 * around it. Web Mercator fitting (MapLibre fitBounds) then keeps the whole
 * box on screen in any panel shape.
 */
export function focusBounds(rings, { pad = 0.35, minSpanDeg = 0.9 } = {}) {
  const b = ringsBounds(rings);
  if (!b) return null;
  let [w, s, e, n] = b;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  const half = (span) => Math.max(span * (1 + 2 * pad), minSpanDeg) / 2;
  const hx = half(e - w);
  const hy = half(n - s);
  const r = (v) => Math.round(v * 1e4) / 1e4;
  return [r(cx - hx), r(cy - hy), r(cx + hx), r(cy + hy)];
}

function tierRank(t) {
  const i = TIER_NAMES.indexOf(t);
  return i < 0 ? TIER_NAMES.length : i;
}

/**
 * Active warnings with a polygon, most severe first.
 * @param {any} data AlertOverlayData | null
 * @param {number} receivedAtMs when this browser received the data
 * @param {number} nowMs
 * @returns {{ state: "unknown"|"stale"|"ok", mode: "live"|"replay"|null, warnings: SceneWarning[] }}
 *
 * @typedef {{ key: string, id: string, event: string, tier: string, severity: string,
 *   areas: string[], place: string | null, timeZone: string | null, until: string | null,
 *   untilText: string | null, rings: [number, number][][], bounds: [number, number, number, number] | null }} SceneWarning
 */
export function sceneWarnings(data, receivedAtMs, nowMs) {
  const state = dataState(data);
  const mode = data?.mode === "live" || data?.mode === "replay" ? data.mode : data?.status?.mode === "live" || data?.status?.mode === "replay" ? data.status.mode : null;
  if (state === "unknown" || !mode) return { state: "unknown", mode, warnings: [] };
  const clock = syncClockMs(data.bug, receivedAtMs, nowMs);
  const ticker = Array.isArray(data?.ticker?.items) ? data.ticker.items : [];
  const order = new Map(ticker.map((t, i) => [t.key, i]));
  const byKey = new Map(ticker.map((t) => [t.key, t]));
  const out = [];
  const seen = new Set();
  for (const it of Array.isArray(data?.warnings?.items) ? data.warnings.items : []) {
    if (!it || !WARNING_TIERS.includes(it.tier)) continue;
    const end = it.until ? Date.parse(it.until) : NaN;
    if (clock != null && Number.isFinite(end) && end <= clock) continue;
    const rings = (Array.isArray(it.polygons) ? it.polygons : []).filter((r) => Array.isArray(r) && r.length >= 3);
    if (!rings.length) continue;
    const key = String(it.key ?? it.id ?? "");
    if (seen.has(key)) continue;
    seen.add(key);
    const t = byKey.get(key);
    const areas = Array.isArray(t?.areas) ? t.areas : [];
    const timeZone = areas.length ? areasTimeZone(areas) : null;
    const untilMs = it.until ? Date.parse(it.until) : NaN;
    const untilClock = timeZone && Number.isFinite(untilMs) ? formatInIana(untilMs, timeZone) : null;
    out.push({
      key,
      id: String(it.id ?? ""),
      event: String(it.event ?? ""),
      tier: it.tier,
      severity: it.severity || "Unknown",
      areas,
      place: t?.place ?? null,
      timeZone,
      until: it.until ?? null,
      untilText: untilClock ? `Until ${untilClock}` : null,
      rings,
      bounds: focusBounds(rings),
      _order: order.has(key) ? order.get(key) : Infinity,
    });
  }
  out.sort(
    (a, b) =>
      a._order - b._order ||
      tierRank(a.tier) - tierRank(b.tier) ||
      (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
      a.key.localeCompare(b.key),
  );
  return { state, mode, warnings: out.map(({ _order, ...w }) => w) };
}

/**
 * The warning Warning Focus zooms on: the one the presenter named (an event
 * key, alert id or exact NWS event name), else the most severe. Null when
 * nothing qualifies (the radar then keeps its view preset).
 */
export function pickFocus(warnings, focusAlert) {
  if (!Array.isArray(warnings) || warnings.length === 0) return null;
  const want = typeof focusAlert === "string" ? focusAlert.trim() : "";
  if (want) {
    const hit = warnings.find((w) => w.key === want || w.id === want) ?? warnings.find((w) => w.event === want);
    if (hit) return hit;
  }
  return warnings[0];
}

/**
 * Split View layout from what exists right now:
 *  - "two-warnings": the two most severe warnings, one radar zoom each
 *  - "warning-camera": one warning, plus an approved live camera near it
 *  - "single": one warning, one full radar zoom (no camera)
 *  - "empty": no warning with a polygon: an honest empty state
 * @param {SceneWarning[]} warnings
 * @param {{ live?: boolean } | null} camera a camera view model from /api/scenes/cameras (only LIVE ones count)
 */
export function splitLayout(warnings, camera) {
  const n = Array.isArray(warnings) ? warnings.length : 0;
  if (n >= 2) return { layout: "two-warnings", panels: [warnings[0], warnings[1]] };
  if (n === 1 && camera && camera.live === true && camera.credit) return { layout: "warning-camera", panels: [warnings[0]], camera };
  if (n === 1) return { layout: "single", panels: [warnings[0]] };
  return { layout: "empty", panels: [] };
}
