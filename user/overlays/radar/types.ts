// Derecho radar v1 overlay props.
// These match the PropDefinition entries in user/overlays/registry.ts.

export type RadarViewId =
  | "national"
  | "south-plains"
  | "southeast"
  | "midwest"
  | "northeast"
  | "northern-plains"
  | "west"
  | "okc"
  | "dfw"
  | "austin";

export type RadarProduct = "reflectivity";

export type RadarFocus = "off" | "most-severe";

export interface RadarOverlayProps {
  view: RadarViewId;
  loop: boolean;
  warnings: boolean;
  product: RadarProduct;
  /**
   * Zoom on an active warning polygon (Warning Focus): "most-severe", or the
   * one named in focusAlert. Not a registry prop: only the Warning Focus
   * scene's per-scene config sets it.
   */
  focus: RadarFocus;
  /** The warning to zoom on: its event key, alert id or exact NWS event name. Empty: the most severe. */
  focusAlert: string;
  spokenTarget: string;
}

/**
 * Props only the scene pages pass (not in the registry, so presenters and the
 * operator cannot set them): a zoom box, the frame size of a panel, no hub
 * snapshots from a panel.
 */
export interface RadarEmbedProps {
  /** [w, s, e, n] to fit instead of the view preset */
  bounds?: [number, number, number, number] | null;
  /** Frame size in broadcast pixels (default 1920x1080) */
  frameWidth?: number;
  frameHeight?: number;
  /** Fixed scale instead of fitting the window (1 inside a page that already scales its 1920x1080 stage) */
  fixedScale?: number;
  /** Post snapshots to the hub for the agents (default true; false for panels and focus zooms) */
  snapshots?: boolean;
  /** Zone for the Updated label (default: the view preset's) */
  timeZone?: string;
}

export const DEFAULT_RADAR_OVERLAY_PROPS: RadarOverlayProps = {
  view: "national",
  loop: true,
  warnings: true,
  product: "reflectivity",
  focus: "off",
  focusAlert: "",
  spokenTarget: "",
};

// Radar frame metadata (matches the ingester's meta.json shape).
export interface RadarFrameMeta {
  product: string;
  validTimeUtc: string; // ISO-8601 from the GRIB, not the clock
  sourceKey: string; // NOAA MRMS S3 key
  bounds: [number, number, number, number]; // [west, south, east, north]
  projection: string;
  width: number;
  height: number;
  encoding: string; // "png" | "webp"
}

// Radar latest.json from the ingester HTTP endpoint.
export interface RadarLatest {
  frames: RadarFrameInfo[];
  newest: RadarFrameInfo | null;
  newestAgeSeconds: number | null;
}

export interface RadarFrameInfo {
  validTimeUtc: string;
  sourceKey: string;
  ageSeconds: number;
  textureUrl: string; // /radar/frames/<key>.png
  metaUrl: string; // /radar/frames/<key>.meta.json
  width: number;
  height: number;
  bounds: [number, number, number, number]; // [west, south, east, north] from the frame meta
}

// Snapshot metadata posted to the hub.
export interface RadarSnapshotMeta {
  view: RadarViewId;
  bounds: [number, number, number, number];
  product: RadarProduct;
  newestValidTimeUtc: string | null;
  ageSeconds: number | null;
  stale: boolean; // newest frame > 10 min old
  hidden: boolean; // newest frame > 30 min old
  warningsShown: boolean; // false while the alert sync has no data (unknown)
  warningsMode?: "live" | "replay" | null; // where the polygons came from (the alert sync's mode)
  warningsStale?: boolean; // the alert sync's data is stale (polygons drawn dimmed)
  frameCount: number;
  radarMode?: "live" | "replay"; // replay: archived frames on the alert sync's replay clock
  replayClockUtc?: string | null; // the replay time the frames were picked for (replay only)
  capturedAt: string; // ISO-8601
}

// One warning polygon to draw (from the alert sync's data, lib/radar/warnings.mjs).
export interface NwsAlert {
  id: string;
  event: string;
  severity: string; // Extreme, Severe, Moderate, Minor, Unknown
  polygon: [number, number][]; // [lon, lat] outer ring
  until: string | null;
}

// Alert severity -> colour (existing alert/* tokens pattern).
export function alertTierColour(severity: string): string {
  switch (severity) {
    case "Extreme":
      return "#C48CFF"; // extreme purple
    case "Severe":
      return "#E8179B"; // severe magenta
    case "Moderate":
      return "#F84C41"; // intense red
    case "Minor":
      return "#FF9D36"; // very-heavy orange
    default:
      return "#FADE4E"; // heavy yellow
  }
}
