// Default cities and their Gazetteer-style center coordinates. Deterministic
// and small on purpose: NWS /points takes a lat/lon; the forecast CLI never
// geocodes silently or invents a location. FORECAST_CITIES can choose any of
// these known places (comma- or semicolon-separated, with or without the
// comma before the state: "Dallas, TX" / "Dallas TX").

export const CITY_CATALOG = [
  { id: "dallas-tx", name: "Dallas, TX", city: "Dallas", state: "TX", stateName: "Texas", lat: 32.7767, lon: -96.797, aliases: ["Dallas, Texas"] },
  { id: "oklahoma-city-ok", name: "Oklahoma City, OK", city: "Oklahoma City", state: "OK", stateName: "Oklahoma", lat: 35.4676, lon: -97.5164, aliases: ["Oklahoma City, Oklahoma"] },
  { id: "kansas-city-mo", name: "Kansas City, MO", city: "Kansas City", state: "MO", stateName: "Missouri", lat: 39.0997, lon: -94.5786, aliases: ["Kansas City, Missouri"] },
  { id: "nashville-tn", name: "Nashville, TN", city: "Nashville", state: "TN", stateName: "Tennessee", lat: 36.1627, lon: -86.7816, aliases: ["Nashville, Tennessee"] },
  { id: "atlanta-ga", name: "Atlanta, GA", city: "Atlanta", state: "GA", stateName: "Georgia", lat: 33.749, lon: -84.388, aliases: ["Atlanta, Georgia"] },
  { id: "chicago-il", name: "Chicago, IL", city: "Chicago", state: "IL", stateName: "Illinois", lat: 41.8781, lon: -87.6298, aliases: ["Chicago, Illinois"] },
  { id: "austin-tx", name: "Austin, TX", city: "Austin", state: "TX", stateName: "Texas", lat: 30.2672, lon: -97.7431, aliases: ["Austin, Texas"] },
];

export const DEFAULT_FORECAST_CITIES = CITY_CATALOG.map((c) => c.name).join(", ");

const byKey = new Map();
for (const c of CITY_CATALOG) {
  for (const key of [c.name, `${c.city} ${c.state}`, `${c.city}, ${c.state}`, ...(c.aliases ?? [])]) {
    const k = key.toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
    byKey.set(k, c);
  }
}

function normalizeKey(s) {
  return String(s ?? "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
}

function parseCityList(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return CITY_CATALOG.map((c) => c.name);
  if (text.includes(";")) return text.split(";").map((s) => s.trim()).filter(Boolean);
  // When a comma precedes a two-letter state ("Dallas, TX, Oklahoma City, OK"),
  // pair each state token with the preceding city token.
  const tokens = text.split(",").map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^[A-Za-z]{2}$/.test(token) && out.length && !/^[A-Za-z]{2}$/.test(out[out.length - 1])) {
      out[out.length - 1] = `${out[out.length - 1]}, ${token.toUpperCase()}`;
    } else {
      out.push(token);
    }
  }
  return out;
}

/**
 * Resolve FORECAST_CITIES. Unknown names are reported, never guessed.
 * @returns {{ cities: typeof CITY_CATALOG, dropped: { name: string, reason: string }[] }}
 */
export function forecastCities(env = process.env) {
  const raw = env?.FORECAST_CITIES?.trim();
  const names = parseCityList(raw);
  const cities = [];
  const dropped = [];
  const seen = new Set();
  for (const entry of names) {
    const city = byKey.get(normalizeKey(entry));
    if (!city) {
      dropped.push({ name: entry, reason: "not in the forecast city catalog (add its coordinates to lib/forecast/cities.mjs)" });
      continue;
    }
    if (seen.has(city.id)) continue;
    seen.add(city.id);
    cities.push(city);
  }
  if (!cities.length && raw) {
    // Never silently replace an explicit, unusable list with the defaults.
    return { cities: [], dropped };
  }
  return { cities, dropped };
}
