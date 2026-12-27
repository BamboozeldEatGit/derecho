// Map geometry for the show, done once in Node so the browser only draws SVG
// paths (no WebGL, no tiles: deterministic on a 2-core software renderer).
//
// Projection: Albers equal-area conic for the lower 48 (standard parallels
// 29.5 N / 45.5 N, central meridian 96 W), the usual US broadcast map.
// Borders: US Census Bureau cartographic boundaries via the us-atlas package.

import { createRequire } from "node:module";
import { feature, mesh } from "topojson-client";

const require = createRequire(import.meta.url);

const RAD = Math.PI / 180;
const P1 = 29.5 * RAD;
const P2 = 45.5 * RAD;
const LAT0 = 37.5 * RAD;
const LON0 = -96 * RAD;
const N = (Math.sin(P1) + Math.sin(P2)) / 2;
const C = Math.cos(P1) ** 2 + 2 * N * Math.sin(P1);
const RHO0 = Math.sqrt(C - 2 * N * Math.sin(LAT0)) / N;

/** Raw Albers (unit sphere) -> [x, y] with y down. */
function albersRaw(lon, lat) {
  const rho = Math.sqrt(C - 2 * N * Math.sin(lat * RAD)) / N;
  const theta = N * (lon * RAD - LON0);
  return [rho * Math.sin(theta), -(RHO0 - rho * Math.cos(theta))];
}

/** The map space: lower-48 fitted into W x H (map units = 1080p pixels at zoom 1). */
export const MAP = { width: 1920, height: 1080, left: 300, right: 300, top: 180, bottom: 150 };

// Fit from the lower-48 corners (precomputed bounds of the projected CONUS outline).
const SW = albersRaw(-124.8, 24.4);
const BOUNDS = (() => {
  const pts = [
    [-124.8, 48.4], [-124.4, 40.0], [-117.1, 32.5], [-97.2, 25.8], [-80.1, 25.1], [-81.4, 30.7], [-75.5, 35.2], [-69.9, 41.7], [-66.9, 44.8], [-67.8, 47.1], [-95.2, 49.4], [-110, 49.0], [-123, 49.0],
  ].map(([lo, la]) => albersRaw(lo, la));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
})();
void SW;
const FIT = (() => {
  const w = MAP.width - MAP.left - MAP.right;
  const h = MAP.height - MAP.top - MAP.bottom;
  const k = Math.min(w / (BOUNDS.x1 - BOUNDS.x0), h / (BOUNDS.y1 - BOUNDS.y0));
  const ox = MAP.left + (w - k * (BOUNDS.x1 - BOUNDS.x0)) / 2 - k * BOUNDS.x0;
  const oy = MAP.top + (h - k * (BOUNDS.y1 - BOUNDS.y0)) / 2 - k * BOUNDS.y0;
  return { k, ox, oy };
})();

/** lon/lat -> map units. */
export function project(lon, lat) {
  const [x, y] = albersRaw(lon, lat);
  return [FIT.ox + FIT.k * x, FIT.oy + FIT.k * y];
}

function ringPath(ring, tol) {
  let d = "";
  let last = null;
  let n = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = project(ring[i][0], ring[i][1]);
    if (last && i < ring.length - 1 && Math.abs(x - last[0]) < tol && Math.abs(y - last[1]) < tol) continue;
    d += `${n === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    last = [x, y];
    n++;
  }
  return n > 2 ? `${d}Z` : "";
}

/** GeoJSON geometry -> SVG path data in map units (lightly simplified). */
export function geometryPath(geom, tol = 0.6) {
  if (!geom) return "";
  if (geom.type === "Polygon") return geom.coordinates.map((r) => ringPath(r, tol)).join("");
  if (geom.type === "MultiPolygon") return geom.coordinates.map((p) => p.map((r) => ringPath(r, tol)).join("")).join("");
  if (geom.type === "GeometryCollection") return geom.geometries.map((g) => geometryPath(g, tol)).join("");
  if (geom.type === "LineString") return geom.coordinates.map((c, i) => { const [x, y] = project(c[0], c[1]); return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`; }).join("");
  if (geom.type === "MultiLineString") return geom.coordinates.map((l) => geometryPath({ type: "LineString", coordinates: l }, tol)).join("");
  return "";
}

const NON_CONUS = new Set(["02", "15", "60", "66", "69", "72", "78"]);

let statesCache = null;
/** Lower-48 state shapes, interior borders and the nation outline (US Census via us-atlas). */
export function basemap() {
  if (statesCache) return statesCache;
  const topo = require("us-atlas/states-10m.json");
  const states = feature(topo, topo.objects.states).features.filter((f) => !NON_CONUS.has(String(f.id)));
  const land = states.map((f) => geometryPath(f.geometry, 0.7)).join("");
  const borders = geometryPath(mesh(topo, topo.objects.states, (a, b) => a !== b && !NON_CONUS.has(String(a.id)) && !NON_CONUS.has(String(b.id))), 0.7);
  // Label point per state: the centroid of its largest polygon's outer ring.
  const labels = states.map((f) => {
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    const ring = polys.map((p) => p[0]).sort((a, b) => b.length - a.length)[0];
    const pts = ring.map(([lo, la]) => project(lo, la));
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[i + 1];
      const c = x0 * y1 - x1 * y0;
      a += c;
      cx += (x0 + x1) * c;
      cy += (y0 + y1) * c;
    }
    return { name: f.properties.name, x: cx / (3 * a), y: cy / (3 * a) };
  });
  statesCache = { land, borders, labels, source: "US Census Bureau cartographic boundaries (us-atlas states-10m)" };
  return statesCache;
}

let countiesCache = null;
/** County shapes by 5-digit FIPS (for zone-less county alerts). */
export function countyPaths(fipsList) {
  if (!countiesCache) {
    const topo = require("us-atlas/counties-10m.json");
    countiesCache = new Map(feature(topo, topo.objects.counties).features.map((f) => [String(f.id).padStart(5, "0"), f.geometry]));
  }
  return fipsList.map((f) => geometryPath(countiesCache.get(f), 0.5)).join("");
}

/** A camera that centres a lon/lat at a zoom (scale) on the 1920x1080 frame, with an x offset for a side card. */
export function cameraFor(lon, lat, zoom, { offsetX = 0, offsetY = 0 } = {}) {
  const [x, y] = project(lon, lat);
  return { x, y, zoom, cx: 960 + offsetX, cy: 540 + offsetY };
}
