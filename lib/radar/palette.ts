// Derecho radar v1 palette — single source of truth for colours and dBZ breakpoints.
// Used by the renderer (user/overlays/radar), the snapshot legend, and tests.
//
// Colours are the Derecho radar palette. Below 5 dBZ is transparent.
// Breakpoints are editable here and shared across renderer, snapshot and tests.

export const RADAR_PALETTE = {
  background: "#080E0C",
  stateLines: "#1D2522",
  countyLines: "#1D2522",
  labels: "#9EA7A4",
} as const;

export const RADAR_COLOURS = {
  trace: "#2C8977",
  light: "#4ADB94",
  moderate: "#76BC1F",
  heavy: "#FADE4E",
  veryHeavy: "#FF9D36",
  intense: "#F84C41",
  severe: "#E8179B",
  extreme: "#C48CFF",
  hail: "#F4EFFF",
} as const;

// dBZ breakpoints. Each entry is [min, max] inclusive on the low end.
// Values below the first min (5) are transparent (no-data).
// The last entry (hail) is open-ended: 65+.
export const RADAR_BREAKPOINTS: [number, number][] = [
  [5, 15],      // trace
  [15, 25],     // light
  [25, 35],     // moderate
  [35, 45],     // heavy
  [45, 50],     // very-heavy
  [50, 55],     // intense
  [55, 60],     // severe
  [60, 65],     // extreme
  [65, Infinity], // hail
] as const;

// Ordered from weakest to strongest, matching RADAR_BREAKPOINTS.
export const RADAR_LEVELS = [
  "trace",
  "light",
  "moderate",
  "heavy",
  "veryHeavy",
  "intense",
  "severe",
  "extreme",
  "hail",
] as const;

export const RADAR_NO_DATA = -1; // reserved 8-bit value for no-data / transparent

// Quantize a dBZ value to an 8-bit palette index (0-8) or RADAR_NO_DATA.
// Returns undefined for no-data.
export function dBZToLevel(dbz: number | null | undefined): number | undefined {
  if (dbz === null || dbz === undefined || !Number.isFinite(dbz)) {
    return undefined; // no-data -> transparent
  }
  if (dbz < RADAR_BREAKPOINTS[0][0]) {
    return undefined; // below 5 dBZ is transparent
  }
  for (let i = 0; i < RADAR_BREAKPOINTS.length; i++) {
    const [lo, hi] = RADAR_BREAKPOINTS[i];
    if (dbz >= lo && dbz < hi) {
      return i;
    }
  }
  // Top bucket is open-ended (hail >= 65)
  return RADAR_BREAKPOINTS.length - 1;
}

// Map a palette level index to its hex colour.
export function levelToColour(level: number): string {
  const key = RADAR_LEVELS[level];
  return RADAR_COLOURS[key as keyof typeof RADAR_COLOURS];
}

// Legend entry: level, colour, dBZ range label.
export interface RadarLegendEntry {
  level: string;
  colour: string;
  label: string;
  min: number;
  max: number | null;
}

export function radarLegend(): RadarLegendEntry[] {
  return RADAR_LEVELS.map((level, i) => {
    const [lo, hi] = RADAR_BREAKPOINTS[i];
    return {
      level,
      colour: levelToColour(i),
      label: hi === Infinity ? `${lo}+` : `${lo}–${hi}`,
      min: lo,
      max: hi === Infinity ? null : hi,
    };
  });
}
