// Warning polygons for the radar overlay, from the NWS alert `geometry`.
//
// Storm-based alerts carry a Polygon (or MultiPolygon) geometry; zone-based
// alerts have `geometry: null` and are left out (no zone outlines are looked
// up or guessed). Only the outer ring of each polygon is kept, as [lon, lat]
// pairs exactly as NWS sent them.

/**
 * Outer rings of a GeoJSON Polygon / MultiPolygon, [] for anything else.
 * @param {any} geometry
 * @returns {[number, number][][]}
 */
export function outerRings(geometry) {
  if (!geometry || typeof geometry !== "object") return [];
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  const rings = [];
  for (const poly of polys ?? []) {
    const outer = Array.isArray(poly) ? poly[0] : null;
    if (!Array.isArray(outer)) continue;
    const ring = [];
    for (const c of outer) {
      if (!Array.isArray(c)) continue;
      const lon = Number(c[0]);
      const lat = Number(c[1]);
      if (Number.isFinite(lon) && Number.isFinite(lat)) ring.push([lon, lat]);
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}
