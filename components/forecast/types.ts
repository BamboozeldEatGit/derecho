export type ForecastShotName =
  | "title-card"
  | "outlook"
  | "city-card"
  | "end-card"
  | "radar-wide"
  | "split-view"
  | "quiet"
  | "big-picture-fallback";

export interface ForecastDay {
  date: string;
  dateShort: string;
  dayName: string;
  high: number;
  low: number;
  precip: number;
  condition: string;
}

export interface ForecastCity {
  id: string;
  name: string;
  city: string;
  state: string;
  stateName: string;
  lat: number;
  lon: number;
  office: string;
  timeZone: string;
  updated: string;
  updatedLabel: string;
  nearestPlace?: string | null;
  days: ForecastDay[];
}

export interface ForecastOutlookBrief {
  day: number;
  severe: boolean;
  category: string | null;
  riskArea: string | null;
  timing: string | null;
  summary?: string | null;
  issued?: string | null;
  valid?: string | null;
  expires?: string | null;
}

export interface ForecastRadarData {
  ok: boolean;
  label?: string | null;
  validTime?: string | null;
  fetchedAt?: string | null;
  image?: string | null;
  coords?: [number, number][];
  bounds?: [number, number, number, number];
  error?: string | null;
  sourceUrl?: string | null;
}

export interface ForecastScriptLine {
  section: string;
  speaker: string;
  text: string;
}

export interface ForecastRenderData {
  date: string;
  dateLong: string;
  dateShort: string;
  generatedAt: string;
  outlook: unknown;
  outlookBrief: ForecastOutlookBrief | null;
  cities: ForecastCity[];
  cheifRequired: boolean;
  headline: string;
  attribution: string;
  lines?: ForecastScriptLine[];
  guardContext?: string[];
  dropped?: unknown[];
}
