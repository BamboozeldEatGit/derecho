// Distance and bearing on the WGS84 sphere (mean Earth radius). Plain JS (ESM)
// so the eve tools and scripts/test-cameras.mjs share it.

export const EARTH_RADIUS_MI = 3958.7613;
const RAD = Math.PI / 180;

/** Great-circle distance in statute miles (haversine). */
export function distanceMi(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing from point 1 to point 2, degrees true, 0..360. */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const y = Math.sin(dLon) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

const POINTS16 = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
/** 16-point compass name for a bearing. */
export function compass(deg) {
  return POINTS16[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** Outer rings of a Polygon / MultiPolygon. */
function outerRings(geom) {
  if (!geom) return [];
  if (geom.type === "Polygon") return [geom.coordinates[0]];
  if (geom.type === "MultiPolygon") return geom.coordinates.map((p) => p[0]);
  if (geom.type === "GeometryCollection") return (geom.geometries ?? []).flatMap(outerRings);
  return [];
}

/** Area-weighted centroid of a polygon's outer rings ({lat, lon}) or null. */
export function polygonCentroid(geom) {
  let A = 0, cx = 0, cy = 0;
  for (const ring of outerRings(geom)) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x0, y0] = ring[j];
      const [x1, y1] = ring[i];
      const f = x0 * y1 - x1 * y0;
      A += f;
      cx += (x0 + x1) * f;
      cy += (y0 + y1) * f;
    }
  }
  if (Math.abs(A) < 1e-12) {
    const pts = outerRings(geom).flat();
    if (!pts.length) return null;
    return { lon: pts.reduce((s, p) => s + p[0], 0) / pts.length, lat: pts.reduce((s, p) => s + p[1], 0) / pts.length };
  }
  A /= 2;
  return { lon: cx / (6 * A), lat: cy / (6 * A) };
}

/** Largest distance (mi) from a point to any polygon vertex: how far the polygon reaches. */
export function polygonReachMi(geom, lat, lon) {
  let max = 0;
  for (const ring of outerRings(geom)) for (const [x, y] of ring) max = Math.max(max, distanceMi(lat, lon, y, x));
  return max;
}
