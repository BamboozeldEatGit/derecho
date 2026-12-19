// Derecho radar v1 view presets.
// Fixed bounds only — no free-form coordinates. All bounds are [west, south, east, north] in degrees.

export interface RadarViewPreset {
  id: string;
  label: string;
  bounds: [number, number, number, number];
}

export const RADAR_VIEWS: RadarViewPreset[] = [
  { id: "national", label: "National (CONUS)", bounds: [-125.0, 24.0, -66.0, 50.0] },
  { id: "south-plains", label: "South Plains", bounds: [-106.0, 30.0, -93.0, 39.0] },
  { id: "southeast", label: "Southeast", bounds: [-90.0, 28.0, -78.0, 37.0] },
  { id: "midwest", label: "Midwest", bounds: [-94.0, 38.0, -82.0, 48.0] },
  { id: "northeast", label: "Northeast", bounds: [-80.0, 39.0, -70.0, 46.0] },
  { id: "northern-plains", label: "Northern Plains", bounds: [-106.0, 42.0, -96.0, 49.0] },
  { id: "west", label: "West", bounds: [-125.0, 32.0, -112.0, 43.0] },
  { id: "okc", label: "Oklahoma City", bounds: [-98.5, 34.8, -97.0, 35.8] },
  { id: "dfw", label: "Dallas-Fort Worth", bounds: [-97.5, 32.2, -96.2, 33.2] },
  { id: "austin", label: "Austin", bounds: [-98.0, 29.6, -97.3, 30.5] },
] as const;

export const RADAR_VIEW_IDS = RADAR_VIEWS.map((v) => v.id);

export function getRadarView(id: string): RadarViewPreset | undefined {
  return RADAR_VIEWS.find((v) => v.id === id);
}

export const DEFAULT_RADAR_VIEW = "national";

export const RADAR_PRODUCTS = ["reflectivity"] as const;
export type RadarProduct = (typeof RADAR_PRODUCTS)[number];

export const DEFAULT_RADAR_PRODUCT: RadarProduct = "reflectivity";
