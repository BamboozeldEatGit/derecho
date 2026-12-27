// Fixed places the show may ask NWS about. Coordinates are city centres;
// every value shown for them (highs, lows, chances, conditions) comes from
// that point's NWS forecast at render time, never from this file.

/** Cities on the national highs map (lower 48), spread so labels do not collide. */
export const HIGHS_MAP_CITIES = [
  { id: "seattle-wa", city: "Seattle", state: "WA", lat: 47.6062, lon: -122.3321 },
  { id: "portland-or", city: "Portland", state: "OR", lat: 45.5152, lon: -122.6784 },
  { id: "san-francisco-ca", city: "San Francisco", state: "CA", lat: 37.7749, lon: -122.4194 },
  { id: "los-angeles-ca", city: "Los Angeles", state: "CA", lat: 34.0522, lon: -118.2437 },
  { id: "boise-id", city: "Boise", state: "ID", lat: 43.615, lon: -116.2023 },
  { id: "salt-lake-city-ut", city: "Salt Lake City", state: "UT", lat: 40.7608, lon: -111.891 },
  { id: "las-vegas-nv", city: "Las Vegas", state: "NV", lat: 36.1699, lon: -115.1398 },
  { id: "phoenix-az", city: "Phoenix", state: "AZ", lat: 33.4484, lon: -112.074 },
  { id: "billings-mt", city: "Billings", state: "MT", lat: 45.7833, lon: -108.5007 },
  { id: "denver-co", city: "Denver", state: "CO", lat: 39.7392, lon: -104.9903 },
  { id: "albuquerque-nm", city: "Albuquerque", state: "NM", lat: 35.0844, lon: -106.6504 },
  { id: "bismarck-nd", city: "Bismarck", state: "ND", lat: 46.8083, lon: -100.7837 },
  { id: "minneapolis-mn", city: "Minneapolis", state: "MN", lat: 44.9778, lon: -93.265 },
  { id: "omaha-ne", city: "Omaha", state: "NE", lat: 41.2565, lon: -95.9345 },
  { id: "kansas-city-mo", city: "Kansas City", state: "MO", lat: 39.0997, lon: -94.5786 },
  { id: "oklahoma-city-ok", city: "Oklahoma City", state: "OK", lat: 35.4676, lon: -97.5164 },
  { id: "dallas-tx", city: "Dallas", state: "TX", lat: 32.7767, lon: -96.797 },
  { id: "houston-tx", city: "Houston", state: "TX", lat: 29.7604, lon: -95.3698 },
  { id: "new-orleans-la", city: "New Orleans", state: "LA", lat: 29.9511, lon: -90.0715 },
  { id: "chicago-il", city: "Chicago", state: "IL", lat: 41.8781, lon: -87.6298 },
  { id: "detroit-mi", city: "Detroit", state: "MI", lat: 42.3314, lon: -83.0458 },
  { id: "nashville-tn", city: "Nashville", state: "TN", lat: 36.1627, lon: -86.7816 },
  { id: "atlanta-ga", city: "Atlanta", state: "GA", lat: 33.749, lon: -84.388 },
  { id: "miami-fl", city: "Miami", state: "FL", lat: 25.7617, lon: -80.1918 },
  { id: "charlotte-nc", city: "Charlotte", state: "NC", lat: 35.2271, lon: -80.8431 },
  { id: "washington-dc", city: "Washington", state: "DC", lat: 38.9072, lon: -77.0369 },
  { id: "new-york-ny", city: "New York", state: "NY", lat: 40.7128, lon: -74.006 },
  { id: "boston-ma", city: "Boston", state: "MA", lat: 42.3601, lon: -71.0589 },
];

/** City cards for the East Coast flooding edition, south to north. */
export const EAST_COAST_CITIES = [
  { id: "raleigh-nc", name: "Raleigh, NC", city: "Raleigh", state: "NC", stateName: "North Carolina", lat: 35.7796, lon: -78.6382 },
  { id: "norfolk-va", name: "Norfolk, VA", city: "Norfolk", state: "VA", stateName: "Virginia", lat: 36.8508, lon: -76.2859 },
  { id: "washington-dc", name: "Washington, DC", city: "Washington", state: "DC", stateName: "District of Columbia", lat: 38.9072, lon: -77.0369 },
  { id: "philadelphia-pa", name: "Philadelphia, PA", city: "Philadelphia", state: "PA", stateName: "Pennsylvania", lat: 39.9526, lon: -75.1652 },
  { id: "new-york-ny", name: "New York, NY", city: "New York", state: "NY", stateName: "New York", lat: 40.7128, lon: -74.006 },
  { id: "boston-ma", name: "Boston, MA", city: "Boston", state: "MA", stateName: "Massachusetts", lat: 42.3601, lon: -71.0589 },
  { id: "portland-me", name: "Portland, ME", city: "Portland", state: "ME", stateName: "Maine", lat: 43.6591, lon: -70.2568 },
];

/** States the East Coast flooding edition covers (NC/GA up to New England). */
export const EAST_COAST_STATES = ["GA", "SC", "NC", "VA", "WV", "MD", "DC", "DE", "PA", "NJ", "NY", "CT", "RI", "MA", "VT", "NH", "ME"];

/** The flood-type NWS events the flooding edition reads, in NWS priority order. */
export const FLOOD_EVENTS = ["Flash Flood Emergency", "Flash Flood Warning", "Flood Warning", "Coastal Flood Warning", "Flash Flood Watch", "Flood Watch", "Coastal Flood Watch"];

export const STATE_FIPS = {
  AL: "01", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10", DC: "11", FL: "12", GA: "13", ID: "16", IL: "17", IN: "18", IA: "19",
  KS: "20", KY: "21", LA: "22", ME: "23", MD: "24", MA: "25", MI: "26", MN: "27", MS: "28", MO: "29", MT: "30", NE: "31", NV: "32", NH: "33",
  NJ: "34", NM: "35", NY: "36", NC: "37", ND: "38", OH: "39", OK: "40", OR: "41", PA: "42", RI: "44", SC: "45", SD: "46", TN: "47", TX: "48",
  UT: "49", VT: "50", VA: "51", WA: "53", WV: "54", WI: "55", WY: "56",
};

export const STATE_NAMES = {
  AL: "Alabama", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska",
  NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas",
  UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
