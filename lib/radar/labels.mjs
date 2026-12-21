// Derecho radar label declutter (docs/RADAR.md, "Place labels follow the
// echoes"). Plain JS so the overlay, the tests and Node all share it.
//
// Major cities are always labelled, for orientation. Smaller places (towns,
// villages and the smaller OpenMapTiles cities) are labelled only where the
// radar shows an echo at or above the lowest drawn level (5 dBZ) near the
// place, or where the place is inside a warning polygon on the map.
//
// The echo test reads a mask made once per radar frame (when the frame is
// prepared for the view), never the WebGL canvas: one bit per screen pixel,
// set where the radar is drawn. A place counts as "under an echo" when at
// least ECHO_MIN_PIXELS drawn pixels lie in the (2 * ECHO_SAMPLE_RADIUS_PX + 1)
// px square centred on its point, counted pixel by pixel: the radius keeps a
// town on the edge of a cell from blinking, the minimum keeps a stray speck of
// clutter (one or two pixels) from naming a dry town. (An earlier draft summed
// whole 4x4 blocks touching the square, which read a 20x20 box shifted up to
// 3 px off the place and named Gadsden, AL from rain that had already left.)
//
// Hysteresis: a small place shows while any of the last ECHO_HOLD_FRAMES loop
// frames (the frame on screen and the ones just before it, in time order) had
// an echo at it. It appears with the first frame that has rain over it and
// leaves only after that many frames in a row without. Labels fade in and out
// over LABEL_FADE_MS with the Derecho standard easing.

/** OpenMapTiles `place` classes the declutter applies to. */
export const DECLUTTER_CLASSES = ["city", "town", "village"];

/**
 * Major city: OpenMapTiles class "city" with rank 1..MAJOR_CITY_MAX_RANK.
 * City ranks come from Natural Earth's scale rank (1 = largest); rank 6 still
 * holds Birmingham, Charlotte, Mobile, Little Rock, Chattanooga and Huntsville,
 * rank 7 is cities such as Dothan, Tupelo, Macon or Poplar Bluff, and
 * unranked OSM cities get 8 and above. So rank ≤ 6 = always labelled.
 */
export const MAJOR_CITY_MAX_RANK = 6;

/** Lowest drawn reflectivity (palette: below 5 dBZ is transparent). */
export const ECHO_MIN_DBZ = 5;
/** Sample radius around a place's point, in screen pixels (a 17x17 px box). */
export const ECHO_SAMPLE_RADIUS_PX = 8;
/** Drawn pixels needed in that box (about 4 %): rain, not a stray speck. */
export const ECHO_MIN_PIXELS = 12;
/** A small place stays while any of the last N frames had an echo at it. */
export const ECHO_HOLD_FRAMES = 3;
/** Label fade in / out, and the standard easing (as the bug and the page fades). */
export const LABEL_FADE_MS = 250;
export const LABEL_FADE_EASING = [0.4, 0, 0.2, 1];

const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Always labelled: a city of rank ≤ MAJOR_CITY_MAX_RANK. */
export function isMajorCity(props) {
  return props?.class === "city" && num(props?.rank, 99) <= MAJOR_CITY_MAX_RANK;
}

/** Labelled only under an echo or a warning: towns, villages, smaller cities. */
export function isSmallPlace(props) {
  if (!props || !DECLUTTER_CLASSES.includes(props.class)) return false;
  return !isMajorCity(props);
}

/** MapLibre filter for the always-on city layer (matches isMajorCity). */
export const MAJOR_CITY_FILTER = ["all", ["==", ["get", "class"], "city"], ["<=", ["coalesce", ["get", "rank"], 99], MAJOR_CITY_MAX_RANK]];

// ---------------------------------------------------------------------------
// Echo mask
// ---------------------------------------------------------------------------

/**
 * Echo mask from RGBA pixels (ImageData.data) of the radar frame as drawn for
 * the view: one bit per pixel, set where it is drawn (alpha > 0, i.e.
 * reflectivity ≥ ECHO_MIN_DBZ: the ingester writes everything below 5 dBZ and
 * no-data as alpha 0). 1920x1080 → 259 KB per frame.
 */
export function echoMask(rgba, width, height) {
  const stride = Math.ceil(width / 32);
  const bits = new Uint32Array(stride * height);
  let i = 3;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++, i += 4) {
      if (rgba[i] !== 0) bits[row + (x >>> 5)] |= 1 << (x & 31);
    }
  }
  return { width, height, stride, bits };
}

/** Drawn pixels in the square of half-side `radius` px centred on (x, y) (x, y rounded to the pixel). */
export function echoCount(mask, x, y, radius = ECHO_SAMPLE_RADIUS_PX, stopAt = Infinity) {
  if (!mask) return 0;
  const { width, height, stride, bits } = mask;
  const cx = Math.round(x);
  const cy = Math.round(y);
  const x0 = Math.max(0, cx - radius);
  const x1 = Math.min(width - 1, cx + radius);
  const y0 = Math.max(0, cy - radius);
  const y1 = Math.min(height - 1, cy + radius);
  let sum = 0;
  for (let r = y0; r <= y1; r++) {
    const row = r * stride;
    for (let c = x0; c <= x1; c++) {
      if (bits[row + (c >>> 5)] & (1 << (c & 31))) sum++;
    }
    if (sum >= stopAt) return sum;
  }
  return sum;
}

/** At least `minPixels` drawn pixels in the (2 * radius + 1) px square around (x, y)? */
export function echoNear(mask, x, y, radius = ECHO_SAMPLE_RADIUS_PX, minPixels = ECHO_MIN_PIXELS) {
  if (!mask) return false;
  const need = Math.max(1, minPixels);
  return echoCount(mask, x, y, radius, need) >= need;
}

// ---------------------------------------------------------------------------
// Warnings
// ---------------------------------------------------------------------------

/** Ray casting; ring is [[lon, lat], ...] (closed or not). */
export function pointInPolygon(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside any of the warning polygons drawn on the map? */
export function inWarning(lon, lat, polygons) {
  for (const ring of polygons ?? []) if (Array.isArray(ring) && ring.length >= 3 && pointInPolygon(lon, lat, ring)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** Frame indices that count for frame `index` (it and the ones before it, in time order). */
export function holdWindow(index, hold = ECHO_HOLD_FRAMES) {
  const out = [];
  for (let i = Math.max(0, index - hold + 1); i <= index; i++) out.push(i);
  return out;
}

/**
 * Which places to label for the frame on screen.
 *   places     [{ id, class, rank, lon, lat, x, y }] (x, y: screen pixels)
 *   masks      echo mask per loop frame (oldest first); null = not ready yet
 *   frameIndex the frame on screen (-1 or no masks: radar not shown)
 *   warnings   polygons drawn on the map ([[lon, lat], ...] each)
 *   previous   Set of ids shown before (kept while a needed mask is not ready)
 *   hold       ECHO_HOLD_FRAMES
 * Major cities are always in. Returns a Set of ids.
 * @param {{ places: Array<{ id: number, class: string, rank?: number, lon: number, lat: number, x: number, y: number }>, masks?: Array<{ width: number, height: number, stride: number, bits: Uint32Array } | null>, frameIndex?: number, warnings?: Array<Array<[number, number]>>, previous?: Set<number>, hold?: number, radius?: number, minPixels?: number }} opts
 * @returns {Set<number>}
 */
export function visiblePlaces({ places, masks = [], frameIndex = -1, warnings = [], previous = new Set(), hold = ECHO_HOLD_FRAMES, radius = ECHO_SAMPLE_RADIUS_PX, minPixels = ECHO_MIN_PIXELS }) {
  const shown = new Set();
  const win = frameIndex >= 0 && frameIndex < masks.length ? holdWindow(frameIndex, hold) : [];
  const ready = win.every((i) => masks[i]);
  for (const p of places) {
    if (isMajorCity(p)) {
      shown.add(p.id);
      continue;
    }
    if (inWarning(p.lon, p.lat, warnings)) {
      shown.add(p.id);
      continue;
    }
    if (win.length === 0) continue; // no radar on screen: no echo anywhere
    if (!ready) {
      if (previous.has(p.id)) shown.add(p.id); // a frame still being prepared: keep as is
      continue;
    }
    if (win.some((i) => echoNear(masks[i], p.x, p.y, radius, minPixels))) shown.add(p.id);
  }
  return shown;
}

// ---------------------------------------------------------------------------
// Fade
// ---------------------------------------------------------------------------

/** cubic-bezier(x1, y1, x2, y2) as a function of t in [0, 1]. */
export function cubicBezier(x1, y1, x2, y2) {
  const bx = (t) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t ** 2 * (1 - t) + t ** 3;
  const by = (t) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t ** 2 * (1 - t) + t ** 3;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bx(mid) < x) lo = mid;
      else hi = mid;
    }
    return by((lo + hi) / 2);
  };
}

export const easeStandard = cubicBezier(...LABEL_FADE_EASING);

/** Opacity of a fade from `from` to `to` that started at `start`, at time `now`. */
export function fadeOpacity(from, to, start, now, duration = LABEL_FADE_MS) {
  const t = Math.min(1, Math.max(0, (now - start) / duration));
  return from + (to - from) * easeStandard(t);
}

/** A place from a querySourceFeatures hit (OpenMapTiles `place` point). */
export function placeFromFeature(f) {
  const p = f?.properties ?? {};
  const c = f?.geometry?.type === "Point" ? f.geometry.coordinates : null;
  if (!c || f.id == null || !isSmallPlace(p)) return null;
  return {
    id: Number(f.id),
    class: p.class,
    rank: num(p.rank, 99),
    name: p.name ?? null,
    "name:en": p["name:en"] ?? null,
    name_en: p.name_en ?? null,
    lon: c[0],
    lat: c[1],
  };
}

/** GeoJSON for the small-place label layers. */
export function placesGeoJSON(places) {
  return {
    type: "FeatureCollection",
    features: places.map((p) => ({
      type: "Feature",
      id: p.id,
      properties: { class: p.class, rank: p.rank, name: p.name, "name:en": p["name:en"], name_en: p.name_en },
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
    })),
  };
}
