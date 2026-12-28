// The graphics composer: a typed, declarative spec for an on-air graphic that
// the meteorologists build (their `graphic` tool) and the hub lays out and
// keeps (Agent Mode graphics.set). Nothing here is HTML, CSS or code from a
// model: a spec names components from docs/DESIGN.md (card, kicker, title,
// stat with a number backdrop, list, table, bars, key-value rows, legend,
// chips, alert pill, timeline, mini map, the source + as-of footer) and their
// words; the layout below decides every size and position from the design
// tokens. Plain JS (ESM) so the hub, the tools, the overlay and the tests all
// use the same rules.
//
// Rules enforced here (docs/DESIGN.md):
//   - Slots: right card (default), left card, full-screen panel, lower-band
//     strip, each inside title safe and clear of the fixed zones (counter,
//     alert box, bug, lower third, crew, credits, camera, scene cards).
//   - Text fits or the spec is refused: titles step from H1 48 to H2 32,
//     the big number from 96 to 88; nothing goes below the 20 px floor
//     (18 px chip labels). No line is cut.
//   - Colours are tokens only; weather colours only with their meaning (an
//     NWS colour with its exact NWS name, an SPC/WPC category colour with its
//     name). The one mint accent is the kicker.
//   - A source line and an "as of" time with its zone are required.

import { ICON_SET, nwsColor, alertColorForEvent, alertPalette, textOn, tint20, contrastRatio, genericZone } from "../overlays/format.mjs";
import { NWS_ALERT_NAMES, alertNamesIn } from "../show-runner/overlays.mjs";
import { TYPE, textWidth, wrapText } from "./measure.mjs";

export { TOKENS, MOTION, TYPE_CSS, SPC_CATEGORIES, WPC_CATEGORIES, CATEGORY_NAMES, TIME_ZONES, MAP_REGIONS, SAFE, FIXED_ZONES, CAMERA_ZONE, SCENE_ZONES, SLOT_IDS, SLOTS, SLOT_SCENES, overlaps, zonesFor, slotAllowed, visibleOn } from "./view.mjs";
import { TOKENS, SPC_CATEGORIES, CATEGORY_NAMES, TIME_ZONES, MAP_REGIONS, SAFE, SLOT_IDS, SLOTS, overlaps, inside, zonesFor } from "./view.mjs";

export const EMERGENCY_NAMES = ["Tornado Emergency", "Flash Flood Emergency"];
export const isNwsName = (s) => typeof s === "string" && (NWS_ALERT_NAMES.includes(s) || EMERGENCY_NAMES.includes(s));
export const isWarningName = (s) => /(Warning|Emergency)$/.test(String(s ?? ""));

// ---------------------------------------------------------------------------
// Limits

export const LIMITS = {
  kicker: 32,
  title: 60,
  source: 110,
  rows: 6,
  tableCols: 5,
  timeline: 5,
  chips: 6,
  legend: 6,
  blocksCard: 3,
  blocksFull: 4,
  statValue: 7,
  unit: 8,
  cell: 40,
  text: 80,
  durationDefault: 90,
  durationMin: 10,
  durationMax: 600,
};

export const BLOCK_TYPES = ["stat", "list", "table", "bars", "kv", "legend", "chips", "alert", "timeline", "map"];
const BAND_BLOCKS = ["chips", "kv", "timeline", "alert", "legend"];
const BACKDROPS = ["forest", "neutral", "alert"];

// ---------------------------------------------------------------------------
// Validation: the spec's shape. Returns the first problem in plain words.

const str = (v) => (typeof v === "string" ? v.trim() : "");
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const AS_OF_RE = /^(\d{1,2}(?::\d{2})?\s?[AP]M)\s+([A-Z]{1,4}T)$/;

/** Characters a graphic may draw (the measured Geist set; no emoji, no markup). */
const SAFE_TEXT_RE = /^[\x20-\x7E°–—·’‘“”…×éñ]*$/;

function textProblem(where, v, max, { required = false } = {}) {
  if (v == null || v === "") return required ? `${where} is required.` : null;
  if (typeof v !== "string") return `${where} must be text.`;
  const s = v.trim();
  if (required && !s) return `${where} is required.`;
  if (/[\r\n\t]/.test(v)) return `${where} is one line (no line breaks).`;
  if (/[<>{}]/.test(s)) return `${where} has markup characters (<, >, { or }); write plain words.`;
  if (!SAFE_TEXT_RE.test(s)) return `${where} has characters the on-air font set does not draw (emoji or symbols); write plain words.`;
  if (s.length > max) return `${where} is ${s.length} characters; keep it to ${max}.`;
  return null;
}

/**
 * Check a spec's shape and the design rules that need no data (sizes, counts,
 * names, colours). Grounding in tool results and alerts is checked by the tool
 * (lib/graphics/trace.mjs) and the hub (alerts in effect).
 * @returns {string | null}
 */
export function specProblem(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return "spec must be an object.";
  const slot = spec.slot ?? "right";
  if (!SLOT_IDS.includes(slot)) return `slot "${slot}" is not one of ${SLOT_IDS.join(", ")}.`;
  const known = ["slot", "kicker", "title", "blocks", "source", "asOf", "timeZone", "durationSeconds"];
  const extra = Object.keys(spec).filter((k) => !known.includes(k));
  if (extra.length) return `spec has unknown fields (${extra.join(", ")}); only ${known.join(", ")}. Colours, sizes and positions come from the design system.`;
  let p = textProblem("kicker", spec.kicker, LIMITS.kicker);
  if (p) return p;
  p = textProblem("title", spec.title, LIMITS.title, { required: slot !== "band" });
  if (p) return p;
  p = textProblem("source", spec.source, LIMITS.source, { required: true });
  if (p) return `${p} Every graphic names its source ("NWS Fort Worth storm reports").`;
  if (!isStr(spec.asOf)) return 'asOf is required: the local time the data is from, with its zone ("4:15 PM CT").';
  if (!AS_OF_RE.test(str(spec.asOf))) return `asOf "${spec.asOf}" must be a local time with its zone, like "4:15 PM CT".`;
  if (!TIME_ZONES.includes(spec.timeZone)) return `timeZone "${spec.timeZone ?? ""}" must be the place's IANA zone, one of ${TIME_ZONES.join(", ")}.`;
  if (spec.durationSeconds != null) {
    const d = Number(spec.durationSeconds);
    if (!Number.isFinite(d) || d < LIMITS.durationMin || d > LIMITS.durationMax) return `durationSeconds must be ${LIMITS.durationMin} to ${LIMITS.durationMax} (default ${LIMITS.durationDefault}).`;
  }
  const blocks = spec.blocks;
  if (!Array.isArray(blocks) || !blocks.length) return "blocks is required: at least one block (stat, list, table, bars, kv, legend, chips, alert, timeline or map).";
  const maxBlocks = slot === "full" ? LIMITS.blocksFull : slot === "band" ? 1 : LIMITS.blocksCard;
  if (blocks.length > maxBlocks) return `A ${slot} graphic has at most ${maxBlocks} block${maxBlocks > 1 ? "s" : ""}; this has ${blocks.length}.`;
  if (blocks.filter((b) => b?.type === "stat").length > 1) return "One big number per graphic: at most one stat block.";
  if (blocks.filter((b) => b?.type === "map").length > 1) return "At most one mini map per graphic.";
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const where = `blocks[${i}]`;
    if (!b || typeof b !== "object") return `${where} must be an object.`;
    if (!BLOCK_TYPES.includes(b.type)) return `${where}.type "${b?.type}" is not one of ${BLOCK_TYPES.join(", ")}.`;
    if (slot === "band" && !BAND_BLOCKS.includes(b.type)) return `The lower band holds one row: ${BAND_BLOCKS.join(", ")} only (not ${b.type}).`;
    const bp = blockProblem(b, where, slot);
    if (bp) return bp;
  }
  // Every text: exact NWS names and SPC/WPC category names only.
  for (const { where, text } of specTexts(spec)) {
    const np = nameProblem(where, text);
    if (np) return np;
  }
  return null;
}

function blockProblem(b, where, slot) {
  const allowed = {
    stat: ["type", "value", "unit", "label", "backdrop", "alertEvent"],
    list: ["type", "ordered", "items"],
    table: ["type", "columns", "rows"],
    bars: ["type", "unit", "items"],
    kv: ["type", "rows"],
    legend: ["type", "items"],
    chips: ["type", "items"],
    alert: ["type", "event", "detail"],
    timeline: ["type", "items"],
    map: ["type", "view", "region", "day"],
  }[b.type];
  const extra = Object.keys(b).filter((k) => !allowed.includes(k));
  if (extra.length) return `${where} (${b.type}) has unknown fields (${extra.join(", ")}); it takes ${allowed.join(", ")}.`;
  const rows = (arr, name, max, min = 1) => {
    if (!Array.isArray(arr) || arr.length < min) return `${where}.${name} needs ${min} to ${max} entries.`;
    if (arr.length > max) return `${where}.${name} has ${arr.length} entries; at most ${max}.`;
    return null;
  };
  let p;
  switch (b.type) {
    case "stat": {
      if (!isStr(b.value)) return `${where}.value is required: the number, exactly as the source gives it.`;
      if (str(b.value).length > LIMITS.statValue || !/^-?[\d.,:]+$/.test(str(b.value))) return `${where}.value "${b.value}" must be a number of at most ${LIMITS.statValue} characters (digits only; the unit goes in unit).`;
      if ((p = textProblem(`${where}.unit`, b.unit, LIMITS.unit))) return p;
      if ((p = textProblem(`${where}.label`, b.label, 60))) return p;
      if (b.backdrop != null && !BACKDROPS.includes(b.backdrop)) return `${where}.backdrop must be forest, neutral or alert.`;
      if (b.backdrop === "alert" && !isNwsName(b.alertEvent)) return `${where}: an alert backdrop needs alertEvent, the exact NWS name of an alert in effect.`;
      if (b.alertEvent != null && b.backdrop !== "alert") return `${where}.alertEvent is only for an alert backdrop.`;
      return null;
    }
    case "list": {
      if ((p = rows(b.items, "items", LIMITS.rows))) return p;
      if (b.ordered != null && typeof b.ordered !== "boolean") return `${where}.ordered must be true or false.`;
      for (let j = 0; j < b.items.length; j++) {
        const it = b.items[j];
        const w = `${where}.items[${j}]`;
        if (!it || typeof it !== "object") return `${w} must be { text, icon?, alertEvent? }.`;
        const ex = Object.keys(it).filter((k) => !["text", "icon", "alertEvent"].includes(k));
        if (ex.length) return `${w} has unknown fields (${ex.join(", ")}).`;
        if ((p = textProblem(`${w}.text`, it.text, LIMITS.text, { required: true }))) return p;
        if (it.icon != null && !(ICON_SET ?? {})[it.icon]) return `${w}.icon "${it.icon}" is not in the Derecho icon set.`;
        if (it.alertEvent != null && !isNwsName(it.alertEvent)) return `${w}.alertEvent "${it.alertEvent}" is not an exact NWS alert name.`;
      }
      return null;
    }
    case "table": {
      if ((p = rows(b.columns, "columns", LIMITS.tableCols))) return p;
      if ((p = rows(b.rows, "rows", LIMITS.rows))) return p;
      for (let c = 0; c < b.columns.length; c++) if ((p = textProblem(`${where}.columns[${c}]`, b.columns[c], 24, { required: true }))) return p;
      for (let r = 0; r < b.rows.length; r++) {
        const row = b.rows[r];
        if (!Array.isArray(row) || row.length !== b.columns.length) return `${where}.rows[${r}] must have ${b.columns.length} cells (one per column).`;
        for (let c = 0; c < row.length; c++) if ((p = textProblem(`${where}.rows[${r}][${c}]`, row[c], LIMITS.cell, { required: true }))) return p;
      }
      return null;
    }
    case "bars": {
      if ((p = rows(b.items, "items", LIMITS.rows))) return p;
      if ((p = textProblem(`${where}.unit`, b.unit, LIMITS.unit))) return p;
      for (let j = 0; j < b.items.length; j++) {
        const it = b.items[j];
        const w = `${where}.items[${j}]`;
        if (!it || typeof it !== "object") return `${w} must be { label, value }.`;
        const ex = Object.keys(it).filter((k) => !["label", "value"].includes(k));
        if (ex.length) return `${w} has unknown fields (${ex.join(", ")}).`;
        if ((p = textProblem(`${w}.label`, it.label, 40, { required: true }))) return p;
        if (!isStr(it.value) || !NUMBER_RE.test(str(it.value))) return `${w}.value "${it.value ?? ""}" must be a number as text, exactly as the source gives it ("2.41").`;
        if (Number(it.value) < 0) return `${w}.value must not be negative (bars show totals).`;
      }
      const vals = b.items.map((it) => Number(it.value));
      if (vals.some((v, j) => j > 0 && v > vals[j - 1])) return `${where}: bars are ranked, highest first (sort the items by value).`;
      return null;
    }
    case "kv": {
      if ((p = rows(b.rows, "rows", LIMITS.rows))) return p;
      for (let j = 0; j < b.rows.length; j++) {
        const it = b.rows[j];
        const w = `${where}.rows[${j}]`;
        if (!it || typeof it !== "object") return `${w} must be { label, value }.`;
        const ex = Object.keys(it).filter((k) => !["label", "value"].includes(k));
        if (ex.length) return `${w} has unknown fields (${ex.join(", ")}).`;
        if ((p = textProblem(`${w}.label`, it.label, 32, { required: true }))) return p;
        if ((p = textProblem(`${w}.value`, it.value, 24, { required: true }))) return p;
      }
      return null;
    }
    case "legend": {
      if ((p = rows(b.items, "items", LIMITS.legend))) return p;
      for (let j = 0; j < b.items.length; j++) {
        const it = b.items[j];
        const w = `${where}.items[${j}]`;
        if (!it || typeof it !== "object") return `${w} must be { alertEvent } or { category }, with an optional count.`;
        const ex = Object.keys(it).filter((k) => !["alertEvent", "category", "count"].includes(k));
        if (ex.length) return `${w} has unknown fields (${ex.join(", ")}).`;
        if (!!it.alertEvent === !!it.category) return `${w}: give alertEvent (an exact NWS name) or category (an SPC category name), one of them.`;
        if (it.alertEvent != null && !isNwsName(it.alertEvent)) return `${w}.alertEvent "${it.alertEvent}" is not an exact NWS alert name.`;
        if (it.alertEvent != null && !alertColorForEvent(it.alertEvent)) return `${w}: NWS gives "${it.alertEvent}" no colour, so it has no legend swatch.`;
        if (it.category != null && !categoryColour(it.category)) return `${w}.category "${it.category}" is not an SPC category name (${Object.keys(SPC_CATEGORIES).join(", ")}).`;
        if (it.count != null && (!isStr(it.count) || !/^\d{1,4}$/.test(str(it.count)))) return `${w}.count must be a whole number as text.`;
      }
      return null;
    }
    case "chips": {
      if ((p = rows(b.items, "items", LIMITS.chips))) return p;
      for (let j = 0; j < b.items.length; j++) {
        const it = b.items[j];
        const w = `${where}.items[${j}]`;
        if (!it || typeof it !== "object") return `${w} must be { text, icon? }.`;
        const ex = Object.keys(it).filter((k) => !["text", "icon"].includes(k));
        if (ex.length) return `${w} has unknown fields (${ex.join(", ")}).`;
        if ((p = textProblem(`${w}.text`, it.text, 32, { required: true }))) return p;
        if (it.icon != null && !(ICON_SET ?? {})[it.icon]) return `${w}.icon "${it.icon}" is not in the Derecho icon set.`;
      }
      return null;
    }
    case "alert": {
      if (!isNwsName(b.event)) return `${where}.event "${b.event ?? ""}" must be the exact NWS alert name ("Tornado Warning").`;
      if (!alertColorForEvent(b.event)) return `${where}: NWS gives "${b.event}" no colour.`;
      if ((p = textProblem(`${where}.detail`, b.detail, 40))) return p;
      return null;
    }
    case "timeline": {
      if ((p = rows(b.items, "items", LIMITS.timeline, 2))) return p;
      for (let j = 0; j < b.items.length; j++) {
        const it = b.items[j];
        const w = `${where}.items[${j}]`;
        if (!it || typeof it !== "object") return `${w} must be { time, text }.`;
        const ex = Object.keys(it).filter((k) => !["time", "text"].includes(k));
        if (ex.length) return `${w} has unknown fields (${ex.join(", ")}).`;
        if (!isStr(it.time) || !/^\d{1,2}(?::\d{2})?\s?[AP]M$/.test(str(it.time))) return `${w}.time "${it.time ?? ""}" must be a local clock time like "5 PM" or "5:30 PM" (the zone is added from timeZone).`;
        if ((p = textProblem(`${w}.text`, it.text, 48, { required: true }))) return p;
      }
      return null;
    }
    case "map": {
      if (!["radar", "warnings", "outlook"].includes(b.view)) return `${where}.view must be radar (Derecho radar with the warning outlines), warnings (warning outlines only) or outlook (SPC categorical outlook).`;
      const region = b.region ?? "national";
      if (!MAP_REGIONS[region] && !/^alert:.+/.test(region)) return `${where}.region "${region}" must be a radar view (${Object.keys(MAP_REGIONS).join(", ")}) or alert:<id> (a warning in effect).`;
      if (b.view === "outlook" && b.day != null && ![1, 2, 3].includes(Number(b.day))) return `${where}.day must be 1, 2 or 3.`;
      if (b.view !== "outlook" && b.day != null) return `${where}.day is only for the outlook view.`;
      if (slot === "band") return "A mini map does not fit the lower band.";
      return null;
    }
  }
  return null;
}

export function categoryColour(name) {
  const n = String(name ?? "").replace(/ Risk$/, "");
  return SPC_CATEGORIES[n] ?? null;
}

const GLUED_WORDS = /^(new|updated?|expired?|severe|extreme|flash|winter|heat|wind|flood|storm|thunderstorm|t-?storm|tornado|fire|freeze|frost|ice|snow|coastal|high|dense|fog|tropical|special|hurricane|blizzard|surge|lake|hail)$/i;

/** "Slight Risk", "Enhanced" ... must be SPC's / WPC's exact words; alert words must be exact NWS names. */
function nameProblem(where, text) {
  const t = String(text ?? "");
  const { names } = alertNamesIn(t);
  // A sentence-case first word ("Watch for", "Warning signs") is an ordinary word, not an alert name.
  const bad = alertNamesIn(t).bad.filter((b) => !(/^(Watch|Warning|Advisory|Statement|Emergency|Message)$/.test(b) && t.startsWith(`${b} `)));
  if (bad.length) return `${where}: "${bad[0]}" is not an exact NWS alert name. Use the NWS name exactly as NWS gives it ("Tornado Warning"), or describe the weather without it.`;
  for (const n of names) {
    // A hazard or status word glued to a name makes another name ("Severe Storm Warning" is not "Storm Warning").
    const before = (t.slice(0, n.start).trim().split(/\s+/).pop() ?? "").replace(/[^A-Za-z-]/g, "");
    const after = (t.slice(n.end).trim().split(/\s+/)[0] ?? "").replace(/[^A-Za-z-]/g, "");
    if (before && GLUED_WORDS.test(before)) return `${where}: "${before} ${n.name}" is not an exact NWS alert name. Use the NWS name exactly as NWS gives it, with nothing added.`;
    if (after && /^(updated?|expired?|expiring|cancell?ed|extended|upgraded|downgraded|continues|issued)$/i.test(after)) return `${where}: "${after}" adds a status to the NWS name "${n.name}". Use the NWS name only.`;
  }
  if (/[()[\]]|\b(updated?|expired?|cancell?ed|extended|upgraded|downgraded)\s+(\w+\s+){0,3}(Warning|Watch|Advisory)\b/i.test(t) && alertNamesIn(t).names.length) {
    const s = /\b(updated?|expired?|cancell?ed|extended|upgraded|downgraded)\b/i.exec(t);
    if (s) return `${where}: "${s[0]}" adds a status to an NWS alert name. Use the NWS name only, exactly as NWS gives it.`;
  }
  for (const m of t.matchAll(/\b([A-Za-z]+)\s+(risk)\b/gi)) {
    const w = m[1];
    if (/^(a|the|low|no|any|some|risk|of|at|main|biggest|flood|fire|severe|tornado|hail|wind|lower|higher|greatest|level)$/i.test(w)) continue;
    const exact = `${w} ${m[2]}`;
    if (!CATEGORY_NAMES.includes(exact)) return `${where}: "${exact}" is not SPC's wording. SPC's categories are ${Object.keys(SPC_CATEGORIES).map((n) => (n === "General Thunderstorms" ? n : `${n} Risk`)).join(", ")}.`;
  }
  return null;
}

/** Every piece of text a spec puts on screen, with where it is. */
export function specTexts(spec) {
  const out = [];
  const add = (where, text) => {
    if (text != null && String(text).trim()) out.push({ where, text: String(text).trim() });
  };
  add("kicker", spec.kicker);
  add("title", spec.title);
  (spec.blocks ?? []).forEach((b, i) => {
    const w = `blocks[${i}]`;
    if (!b) return;
    if (b.type === "stat") {
      add(`${w}.value`, b.value);
      add(`${w}.unit`, b.unit);
      add(`${w}.label`, b.label);
    } else if (b.type === "list") (b.items ?? []).forEach((it, j) => add(`${w}.items[${j}].text`, it?.text));
    else if (b.type === "table") {
      (b.columns ?? []).forEach((c, j) => add(`${w}.columns[${j}]`, c));
      (b.rows ?? []).forEach((r, j) => (r ?? []).forEach((c, k) => add(`${w}.rows[${j}][${k}]`, c)));
    } else if (b.type === "bars") {
      add(`${w}.unit`, b.unit);
      (b.items ?? []).forEach((it, j) => {
        add(`${w}.items[${j}].label`, it?.label);
        add(`${w}.items[${j}].value`, it?.value);
      });
    } else if (b.type === "kv")
      (b.rows ?? []).forEach((it, j) => {
        add(`${w}.rows[${j}].label`, it?.label);
        add(`${w}.rows[${j}].value`, it?.value);
      });
    else if (b.type === "legend") (b.items ?? []).forEach((it, j) => add(`${w}.items[${j}].count`, it?.count));
    else if (b.type === "chips") (b.items ?? []).forEach((it, j) => add(`${w}.items[${j}].text`, it?.text));
    else if (b.type === "alert") add(`${w}.detail`, b.detail);
    else if (b.type === "timeline")
      (b.items ?? []).forEach((it, j) => {
        add(`${w}.items[${j}].time`, it?.time ? `${it.time} ${zoneOf(spec)}` : null);
        add(`${w}.items[${j}].text`, it?.text);
      });
  });
  add("source", spec.source);
  add("asOf", spec.asOf);
  return out;
}

/** The exact NWS alert names a spec shows (alert pill, legend, list tabs, alert backdrop, and any named in its words). */
export function specAlertNames(spec) {
  const names = new Set();
  for (const b of spec.blocks ?? []) {
    if (b?.type === "alert" && b.event) names.add(b.event);
    if (b?.type === "stat" && b.alertEvent) names.add(b.alertEvent);
    if (b?.type === "legend") for (const it of b.items ?? []) if (it?.alertEvent) names.add(it.alertEvent);
    if (b?.type === "list") for (const it of b.items ?? []) if (it?.alertEvent) names.add(it.alertEvent);
  }
  for (const { text } of specTexts(spec)) for (const n of alertNamesIn(text).names) names.add(n.name);
  return [...names];
}

/** The zone abbreviation the spec's asOf gives ("CT"). */
export function zoneOf(spec) {
  const m = AS_OF_RE.exec(str(spec?.asOf));
  return m ? m[2] : "";
}

/** The generic zone ("CT") an IANA zone shows at an instant. */
export function zoneAbbrAt(timeZone, ms = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date(ms));
    return genericZone(parts.find((p) => p.type === "timeZoneName")?.value ?? "");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Layout: every size and line, decided here, drawn as is by the overlay.

const NBSP = "\u00A0";
/** Keep times, numbers with units and "Day 2" together on one line. */
export function glue(text) {
  return String(text ?? "")
    .replace(/(\d{1,2}(?::\d{2})?)\s(AM|PM)(\s[A-Z]{1,4}T)?\b/g, (_m, t, ap, z) => `${t}${NBSP}${ap}${z ? NBSP + z.trim() : ""}`)
    .replace(/(\d)\s(in|mph|°F|inches|miles|%)\b/g, `$1${NBSP}$2`)
    .replace(/\b(Day|Watch|MD)\s(\d)/g, `$1${NBSP}$2`);
}

const ROW_H = { list: 48, table: 44, tableHead: 40, bars: 44, kv: 44, legend: 36, timeline: 44, chip: 32 };

/**
 * Lay a valid spec out for its slot. Returns the full drawing plan or the
 * reason it does not fit (refused, never shrunk below the type floor).
 * @param {any} spec  a spec that passed specProblem
 * @param {{ others?: { slot: string, layout: { rect: any } }[], scene?: string | null, cameraLive?: boolean }} [ctx]
 * @returns {{ ok: true, layout: any } | { ok: false, error: string }}
 */
export function layoutGraphic(spec, ctx = {}) {
  const slot = spec.slot ?? "right";
  const S = SLOTS[slot];
  if (slot === "band") return layoutBand(spec, S, ctx);
  const pad = TOKENS.padding;
  const inner = S.w - pad * 2;
  const full = slot === "full";
  const parts = [];
  let h = pad;
  if (spec.kicker) {
    const k = glue(spec.kicker);
    if (textWidth(k, TYPE.label) > inner) return { ok: false, error: `kicker "${spec.kicker}" is wider than the card (${inner} px at Label 20). Shorten it.` };
    parts.push({ part: "kicker", y: h, text: k });
    h += TYPE.label.line + 8;
  }
  if (spec.title) {
    const t = glue(spec.title);
    const sizes = full ? ["h1", "h2"] : ["h1", "h2"];
    let lines = null;
    let style = null;
    for (const s of sizes) {
      const maxLines = s === "h1" ? 1 : 2;
      const l = wrapText(t, TYPE[s], inner);
      if (l && l.length <= maxLines) {
        lines = l;
        style = s;
        break;
      }
    }
    if (!lines) return { ok: false, error: `title "${spec.title}" does not fit: one line at H1 48 or two lines at H2 32 in ${inner} px. Shorten it (the place can go in a row).` };
    parts.push({ part: "title", y: h, style, lines });
    h += lines.length * TYPE[style].line;
  }
  h += parts.length ? TOKENS.gap : 0;
  // Blocks: one column on a card; on the full panel two columns when there are 2+ blocks.
  const cols = full && spec.blocks.length > 1 ? 2 : 1;
  const colW = cols === 2 ? Math.floor((inner - 32) / 2) : inner;
  const laid = [];
  for (let i = 0; i < spec.blocks.length; i++) {
    const r = layoutBlock(spec.blocks[i], colW, { full, spec });
    if (!r.ok) return { ok: false, error: `blocks[${i}] (${spec.blocks[i].type}): ${r.error}` };
    laid.push(r.block);
  }
  let blocksH = 0;
  const placed = [];
  if (cols === 1) {
    let y = h;
    for (const b of laid) {
      placed.push({ ...b, x: pad, y, w: colW });
      y += b.h + TOKENS.gap;
    }
    blocksH = y - h - TOKENS.gap;
  } else {
    // Fill the left column, then the right, keeping block order; balance by height.
    const total = laid.reduce((a, b) => a + b.h, 0) + TOKENS.gap * (laid.length - 1);
    let y = h;
    let col = 0;
    let colTop = h;
    let colMax = 0;
    for (const b of laid) {
      if (col === 0 && y > h && y - h + b.h > total / 2 + 1) {
        col = 1;
        colMax = Math.max(colMax, y - TOKENS.gap - colTop);
        y = h;
      }
      placed.push({ ...b, x: pad + col * (colW + 32), y, w: colW });
      y += b.h + TOKENS.gap;
    }
    colMax = Math.max(colMax, y - TOKENS.gap - colTop);
    blocksH = colMax;
  }
  h += blocksH;
  // Footer: divider, then "Source: ... · as of 4:15 PM CT" (Body 20, muted), up to two lines.
  const footLines = footerLines(spec, inner);
  if (!footLines) return { ok: false, error: `The source line "${footerOf(spec)}" needs more than two lines in ${inner} px; shorten source.` };
  h += TOKENS.gap;
  const footerY = h + 1 + 12;
  h = footerY + footLines.length * TYPE.body.line + pad;
  const top = pickTop(slot, S, h, ctx);
  if (!top.ok) return top;
  const rect = { x: S.x, y: top.y, w: S.w, h };
  return {
    ok: true,
    layout: {
      slot,
      kind: S.kind,
      rect,
      parts,
      blocks: placed,
      footer: { y: footerY, lines: footLines, dividerY: footerY - 13 },
      columns: cols,
    },
  };
}

/** The footer: "Source: … · as of 4:15 PM CT" on one or two lines (the source's last word, "·" and "as of <time>" never split); null when it needs more. */
export function footerLines(spec, width) {
  const src = String(spec.source ?? "").trim().replace(/^source:\s*/i, "");
  // The last word of the source, the dot and "as of <time>" are one unit: a wrap
  // never leaves "· as of" starting a line or a lone "·" ending one.
  const tail = ` · as of ${String(spec.asOf ?? "").trim()}`.replace(/ /g, "\u00A0");
  const lines = wrapText(glue(`Source: ${src}`) + tail, TYPE.body, width);
  return lines && lines.length <= 2 ? lines : null;
}

export function footerOf(spec) {
  const src = String(spec.source ?? "").trim().replace(/^source:\s*/i, "");
  return `Source: ${src} · as of ${String(spec.asOf ?? "").trim()}`;
}

function pickTop(slot, S, h, { others = [], scene = null, cameraLive = false } = {}) {
  const tooTall = S.tops.every((t) => t + h > S.maxBottom);
  if (tooTall) {
    const room = S.maxBottom - S.tops[0];
    return { ok: false, error: `The ${slot} graphic is ${h} px tall; the slot has ${room} px (it ends at y ${S.maxBottom}, above the ${slot === "left" ? "bug and lower third" : "crew"}). Use fewer rows or blocks; text is never shrunk below the on-air minimum.` };
  }
  const zones = zonesFor(scene, { cameraLive, slot });
  let why = null;
  for (const y of S.tops) {
    if (y + h > S.maxBottom) continue;
    const rect = { x: S.x, y, w: S.w, h };
    if (!inside(rect, SAFE)) continue;
    const z = zones.find((zz) => overlaps(rect, zz));
    if (z) {
      why = `would cover the ${z.id}`;
      continue;
    }
    const o = others.find((g) => g.slot !== slot && g.layout?.rect && overlaps(rect, g.layout.rect));
    if (o) {
      why = `would overlap the ${o.slot} graphic on air`;
      continue;
    }
    return { ok: true, y };
  }
  return { ok: false, error: `No room for the ${slot} graphic: it ${why ?? "does not fit"}. Use another slot, fewer rows, or clear the other graphic first.` };
}

function layoutBand(spec, S, ctx) {
  const pad = TOKENS.padding;
  const b = spec.blocks[0];
  const items = [];
  let x = pad;
  if (spec.kicker) {
    const k = glue(spec.kicker);
    const w = textWidth(k, TYPE.label);
    items.push({ part: "kicker", x, w, text: k });
    x += w + 24;
  }
  if (spec.title) {
    const t = glue(spec.title);
    const w = textWidth(t, TYPE.h3);
    items.push({ part: "title", x, w, text: t });
    x += w + 24;
  }
  const cells = [];
  const gap = 12;
  if (b.type === "chips") for (const it of b.items) cells.push({ kind: "chip", text: glue(it.text), icon: it.icon ?? null, w: chipWidth(it.text, !!it.icon) });
  else if (b.type === "kv") for (const it of b.items) cells.push({ kind: "kv", label: glue(it.label), value: glue(it.value), w: textWidth(glue(it.label), TYPE.body) + 8 + textWidth(glue(it.value), TYPE.data) });
  else if (b.type === "timeline") for (const it of b.items) cells.push({ kind: "time", time: glue(`${it.time} ${zoneOf(spec)}`), text: glue(it.text), w: textWidth(glue(`${it.time} ${zoneOf(spec)}`), TYPE.data) + 8 + textWidth(glue(it.text), TYPE.h3) });
  else if (b.type === "alert") cells.push({ kind: "alert", ...alertPill(b), w: alertPillWidth(b) });
  else if (b.type === "legend") for (const it of b.items) cells.push({ kind: "legend", ...legendItem(it), w: 18 + 8 + textWidth(legendItem(it).name, TYPE.h3) + (it.count ? 8 + textWidth(it.count, TYPE.data) : 0) });
  const footer = footerOf(spec);
  const footW = textWidth(glue(footer), TYPE.body);
  let cx = x;
  for (const c of cells) {
    c.x = cx;
    cx += c.w + (b.type === "chips" || b.type === "legend" ? gap : 24);
  }
  const contentEnd = cx - (cells.length ? (b.type === "chips" || b.type === "legend" ? gap : 24) : 0);
  const need = contentEnd + 32 + footW + pad;
  if (need > S.w) return { ok: false, error: `The lower band is one row of ${S.w} px; this needs ${need} px (kicker, ${cells.length} item${cells.length > 1 ? "s" : ""} and the source line). Use fewer or shorter items, or a card slot.` };
  const top = pickTop("band", S, S.height, ctx);
  if (!top.ok) return top;
  return { ok: true, layout: { slot: "band", kind: "band", rect: { x: S.x, y: top.y, w: S.w, h: S.height }, parts: items, cells, blockType: b.type, footer: { x: S.w - pad - footW, w: footW, text: glue(footer) }, columns: 1 } };
}

export function chipWidth(text, icon) {
  return 12 + (icon ? 20 + 8 : 0) + textWidth(glue(text), TYPE.chip) + 12;
}

export function alertPill(b) {
  const fill = alertColorForEvent(b.event);
  return { event: b.event, detail: b.detail ? glue(b.detail) : null, fill, text: textOn(fill) };
}
export function alertPillWidth(b) {
  return 16 + 20 + 8 + textWidth(b.event, TYPE.h3) + (b.detail ? 12 + textWidth(glue(b.detail), TYPE.h3) : 0) + 16;
}
export function legendItem(it) {
  if (it.alertEvent) return { name: it.alertEvent, swatch: alertColorForEvent(it.alertEvent), count: it.count ?? null };
  const name = String(it.category);
  return { name, swatch: categoryColour(name), count: it.count ?? null };
}

function oneLine(text, style, w, what) {
  const t = glue(text);
  return textWidth(t, style) <= w ? null : `${what} "${text}" is wider than its row (${w} px at ${style === TYPE.data ? "Mono 20" : "20 px"}); shorten it.`;
}

/** One block's drawing plan in a column `w` wide. */
export function layoutBlock(b, w, { full = false, spec } = {}) {
  switch (b.type) {
    case "stat": {
      const value = String(b.value).trim();
      const unit = b.unit ? glue(b.unit) : null;
      let style = "display";
      const unitW = unit ? 8 + textWidth(unit, TYPE.unit) : 0;
      if (textWidth(value, TYPE.display) + unitW > w) style = "displaySm";
      if (textWidth(value, TYPE[style]) + unitW > w) return { ok: false, error: `the number "${value}${unit ? ` ${unit}` : ""}" is wider than the card at Display 88.` };
      let label = null;
      if (b.label) {
        label = wrapText(glue(b.label), TYPE.h3, w);
        if (!label || label.length > 2) return { ok: false, error: `label "${b.label}" needs more than two lines.` };
      }
      const backdrop = b.backdrop ?? "forest";
      const tint = backdrop === "alert" ? alertPalette(alertColorForEvent(b.alertEvent)).ink : backdrop === "neutral" ? TOKENS.neutral400 : TOKENS.forest;
      const numH = TYPE[style].line + 16;
      return { ok: true, block: { type: "stat", value, unit, style, label, backdrop, tint, alertEvent: b.alertEvent ?? null, numH, h: numH + (label ? 8 + label.length * TYPE.h3.line : 0) } };
    }
    case "list": {
      const items = [];
      const ordered = !!b.ordered;
      for (let i = 0; i < b.items.length; i++) {
        const it = b.items[i];
        const lead = (ordered ? 32 : 0) + (it.icon ? 24 + 12 : 0) + (it.alertEvent ? 8 + 12 : 0);
        const p = oneLine(it.text, TYPE.h3, w - lead, "item");
        if (p) return { ok: false, error: p };
        const tab = it.alertEvent ? alertColorForEvent(it.alertEvent) : null;
        items.push({ text: glue(it.text), icon: it.icon ?? null, alertEvent: it.alertEvent ?? null, tab, n: ordered ? i + 1 : null });
      }
      return { ok: true, block: { type: "list", ordered, items, rowH: ROW_H.list, h: items.length * ROW_H.list } };
    }
    case "table": {
      const cols = b.columns.length;
      const numeric = b.columns.map((_c, c) => b.rows.every((r) => /^[-\d.,:%°]+(\s?(in|mph|°F|%))?$/.test(String(r[c]).trim())));
      const widths = b.columns.map((c, ci) => Math.max(textWidth(glue(c), TYPE.h3), ...b.rows.map((r) => textWidth(glue(r[ci]), numeric[ci] ? TYPE.data : TYPE.h3))));
      const gapX = 16;
      const need = widths.reduce((a, x) => a + x, 0) + gapX * (cols - 1);
      if (need > w) return { ok: false, error: `the table needs ${need} px; the ${full ? "column" : "card"} has ${w}. Use fewer columns or shorter cells.` };
      // Spread the spare width onto the first (label) column.
      const spare = w - need;
      const colW = widths.map((x, i) => (i === 0 ? x + spare : x));
      return { ok: true, block: { type: "table", columns: b.columns.map(glue), rows: b.rows.map((r) => r.map(glue)), numeric, colW, gapX, headH: ROW_H.tableHead, rowH: ROW_H.table, h: ROW_H.tableHead + b.rows.length * ROW_H.table } };
    }
    case "bars": {
      const unit = b.unit ? glue(b.unit) : "";
      const labelW = Math.max(...b.items.map((it) => textWidth(glue(it.label), TYPE.h3)));
      const valueW = Math.max(...b.items.map((it) => textWidth(glue(`${it.value}${unit ? ` ${unit}` : ""}`), TYPE.data)));
      const minBar = 80;
      if (labelW + 16 + minBar + 16 + valueW > w) return { ok: false, error: `the bar labels are too long for the ${full ? "column" : "card"} (${w} px with a ${minBar} px bar); shorten them ("Lubbock, TX").` };
      const max = Math.max(...b.items.map((it) => Number(it.value)));
      const barX = labelW + 16;
      const barW = w - barX - 16 - valueW;
      const items = b.items.map((it) => ({ label: glue(it.label), value: glue(`${it.value}${unit ? ` ${unit}` : ""}`), frac: max > 0 ? Number(it.value) / max : 0 }));
      return { ok: true, block: { type: "bars", items, barX, barW, valueW, rowH: ROW_H.bars, h: items.length * ROW_H.bars } };
    }
    case "kv": {
      for (const it of b.rows) {
        const need = textWidth(glue(it.label), TYPE.h3) + 16 + textWidth(glue(it.value), TYPE.data);
        if (need > w) return { ok: false, error: `row "${it.label}: ${it.value}" is wider than the card (${w} px).` };
      }
      return { ok: true, block: { type: "kv", rows: b.rows.map((it) => ({ label: glue(it.label), value: glue(it.value) })), rowH: ROW_H.kv, h: b.rows.length * ROW_H.kv } };
    }
    case "legend": {
      const items = b.items.map(legendItem);
      for (const it of items) {
        const need = 18 + 12 + textWidth(it.name, TYPE.h3) + (it.count ? 16 + textWidth(it.count, TYPE.data) : 0);
        if (need > w) return { ok: false, error: `legend row "${it.name}" is wider than the card.` };
      }
      return { ok: true, block: { type: "legend", items, rowH: ROW_H.legend, h: items.length * ROW_H.legend } };
    }
    case "chips": {
      const rows = [[]];
      let x = 0;
      for (const it of b.items) {
        const cw = chipWidth(it.text, !!it.icon);
        if (cw > w) return { ok: false, error: `chip "${it.text}" is wider than the card.` };
        if (x > 0 && x + cw > w) {
          rows.push([]);
          x = 0;
        }
        rows[rows.length - 1].push({ text: glue(it.text), icon: it.icon ?? null, x, w: cw });
        x += cw + 8;
      }
      if (rows.length > 2) return { ok: false, error: "the chips need more than two rows; use fewer or shorter chips." };
      return { ok: true, block: { type: "chips", rows, h: rows.length * ROW_H.chip + (rows.length - 1) * 8 } };
    }
    case "alert": {
      // The pill holds the exact NWS name; the detail sits beside it, or under it when the row is too narrow.
      const pw = alertPillWidth({ event: b.event });
      if (pw > w) return { ok: false, error: `the alert pill "${b.event}" is wider than the ${full ? "column" : "card"}.` };
      const detail = b.detail ? glue(b.detail) : null;
      const dw = detail ? textWidth(detail, TYPE.h3) : 0;
      if (detail && dw > w) return { ok: false, error: `the alert detail "${b.detail}" is wider than the card; shorten it.` };
      const beside = !detail || pw + 12 + dw <= w;
      return { ok: true, block: { type: "alert", ...alertPill({ event: b.event }), detail, beside, pillW: pw, h: beside ? 40 : 40 + 8 + TYPE.h3.line } };
    }
    case "timeline": {
      const z = zoneOf(spec);
      const timeW = Math.max(...b.items.map((it) => textWidth(glue(`${it.time} ${z}`), TYPE.data)));
      const textX = timeW + 16 + 12 + 16;
      for (const it of b.items) {
        const p = oneLine(it.text, TYPE.h3, w - textX, "timeline step");
        if (p) return { ok: false, error: p };
      }
      return { ok: true, block: { type: "timeline", items: b.items.map((it) => ({ time: glue(`${it.time} ${z}`), text: glue(it.text) })), timeW, textX, rowH: ROW_H.timeline, h: b.items.length * ROW_H.timeline } };
    }
    case "map": {
      const h = full ? 320 : 220;
      return { ok: true, block: { type: "map", view: b.view, region: b.region ?? "national", day: b.view === "outlook" ? Number(b.day ?? 1) : null, mapH: h, h: h + 8 + 28 } };
    }
  }
  return { ok: false, error: "unknown block" };
}

/** Text colours used by a layout, for the contrast check in tests. */
export function contrastPairs() {
  return [
    [TOKENS.textPrimary, TOKENS.surface],
    [TOKENS.textMuted, TOKENS.surface],
    [TOKENS.mint, TOKENS.surface],
    [TOKENS.textMuted, TOKENS.surfaceRaised],
  ].map(([fg, bg]) => ({ fg, bg, ratio: contrastRatio(fg, bg) }));
}

export { nwsColor, alertPalette, textOn, tint20 };
