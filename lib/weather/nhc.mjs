// National Hurricane Center: CurrentStorms.json.

import { weatherClient, TTL } from "./http.mjs";
import { envelope, guarded } from "./result.mjs";

export const NHC_CURRENT_URL = "https://www.nhc.noaa.gov/CurrentStorms.json";

const CLASS = {
  TD: "Tropical Depression",
  TS: "Tropical Storm",
  HU: "Hurricane",
  MH: "Major Hurricane",
  STD: "Subtropical Depression",
  STS: "Subtropical Storm",
  PTC: "Post-tropical Cyclone",
  TY: "Typhoon",
  PC: "Potential Tropical Cyclone",
};

const link = (o) => (o && o.url ? { url: o.url, advisoryNumber: o.advNum ?? null, issued: o.issuance ?? null } : null);

export function mapStorm(s) {
  const kt = s.intensity != null && s.intensity !== "" ? Number(s.intensity) : null;
  return {
    id: s.id,
    name: s.name,
    classification: s.classification ?? null,
    classificationName: CLASS[s.classification] ?? s.classification ?? null,
    intensity: { value: kt, unitCode: "kt", converted: kt == null ? null : { value: Math.round(kt * 1.15078), unit: "mph" } },
    pressureMb: s.pressure != null && s.pressure !== "" ? Number(s.pressure) : null,
    position: { lat: s.latitudeNumeric ?? null, lon: s.longitudeNumeric ?? null, text: s.latitude && s.longitude ? `${s.latitude} ${s.longitude}` : null },
    movement: {
      fromDirectionDeg: s.movementDir ?? null,
      speed: { value: s.movementSpeed ?? null, unitCode: "kt", converted: s.movementSpeed == null ? null : { value: Math.round(s.movementSpeed * 1.15078), unit: "mph" } },
    },
    lastUpdate: s.lastUpdate ?? null,
    advisories: {
      public: link(s.publicAdvisory),
      forecast: link(s.forecastAdvisory),
      discussion: link(s.forecastDiscussion),
      windSpeedProbabilities: link(s.windSpeedProbabilities),
      graphics: link(s.forecastGraphics),
    },
  };
}

/** nhc_active_storms tool. Stale when the newest update is over 12 h old. */
export async function nhcActiveStorms(_input = {}, { client = weatherClient() } = {}) {
  return guarded(NHC_CURRENT_URL, async () => {
    const r = await client.getJson(NHC_CURRENT_URL, { ttlMs: TTL.medium, accept: "application/json" });
    const storms = (r.data.activeStorms ?? []).map(mapStorm);
    const newest = storms.map((s) => s.lastUpdate).filter(Boolean).sort().pop() ?? null;
    return {
      ...envelope({ source: NHC_CURRENT_URL, fetchedAt: r.fetchedAt, dataTime: newest, staleAfterSeconds: 12 * 3600, nowMs: client.now() }),
      count: storms.length,
      storms,
    };
  });
}
