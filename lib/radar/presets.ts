// Derecho radar v1 view presets.
// Fixed bounds only — no free-form coordinates. All bounds are [west, south, east, north] in degrees.

export interface RadarViewPreset {
  id: string;
  label: string;
  bounds: [number, number, number, number];
  /** Time zone of the view's centre, used for the "Updated" label. */
  timeZone: string;
}

export const RADAR_VIEWS: RadarViewPreset[] = [
  { id: "national", label: "National (CONUS)", bounds: [-125.0, 24.0, -66.0, 50.0], timeZone: "America/Chicago" },
  { id: "south-plains", label: "South Plains", bounds: [-106.0, 30.0, -93.0, 39.0], timeZone: "America/Chicago" },
  { id: "southeast", label: "Southeast", bounds: [-90.0, 28.0, -78.0, 37.0], timeZone: "America/New_York" },
  { id: "midwest", label: "Midwest", bounds: [-94.0, 38.0, -82.0, 48.0], timeZone: "America/Chicago" },
  { id: "northeast", label: "Northeast", bounds: [-80.0, 39.0, -70.0, 46.0], timeZone: "America/New_York" },
  { id: "northern-plains", label: "Northern Plains", bounds: [-106.0, 42.0, -96.0, 49.0], timeZone: "America/Chicago" },
  { id: "west", label: "West", bounds: [-125.0, 32.0, -112.0, 43.0], timeZone: "America/Los_Angeles" },
  { id: "okc", label: "Oklahoma City", bounds: [-98.5, 34.8, -97.0, 35.8], timeZone: "America/Chicago" },
  { id: "dfw", label: "Dallas-Fort Worth", bounds: [-97.5, 32.2, -96.2, 33.2], timeZone: "America/Chicago" },
  { id: "austin", label: "Austin", bounds: [-98.0, 29.6, -97.3, 30.5], timeZone: "America/Chicago" },
] as const;

export const RADAR_VIEW_IDS = RADAR_VIEWS.map((v) => v.id);

export function getRadarView(id: string): RadarViewPreset | undefined {
  return RADAR_VIEWS.find((v) => v.id === id);
}

export const DEFAULT_RADAR_VIEW = "national";

export const RADAR_PRODUCTS = ["reflectivity"] as const;
export type RadarProduct = (typeof RADAR_PRODUCTS)[number];

export const DEFAULT_RADAR_PRODUCT: RadarProduct = "reflectivity";
