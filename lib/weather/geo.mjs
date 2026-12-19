// Small GeoJSON helpers: bounding boxes and point-in-polygon.

function* positions(geom) {
  if (!geom) return;
  const { type, coordinates, geometries } = geom;
  if (type === "GeometryCollection") {
    for (const g of geometries ?? []) yield* positions(g);
  } else if (type === "Point") yield coordinates;
  else if (type === "LineString" || type === "MultiPoint") yield* coordinates;
  else if (type === "Polygon" || type === "MultiLineString") for (const r of coordinates) yield* r;
  else if (type === "MultiPolygon") for (const p of coordinates) for (const r of p) yield* r;
}

/** [west, south, east, north] or null. */
export function bbox(geom) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of positions(geom)) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(lon, lat, rings) {
  if (!rings?.length || !inRing(lon, lat, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(lon, lat, rings[k])) return false;
  return true;
}

/** Is the point inside a Polygon / MultiPolygon / GeometryCollection? */
export function containsPoint(geom, lon, lat) {
  if (!geom) return false;
  if (geom.type === "Polygon") return inPolygon(lon, lat, geom.coordinates);
  if (geom.type === "MultiPolygon") return geom.coordinates.some((p) => inPolygon(lon, lat, p));
  if (geom.type === "GeometryCollection") return (geom.geometries ?? []).some((g) => containsPoint(g, lon, lat));
  return false;
}
