// Map moves on air (radar_view, spc_view, Split View panels, map-follow): a
// smooth fly-to, 900 ms (inside the 600-1200 ms rule), ease standard
// (0.4, 0, 0.2, 1), no bounce. Shared by the radar and the Outlook map.

import { cubicBezier } from "../radar/labels.mjs";

export const FLY_MS = 900;
const ease = cubicBezier(0.4, 0, 0.2, 1);
/** MapLibre easing: t in 0..1 -> 0..1, never past 1 (no bounce). */
export function flyEasing(t) {
  return Math.max(0, Math.min(1, ease(Math.max(0, Math.min(1, t)))));
}
