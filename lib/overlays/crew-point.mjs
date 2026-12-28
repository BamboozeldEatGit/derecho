// Crew pointing: a presenter (whoever is on air) sends Cheif or Gale from home
// to point at a warning or a place on the radar map with the tail pointer.
// Pure functions, shared by user/overlays/crew/CrewOverlay.tsx, the
// presenters' crew_point tool (lib/show-runner/crew-point.mjs) and
// scripts/test-overlays.mjs.
//
// Hussain (2026-12-22): the crew can move around and point; the dark disc
// fades away while they travel.
//
// The look is Figma's crew states (file g8XfnnEMf3jwJkGEzMCWJm, Youtube page):
// 6:21 "Cheif" (idle), 6:22 "Cheif w/ pointer collapse" (a soft rim comes up
// around the orb: the pointer is coming), 6:26 "Cheif w/ pointer out" (a mint
// rounded-triangle tail with a 4 px white stroke out of the bottom-right edge).
// Personality 30 States 46:15450 draws pointing without the disc (46:15485)
// and gives the timings: ring in 0.4 s ease out, ring to pointer 0.3 s, travel
// 0.6-1.2 s, hold at least 2 s, back to the corner in reverse.
//
// Targets ("pointTarget" prop):
//   alert:<id>     a warning in effect with a polygon (NWS id or the sync's event key): its centroid
//   place:<name>   a place labelled by the radar map on this output (lib/radar labels, read live)
//   <lat>,<lon>    a point
//   md:<number>    an SPC mesoscale discussion in effect: its polygon's centroid
//   watch:<number> a Tornado / Severe Thunderstorm Watch in effect: the middle of its counties
// A target is resolved against the map on screen (Radar Wide, Warning Focus,
// either Split View panel as the Split View page drew it, the Outlook map).
// No map, or the target off view: refused, never guessed.
//
// Motion (Derecho Motion guidelines): ease standard (0.4, 0, 0.2, 1), travel
// 600-1200 ms, no bounce, no flashing.

import { mercatorY } from "../radar/basemap.mjs";
import { cubicBezier } from "../radar/labels.mjs";
import { sceneWarnings, pickFocus, splitLayout } from "../scenes/warnings.mjs";
import { CREW_SIZE } from "./crew.mjs";
import { DERECHO_SCENES } from "../scenes/obs-scenes.mjs";

/** The scene of an overlay output path ("/7" Radar Wide ...); null for /streamout, /previewout and the rest. */
export function sceneForPath(pathname) {
  const m = /^\/(\d+)\/?$/.exec(String(pathname ?? ""));
  if (!m) return null;
  return DERECHO_SCENES.find((s) => s.number === Number(m[1]) && s.overlayUrl)?.name ?? null;
}

export const FRAME_W = 1920;
export const FRAME_H = 1080;
/** The safe frame the crew stays inside (scene drafts: 96 px sides, 54 px top and bottom). */
export const SAFE = { x: 96, y: 54, w: FRAME_W - 192, h: FRAME_H - 108 };
/** Scenes with a radar map a character can point at. */
export const POINT_SCENES = ["Radar Wide", "Warning Focus", "Split View", "Outlook"];
/** Split View panel A (components/scenes/SceneKit: SAFE_X, PANEL_TOP, HALF_W, SPLIT_H). */
export const SPLIT_PANEL_A = { x: 96, y: 118, w: 856, h: 640 };
export const SPLIT_SINGLE = { x: 96, y: 118, w: 1920 - 192, h: 640 };
/** Timings, ms (Figma page 30 "States", 46:15495-46:15509). */
export const POINT_MOTION = {
  /** "Ring in 0.4 s, ease out": at home the rim comes up (6:22) and the dark disc fades out, before the move */
  ringInMs: 400,
  /** "Ring to arrow 0.3 s": the tail pointer comes out (6:26) as the character starts to travel */
  pointerOutMs: 300,
  travelMinMs: 600,
  travelMaxMs: 1200,
  /** travel time per px of distance above the minimum */
  travelMsPerPx: 0.6,
  /** back: the pointer goes in, the glide home starts this far into it */
  pointerInMs: 300,
  returnDelayMs: 200,
  /** home: the rim goes down and the disc comes back */
  ringOutMs: 400,
  /** "Hold on target: at least 2 s"; the longest hold of all */
  minHoldMs: 2000,
  maxHoldMs: 12000,
  /** a new warning: pointer in faster, leave at once */
  preemptFoldMs: 200,
};
export const EASE = cubicBezier(0.4, 0, 0.2, 1);
/** "ease out" (the rim coming up) */
export const EASE_OUT = cubicBezier(0, 0, 0.2, 1);

/**
 * The tail pointer (Figma 6:30 on 6:26) in the character's 256 frame (disc r
 * 128 at 128,128; the character is drawn 200 px, so 1 frame unit = 200/256 px).
 * Figma aims it at 75.0 deg (bottom right); it turns about the centre to aim at
 * the target. Values from lib/overlays/crew-art.json (scripts/crew-art.mjs).
 */
export const POINTER = {
  frame: 256,
  aimDeg: 75.011,
  /** centre to the tip, frame units */
  tipR: 156.717,
  /** centre to the pointer's nearest point (outside the orb, r 93.3) */
  baseR: 102.576,
};
/** Frame units to px at the 200 px character. */
export const FRAME_PX = CREW_SIZE / POINTER.frame;
/** Character centre to target distance at the spot beside it (the tip, 122 px out, stops ~74 px short). */
export const SPOT_DIST = [196, 240, 300];

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, k) => a + (b - a) * k;

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

/**
 * Parse a pointTarget string.
 * @returns {{ kind: "alert", id: string } | { kind: "place", name: string } | { kind: "latlon", lat: number, lon: number } | { kind: "panel", panel: "a"|"b" } | { kind: "none" } | { kind: "invalid", error: string }}
 */
export function parseTarget(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { kind: "none" };
  const panel = /^panel:([ab])$/i.exec(s);
  if (panel) return { kind: "panel", panel: panel[1].toLowerCase() };
  const gfx = /^graphic:\s*(right|left|full|band)$/i.exec(s);
  if (gfx) return { kind: "graphic", slot: gfx[1].toLowerCase() };
  if (/^graphic:/i.test(s)) return { kind: "invalid", error: `"${s}": point at a graphic by its slot (graphic:right, graphic:left, graphic:full, graphic:band).` };
  const spc = /^(md|watch)\s*:\s*#?(\d{1,4})$/i.exec(s);
  if (spc) return { kind: spc[1].toLowerCase(), number: Number(spc[2]) };
  if (/^(md|watch)\s*:/i.test(s)) return { kind: "invalid", error: `"${s}": give the number SPC gave it (md:2544, watch:727).` };
  const m = /^(alert|place):(.+)$/i.exec(s);
  if (m) {
    const v = m[2].trim();
    if (!v) return { kind: "invalid", error: `"${s}": nothing after "${m[1]}:"` };
    return m[1].toLowerCase() === "alert" ? { kind: "alert", id: v } : { kind: "place", name: v };
  }
  const ll = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(s);
  if (ll) {
    const lat = Number(ll[1]);
    const lon = Number(ll[2]);
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return { kind: "invalid", error: `"${s}" is not a lat,lon` };
    return { kind: "latlon", lat, lon };
  }
  return { kind: "invalid", error: `"${s}" is not a target. Use alert:<id>, place:<name>, md:<number>, watch:<number>, panel:a|b, graphic:<slot> or <lat>,<lon>.` };
}

/** Area-weighted centroid [lon, lat] of the largest ring of a warning polygon. */
export function ringsCentroid(rings) {
  let best = null;
  for (const ring of rings ?? []) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    let a = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x0, y0] = ring[i];
      const [x1, y1] = ring[(i + 1) % ring.length];
      const f = x0 * y1 - x1 * y0;
      a += f;
      cx += (x0 + x1) * f;
      cy += (y0 + y1) * f;
    }
    a /= 2;
    let c;
    if (Math.abs(a) < 1e-12) {
      const n = ring.length;
      c = [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
    } else c = [cx / (6 * a), cy / (6 * a)];
    if (!best || Math.abs(a) > best.area) best = { area: Math.abs(a), c };
  }
  return best ? best.c : null;
}

const normName = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/,\s*[a-z]{2}$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** A place by name in the radar's place list ({ name, lon, lat }); the largest (lowest rank) wins a tie. */
export function findPlace(places, name) {
  const want = normName(name);
  if (!want) return null;
  const hits = (places ?? []).filter((p) => p && normName(p.name) === want && Number.isFinite(p.lon) && Number.isFinite(p.lat));
  hits.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  return hits[0] ?? null;
}

/** A warning in effect by NWS id or event key. */
export function findWarning(warnings, id) {
  const s = String(id ?? "");
  return (warnings ?? []).find((w) => w.id === s || w.key === s) ?? null;
}

// ---------------------------------------------------------------------------
// The map on screen
// ---------------------------------------------------------------------------

const TILE = 512;
const worldX = (lon) => ((lon + 180) / 360) * TILE;
const worldY = (lat) => ((Math.PI - mercatorY(lat)) / (2 * Math.PI)) * TILE;
const lonOfX = (x) => (x / TILE) * 360 - 180;
const latOfY = (y) => (2 * Math.atan(Math.exp(Math.PI - (y / TILE) * 2 * Math.PI)) - Math.PI / 2) * (180 / Math.PI);

/**
 * The bounds MapLibre shows after fitBounds(bounds, { padding: 0 }) in a w x h
 * container (Web Mercator, no bearing): the tighter axis fits exactly, the
 * other shows more. This is what RadarOverlay's map has on screen.
 */
export function mercatorFit([w, s, e, n], width, height, maxZoom = 22) {
  const x0 = worldX(w);
  const x1 = worldX(e);
  const y0 = worldY(n);
  const y1 = worldY(s);
  const scale = Math.min(width / (x1 - x0), height / (y1 - y0), 2 ** maxZoom);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hw = width / 2 / scale;
  const hh = height / 2 / scale;
  return [lonOfX(cx - hw), latOfY(cy + hh), lonOfX(cx + hw), latOfY(cy - hh)];
}

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} Rect
 * @typedef {{ viewBox: [number, number, number, number], rect: Rect, projection: "mercator" | "linear", source: string, places?: { name: string, lon: number, lat: number, rank?: number }[] | null, avoid?: Rect[] }} MapView
 */

/** lon/lat to 1920x1080 frame px on a map view. */
export function projectToFrame(lon, lat, view) {
  const [w, s, e, n] = view.viewBox;
  const { rect } = view;
  const x = rect.x + ((lon - w) / (e - w)) * rect.w;
  const y =
    view.projection === "linear"
      ? rect.y + ((n - lat) / (n - s)) * rect.h
      : rect.y + ((mercatorY(n) - mercatorY(lat)) / (mercatorY(n) - mercatorY(s))) * rect.h;
  return { x, y };
}

/** Avoid zones on a split panel: its label (bottom left, over the radar's Updated label) and its credit chip (bottom right). */
export function panelAvoid(rect) {
  return [
    { x: rect.x, y: rect.y + rect.h - 130, w: Math.min(660, rect.w), h: 130 },
    { x: rect.x + rect.w - 440, y: rect.y + rect.h - 48, w: 440, h: 48 },
  ];
}

/** The Outlook scene's legend / focus card (top right) and credit (bottom right). */
export const OUTLOOK_AVOID = [
  { x: 1920 - 96 - 460, y: 118, w: 460, h: 420 },
  { x: 1920 - 760, y: 1080 - 60, w: 760, h: 60 },
];

const MAP_PANEL_TYPES = ["warning", "map", "md", "watch"];

/**
 * @param {{ scene: string | null, published?: any, radarBounds?: number[] | null, warnings?: any[], view?: any }} args
 * Every map a character can point at on a scene: sceneMapView's, plus what the
 * scene pages reported they drew through the hub (view: the hub's
 * "view:update"): each Split View map panel, and the Outlook map.
 * @returns {{ ok: true, views: MapView[] } | { ok: false, error: string }}
 */
export function sceneMapViews(args) {
  const { scene, published = null, radarBounds = null, warnings = [], view = null } = args;
  if (scene === "Split View" && view?.rendered?.split) {
    const r = view.rendered.split;
    const views = (r.panels ?? [])
      .filter((p) => MAP_PANEL_TYPES.includes(p.type) && p.rect && Array.isArray(p.bounds))
      .map((p) => ({ viewBox: mercatorFit(p.bounds, p.rect.w, p.rect.h), rect: p.rect, projection: "mercator", source: `split-panel-${p.slot}`, slot: p.slot, places: null, avoid: panelAvoid(p.rect) }));
    if (!views.length) return { ok: false, error: `Split View (${r.layout}) has no map panel on screen.` };
    return { ok: true, views };
  }
  if (scene === "Outlook") {
    const vb = view?.rendered?.outlook?.viewBox;
    if (!Array.isArray(vb) || vb.length !== 4) return { ok: false, error: "The Outlook map has not reported its view yet." };
    return { ok: true, views: [{ viewBox: vb, rect: { x: 0, y: 0, w: FRAME_W, h: FRAME_H }, projection: "mercator", source: "outlook", places: null, avoid: OUTLOOK_AVOID }] };
  }
  const one = sceneMapView({ scene, published, radarBounds, warnings });
  return one.ok ? { ok: true, views: [one.view] } : one;
}

/** The point a panel holds (panel:a / panel:b), as a target string: its warning, MD, watch, or the middle of its map. */
export function panelTargetOf(view, panel) {
  const p = (view?.rendered?.split?.panels ?? []).find((x) => x.slot === panel);
  if (!p) return { ok: false, error: `Split View has no panel ${String(panel).toUpperCase()} on screen.` };
  if (p.type === "camera") return { ok: false, error: `Split View panel ${String(panel).toUpperCase()} is a camera, not a map.` };
  if (p.type === "outlook") return { ok: false, error: `Split View panel ${String(panel).toUpperCase()} is an outlook map; point at an MD or watch on Outlook instead.` };
  if (p.type === "warning" && p.alertId) return { ok: true, target: `alert:${p.alertId}` };
  if ((p.type === "md" || p.type === "watch") && p.number != null) return { ok: true, target: `${p.type}:${p.number}` };
  if (Array.isArray(p.bounds)) return { ok: true, target: `${((p.bounds[1] + p.bounds[3]) / 2).toFixed(4)},${((p.bounds[0] + p.bounds[2]) / 2).toFixed(4)}` };
  return { ok: false, error: `Split View panel ${String(panel).toUpperCase()} has no map.` };
}

/**
 * The radar map on screen for a scene, or why there is none.
 *  scene:       the OBS program scene (server) or the output's scene (overlay)
 *  published:   what this page's RadarOverlay says it shows (lib/radar/view-store), when it is on this page
 *  radarBounds: the bounds the full-frame radar fits (server: from its live view preset / Warning Focus)
 *  warnings:    sceneWarnings(...).warnings
 * @param {{ scene: string | null, published?: { viewBox: number[], width?: number, height?: number, projection?: string, places?: any[] | null } | null, radarBounds?: number[] | null, warnings?: any[] }} args
 * @returns {{ ok: true, view: MapView } | { ok: false, error: string }}
 */
export function sceneMapView({ scene, published = null, radarBounds = null, warnings = [] }) {
  if (scene === "Split View") {
    const n = warnings.length;
    if (n === 0) return { ok: false, error: "Split View has no warning panel on screen (no warning with a polygon)." };
    if (n === 1) {
      return {
        ok: false,
        error: "Split View with one warning: its panel is half or full width depending on the live camera, which this check cannot see. Point on Warning Focus or Radar Wide instead.",
      };
    }
    const { panels } = splitLayout(warnings, null);
    const b = panels[0]?.bounds;
    if (!b) return { ok: false, error: "Split View panel A has no map bounds." };
    const rect = SPLIT_PANEL_A;
    return { ok: true, view: { viewBox: mercatorFit(b, rect.w, rect.h), rect, projection: "mercator", source: "split-panel-a", places: null, avoid: panelAvoid(rect) } };
  }
  if (scene === "Radar Wide" || scene === "Warning Focus" || scene == null) {
    if (published && Array.isArray(published.viewBox) && published.viewBox.length === 4) {
      return {
        ok: true,
        view: {
          viewBox: published.viewBox,
          rect: { x: 0, y: 0, w: published.width ?? FRAME_W, h: published.height ?? FRAME_H },
          projection: published.projection === "linear" ? "linear" : "mercator",
          source: "radar-overlay",
          places: published.places ?? null,
          avoid: [],
        },
      };
    }
    if (scene == null) return { ok: false, error: "No radar map on this output." };
    if (radarBounds) {
      return { ok: true, view: { viewBox: mercatorFit(radarBounds, FRAME_W, FRAME_H), rect: { x: 0, y: 0, w: FRAME_W, h: FRAME_H }, projection: "mercator", source: "radar-fit", places: null, avoid: [] } };
    }
    return { ok: false, error: `The radar map on ${scene} is not drawn yet.` };
  }
  return { ok: false, error: `${scene ?? "This scene"} has no radar map to point at. Pointing works on ${POINT_SCENES.join(", ")}.` };
}

/** The bounds the full-frame radar fits on a scene (server side): the Warning Focus zoom, else the live view preset. */
export function fullRadarBounds({ scene, warnings, focusAlert = null, presetBounds = null }) {
  if (scene === "Warning Focus") {
    const f = pickFocus(warnings ?? [], focusAlert);
    if (f?.bounds) return f.bounds;
  }
  return presetBounds;
}

/** Edge margin: a target closer than this to the map's edge counts as off view. */
export const ON_VIEW_MARGIN = 24;

/**
 * Resolve a target to frame px on a map view.
 * @returns {{ ok: true, x: number, y: number, lon: number, lat: number, label: string } | { ok: false, error: string }}
 */
/** @param {any} target @param {MapView} view @param {any[]} [warnings] @param {any} [spc] */
export function resolveTarget(target, view, warnings = [], spc = null) {
  const t = typeof target === "string" ? parseTarget(target) : target;
  if (t.kind === "none") return { ok: false, error: "No target." };
  if (t.kind === "invalid") return { ok: false, error: t.error };
  if (t.kind === "panel") return { ok: false, error: "Split View panel targets must be resolved by the show runner." };
  if (t.kind === "graphic") return { ok: false, error: "Graphic targets are planned with planGraphicPoint." };
  let lon;
  let lat;
  let label;
  if (t.kind === "alert") {
    const w = findWarning(warnings, t.id);
    if (!w) return { ok: false, error: `No warning with a polygon in effect has id "${t.id}".` };
    const c = ringsCentroid(w.rings);
    if (!c) return { ok: false, error: `Warning "${t.id}" has no polygon.` };
    [lon, lat] = c;
    label = `${w.event} (${(w.areas ?? []).slice(0, 2).join("; ") || w.key})`;
  } else if (t.kind === "md") {
    const md = (spc?.mds ?? []).find((m) => Number(m.number) === t.number);
    if (!md) return { ok: false, error: `Mesoscale Discussion ${t.number} is not in effect.` };
    const c = md.polygon ? ringsCentroid([md.polygon]) : null;
    if (!c) return { ok: false, error: `MD ${t.number} has no area to point at.` };
    [lon, lat] = c;
    label = `MD ${t.number}`;
  } else if (t.kind === "watch") {
    const w = (spc?.watches ?? []).find((m) => Number(m.number) === t.number);
    if (!w) return { ok: false, error: `Watch ${t.number} is not in effect.` };
    if (!w.bounds) return { ok: false, error: `${w.label ?? `Watch ${t.number}`} has no counties to point at.` };
    lon = (w.bounds[0] + w.bounds[2]) / 2;
    lat = (w.bounds[1] + w.bounds[3]) / 2;
    label = w.label ?? `Watch ${t.number}`;
  } else if (t.kind === "place") {
    if (!Array.isArray(view.places)) return { ok: false, error: `Place names are read from the radar map's own labels, which this output does not have. Point at the warning (alert:<id>) or a lat,lon instead.` };
    const p = findPlace(view.places, t.name);
    if (!p) return { ok: false, error: `"${t.name}" is not a place on the radar map on screen.` };
    lon = p.lon;
    lat = p.lat;
    label = p.name;
  } else {
    lon = t.lon;
    lat = t.lat;
    label = `${lat},${lon}`;
  }
  const { x, y } = projectToFrame(lon, lat, view);
  const r = view.rect;
  const m = ON_VIEW_MARGIN;
  if (!(x >= r.x + m && x <= r.x + r.w - m && y >= r.y + m && y <= r.y + r.h - m)) {
    return { ok: false, error: `${label} is off the map on screen.` };
  }
  if (!(x >= SAFE.x && x <= SAFE.x + SAFE.w && y >= SAFE.y && y <= SAFE.y + SAFE.h)) {
    return { ok: false, error: `${label} is outside the safe frame.` };
  }
  return { ok: true, x, y, lon, lat, label };
}

// ---------------------------------------------------------------------------
// Where the character goes
// ---------------------------------------------------------------------------

/** Graphics the crew never covers (1920x1080): the alert box (top left, under the counter), the counter, the bug. */
export const AVOID_ALWAYS = [
  { x: 96, y: 98, w: 760, h: 150, id: "alert-box" },
  { x: 96, y: 54, w: 640, h: 32, id: "alert-counter" },
  { x: 96, y: 956, w: 240, h: 56, id: "bug" },
];
/** The lower third and its credit line while it is up. */
export const AVOID_LOWER_THIRD = { x: 136, y: 936, w: 1688, h: 80, id: "lower-third" };

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/**
 * The spot beside a target: the character's top-left so that it is inside the
 * safe frame, covers none of `avoid` (nor the target: it sits SPOT_DIST from
 * it), and is as close to home as possible, preferring the map rect.
 * approach "side" (warnings, points) prefers left/right; "vertical" (places,
 * whose label runs sideways from the point) prefers above/below.
 * @returns {{ ok: true, x: number, y: number, angle: number, dist: number } | { ok: false, error: string }}
 */
export function pointSpot(target, home, { avoid = [], rect = null, approach = "side" } = {}) {
  const half = CREW_SIZE / 2;
  const hc = { x: home.x + half, y: home.y + half };
  let best = null;
  for (const d of SPOT_DIST) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI;
      const cx = target.x + d * Math.cos(a);
      const cy = target.y + d * Math.sin(a);
      const box = { x: Math.round(cx - half), y: Math.round(cy - half), w: CREW_SIZE, h: CREW_SIZE };
      if (!inside(box, SAFE)) continue;
      if (avoid.some((z) => overlaps(box, z))) continue;
      const travel = Math.hypot(cx - hc.x, cy - hc.y);
      // Prefer beside (left/right) over above/below, and inside the map. A place
      // is approached from above or below: its map label runs left and right of it.
      const off = approach === "vertical" ? Math.abs(Math.cos(a)) : Math.abs(Math.sin(a));
      const score = travel + off * (approach === "vertical" ? 600 : 120) + (rect && !inside(box, rect) ? 400 : 0) + (d - SPOT_DIST[0]) * 2;
      if (!best || score < best.score) best = { score, x: box.x, y: box.y, angle: Math.atan2(target.y - (box.y + half), target.x - (box.x + half)), dist: Math.hypot(target.x - (box.x + half), target.y - (box.y + half)) };
    }
    if (best) break;
  }
  if (!best) return { ok: false, error: "No room beside the target that keeps the graphics clear." };
  return { ok: true, x: best.x, y: best.y, angle: best.angle, dist: best.dist };
}

export function travelMsFor(from, to) {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  const M = POINT_MOTION;
  return Math.round(Math.max(M.travelMinMs, Math.min(M.travelMaxMs, M.travelMinMs + d * M.travelMsPerPx)));
}

// ---------------------------------------------------------------------------
// Choreography
// ---------------------------------------------------------------------------

/**
 * @typedef {{ x: number, y: number }} Pt
 * @typedef {{ at: number, from: Pt, home: Pt, pointerFrom: number, rimFrom: number, discFrom: number, foldMs: number, delayMs: number, travelMs: number, preempt: boolean }} Return
 * @typedef {{ id: string, who: "cheif" | "gale", home: Pt, spot: Pt, target: Pt, angle: number, dist: number, t0: number, travelMs: number, holdMs: number, ret: Return | null }} PointPlan
 */

/** A new point, starting at t0. holdMs 0: until the presenter's line ends. */
export function startPoint({ id, who, home, spot, target, angle, dist, holdMs = 0 }, t0) {
  return { id: String(id ?? ""), who, home, spot, target, angle, dist, t0, travelMs: travelMsFor(home, spot), holdMs: Number(holdMs) || 0, ret: null };
}

/** When the character leaves home (the rim is up, the disc gone). */
export const leaveAt = (p) => p.t0 + POINT_MOTION.ringInMs;
/** When the character has arrived beside the target. */
export const arriveAt = (p) => leaveAt(p) + p.travelMs;
/** When the hold starts: arrived, pointer fully out (it comes out in the first 300 ms of the glide). */
export const holdStartAt = (p) => Math.max(arriveAt(p), leaveAt(p) + POINT_MOTION.pointerOutMs);

/** The pointer's aim (radians, screen) from a character at top-left (x, y) to the target. */
export function aimAt(x, y, target) {
  return Math.atan2(target.y - (y + CREW_SIZE / 2), target.x - (x + CREW_SIZE / 2));
}

/**
 * The frame at time t.
 * @returns {{ phase: "ring"|"travel"|"hold"|"fold"|"return"|"ring-out"|"home", x: number, y: number, disc: number, rim: number, pointer: number, angle: number, done: boolean }}
 *   disc: the dark disc's opacity; rim: the soft rim's opacity (6:22);
 *   pointer: 0 in .. 1 fully out (6:26); angle: the pointer's aim at the target (radians).
 */
export function pointFrame(p, t) {
  const M = POINT_MOTION;
  if (p.ret && t >= p.ret.at) {
    const r = p.ret;
    const fold = r.foldMs > 0 ? EASE(clamp01((t - r.at) / r.foldMs)) : 1;
    const pointer = r.pointerFrom * (1 - fold);
    const ts = r.at + r.delayMs;
    const k = r.travelMs > 0 ? EASE(clamp01((t - ts) / r.travelMs)) : 1;
    const homeAt = ts + r.travelMs;
    const out = EASE(clamp01((t - homeAt) / M.ringOutMs));
    const disc = lerp(r.discFrom, 1, out);
    const rim = r.rimFrom * (1 - out);
    const x = lerp(r.from.x, r.home.x, k);
    const y = lerp(r.from.y, r.home.y, k);
    const end = homeAt + M.ringOutMs;
    const phase = t >= end ? "home" : t >= homeAt ? "ring-out" : pointer > 0.001 && t < r.at + r.foldMs ? "fold" : "return";
    return { phase, x, y, disc, rim, pointer, angle: aimAt(x, y, p.target), done: t >= end };
  }
  const ring = EASE_OUT(clamp01((t - p.t0) / M.ringInMs));
  const ts = leaveAt(p);
  const k = EASE(clamp01((t - ts) / p.travelMs));
  const pointer = EASE(clamp01((t - ts) / M.pointerOutMs));
  const phase = t < ts ? "ring" : t < holdStartAt(p) ? "travel" : "hold";
  const x = lerp(p.home.x, p.spot.x, k);
  const y = lerp(p.home.y, p.spot.y, k);
  return { phase, x, y, disc: 1 - ring, rim: ring, pointer, angle: aimAt(x, y, p.target), done: false };
}

/**
 * Start the way home at t from wherever the character is. preempt (a new
 * warning): pointer in fast and glide at once. home: the home now (it moves
 * while the lower third is up).
 * @returns {PointPlan}
 */
export function beginReturn(p, t, { preempt = false, home = null } = {}) {
  if (p.ret && p.ret.at <= t) {
    if (!preempt || p.ret.preempt) return p;
  }
  const f = pointFrame(p.ret && p.ret.at <= t ? p : { ...p, ret: null }, t);
  const M = POINT_MOTION;
  const from = { x: f.x, y: f.y };
  const to = home ?? p.home;
  const ret = {
    at: t,
    from,
    home: to,
    pointerFrom: f.pointer,
    rimFrom: f.rim,
    discFrom: f.disc,
    foldMs: Math.round((preempt ? M.preemptFoldMs : M.pointerInMs) * f.pointer),
    delayMs: preempt ? 0 : Math.round(M.returnDelayMs * f.pointer),
    travelMs: Math.hypot(to.x - from.x, to.y - from.y) < 1 ? 0 : travelMsFor(from, to),
    preempt,
  };
  return { ...p, home: to, ret };
}

/**
 * Whether the hold is over at `now`. holdMs > 0: that long (2-12 s) after the
 * pointer is out. Otherwise: once the pointing presenter is no longer speaking,
 * but not before minHoldMs, and never after maxHoldMs.
 */
export function holdOver(p, now, speaking) {
  const M = POINT_MOTION;
  const hs = holdStartAt(p);
  if (now < hs) return false;
  if (p.holdMs > 0) return now >= hs + Math.max(M.minHoldMs, Math.min(M.maxHoldMs, p.holdMs));
  if (now >= hs + M.maxHoldMs) return true;
  return now >= hs + M.minHoldMs && speaking !== p.who;
}

/**
 * The pointer: one character away from home at a time.
 * state: { active: PointPlan | null, pending: PointPlan-args | null }
 * events:
 *   { type: "point", req, t }      req: startPoint's args (already resolved)
 *   { type: "tick", t, speaking }  hold rules, finishing, starting a pending point
 *   { type: "preempt", t }         a new warning: everyone home now, pending dropped
 *   { type: "home", t, home? }     go home now (stepped aside, overlay leaving)
 */
export function pointerReduce(state, ev) {
  const s = state ?? { active: null, pending: null };
  if (ev.type === "point") {
    if (!s.active) return { active: startPoint(ev.req, ev.t), pending: null };
    // One at a time: the one out goes home first, the newest request waits.
    return { active: beginReturn(s.active, ev.t), pending: ev.req };
  }
  if (ev.type === "preempt") {
    return { active: s.active ? beginReturn(s.active, ev.t, { preempt: true, home: ev.home ?? null }) : null, pending: null };
  }
  if (ev.type === "home") {
    return { active: s.active ? beginReturn(s.active, ev.t, { home: ev.home ?? null }) : null, pending: null };
  }
  if (ev.type === "tick") {
    let a = s.active;
    if (a && !a.ret && holdOver(a, ev.t, ev.speaking ?? null)) a = beginReturn(a, ev.t, { home: ev.home ?? null });
    if (a && a.ret && pointFrame(a, ev.t).done) a = null;
    if (!a && s.pending) return { active: startPoint(s.pending, ev.t), pending: null };
    return a === s.active ? s : { active: a, pending: s.pending };
  }
  return s;
}

/** New warnings (polygon warnings whose key was not there before): pre-empt the pointer. */
export function newWarningKeys(prevKeys, warnings) {
  const prev = new Set(prevKeys ?? []);
  return (warnings ?? []).map((w) => w.key).filter((k) => !prev.has(k));
}

// ---------------------------------------------------------------------------
// The tail pointer
// ---------------------------------------------------------------------------

/** The rotation (degrees, about the frame centre 128,128) that turns Figma's pointer to aim at `angle` (radians). */
export function pointerRotation(angle) {
  const d = (angle * 180) / Math.PI - POINTER.aimDeg;
  return Math.round((((d % 360) + 540) % 360 - 180) * 1000) / 1000;
}

/**
 * How far the pointer is slid in toward the centre at 0..1 out (frame units):
 * fully in, its tip is under the orb (r 93.3); out, Figma's place.
 */
export function pointerInset(k) {
  const hidden = POINTER.tipR - 90;
  return Math.round(hidden * (1 - clamp01(k)) * 1000) / 1000;
}

/** The pointer's tip in frame px for a character at top-left (x, y) aiming at `angle`. */
export function pointerTip(x, y, angle) {
  const r = POINTER.tipR * FRAME_PX;
  return { x: x + CREW_SIZE / 2 + Math.cos(angle) * r, y: y + CREW_SIZE / 2 + Math.sin(angle) * r };
}

// ---------------------------------------------------------------------------
// Putting it together (overlay and tool)
// ---------------------------------------------------------------------------

/**
 * Plan one point: resolve the target on the map view and find the spot.
 * avoid: extra zones (the other character at home, the lower third when up).
 * @param {{ id: string, who: "cheif" | "gale", target: any, holdMs?: number, view: MapView, warnings: any[], home: { x: number, y: number }, avoid?: Rect[], spc?: any }} args
 * @returns {{ ok: true, req: any, target: { x: number, y: number, label: string } } | { ok: false, error: string }}
 */
export function planPoint({ id, who, target, holdMs = 0, view, warnings, home, avoid = [], spc = null }) {
  const r = resolveTarget(target, view, warnings, spc);
  if (!r.ok) return r;
  const zones = [...AVOID_ALWAYS, ...(view.avoid ?? []), ...avoid];
  const kind = (typeof target === "string" ? parseTarget(target) : target).kind;
  const spot = pointSpot({ x: r.x, y: r.y }, home, { avoid: zones, rect: view.rect, approach: kind === "place" ? "vertical" : "side" });
  if (!spot.ok) return spot;
  return {
    ok: true,
    target: { x: r.x, y: r.y, label: r.label },
    req: { id, who, home, spot: { x: spot.x, y: spot.y }, target: { x: r.x, y: r.y }, angle: spot.angle, dist: spot.dist, holdMs },
  };
}

/** Warnings for the pointer from alert sync data (the same list Split View and Warning Focus use). */
export function pointWarnings(data, receivedAt, now) {
  return sceneWarnings(data, receivedAt, now).warnings;
}

// ---------------------------------------------------------------------------
// Pointing at an on-air graphic (graphic:<slot>, lib/graphics/): the character
// goes beside the card and aims at its near edge, never covering it, the
// other graphics or the fixed graphics.

/** The spot on a graphic's edge to aim at: the side facing the crew's corner. */
export function graphicAim(rect, slot) {
  if (slot === "right") return { x: rect.x, y: rect.y + Math.min(rect.h / 2, 140) };
  if (slot === "left") return { x: rect.x + rect.w, y: rect.y + Math.min(rect.h / 2, 140) };
  if (slot === "band") return { x: rect.x + rect.w - 160, y: rect.y };
  return { x: rect.x + rect.w - 240, y: rect.y + rect.h };
}

/**
 * Plan a point at a graphic on screen.
 * @param {{ id: string, who: "cheif" | "gale", slot: string, graphics: { slot: string, layout: { rect: any }, visible?: boolean }[], home: { x: number, y: number }, avoid?: any[], holdMs?: number }} a
 */
export function planGraphicPoint({ id, who, slot, graphics, home, avoid = [], holdMs = 0 }) {
  const g = (graphics ?? []).find((x) => x.slot === slot);
  if (!g || !g.layout?.rect) return { ok: false, error: `No ${slot} graphic is on air to point at.` };
  if (g.visible === false) return { ok: false, error: `The ${slot} graphic is not on screen on this scene.` };
  const rect = g.layout.rect;
  const aim = graphicAim(rect, slot);
  const zones = [...AVOID_ALWAYS, ...avoid, ...graphics.filter((x) => x.layout?.rect).map((x) => ({ ...x.layout.rect, id: `graphic-${x.slot}` }))];
  const spot = pointSpot(aim, home, { avoid: zones, rect: null, approach: slot === "band" || slot === "full" ? "vertical" : "side" });
  if (!spot.ok) return spot;
  const label = `the ${slot} graphic`;
  return { ok: true, target: { x: aim.x, y: aim.y, label }, req: { id, who, home, spot: { x: spot.x, y: spot.y }, target: aim, angle: spot.angle, dist: spot.dist, holdMs } };
}
