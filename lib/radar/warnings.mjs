// The radar's warnings layer, from the alert sync's data (useAlertData(), the
// hub's data:update). The browser never asks api.weather.gov itself, so a
// replay shows only the replay's alerts and live shows only the sync's live
// alerts: one source for every data overlay.
//
// Data states follow the other data overlays (lib/overlays/format.mjs):
//   unknown  no data, or the sync never had a good poll: no polygons
//   stale    the last real polygons, drawn dimmed
//   ok       drawn as they are
// An alert whose "until" has passed on the sync clock (replay time in replay,
// run forward since the data arrived) is not drawn, even before the next poll.

import { dataState, syncClockMs, STALE_STYLE } from "../overlays/format.mjs";

export const SEVERITY_RANK = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };

/** Canvas alpha for the stale state (same opacity as the other overlays' stale style). */
export const STALE_ALPHA = STALE_STYLE.opacity;

/**
 * @param {any} data AlertOverlayData | null
 * @param {number} receivedAtMs when this browser received the data
 * @param {number} nowMs
 * @returns {{ state: "unknown" | "stale" | "ok", mode: "live" | "replay" | null, alerts: { id: string, event: string, severity: string, polygon: [number, number][], until: string | null }[] }}
 */
export function radarWarnings(data, receivedAtMs, nowMs) {
  const state = dataState(data);
  const mode = data?.mode === "live" || data?.mode === "replay" ? data.mode : null;
  if (state === "unknown" || !mode) return { state: "unknown", mode, alerts: [] };
  const items = Array.isArray(data?.warnings?.items) ? data.warnings.items : [];
  const clock = syncClockMs(data.bug, receivedAtMs, nowMs);
  const alerts = [];
  for (const it of items) {
    const end = it?.until ? Date.parse(it.until) : NaN;
    if (clock != null && Number.isFinite(end) && end <= clock) continue;
    for (const ring of Array.isArray(it?.polygons) ? it.polygons : []) {
      if (!Array.isArray(ring) || ring.length < 3) continue;
      alerts.push({ id: String(it.id ?? ""), event: String(it.event ?? ""), severity: it.severity || "Unknown", polygon: ring, until: it.until ?? null });
    }
  }
  return { state, mode, alerts };
}

/** Least severe first, so the most severe is drawn last (on top). */
export function drawOrder(alerts) {
  return [...alerts].sort((a, b) => (SEVERITY_RANK[a.severity] ?? 0) - (SEVERITY_RANK[b.severity] ?? 0));
}
