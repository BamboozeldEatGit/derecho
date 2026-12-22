// What the full-frame radar map on this page shows right now, for overlays
// drawn over it (the crew pointing at a warning or a place). RadarOverlay
// publishes its real view after MapLibre fits it (the same bounds its radar
// frames are redrawn for) and the small places it read from the basemap;
// embedded panel radars (Split View) do not publish. Kept on window so every
// overlay chunk on the page reads the same value.

export interface PublishedRadarPlace {
  name: string;
  lon: number;
  lat: number;
  rank?: number;
}

export interface PublishedRadarView {
  /** [west, south, east, north] actually on screen */
  viewBox: [number, number, number, number];
  width: number;
  height: number;
  /** "mercator" (MapLibre) or "linear" (the plain 2D fallback canvas) */
  projection: "mercator" | "linear";
  places: PublishedRadarPlace[] | null;
}

const EVENT = "derecho:radar-view";
type W = Window & { __derechoRadarView?: PublishedRadarView | null };

export function publishRadarView(v: PublishedRadarView | null) {
  if (typeof window === "undefined") return;
  (window as W).__derechoRadarView = v;
  window.dispatchEvent(new Event(EVENT));
}

export function readRadarView(): PublishedRadarView | null {
  if (typeof window === "undefined") return null;
  return (window as W).__derechoRadarView ?? null;
}

export function subscribeRadarView(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}
