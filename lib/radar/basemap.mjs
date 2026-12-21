// Derecho radar basemap: the MapLibre style under the radar (docs/RADAR.md,
// "Basemap"). Plain JS so the overlay, the tests and Node all share it.
//
// Map data: OpenFreeMap vector tiles (OpenMapTiles schema, OpenStreetMap data)
// from the public instance, or a self-hosted PMTiles extract of the same tiles.
// County lines below zoom 9 and the plain-border fallback: US Census
// cartographic boundaries (public domain, the us-atlas package), the borders
// the radar drew before the basemap existed.
//
// Order, bottom to top (BASEMAP_GROUPS):
//   basemap   land, water, rivers, interstates and major roads
//   radar     the MRMS reflectivity layer
//   lines     county, state and national borders (thin reference lines over
//             the echoes, as the radar has always drawn them)
//   warnings  NWS warning polygons from the alert sync
//   labels    place names, with dark halos so they read over radar colours
//
// Place labels: major cities straight from the tiles, always on; towns,
// villages and smaller cities from the "places" GeoJSON source, which the
// overlay fills with the places under an echo or a warning (labels.mjs).
//
// Colour rules (Derecho palette): forest/neutral only. No mint, no radar
// colour and no alert colour anywhere in the map; weather colours only ever
// come from the radar layer and the warnings layer's data.

import { MAJOR_CITY_FILTER } from "./labels.mjs";

/** Neutral and forest tokens (Derecho / Palette). */
export const BASEMAP_COLOURS = {
  land: "#011B16", // forest/950
  water: "#080E0C", // neutral/950, a touch darker and greyer than land
  waterway: "#0F1513", // neutral/925
  roadMajor: "#343D3A", // between neutral/800 and /700: interstates, subtle
  roadMinor: "#1D2522", // neutral/850: trunk and primary roads
  county: "#262D2B", // neutral/800
  state: "#5A6360", // neutral/600: brighter than counties
  nation: "#79837F", // neutral/500
  labelCity: "#EDF1F0", // neutral/100
  labelTown: "#C5CCCA", // neutral/300
  labelVillage: "#9EA7A4", // neutral/400
  labelState: "#79837F", // neutral/500
  halo: "#080E0C", // neutral/950
};

export const LABEL_FONTS = { regular: "Geist Regular", semibold: "Geist SemiBold" };

/** Required on screen with OpenFreeMap tiles (openfreemap.org: video and other clients). */
export const OPENFREEMAP_ATTRIBUTION = "OpenFreeMap © OpenMapTiles Data from OpenStreetMap";
export const CENSUS_ATTRIBUTION = "Borders: US Census Bureau";
export const RADAR_ATTRIBUTION = "Radar: NOAA MRMS";

export const OPENFREEMAP_TILEJSON = "https://tiles.openfreemap.org/planet";
export const DEFAULT_PMTILES_PATH = "/radar/basemap/us.pmtiles";
export const GLYPHS_PATH = "/radar/glyphs/{fontstack}/{range}.pbf";

export const BASEMAP_SOURCE = "openmaptiles";
export const CENSUS_SOURCES = { counties: "census-counties", states: "census-states", nation: "census-nation" };
export const RADAR_SOURCE = "radar";
export const RADAR_LAYER = "radar";
export const WARNINGS_SOURCE = "warnings";
export const WARNINGS_LAYER = "warnings";
/** Small places (towns, villages, smaller cities) the label declutter shows: lib/radar/labels.mjs. */
export const PLACES_SOURCE = "places";
/** Label layers fed by PLACES_SOURCE (text-opacity from the feature-state "o", the fade). */
export const PLACES_LAYERS = ["label-village", "label-town", "label-city-small"];

/** County lines switch from Census to OSM at this zoom (OpenMapTiles has admin_level 6 from z9). */
export const OSM_COUNTY_MINZOOM = 9;

// A fully transparent 1x1 PNG: the radar image source before the first frame.
export const EMPTY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";

const EMPTY_FC = { type: "FeatureCollection", features: [] };

// ---------------------------------------------------------------------------
// Configuration: public instance, self-hosted PMTiles, or no basemap
// ---------------------------------------------------------------------------

/**
 * Which tiles the radar map uses.
 *   NEXT_PUBLIC_RADAR_BASEMAP      openfreemap (default) | pmtiles | off
 *   NEXT_PUBLIC_RADAR_BASEMAP_URL  openfreemap: the TileJSON (default the public
 *                                  instance); pmtiles: the .pmtiles file (default
 *                                  /radar/basemap/us.pmtiles, served by Next.js
 *                                  from public/, or any http(s) URL that answers
 *                                  range requests)
 * Unknown values fall back to the public instance.
 */
export function basemapConfig(mode, url) {
  const m = String(mode ?? "").trim().toLowerCase();
  const u = String(url ?? "").trim();
  if (m === "off" || m === "none" || m === "census") return { mode: "off", url: null };
  if (m === "pmtiles") return { mode: "pmtiles", url: u || DEFAULT_PMTILES_PATH };
  return { mode: "openfreemap", url: u || OPENFREEMAP_TILEJSON };
}

/** Absolute URL in the browser (MapLibre and the PMTiles reader need one). */
export function absoluteUrl(url, origin) {
  if (!url) return url;
  if (/^[a-z]+:\/\//i.test(url)) return url;
  return `${String(origin ?? "").replace(/\/$/, "")}${url.startsWith("/") ? "" : "/"}${url}`;
}

/** The MapLibre vector source for a config (null when the basemap is off). */
export function basemapSource(config, origin) {
  if (config.mode === "off") return null;
  if (config.mode === "pmtiles") {
    return { type: "vector", url: `pmtiles://${absoluteUrl(config.url, origin)}`, attribution: OPENFREEMAP_ATTRIBUTION };
  }
  return { type: "vector", url: absoluteUrl(config.url, origin), attribution: OPENFREEMAP_ATTRIBUTION };
}

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

const NAME = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name"]];
const HALO = { "text-halo-color": BASEMAP_COLOURS.halo, "text-halo-width": 2, "text-halo-blur": 0.25 };

// Small-place labels fade with the feature-state "o" the overlay animates (0 until set).
const FADE = ["coalesce", ["feature-state", "o"], 0];
const CITY_LAYOUT = {
  "text-field": NAME,
  "text-font": [LABEL_FONTS.semibold],
  "text-size": ["interpolate", ["linear"], ["zoom"], 3, 14, 6, 18, 9, 22, 12, 24],
  "text-padding": ["interpolate", ["linear"], ["zoom"], 3, 30, 6, 14, 9, 8],
  "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
  "text-max-width": 8,
};

function osmLayers() {
  const S = BASEMAP_SOURCE;
  const P = PLACES_SOURCE;
  return {
    basemap: [
      {
        id: "water",
        type: "fill",
        source: S,
        "source-layer": "water",
        filter: ["!=", ["get", "brunnel"], "tunnel"],
        paint: { "fill-color": BASEMAP_COLOURS.water, "fill-antialias": true },
      },
      {
        id: "waterway",
        type: "line",
        source: S,
        "source-layer": "waterway",
        minzoom: 7,
        filter: ["match", ["get", "class"], ["river"], true, false],
        paint: { "line-color": BASEMAP_COLOURS.water, "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.6, 12, 2] },
      },
      {
        id: "road-minor",
        type: "line",
        source: S,
        "source-layer": "transportation",
        minzoom: 6,
        filter: ["all", ["match", ["get", "class"], ["trunk", "primary"], true, false], ["!=", ["get", "brunnel"], "tunnel"]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": BASEMAP_COLOURS.roadMinor,
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 9, 1, 12, 1.8],
        },
      },
      {
        id: "road-major",
        type: "line",
        source: S,
        "source-layer": "transportation",
        minzoom: 4,
        filter: ["all", ["==", ["get", "class"], "motorway"], ["!=", ["get", "brunnel"], "tunnel"], ["!=", ["get", "ramp"], 1]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": BASEMAP_COLOURS.roadMajor,
          "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.6, 6, 1, 9, 1.6, 12, 2.6],
        },
      },
    ],
    lines: [
      {
        id: "county-osm",
        type: "line",
        source: S,
        "source-layer": "boundary",
        minzoom: OSM_COUNTY_MINZOOM,
        filter: ["all", ["==", ["get", "admin_level"], 6], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": BASEMAP_COLOURS.county, "line-width": 0.9 },
      },
      {
        id: "state-osm",
        type: "line",
        source: S,
        "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
        layout: { "line-join": "round" },
        paint: { "line-color": BASEMAP_COLOURS.state, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 6, 1.5, 9, 2.2] },
      },
      {
        id: "nation-osm",
        type: "line",
        source: S,
        "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
        layout: { "line-join": "round" },
        paint: { "line-color": BASEMAP_COLOURS.nation, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 9, 2.4] },
      },
    ],
    labels: [
      {
        id: "label-state",
        type: "symbol",
        source: S,
        "source-layer": "place",
        minzoom: 3,
        maxzoom: 6.5,
        filter: ["==", ["get", "class"], "state"],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": [LABEL_FONTS.regular],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 11, 6, 14],
          "text-transform": "uppercase",
          "text-letter-spacing": 0.14,
          "text-max-width": 8,
          "text-padding": 8,
        },
        paint: { "text-color": BASEMAP_COLOURS.labelState, ...HALO },
      },
      {
        id: "label-village",
        type: "symbol",
        source: P,
        minzoom: 8.5,
        filter: ["==", ["get", "class"], "village"],
        layout: {
          "text-field": NAME,
          "text-font": [LABEL_FONTS.regular],
          "text-size": ["interpolate", ["linear"], ["zoom"], 8.5, 13, 12, 16],
          "text-padding": 10,
          "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
          "text-max-width": 8,
        },
        paint: { "text-color": BASEMAP_COLOURS.labelVillage, ...HALO, "text-opacity": FADE },
      },
      {
        id: "label-town",
        type: "symbol",
        source: P,
        minzoom: 6,
        filter: ["==", ["get", "class"], "town"],
        layout: {
          "text-field": NAME,
          "text-font": [LABEL_FONTS.regular],
          "text-size": ["interpolate", ["linear"], ["zoom"], 6, 14, 9, 17, 12, 19],
          "text-padding": ["interpolate", ["linear"], ["zoom"], 6, 24, 9, 10],
          "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
          "text-max-width": 8,
        },
        paint: { "text-color": BASEMAP_COLOURS.labelTown, ...HALO, "text-opacity": FADE },
      },
      {
        // Smaller cities (rank above MAJOR_CITY_MAX_RANK): the city style, shown like towns.
        id: "label-city-small",
        type: "symbol",
        source: P,
        minzoom: 3,
        filter: ["==", ["get", "class"], "city"],
        layout: CITY_LAYOUT,
        paint: { "text-color": BASEMAP_COLOURS.labelCity, ...HALO, "text-opacity": FADE },
      },
      {
        // Major cities: always on, for orientation (labels.mjs MAJOR_CITY_MAX_RANK).
        id: "label-city",
        type: "symbol",
        source: S,
        "source-layer": "place",
        minzoom: 3,
        filter: MAJOR_CITY_FILTER,
        layout: CITY_LAYOUT,
        paint: { "text-color": BASEMAP_COLOURS.labelCity, ...HALO },
      },
    ],
  };
}

function censusLines(fallback) {
  const vis = (on) => ({ visibility: on ? "visible" : "none" });
  return [
    {
      // Counties below z9 in both modes (OpenMapTiles has no counties there).
      id: "county-census",
      type: "line",
      source: CENSUS_SOURCES.counties,
      minzoom: 4.8,
      maxzoom: fallback ? 24 : OSM_COUNTY_MINZOOM,
      layout: { "line-join": "round" },
      paint: { "line-color": BASEMAP_COLOURS.county, "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.6, 9, 0.9] },
    },
    {
      id: "state-census",
      type: "line",
      source: CENSUS_SOURCES.states,
      layout: { "line-join": "round", ...vis(fallback) },
      paint: { "line-color": BASEMAP_COLOURS.state, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 6, 1.5, 9, 2.2] },
    },
    {
      id: "nation-census",
      type: "line",
      source: CENSUS_SOURCES.nation,
      layout: { "line-join": "round", ...vis(fallback) },
      paint: { "line-color": BASEMAP_COLOURS.nation, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 9, 2.4] },
    },
  ];
}

/** Layer ids by group, bottom to top. */
export const BASEMAP_GROUPS = ["basemap", "radar", "lines", "warnings", "labels"];

/**
 * The whole radar map style.
 *   config        basemapConfig(...)
 *   origin        window.location.origin (glyphs and a relative PMTiles path)
 *   radarCoords   the radar image's four corners [[w,n],[e,n],[e,s],[w,s]]
 * With config.mode "off" there is no OpenFreeMap source: land, the radar,
 * Census borders, warnings, no place names (the plain border fallback).
 */
export function buildRadarStyle({ config = basemapConfig(), origin = "", radarCoords = [[-130, 55], [-60, 55], [-60, 20], [-130, 20]] } = {}) {
  const source = basemapSource(config, origin);
  const fallback = !source;
  const osm = source ? osmLayers() : { basemap: [], lines: [], labels: [] };
  const sources = {
    [CENSUS_SOURCES.counties]: { type: "geojson", data: EMPTY_FC },
    [CENSUS_SOURCES.states]: { type: "geojson", data: EMPTY_FC },
    [CENSUS_SOURCES.nation]: { type: "geojson", data: EMPTY_FC },
    [RADAR_SOURCE]: { type: "image", url: EMPTY_PNG, coordinates: radarCoords },
    [WARNINGS_SOURCE]: { type: "geojson", data: EMPTY_FC },
  };
  if (source) {
    sources[BASEMAP_SOURCE] = source;
    sources[PLACES_SOURCE] = { type: "geojson", data: EMPTY_FC };
  }
  const layers = [
    { id: "land", type: "background", paint: { "background-color": BASEMAP_COLOURS.land } },
    ...osm.basemap,
    {
      id: RADAR_LAYER,
      type: "raster",
      source: RADAR_SOURCE,
      paint: { "raster-opacity": 1, "raster-fade-duration": 0, "raster-resampling": "nearest" },
    },
    ...censusLines(fallback),
    ...osm.lines,
    {
      id: WARNINGS_LAYER,
      type: "line",
      source: WARNINGS_SOURCE,
      layout: { "line-join": "round", "line-sort-key": ["get", "order"] },
      paint: { "line-color": ["get", "colour"], "line-width": 2.5, "line-opacity": ["get", "opacity"] },
    },
    ...osm.labels,
  ];
  const style = {
    version: 8,
    name: "Derecho radar",
    sources,
    layers,
  };
  if (source) style.glyphs = absoluteUrl(GLYPHS_PATH, origin);
  return style;
}

/** Which group a layer id belongs to. */
export function layerGroup(id) {
  if (id === "land" || id === "water" || id === "waterway" || id.startsWith("road-")) return "basemap";
  if (id === RADAR_LAYER) return "radar";
  if (id.startsWith("county-") || id.startsWith("state-") || id.startsWith("nation-")) return "lines";
  if (id === WARNINGS_LAYER) return "warnings";
  if (id.startsWith("label-")) return "labels";
  return "unknown";
}

/** Layers fed by the OpenFreeMap tiles (and the places taken from them): hidden when the basemap falls back. */
export function osmLayerIds(style) {
  return style.layers.filter((l) => l.source === BASEMAP_SOURCE || l.source === PLACES_SOURCE).map((l) => l.id);
}

/**
 * Layout changes that turn the plain-border fallback on: every OpenFreeMap
 * layer hidden, Census states and nation shown, Census counties at every zoom.
 * The radar, warnings and land are untouched. Returns [[layerId, prop, value]].
 */
export function fallbackChanges(style) {
  return [
    ...osmLayerIds(style).map((id) => [id, "visibility", "none"]),
    ["state-census", "visibility", "visible"],
    ["nation-census", "visibility", "visible"],
    ["county-census", "maxzoom", 24],
  ];
}

/** Apply fallbackChanges to a style object (tests, and the 2D renderer's view of it). */
export function applyFallback(style) {
  const out = structuredClone(style);
  for (const [id, prop, value] of fallbackChanges(style)) {
    const layer = out.layers.find((l) => l.id === id);
    if (!layer) continue;
    if (prop === "maxzoom") layer.maxzoom = value;
    else layer.layout = { ...(layer.layout ?? {}), [prop]: value };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Health: when the tiles fail, fall back to the plain borders
// ---------------------------------------------------------------------------

export const BASEMAP_TIMEOUT_MS = 12_000;
export const BASEMAP_MAX_TILE_ERRORS = 4;

export function initialBasemapHealth(config) {
  return { status: config?.mode === "off" ? "off" : "loading", tilesLoaded: 0, tileErrors: 0, reason: null };
}

/**
 * Basemap health, a small reducer the overlay feeds from MapLibre events.
 *   { type: "tile" }            a basemap tile loaded
 *   { type: "error", tile }     a basemap source error (tile: true for one tile,
 *                               false for the TileJSON / PMTiles header itself)
 *   { type: "timeout" }         BASEMAP_TIMEOUT_MS passed since the map started
 * Falls back (and stays there until the overlay remounts) when the TileJSON or
 * PMTiles header fails, when BASEMAP_MAX_TILE_ERRORS tiles fail before any
 * loads, or when no tile has loaded by the timeout. A few failed tiles after
 * others loaded keep the basemap (MapLibre retries them on the next view).
 */
export function basemapHealth(state, event) {
  if (state.status === "off" || state.status === "fallback") return state;
  switch (event?.type) {
    case "tile":
      return { ...state, status: "ok", tilesLoaded: state.tilesLoaded + 1 };
    case "error": {
      if (!event.tile) return { ...state, status: "fallback", reason: "basemap source unavailable" };
      const tileErrors = state.tileErrors + 1;
      if (state.tilesLoaded === 0 && tileErrors >= BASEMAP_MAX_TILE_ERRORS) {
        return { ...state, tileErrors, status: "fallback", reason: "basemap tiles unavailable" };
      }
      return { ...state, tileErrors };
    }
    case "timeout":
      if (state.tilesLoaded === 0) return { ...state, status: "fallback", reason: "basemap tiles timed out" };
      return state;
    default:
      return state;
  }
}

/** The credit line on screen for the radar's current state. */
export function attributionText(status) {
  const map = status === "fallback" || status === "off" || status === "2d" ? CENSUS_ATTRIBUTION : OPENFREEMAP_ATTRIBUTION;
  return `${map} · ${RADAR_ATTRIBUTION}`;
}

// ---------------------------------------------------------------------------
// Radar image in Web Mercator
// ---------------------------------------------------------------------------

const D2R = Math.PI / 180;
export function mercatorY(lat) {
  return Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));
}
export function latFromMercatorY(y) {
  return (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / D2R;
}

/**
 * How to redraw a lat/lon (equirectangular) radar texture so its rows are
 * linear in Web Mercator over `view` [w, s, e, n], at outW x outH pixels.
 * MapLibre places an image source linearly in Mercator between its corners,
 * so with these rows each echo lands on its true latitude. Columns stay
 * linear in longitude (both projections agree there).
 *
 * Returns { dx, dw, sx, sw, rows } for drawImage strips: output columns
 * dx..dx+dw take source columns sx..sx+sw; rows[j] is the source row for
 * output row j, or -1 outside the frame. Nearest sampling, no blending.
 */
export function mercatorRowPlan(frameBounds, view, outW, outH, imgW, imgH) {
  const [fw, fs, fe, fn] = frameBounds;
  const [vw, vs, ve, vn] = view;
  const x0 = Math.max(vw, fw);
  const x1 = Math.min(ve, fe);
  const empty = { dx: 0, dw: 0, sx: 0, sw: 0, rows: new Array(outH).fill(-1) };
  if (x1 <= x0) return empty;
  const dx = ((x0 - vw) / (ve - vw)) * outW;
  const dw = ((x1 - x0) / (ve - vw)) * outW;
  const sx = ((x0 - fw) / (fe - fw)) * imgW;
  const sw = ((x1 - x0) / (fe - fw)) * imgW;
  const yn = mercatorY(vn);
  const ys = mercatorY(vs);
  const rows = new Array(outH);
  for (let j = 0; j < outH; j++) {
    const lat = latFromMercatorY(yn + ((j + 0.5) / outH) * (ys - yn));
    if (lat > fn || lat < fs) {
      rows[j] = -1;
      continue;
    }
    rows[j] = Math.min(imgH - 1, Math.max(0, Math.floor(((fn - lat) / (fn - fs)) * imgH)));
  }
  return { dx, dw, sx, sw, rows };
}

/** Image-source corners for view bounds [w, s, e, n]. */
export function boundsToCoords([w, s, e, n]) {
  return [[w, n], [e, n], [e, s], [w, s]];
}

// ---------------------------------------------------------------------------
// Warnings as GeoJSON (colour and order from the overlay's helpers)
// ---------------------------------------------------------------------------

/**
 * alerts: already in draw order (lib/radar/warnings.mjs drawOrder, most
 * severe last). colourOf(severity) gives the tier colour. Stale sync data is
 * drawn at staleAlpha. Each polygon becomes a closed line, sorted so the most
 * severe draws on top.
 */
export function warningsGeoJSON(alerts, colourOf, stale, staleAlpha) {
  return {
    type: "FeatureCollection",
    features: alerts
      .filter((a) => Array.isArray(a.polygon) && a.polygon.length >= 3)
      .map((a, i) => {
        const ring = a.polygon.map(([lon, lat]) => [lon, lat]);
        const [f0, f1] = ring[0];
        const [l0, l1] = ring[ring.length - 1];
        if (f0 !== l0 || f1 !== l1) ring.push([f0, f1]);
        return {
          type: "Feature",
          id: i,
          properties: { id: a.id, event: a.event, colour: colourOf(a.severity), order: i, opacity: stale ? staleAlpha : 1 },
          geometry: { type: "LineString", coordinates: ring },
        };
      }),
  };
}
