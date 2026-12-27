// The show timeline: places every voice line on a fixed 30 fps clock with no
// overlap and no gap of 400 ms or more, times each segment's visuals and
// lower third around its lines, and prepares map geometry for the page.

import { basemap, countyPaths, geometryPath, project } from "./geo.mjs";

export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const FRAME_MS = 1000 / FPS;

export const STING = { file: "derecho-sting.wav", hitMs: 2500, lengthMs: 8125 };
export const FIRST_LINE_MS = 5200; // logo lands at 2.5 s, holds, then the cold open
export const GAP_LINE_MS = 200; // same speaker, same segment
export const GAP_SPEAKER_MS = 280; // crew hand-off
export const GAP_SECTION_MS = 300; // segment change (visual transition overlaps the voice)
export const MAX_GAP_MS = 400; // the brief: gaps under 400 ms
export const TAIL_MS = 3800; // end card holds after the sign-off
export const LOWER_THIRD_MS = 5200;
export const TRANSITION_LEAD_MS = 320; // visuals change this long before the segment's first word
// Camera grammar: at most one map move per 6 s, every move settles and holds at least 4 s,
// and no picture holds much past ~8 s without a gentle push or a pan.
export const MOVE_SPACING_MS = 6000;
export const MIN_HOLD_MS = 4000;
export const MOVE_MS = 1300;
export const DRIFT_EVERY_MS = 7000;
export const DRIFT_MS = 1500;
export const MAX_STILL_MS = 10800; // longest a map picture may sit without a move (6 s spacing either side of a push makes ~10.8 s the floor)
const MAP_TYPES = new Set(["highs", "outlook", "bigpicture", "alerts", "rivers", "rainfall", "cities", "headline"]);

/** Official WPC Excessive Rainfall Outlook colours (NOAA mapservices wpc_precip_hazards renderer). */
export const ERO_COLORS = {
  source: "https://mapservices.weather.noaa.gov/vector/rest/services/hazards/wpc_precip_hazards/MapServer/1?f=json",
  Marginal: { fill: "#38A800", stroke: "#00734C" },
  Slight: { fill: "#FFFE00", stroke: "#E69800" },
  Moderate: { fill: "#F50000", stroke: "#8A0000" },
  High: { fill: "#FF69C5", stroke: "#FF00FF" },
};

/** Official SPC categorical outlook ladder (names and fills as SPC publishes them). */
export const SPC_LADDER = [
  { label: "TSTM", name: "General Thunderstorms Risk", fill: "#C1E9C1" },
  { label: "MRGL", name: "Marginal Risk", fill: "#66A366" },
  { label: "SLGT", name: "Slight Risk", fill: "#FFE066" },
  { label: "ENH", name: "Enhanced Risk", fill: "#FFA366" },
  { label: "MDT", name: "Moderate Risk", fill: "#E06666" },
  { label: "HIGH", name: "High Risk", fill: "#EE99EE" },
];

const frames = (ms) => Math.round(ms / FRAME_MS);
const snap = (ms) => frames(ms) * FRAME_MS;

const VIEWS = {
  national: { lon: -96.5, lat: 38.6, zoom: 1, ox: 150, oy: 10 },
  east: { lon: -75.6, lat: 40.2, zoom: 3.0, ox: 270, oy: 30 },
  eastWide: { lon: -79, lat: 38.8, zoom: 1.6, ox: 250, oy: 0 },
  west: { lon: -120.5, lat: 39.5, zoom: 1.9, ox: 260, oy: 0 },
};

function cam(v, extra = {}) {
  const [x, y] = project(v.lon, v.lat);
  return { x, y, zoom: v.zoom, ox: v.ox ?? 0, oy: v.oy ?? 0, ...extra };
}

function centroidOf(geom) {
  const pts = [];
  const walk = (c) => (typeof c[0] === "number" ? pts.push(c) : c.forEach(walk));
  if (geom?.coordinates) walk(geom.coordinates);
  if (!pts.length) return null;
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
}

/** Turn a segment's visual data into what the page draws (paths in map units). */
function prepareVisual(seg, data) {
  const v = { ...seg.visual };
  if (v.type === "headline" && data.alerts?.items?.length) {
    // The cold open sits over the day's story: the alert map, pushed in slowly behind the title.
    const items = data.edition === "national" ? data.alerts.items.filter((a) => /Flood|Winter Storm/.test(a.event)) : data.alerts.items;
    v.alertLayers = items.map((a) => ({ id: a.id, event: a.event, color: a.color, d: a.geometry ? geometryPath(a.geometry, 0.6) : countyPaths(a.counties ?? []), polygon: !!a.geometry })).filter((a) => a.d);
    v.alertLayers.sort((a, b) => (a.event.includes("Watch") ? 0 : 1) - (b.event.includes("Watch") ? 0 : 1));
    v.camera = cam({ lon: -76.4, lat: 40.6, zoom: 2.5, ox: 470, oy: 20 });
  }
  if (v.type === "highs") {
    v.items = v.items.map((h) => {
      const [x, y] = project(h.lon, h.lat);
      return { ...h, x, y };
    });
    v.camera = cam(VIEWS.national);
  }
  if (v.type === "outlook") {
    v.layers = v.categories.map((c) => ({ label: c.label, name: c.label2, fill: c.fill, stroke: c.stroke, d: geometryPath(c.geometry, 0.8) }));
    delete v.categories;
    v.ladder = SPC_LADDER.map((l) => ({ ...l, present: v.layers.some((x) => x.label === l.label), name: v.layers.find((x) => x.label === l.label)?.name ?? l.name }));
    v.camera = cam(VIEWS.national);
  }
  if (v.type === "bigpicture" || v.type === "rainfall" || v.type === "alerts") {
    const ero = v.type === "bigpicture" ? v.ero : v.type === "rainfall" ? { day: v.day, categories: v.categories } : null;
    v.eroLayers = (ero?.categories ?? []).map((c) => {
      const key = String(c.outlook).split(" ")[0];
      return { name: c.outlook, fill: ERO_COLORS[key]?.fill ?? "#38A800", stroke: ERO_COLORS[key]?.stroke ?? "#00734C", d: geometryPath(c.geometry, 0.8) };
    });
    // De-duplicate ERO legend rows (several polygons per category).
    v.eroLegend = [...new Map(v.eroLayers.map((l) => [l.name, { name: l.name, fill: l.fill }])).values()];
    const alerts = v.type === "bigpicture" ? v.alerts : v.type === "alerts" ? v.items : [];
    v.alertLayers = (alerts ?? []).map((a) => ({
      id: a.id,
      event: a.event,
      color: a.color,
      d: a.geometry ? geometryPath(a.geometry, 0.5) : countyPaths(a.counties ?? []),
      polygon: !!a.geometry,
    })).filter((a) => a.d);
    // Draw watches under warnings (NWS priority: warnings on top).
    v.alertLayers.sort((a, b) => (a.event.includes("Watch") ? 0 : 1) - (b.event.includes("Watch") ? 0 : 1));
    v.alertLegend = Object.entries(v.counts ?? {}).map(([event, n]) => ({ event, n, color: (alerts ?? []).find((a) => a.event === event)?.color ?? "#FFFFFF" }));
    delete v.categories;
    delete v.ero;
    delete v.alerts;
    delete v.items;
    v.camera = cam(v.type === "bigpicture" ? VIEWS.eastWide : VIEWS.east);
    if (v.type === "rainfall") v.camera = cam(VIEWS.eastWide);
  }
  if (v.type === "rivers") {
    v.gauges = v.gauges.map((g) => {
      const a = data.alerts.items.find((x) => x.id === g.id);
      const c = centroidOf(a?.geometry) ?? centroidOf({ coordinates: [] });
      const d = a?.geometry ? geometryPath(a.geometry, 0.3) : countyPaths(a?.counties ?? []);
      const [x, y] = c ? project(c[0], c[1]) : [960, 540];
      return { ...g, x, y, d, camera: c ? cam({ lon: c[0], lat: c[1], zoom: 6, ox: 260, oy: 0 }) : cam(VIEWS.east) };
    });
    v.camera = v.gauges[0]?.camera ?? cam(VIEWS.east);
  }
  if (v.type === "cities") {
    v.cities = v.cities.map((c) => {
      const [x, y] = project(c.lon, c.lat);
      return { ...c, x, y, camera: cam({ lon: c.lon, lat: c.lat, zoom: 3.4, ox: 300, oy: 20 }) };
    });
    v.camera = v.cities[0]?.camera;
  }
  return v;
}

/** Line-level camera moves (big picture follows what Gale is talking about). */
function lineCamera(segType, line) {
  if (segType !== "bigpicture") return null;
  const t = line.text;
  if (/California|West Coast|Out West|Pacific|Oregon/.test(t)) return cam(VIEWS.west);
  if (/Catskills|Adirondacks|upstate New York|New England/.test(t)) return cam({ lon: -74.5, lat: 42.6, zoom: 2.6, ox: 250, oy: 0 });
  if (/coastal North Carolina|Carolina/.test(t)) return cam({ lon: -76.5, lat: 36.2, zoom: 2.6, ox: 250, oy: 0 });
  if (/I-95|corridor|Philadelphia|Boston/.test(t)) return cam({ lon: -74.8, lat: 40.4, zoom: 2.5, ox: 250, oy: 0 });
  if (/Flood Watch|Winter Storm|alert|flooding edition/i.test(t)) return cam(VIEWS.eastWide);
  return null;
}

/**
 * @param {{ segments: object[], durationsMs: number[], data: object }} opts  durationsMs: one per spoken line, in order
 */
export function buildPlan({ segments, durationsMs, data }) {
  const lines = [];
  let t = FIRST_LINE_MS;
  let k = 0;
  const segOut = [];
  let prev = null;
  for (const seg of segments) {
    if (seg.id === "intro") {
      segOut.push({ id: "intro", title: seg.title, startMs: 0, endMs: null, visual: { type: "intro" }, speakers: [] });
      continue;
    }
    const segLines = [];
    for (const l of seg.lines) {
      const d = durationsMs[k];
      if (!(d > 0)) throw new Error(`line ${k + 1} has no audio duration`);
      if (prev) t += prev.seg !== seg.id ? GAP_SECTION_MS : prev.speaker !== l.speaker ? GAP_SPEAKER_MS : GAP_LINE_MS;
      const startMs = snap(t);
      const endMs = startMs + d;
      const out = { index: k, seg: seg.id, speaker: l.speaker, text: l.text, facts: l.facts, startMs, endMs, durationMs: d, focus: l.focus ?? null, city: l.city ?? null, alert: l.alert ?? null, alerts: l.alerts ?? null, quote: l.quote ?? null };
      lines.push(out);
      segLines.push(out);
      t = endMs;
      prev = out;
      k++;
    }
    const v = prepareVisual(seg, data);
    for (const l of segLines) {
      const c = lineCamera(v.type, l);
      if (c) l.camera = c;
    }
    segOut.push({
      id: seg.id,
      title: seg.title,
      startMs: Math.max(0, segLines[0].startMs - TRANSITION_LEAD_MS),
      endMs: null,
      firstLineMs: segLines[0].startMs,
      lastLineEndMs: segLines[segLines.length - 1].endMs,
      speakers: [...new Set(segLines.map((l) => l.speaker))],
      visual: v,
    });
  }
  if (k !== durationsMs.length) throw new Error(`plan used ${k} lines but ${durationsMs.length} audio clips were given`);
  const durationMs = snap((lines[lines.length - 1]?.endMs ?? FIRST_LINE_MS) + TAIL_MS);
  for (let i = 0; i < segOut.length; i++) segOut[i].endMs = i + 1 < segOut.length ? segOut[i + 1].startMs : durationMs;

  // Lower thirds: the segment and who is speaking; again when Cheif takes over mid-segment.
  const lowerThirds = [];
  for (const s of segOut) {
    if (s.id === "intro" || s.id === "wrap") continue;
    const firstSpeaker = lines.find((l) => l.seg === s.id)?.speaker;
    lowerThirds.push({ seg: s.id, title: s.title, speaker: firstSpeaker, startMs: s.firstLineMs + 250, endMs: Math.min(s.firstLineMs + 250 + LOWER_THIRD_MS, s.endMs - 200) });
    const cheifStart = lines.find((l) => l.seg === s.id && l.speaker === "cheif" && firstSpeaker !== "cheif");
    if (cheifStart && cheifStart.startMs > lowerThirds[lowerThirds.length - 1].endMs + 600) {
      lowerThirds.push({ seg: s.id, title: s.title, speaker: "cheif", startMs: cheifStart.startMs + 150, endMs: Math.min(cheifStart.startMs + 150 + 4200, s.endMs - 200) });
    }
  }

  const plan = {
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    durationMs,
    durationFrames: frames(durationMs),
    edition: data.edition,
    date: data.date,
    dateLong: data.dateLong,
    weekday: data.weekday,
    sting: { ...STING, startMs: 0 },
    basemap: basemap(),
    lines,
    segments: segOut,
    lowerThirds,
  };
  plan.cameraKeys = buildCameraKeys(plan);
  const v = verifyPlan(plan);
  if (!v.ok) throw new Error(`timeline failed: ${v.errors.join("; ")}`);
  return plan;
}

const sameCam = (a, b) => a && b && ["x", "y", "zoom", "ox", "oy"].every((k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 1e-6);

/**
 * Camera keyframes for the whole show: each map segment's establishing view, the line-level
 * moves (spaced to the camera grammar), then gentle stepped pushes to break up long holds.
 * Each key is { t, dur, cam, seg, kind: "enter" | "line" | "drift" }.
 */
export function buildCameraKeys(plan) {
  const out = [];
  for (const s of plan.segments) {
    const v = s.visual;
    if (!MAP_TYPES.has(v.type) || !v.camera) continue;
    const ls = plan.lines.filter((l) => l.seg === s.id);
    const keys = [{ t: s.startMs - 200, dur: 1200, cam: v.camera, seg: s.id, kind: "enter" }];
    let folded = false;
    for (const l of ls) {
      let c = l.camera ?? null;
      if (v.type === "cities" && l.city) c = v.cities.find((x) => x.id === l.city)?.camera ?? null;
      if (v.type === "rivers" && l.alert) c = v.gauges.find((x) => x.id === l.alert)?.camera ?? null;
      if (!c) continue;
      const prev = keys[keys.length - 1];
      if (sameCam(prev.cam, c)) continue;
      const want = l.startMs - 450;
      const earliest = prev.t + MOVE_SPACING_MS;
      if (want >= earliest) keys.push({ t: want, dur: MOVE_MS, cam: c, seg: s.id, kind: "line" });
      else if (want + 1500 >= earliest && earliest + MOVE_MS + 600 <= l.endMs) keys.push({ t: earliest, dur: MOVE_MS, cam: c, seg: s.id, kind: "line" });
      else if (prev.kind === "enter" && !folded) {
        // The establishing shot goes straight to the first thing the line talks about.
        prev.cam = c;
        folded = true;
      }
      // Otherwise the move is dropped: the previous view still holds what the line is about.
    }
    // Drift: a stepped push-in (and a small pan) whenever a picture would sit too long.
    const segEnd = s.endMs - 200;
    const withDrift = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      withDrift.push(k);
      const toCut = !keys[i + 1];
      const next = keys[i + 1]?.t ?? segEnd;
      // Latest a push may start: 6 s before the next move, or (before the segment's cut) early enough to hold 4 s.
      const latest = toCut ? next - DRIFT_MS - MIN_HOLD_MS : next - MOVE_SPACING_MS;
      let base = k.cam;
      let at = k.t;
      let dur = k.dur;
      let step = 0;
      while (next - (at + dur) > MAX_STILL_MS) {
        const t = Math.min(at + DRIFT_EVERY_MS, latest);
        if (t < at + MOVE_SPACING_MS) break;
        step++;
        const zoom = base.zoom * (step % 3 === 0 ? 0.96 : 1.07);
        const pan = (step % 2 ? 1 : -1) * 24; // screen px, so the map slides a touch as it pushes
        base = { ...base, zoom, x: base.x - pan / zoom };
        withDrift.push({ t, dur: DRIFT_MS, cam: base, seg: s.id, kind: "drift" });
        at = t;
        dur = DRIFT_MS;
      }
    }
    out.push(...withDrift);
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** The camera grammar, per map segment: spacing between moves, hold after each, longest still picture. */
export function verifyCamera(plan) {
  const errors = [];
  const keys = plan.cameraKeys ?? [];
  for (const s of plan.segments) {
    const ks = keys.filter((k) => k.seg === s.id);
    if (!ks.length) continue;
    for (let i = 0; i < ks.length; i++) {
      const next = ks[i + 1]?.t ?? s.endMs - 200;
      if (i > 0 && ks[i].t - ks[i - 1].t < MOVE_SPACING_MS - 1) errors.push(`${s.id}: two camera moves ${((ks[i].t - ks[i - 1].t) / 1000).toFixed(1)} s apart`);
      const hold = next - (ks[i].t + ks[i].dur);
      if (ks[i + 1] && hold < MIN_HOLD_MS - 1) errors.push(`${s.id}: a camera move holds only ${(hold / 1000).toFixed(1)} s`);
      if (hold > MAX_STILL_MS + 1) errors.push(`${s.id}: the map sits still for ${(hold / 1000).toFixed(1)} s`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** No overlapping voice, no gap >= 400 ms between lines, frames are whole, camera grammar holds. */
export function verifyPlan(plan) {
  const errors = [];
  if (plan.cameraKeys) errors.push(...verifyCamera(plan).errors);
  const ls = plan.lines;
  for (let i = 1; i < ls.length; i++) {
    const gap = ls[i].startMs - ls[i - 1].endMs;
    if (gap < 0) errors.push(`lines ${i} and ${i + 1} overlap by ${(-gap).toFixed(0)} ms`);
    if (gap >= MAX_GAP_MS) errors.push(`gap of ${gap.toFixed(0)} ms before line ${i + 1}`);
  }
  if (Math.abs(plan.durationFrames * FRAME_MS - plan.durationMs) > 0.5) errors.push("duration is not a whole number of frames");
  return { ok: errors.length === 0, errors };
}

/** Per-frame voice level (0..1) for each crew member, from 16-bit PCM clips placed on the timeline. */
export function voiceLevels({ plan, clips }) {
  const n = plan.durationFrames;
  const out = { gale: new Float32Array(n), cheif: new Float32Array(n) };
  plan.lines.forEach((l, i) => {
    const c = clips[i];
    const spf = c.sampleRate / FPS;
    const startF = Math.round(l.startMs / FRAME_MS);
    const total = Math.floor(c.samples.length / spf);
    for (let f = 0; f < total && startF + f < n; f++) {
      let sum = 0;
      const a = Math.floor(f * spf);
      const b = Math.min(c.samples.length, Math.floor((f + 1) * spf));
      for (let j = a; j < b; j++) sum += c.samples[j] * c.samples[j];
      const rms = Math.sqrt(sum / Math.max(1, b - a)) / 32768;
      out[l.speaker][startF + f] = Math.max(out[l.speaker][startF + f], rms);
    }
  });
  // Normalise to the loudest 5% and smooth (fast attack, gentle release).
  const res = {};
  for (const who of ["gale", "cheif"]) {
    const arr = out[who];
    const sorted = [...arr].filter((v) => v > 0).sort((a, b) => a - b);
    const ref = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 1;
    let s = 0;
    const lv = new Array(n);
    for (let f = 0; f < n; f++) {
      const x = Math.min(1, arr[f] / (ref || 1));
      s = x > s ? s + (x - s) * 0.6 : s + (x - s) * 0.18;
      lv[f] = Math.round(s * 1000) / 1000;
    }
    res[who] = lv;
  }
  return res;
}
