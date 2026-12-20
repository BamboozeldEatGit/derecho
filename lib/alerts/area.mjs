// Area filter for the alert sync.
//
// ALERT_AREA is "CONUS" (default: the 48 contiguous states plus DC), "ALL"
// (no filter), or a comma list of two-letter state/territory codes ("OK,TX").
// The live poll asks api.weather.gov for those areas (?area=...), and every
// feature is checked again here by its UGC codes, so replayed snapshots and
// live polls are filtered the same way. Marine zones (GMZ, ANZ, PZZ...) never
// match a state code, so they drop out of CONUS.

export const CONUS = [
  "AL", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "ID", "IL", "IN", "IA",
  "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX",
  "UT", "VT", "VA", "WA", "WV", "WI", "WY",
];

/**
 * @param {string | undefined | null} spec
 * @returns {{ name: string, states: string[] | null }} states null = no filter
 */
export function parseArea(spec) {
  const raw = String(spec ?? "").trim().toUpperCase();
  if (!raw || raw === "CONUS") return { name: "CONUS", states: CONUS };
  if (raw === "ALL") return { name: "ALL", states: null };
  const states = [...new Set(raw.split(/[\s,]+/).filter((s) => /^[A-Z]{2}$/.test(s)))];
  if (!states.length) throw new Error(`ALERT_AREA "${spec}" has no two-letter state codes (use CONUS, ALL or e.g. "OK,TX")`);
  return { name: states.join(","), states };
}

/** The states a feature covers, from its UGC codes (e.g. "OKC109" -> "OK"). */
export function statesOf(feature) {
  const ugc = feature?.properties?.geocode?.UGC ?? [];
  return new Set(ugc.map((c) => String(c).slice(0, 2).toUpperCase()));
}

/** Does this feature fall in the area? */
export function inArea(feature, area) {
  if (!area?.states) return true;
  const s = statesOf(feature);
  return area.states.some((x) => s.has(x));
}

/** The live URL for an area. */
export function activeAlertsUrlFor(area, base = "https://api.weather.gov") {
  if (!area?.states) return `${base}/alerts/active`;
  return `${base}/alerts/active?area=${area.states.join(",")}`;
}
