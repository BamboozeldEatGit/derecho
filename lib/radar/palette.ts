// Derecho radar v1 palette — single source of truth for colours and dBZ breakpoints.
// Reads the shared palette config from lib/radar/palette.json so the renderer,
// snapshot, tests and the Python ingester all use identical colours and thresholds.

import paletteJson from "@/lib/radar/palette.json";

interface PaletteJson {
  background: string;
  stateLines: string;
  countyLines: string;
  labels: string;
  colours: Record<string, string>;
  breakpoints: Array<[number, number | null]>;
  levels: string[];
  noDataIndex: number;
}

const palette = paletteJson as unknown as PaletteJson;

export const RADAR_PALETTE = {
  background: palette.background,
  stateLines: palette.stateLines,
  countyLines: palette.countyLines,
  labels: palette.labels,
} as const;

export const RADAR_COLOURS: Record<string, string> = palette.colours;

export const RADAR_BREAKPOINTS: [number, number | null][] = palette.breakpoints;

export const RADAR_LEVELS: string[] = palette.levels;

export const RADAR_NO_DATA_INDEX = palette.noDataIndex;

// Quantize a dBZ value to a palette level index, or undefined for no-data / transparent.
// Below 5 dBZ is transparent.
export function dBZToLevel(dbz: number | null | undefined): number | undefined {
  if (dbz === null || dbz === undefined || !Number.isFinite(dbz)) {
    return undefined; // no-data -> transparent
  }
  if (dbz < RADAR_BREAKPOINTS[0][0]) {
    return undefined; // below 5 dBZ is transparent
  }
  for (let i = 0; i < RADAR_BREAKPOINTS.length; i++) {
    const [lo, hi] = RADAR_BREAKPOINTS[i];
    if (hi === null) {
      if (dbz >= lo) return i;
    } else if (dbz >= lo && dbz < hi) {
      return i;
    }
  }
  return RADAR_BREAKPOINTS.length - 1;
}

// Map a palette level index to its hex colour.
export function levelToColour(level: number): string {
  const key = RADAR_LEVELS[level];
  return RADAR_COLOURS[key];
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
      label: hi === null || hi === Infinity ? `${lo}+` : `${lo}–${hi}`,
      min: lo,
      max: hi === null || hi === Infinity ? null : hi,
    };
  });
}
