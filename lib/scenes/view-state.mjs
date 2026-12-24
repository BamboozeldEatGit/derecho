// What the map scenes show beyond their defaults, held by the hub so every
// /N overlay output, /scene/* page and /streamout agree (hub event
// "view:update", sent again to every page that connects):
//
//   radar: the full-frame radar's view (Radar Wide, Warning Focus): a preset,
//          a warning, a place / county / state, an MD or a watch. null: the
//          scene's default (Radar Wide: the staged preset; Warning Focus: the
//          most severe warning).
//   split: Split View's layout and panels A and B (auto by default).
//   spc:   the Outlook scene's layer and the MD / watch in focus.
//
// Targets are resolved here against real data only: the alert sync's
// warnings, the places the radar map itself labels (reported by the radar
// pages), US Census counties and states, SPC's MDs and the NWS watches. A
// name that is not found, or found more than once, is refused: never
// geocoded, never guessed. Pure (no I/O): the hub passes the data in.

export const RADAR_PRESETS = [
  { id: "national", label: "National", bounds: [-125.0, 24.0, -66.0, 50.0] },
  { id: "south-plains", label: "South Plains", bounds: [-106.0, 30.0, -93.0, 39.0] },
  { id: "southeast", label: "Southeast", bounds: [-90.0, 28.0, -78.0, 37.0] },
  { id: "midwest", label: "Midwest", bounds: [-94.0, 38.0, -82.0, 48.0] },
  { id: "northeast", label: "Northeast", bounds: [-80.0, 39.0, -70.0, 46.0] },
  { id: "northern-plains", label: "Northern Plains", bounds: [-106.0, 42.0, -96.0, 49.0] },
  { id: "west", label: "West", bounds: [-125.0, 32.0, -112.0, 43.0] },
  { id: "okc", label: "Oklahoma City", bounds: [-98.5, 34.8, -97.0, 35.8] },
  { id: "dfw", label: "Dallas-Fort Worth", bounds: [-97.5, 32.2, -96.2, 33.2] },
  { id: "austin", label: "Austin", bounds: [-98.0, 29.6, -97.3, 30.5] },
];

export const SPLIT_LAYOUTS = ["auto", "two-panel", "radar-cam"];
export const SPC_LAYERS = ["day1", "day2", "day3", "mds", "watches"];
/** Scenes whose full-frame radar a radar target moves. */
export const RADAR_VIEW_SCENES = ["Radar Wide", "Warning Focus"];

const r4 = (v) => Math.round(v * 1e4) / 1e4;

/** A box around a point or a small box, at least `min` degrees, padded. */
export function padBounds([w, s, e, n], { pad = 0.25, min = 0.9 } = {}) {
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  const hx = Math.max((e - w) * (1 + 2 * pad), min) / 2;
  const hy = Math.max((n - s) * (1 + 2 * pad), min) / 2;
  return [r4(cx - hx), r4(cy - hy), r4(cx + hx), r4(cy + hy)];
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/[.']/g, "").replace(/\s+/g, " ").trim();

/**
 * "warning:<id>" | "alert:<id>" | "place:<name>" | "county:<name>[, ST]" | "state:<name>" | "md:<n>" | "watch:<n>"
 * | "preset:<id>" | "<preset id>" | "camera:<id>" | "outlook:day1|day2|day3" | "auto"
 */
export function parseViewTarget(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { kind: "none" };
  if (/^auto$/i.test(s)) return { kind: "auto" };
  if (RADAR_PRESETS.some((p) => p.id === s.toLowerCase())) return { kind: "preset", value: s.toLowerCase() };
  const m = s.match(/^(warning|alert|place|county|state|md|watch|preset|camera|outlook|lat)\s*:\s*(.+)$/i);
  if (!m) return { kind: "invalid", error: `"${s}" is not a target. Use warning:<id>, place:<name>, county:<name>, state:<name>, md:<number>, watch:<number>, a preset (${RADAR_PRESETS.map((p) => p.id).join(", ")}), camera:<id>, outlook:day1|day2|day3 or auto.` };
  let kind = m[1].toLowerCase();
  const value = m[2].trim();
  if (kind === "alert") kind = "warning";
  if (kind === "md" || kind === "watch") {
    const n = value.match(/^(?:md\s*|ww\s*|#)?(\d{1,4})$/i);
    if (!n) return { kind: "invalid", error: `${kind}: needs the number SPC gave it (${kind}:1234).` };
    return { kind, value: String(Number(n[1])) };
  }
  if (kind === "outlook") {
    const d = value.toLowerCase().replace(/\s+/g, "");
    if (!["day1", "day2", "day3"].includes(d)) return { kind: "invalid", error: "outlook: is day1, day2 or day3." };
    return { kind, value: d };
  }
  if (kind === "lat") return { kind: "invalid", error: "Coordinates are not a map target here; name the warning, place, county or state." };
  return { kind, value };
}

/**
 * Resolve a map target (radar views, Split View radar panels, map-follow).
 * @param {{ kind: string, value?: string }} t parsed target
 * @param {{
 *   warnings: { id: string, key: string, event: string, areas: string[], rings: any, bounds: number[] | null, untilText?: string | null, tier?: string }[],
 *   places?: { name: string, lon: number, lat: number, state?: string | null }[],
 *   findCounties?: (name: string) => { fips: string, name: string, state: string, bounds: number[] }[],
 *   findState?: (name: string) => { name: string, abbr: string, bounds: number[] } | null,
 *   mds?: { number: number, bounds: number[] | null, label: string }[],
 *   watches?: { number: number, bounds: number[] | null, label: string, event: string }[],
 *   alertAreas?: string[],
 * }} ctx
 * @returns {{ ok: true, target: { kind: string, key: string, label: string, bounds: number[], point?: [number, number], alertId?: string, number?: number } } | { ok: false, error: string }}
 */
export function resolveMapTarget(t, ctx) {
  const fail = (error) => ({ ok: false, error });
  switch (t?.kind) {
    case "preset": {
      const p = RADAR_PRESETS.find((x) => x.id === t.value);
      return p ? { ok: true, target: { kind: "preset", key: `preset:${p.id}`, label: p.label, bounds: p.bounds, preset: p.id } } : fail(`Unknown preset ${t.value}.`);
    }
    case "warning": {
      const v = String(t.value);
      const w = (ctx.warnings ?? []).find((x) => x.id === v || x.key === v) ?? null;
      if (!w) return fail(`No warning in effect with id ${v} (it may have ended). Use an id from your alert tools.`);
      if (!w.bounds) return fail(`${w.event} ${v} has no polygon to zoom to.`);
      return { ok: true, target: { kind: "warning", key: `warning:${w.key}`, label: `${w.event} · ${(w.areas ?? []).slice(0, 2).join("; ")}`, bounds: w.bounds, alertId: w.id, event: w.event } };
    }
    case "place": {
      const raw = String(t.value);
      const [nm, st] = raw.split(",").map((x) => x.trim());
      const hits = (ctx.places ?? []).filter((p) => norm(p.name) === norm(nm) && (!st || !p.state || norm(p.state) === norm(st) || (ctx.findState?.(st)?.abbr ?? "") === p.state));
      const distinct = [];
      for (const h of hits) if (!distinct.some((d) => Math.abs(d.lon - h.lon) < 0.3 && Math.abs(d.lat - h.lat) < 0.3)) distinct.push(h);
      if (!distinct.length) return fail(`"${raw}" is not a place the radar map has labelled. Name a warning, county or state instead.`);
      if (distinct.length > 1) return fail(`"${raw}" is more than one place on the map (${distinct.map((d) => d.state ?? `${d.lat.toFixed(1)},${d.lon.toFixed(1)}`).join(", ")}); add the state ("${nm}, AL").`);
      const p = distinct[0];
      return { ok: true, target: { kind: "place", key: `place:${norm(p.name)}:${p.lon.toFixed(2)},${p.lat.toFixed(2)}`, label: p.state ? `${p.name}, ${p.state}` : p.name, bounds: padBounds([p.lon, p.lat, p.lon, p.lat], { min: 1.2 }), point: [p.lon, p.lat] } };
    }
    case "county": {
      let list = ctx.findCounties ? ctx.findCounties(String(t.value)) : [];
      if (list.length > 1 && ctx.alertAreas?.length) {
        // The one named in an alert in effect ("Coffee, AL"), when the name alone is not enough.
        const inAlerts = list.filter((c) => ctx.alertAreas.some((a) => norm(a) === norm(`${c.name}, ${c.state}`)));
        if (inAlerts.length === 1) list = inAlerts;
      }
      if (!list.length) return fail(`No county named "${t.value}". Give it as "Coffee, AL".`);
      if (list.length > 1) return fail(`"${t.value}" is a county in ${list.map((c) => c.state).join(", ")}; add the state ("${list[0].name}, ${list[0].state}").`);
      const c = list[0];
      return { ok: true, target: { kind: "county", key: `county:${c.fips}`, label: `${c.name} County, ${c.state}`, bounds: padBounds(c.bounds, { pad: 0.35, min: 0.9 }), fips: c.fips } };
    }
    case "state": {
      const s = ctx.findState ? ctx.findState(String(t.value)) : null;
      if (!s) return fail(`"${t.value}" is not a US state.`);
      return { ok: true, target: { kind: "state", key: `state:${s.abbr}`, label: s.name, bounds: padBounds(s.bounds, { pad: 0.06, min: 1 }) } };
    }
    case "md": {
      const md = (ctx.mds ?? []).find((m) => String(m.number) === String(t.value));
      if (!md) return fail(`Mesoscale Discussion ${t.value} is not in effect${ctx.mode === "replay" ? " at the replay time" : ""}.`);
      if (!md.bounds) return fail(`MD ${t.value} has no area to show.`);
      return { ok: true, target: { kind: "md", key: `md:${md.number}`, label: md.label, bounds: padBounds(md.bounds, { pad: 0.2, min: 1.5 }), number: md.number } };
    }
    case "watch": {
      const w = (ctx.watches ?? []).find((m) => String(m.number) === String(t.value));
      if (!w) return fail(`Watch ${t.value} is not in effect${ctx.mode === "replay" ? " at the replay time" : ""}.`);
      if (!w.bounds) return fail(`${w.label} has no counties to show.`);
      return { ok: true, target: { kind: "watch", key: `watch:${w.number}`, label: w.label, bounds: padBounds(w.bounds, { pad: 0.15, min: 1.5 }), number: w.number, event: w.event } };
    }
    case "auto":
      return { ok: true, target: null };
    case "none":
      return fail("No target.");
    case "invalid":
      return fail(t.error);
    default:
      return fail(`${t?.kind}: is not a map target.`);
  }
}

/**
 * One Split View panel: a map target (radar zoom), a camera from the approved
 * live queue, an SPC outlook day, or auto.
 * @param {{ kind: string, value?: string }} t
 * @param {Parameters<typeof resolveMapTarget>[1] & { cameras?: { cameraId: string, sourceId: string, credit: string, place?: string | null }[] }} ctx
 */
export function resolvePanel(t, ctx) {
  if (t.kind === "auto") return { ok: true, panel: { type: "auto" } };
  if (t.kind === "camera") {
    const v = String(t.value);
    const cam = (ctx.cameras ?? []).find((c) => c.cameraId === v || `${c.sourceId}:${c.cameraId}` === v || c.id === v);
    if (ctx.mode === "replay") return { ok: false, error: "No cameras in a replay." };
    if (!cam) return { ok: false, error: `camera:${v} is not in the approved live camera queue (cameras_near / the camera queue lists them).` };
    return { ok: true, panel: { type: "camera", key: `camera:${cam.sourceId}:${cam.cameraId}`, cameraId: cam.cameraId, sourceId: cam.sourceId, label: cam.place ?? null, credit: cam.credit } };
  }
  if (t.kind === "outlook") {
    const day = Number(t.value.slice(-1));
    return { ok: true, panel: { type: "outlook", key: `outlook:${t.value}`, day, label: `SPC Day ${day} outlook` } };
  }
  if (t.kind === "preset") return { ok: false, error: "A Split View panel shows a warning, place, county, state, MD, watch, camera or outlook, not a preset." };
  const r = resolveMapTarget(t, ctx);
  if (!r.ok) return r;
  return { ok: true, panel: { type: r.target.kind === "md" || r.target.kind === "watch" ? r.target.kind : "map", ...r.target } };
}

/** The layout Split View uses: the presenter's, else auto (radar + cam for one warning and a live camera). */
export function splitLayoutFor(layout, { warnings = 0, liveCamera = false, panels = null } = {}) {
  if (layout === "two-panel" || layout === "radar-cam") return layout;
  const b = panels?.b?.type;
  if (b === "camera" && (panels?.a?.type ?? "auto") !== "camera") return "radar-cam";
  if (b && b !== "auto") return "two-panel";
  return warnings === 1 && liveCamera ? "radar-cam" : "two-panel";
}

/** Text to targets for map-follow (Part D): what a spoken line names, from real data only. */
export function matchLineTargets(text, ctx) {
  const s = ` ${String(text ?? "").replace(/[“”]/g, '"')} `;
  const low = s.toLowerCase();
  const hits = [];
  const seen = new Set();
  const add = (t, at, matched) => {
    if (!t || seen.has(t.key)) return;
    seen.add(t.key);
    hits.push({ ...t, at, matched });
  };
  // MDs and watches by number ("mesoscale discussion 2544", "MD 2544", "Tornado Watch 727", "watch number 727").
  for (const m of s.matchAll(/\b(?:mesoscale discussion|md)\s*(?:number\s*)?#?(\d{3,4})\b/gi)) {
    const r = resolveMapTarget({ kind: "md", value: String(Number(m[1])) }, ctx);
    if (r.ok) add(r.target, m.index, m[0].trim());
  }
  for (const m of s.matchAll(/\bwatch\s*(?:number\s*)?#?(\d{1,4})\b/gi)) {
    const r = resolveMapTarget({ kind: "watch", value: String(Number(m[1])) }, ctx);
    if (r.ok) add(r.target, m.index, m[0].trim());
  }
  // A warning: its NWS name and one of its counties in the same line.
  for (const w of ctx.warnings ?? []) {
    const ev = String(w.event ?? "").toLowerCase();
    const at = ev ? low.indexOf(ev) : -1;
    if (at < 0) continue;
    const county = (w.areas ?? []).map((a) => String(a).split(",")[0].trim()).find((c) => c && new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(s));
    if (!county) continue;
    const r = resolveMapTarget({ kind: "warning", value: w.id }, ctx);
    if (r.ok) add(r.target, at, `${w.event} ... ${county}`);
  }
  // "<Name> County" / "<Name> Parish" (+ state when given).
  for (const m of s.matchAll(/\b([A-Z][a-zA-Z.'-]+(?:\s[A-Z][a-zA-Z.'-]+)?)\s(County|Parish)(?:,?\s(?:in\s)?([A-Z][a-z]+(?:\s[A-Z][a-z]+)?))?/g)) {
    const st = m[3] && ctx.findState?.(m[3]) ? m[3] : null;
    const r = resolveMapTarget({ kind: "county", value: st ? `${m[1]}, ${st}` : m[1] }, ctx);
    if (r.ok) add(r.target, m.index, m[0].trim());
  }
  // Towns the radar map labels (whole words, capitalised in the line).
  for (const p of ctx.places ?? []) {
    if (!p.name || p.name.length < 3) continue;
    const re = new RegExp(`\\b${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    const m = re.exec(s);
    if (!m) continue;
    const r = resolveMapTarget({ kind: "place", value: p.name }, ctx);
    if (r.ok) add(r.target, m.index, p.name); // an ambiguous town (two on the map) is ignored
  }
  // States, by full name only (never two-letter words like "in" or "or").
  for (const st of ctx.states ?? []) {
    const m = new RegExp(`\\b${st.name}\\b`).exec(s);
    if (!m) continue;
    // "Coffee County, Alabama": the county already says where; the state alone adds nothing.
    if (hits.some((h) => h.kind === "county" && h.label.endsWith(`, ${st.abbr}`))) continue;
    add({ kind: "state", key: `state:${st.abbr}`, label: st.name, bounds: padBounds(st.bounds, { pad: 0.06, min: 1 }) }, m.index, st.name);
  }
  return hits.sort((a, b) => a.at - b.at);
}

/** One box around several targets. */
export function fitTargets(targets) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const t of targets) {
    const b = t.bounds;
    if (!b) continue;
    w = Math.min(w, b[0]);
    s = Math.min(s, b[1]);
    e = Math.max(e, b[2]);
    n = Math.max(n, b[3]);
  }
  return Number.isFinite(w) ? [r4(w), r4(s), r4(e), r4(n)] : null;
}
