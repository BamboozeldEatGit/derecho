// US states and counties for the map targets (radar_view, split_view,
// map-follow, SPC watches): US Census boundaries from us-atlas (the same
// borders the radar draws in its fallback), so a county or a state named on
// air is found in real data, never geocoded or guessed. Server side only
// (reads the topojson from node_modules).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { feature } from "topojson-client";
import { bbox, containsPoint } from "../weather/geo.mjs";

export const STATE_ABBR = {
  Alabama: "AL", Alaska: "AK", Arizona: "AZ", Arkansas: "AR", California: "CA", Colorado: "CO", Connecticut: "CT", Delaware: "DE",
  "District of Columbia": "DC", Florida: "FL", Georgia: "GA", Hawaii: "HI", Idaho: "ID", Illinois: "IL", Indiana: "IN", Iowa: "IA",
  Kansas: "KS", Kentucky: "KY", Louisiana: "LA", Maine: "ME", Maryland: "MD", Massachusetts: "MA", Michigan: "MI", Minnesota: "MN",
  Mississippi: "MS", Missouri: "MO", Montana: "MT", Nebraska: "NE", Nevada: "NV", "New Hampshire": "NH", "New Jersey": "NJ",
  "New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", Ohio: "OH", Oklahoma: "OK", Oregon: "OR",
  Pennsylvania: "PA", "Rhode Island": "RI", "South Carolina": "SC", "South Dakota": "SD", Tennessee: "TN", Texas: "TX", Utah: "UT",
  Vermont: "VT", Virginia: "VA", Washington: "WA", "West Virginia": "WV", Wisconsin: "WI", Wyoming: "WY", "Puerto Rico": "PR",
};

let cached = null;

function load() {
  if (cached) return cached;
  const require = createRequire(import.meta.url);
  const read = (f) => JSON.parse(readFileSync(require.resolve(`us-atlas/${f}`), "utf8"));
  const st = read("states-10m.json");
  const co = read("counties-10m.json");
  const states = feature(st, st.objects.states).features.map((f) => {
    const name = f.properties?.name ?? "";
    return { fips: String(f.id).padStart(2, "0"), name, abbr: STATE_ABBR[name] ?? null, bounds: bbox(f.geometry), geometry: f.geometry };
  });
  const byFips = new Map(states.map((s) => [s.fips, s]));
  const counties = feature(co, co.objects.counties).features.map((f) => {
    const fips = String(f.id).padStart(5, "0");
    const s = byFips.get(fips.slice(0, 2));
    return { fips, name: f.properties?.name ?? "", state: s?.abbr ?? null, stateName: s?.name ?? null, bounds: bbox(f.geometry), geometry: f.geometry };
  });
  cached = { states, counties, countyByFips: new Map(counties.map((c) => [c.fips, c])) };
  return cached;
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/[.']/g, "").replace(/\s+/g, " ").trim();

/** A state by name or postal abbreviation ("Alabama", "AL"), or null. */
export function findState(name) {
  const n = norm(name);
  if (!n) return null;
  return load().states.find((s) => norm(s.name) === n || (s.abbr && s.abbr.toLowerCase() === n)) ?? null;
}

/** Every state, for text matching. */
export function allStates() {
  return load().states.filter((s) => s.abbr);
}

/**
 * Counties by name ("Coffee", "Coffee County", "Coffee, AL", "Coffee County, Alabama").
 * With no state: every county of that name (the caller refuses an ambiguous one).
 */
export function findCounties(raw) {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(.+?)(?:\s+(?:county|parish|borough))?\s*(?:,\s*(.+))?$/i);
  if (!m) return [];
  const name = norm(m[1].replace(/\s+(county|parish|borough)$/i, ""));
  const st = m[2] ? findState(m[2]) : null;
  if (m[2] && !st) return [];
  return load().counties.filter((c) => norm(c.name) === name && (!st || c.state === st.abbr));
}

/** A county by its 5-digit FIPS (from an NWS SAME code "001031" -> "01031"). */
export function countyByFips(fips) {
  return load().countyByFips.get(String(fips).padStart(5, "0").slice(-5)) ?? null;
}

/** The states a point is in (normally one). */
export function statesAt(lon, lat) {
  return load().states.filter((s) => s.bounds && lon >= s.bounds[0] && lon <= s.bounds[2] && lat >= s.bounds[1] && lat <= s.bounds[3] && containsPoint(s.geometry, lon, lat));
}

/** Union bounds of boxes. */
export function unionBounds(boxes) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const b of boxes) {
    if (!b) continue;
    w = Math.min(w, b[0]);
    s = Math.min(s, b[1]);
    e = Math.max(e, b[2]);
    n = Math.max(n, b[3]);
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

// Split states, county by county (official time zone boundaries; Gulf
// County, FL is itself split and is never guessed). Other split states
// (IN, KY, MI, TX, KS, NE, SD, ND, ID, OR, AK) are left out: no zone.
const FL_CENTRAL = ["Escambia", "Santa Rosa", "Okaloosa", "Walton", "Holmes", "Washington", "Bay", "Jackson", "Calhoun"];
const TN_EASTERN = ["Anderson", "Blount", "Bradley", "Campbell", "Carter", "Claiborne", "Cocke", "Grainger", "Greene", "Hamblen", "Hamilton", "Hancock", "Hawkins", "Jefferson", "Johnson", "Knox", "Loudon", "McMinn", "Meigs", "Monroe", "Morgan", "Polk", "Rhea", "Roane", "Scott", "Sevier", "Sullivan", "Unicoi", "Union", "Washington"];

/** The IANA zone of one county, or null when it is not certain. */
export function countyTimeZone(c, stateZones) {
  if (!c?.state) return null;
  if (c.state === "FL") return c.name === "Gulf" ? null : FL_CENTRAL.includes(c.name) ? "America/Chicago" : "America/New_York";
  if (c.state === "TN") return TN_EASTERN.includes(c.name) ? "America/New_York" : "America/Chicago";
  return stateZones[c.state] ?? null;
}

/** The county a point is in, or null. */
export function countyAt(lon, lat) {
  const st = statesAt(lon, lat);
  if (st.length !== 1) return null;
  return load().counties.find((c) => c.state === st[0].abbr && c.bounds && lon >= c.bounds[0] && lon <= c.bounds[2] && lat >= c.bounds[1] && lat <= c.bounds[3] && containsPoint(c.geometry, lon, lat)) ?? null;
}
