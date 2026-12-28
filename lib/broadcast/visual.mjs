// Broadcast cues: the `visual` every queued voice line carries (what the
// viewer sees while it is said). Pure: shape checks, defaults by line type and
// a short plain description. The hub applies a cue when its line STARTS airing
// (lib/broadcast/cue-desk.mjs); nothing here touches the stream.
//
// Shape (docs/SHOW-RUNNER.md, "Broadcast cues"):
//   { same: true }                     keep the picture exactly as it is
//   or any of:
//   scene:      one of CUE_SCENES (AGENT_ALLOWED_SCENES and the scene hold still apply)
//   overlays:   { <overlayId>: "on" | "off" }
//   props:      { <overlayId>: { <prop>: value } }   merged into that overlay's live props
//   lowerThird: "clear" | "<headline>" | { headline, details?, alertType?, alertIds?, showTime? }
//   graphic:    "clear" | { clear: true, slot? } | { action?, slot?, spec, sources, alertIds? } (meteorologists)
//   radar:      a radar_view target: warning:<id> | place:<town> | county:<name, ST> | state:<name> | md:<n> | watch:<n> | <preset> | auto
//               or { target?, product, site?, hour? }: a weather product (velocity, srv, cc, hail, ir, hrrr-reflectivity ...,
//               lib/radar/products.json; "composite" goes back), on that target
//   spc:        "day1" | "day2" | "day3" | "mds" | "watches" | "md:<n>" | "watch:<n>" | "clear" | { action, layer?, focus? }
//   brief:      "<cue ref>" a meteorologist's cue from their briefing (brief_presenter)
//   note:       a few words for the log (never on screen)

import { parseProduct } from "../radar/products.mjs";

export const CUE_SCENES = ["Radar Wide", "Warning Focus", "Split View", "Multi-Cam", "Outlook", "Quiet Weather", "Standby"];
export const CUE_KEYS = ["same", "scene", "overlays", "props", "lowerThird", "graphic", "radar", "spc", "brief", "note"];
export const SPC_LAYERS = ["day1", "day2", "day3", "mds", "watches"];
export const GRAPHIC_SLOTS = ["right", "left", "full", "band", "all"];
export const LOWER_THIRD_MAX = 48;

const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);

/** The cue shape the tool schemas describe, in one line (for errors and tool descriptions). */
export const VISUAL_HELP =
  'visual is required on every line: what the viewer sees while it is said. Use {"same":true} only when the picture already fits, or any of scene, overlays {id:"on"|"off"}, props {id:{prop:value}}, lowerThird, graphic, radar (a target, or {target, product} for velocity, hail, satellite, models...), spc, brief.';

/**
 * Check a cue's shape. A missing or malformed visual is a schema error (the
 * line is not queued); unknown overlay ids or props are NOT checked here: they
 * are refused at air time and the line still airs.
 * @param {unknown} v
 * @param {{ path?: string }} [o]
 * @returns {{ ok: true, cue: any } | { ok: false, error: string }}
 */
export function parseVisual(v, { path = "visual" } = {}) {
  const bad = (why) => ({ ok: false, error: `${path}: ${why}. ${VISUAL_HELP}` });
  if (v === undefined || v === null) return bad("missing");
  if (v === "same") return { ok: true, cue: { same: true } };
  if (!isObj(v)) return bad("must be an object");
  const keys = Object.keys(v);
  if (!keys.length) return bad("is empty");
  const unknown = keys.filter((k) => !CUE_KEYS.includes(k));
  if (unknown.length) return bad(`unknown field ${unknown.map((k) => `"${k}"`).join(", ")}`);
  if (v.same !== undefined) {
    if (v.same !== true) return bad('same must be true (or leave it out)');
    const other = keys.filter((k) => k !== "same" && k !== "note");
    if (other.length) return bad(`"same" keeps the picture as it is; it cannot go with ${other.join(", ")}`);
    return { ok: true, cue: { same: true, ...(typeof v.note === "string" ? { note: v.note.slice(0, 120) } : {}) } };
  }
  const cue = {};
  if (v.scene !== undefined) {
    if (!CUE_SCENES.includes(v.scene)) return bad(`scene must be one of ${CUE_SCENES.join(", ")}`);
    cue.scene = v.scene;
  }
  if (v.overlays !== undefined) {
    if (!isObj(v.overlays) || !Object.keys(v.overlays).length) return bad('overlays must be {"<overlayId>":"on"|"off"}');
    cue.overlays = {};
    for (const [id, s] of Object.entries(v.overlays)) {
      const on = s === "on" || s === true ? "on" : s === "off" || s === false ? "off" : null;
      if (!on) return bad(`overlays.${id} must be "on" or "off"`);
      cue.overlays[id] = on;
    }
  }
  if (v.props !== undefined) {
    if (!isObj(v.props) || !Object.keys(v.props).length) return bad('props must be {"<overlayId>":{"<prop>":value}}');
    cue.props = {};
    for (const [id, p] of Object.entries(v.props)) {
      if (!isObj(p) || !Object.keys(p).length) return bad(`props.${id} must be an object of prop values`);
      cue.props[id] = { ...p };
    }
  }
  if (v.lowerThird !== undefined) {
    const lt = v.lowerThird;
    if (lt === "clear" || (isObj(lt) && lt.clear === true)) cue.lowerThird = { clear: true };
    else if (typeof lt === "string") {
      if (!lt.trim()) return bad("lowerThird is empty");
      cue.lowerThird = { headline: lt.trim() };
    } else if (isObj(lt) && typeof lt.headline === "string" && lt.headline.trim()) {
      cue.lowerThird = { headline: lt.headline.trim() };
      for (const k of ["details", "alertType"]) if (typeof lt[k] === "string") cue.lowerThird[k] = lt[k];
      if (Array.isArray(lt.alertIds)) cue.lowerThird.alertIds = lt.alertIds.filter((x) => typeof x === "string").slice(0, 10);
      if (typeof lt.showTime === "boolean") cue.lowerThird.showTime = lt.showTime;
    } else return bad('lowerThird must be "clear", a headline, or {headline, details?, alertType?, alertIds?}');
    if (cue.lowerThird.headline && cue.lowerThird.headline.length > LOWER_THIRD_MAX) return bad(`lowerThird headline is ${cue.lowerThird.headline.length} characters; keep it to ${LOWER_THIRD_MAX}`);
  }
  if (v.graphic !== undefined) {
    const g = v.graphic;
    if (g === "clear") cue.graphic = { clear: true, slot: "all" };
    else if (isObj(g) && g.clear === true) {
      if (g.slot !== undefined && !GRAPHIC_SLOTS.includes(g.slot)) return bad(`graphic.slot must be one of ${GRAPHIC_SLOTS.join(", ")}`);
      cue.graphic = { clear: true, slot: g.slot ?? "all" };
    } else if (isObj(g) && (isObj(g.spec) || isObj(g.set))) cue.graphic = { ...g };
    else return bad('graphic must be "clear", {clear:true, slot?}, or {spec, sources, alertIds?} (meteorologists)');
  }
  if (v.radar !== undefined) {
    const r = v.radar;
    if (isObj(r) && r.product !== undefined) {
      // { target?, product, site?, hour? }: a weather product (lib/radar/products.mjs) on the full-frame radar.
      const pr = parseProduct(r.product);
      if (!pr.ok) return bad(`radar.product: ${pr.error}`);
      if (r.target !== undefined && (typeof r.target !== "string" || !r.target.trim() || r.target.length > 120)) return bad('radar.target must be a radar_view target, e.g. "warning:<id>"');
      if (r.site !== undefined && (typeof r.site !== "string" || !/^[A-Za-z]{3,4}$/.test(r.site.trim()))) return bad("radar.site is a WSR-88D id like KTLX");
      if (r.hour !== undefined && !Number.isInteger(Number(r.hour))) return bad("radar.hour is a model forecast hour (a whole number)");
      cue.radar = { ...(r.target ? { target: r.target.trim() } : {}), product: pr.id, ...(r.site ? { site: r.site.trim().toUpperCase() } : {}), ...(r.hour !== undefined ? { hour: Number(r.hour) } : {}) };
    } else {
      const t = typeof r === "string" ? r : isObj(r) && typeof r.target === "string" ? r.target : null;
      if (!t || !t.trim() || t.length > 120) return bad('radar must be a radar_view target, e.g. "warning:<id>", "southeast" or "auto", or {target?, product, site?, hour?}');
      cue.radar = t.trim();
    }
  }
  if (v.spc !== undefined) {
    const s = v.spc;
    if (typeof s === "string") {
      if (SPC_LAYERS.includes(s)) cue.spc = { action: "layer", layer: s };
      else if (/^(md|watch):\d+$/.test(s)) cue.spc = { action: "focus", focus: s };
      else if (s === "clear") cue.spc = { action: "clear" };
      else return bad(`spc must be one of ${SPC_LAYERS.join(", ")}, md:<n>, watch:<n> or clear`);
    } else if (isObj(s) && ["layer", "focus", "clear"].includes(s.action ?? "layer")) {
      cue.spc = { action: s.action ?? "layer", ...(s.layer ? { layer: s.layer } : {}), ...(s.focus ? { focus: s.focus } : {}) };
      if (cue.spc.action === "layer" && !SPC_LAYERS.includes(cue.spc.layer)) return bad(`spc.layer must be one of ${SPC_LAYERS.join(", ")}`);
      if (cue.spc.action === "focus" && !/^(md|watch):\d+$/.test(String(cue.spc.focus ?? ""))) return bad("spc.focus must be md:<n> or watch:<n>");
    } else return bad("spc must be a layer name, md:<n>, watch:<n>, clear or {action, layer?, focus?}");
  }
  if (v.brief !== undefined) {
    if (typeof v.brief !== "string" || !v.brief.trim()) return bad("brief must be the cue ref from your meteorologist's briefing");
    cue.brief = v.brief.trim();
  }
  if (typeof v.note === "string") cue.note = v.note.slice(0, 120);
  const parts = Object.keys(cue).filter((k) => k !== "note");
  if (!parts.length) return bad("has nothing to show");
  return { ok: true, cue };
}

/** True when the cue changes nothing. */
export const isSame = (cue) => !!cue?.same;

/** The cue in a few plain words, for logs and messages. */
export function describeVisual(cue) {
  if (!cue) return "none";
  if (cue.same) return "same picture";
  const out = [];
  if (cue.brief) out.push(`meteorologist's cue ${cue.brief}`);
  if (cue.scene) out.push(`scene ${cue.scene}`);
  if (cue.radar) out.push(typeof cue.radar === "string" ? `radar ${cue.radar}` : `radar ${cue.radar.target ?? "auto"} ${cue.radar.product}${cue.radar.site ? ` ${cue.radar.site}` : ""}`);
  if (cue.spc) out.push(`SPC ${cue.spc.layer ?? cue.spc.focus ?? cue.spc.action}`);
  for (const [id, s] of Object.entries(cue.overlays ?? {})) out.push(`${id} ${s}`);
  for (const [id, p] of Object.entries(cue.props ?? {})) out.push(`${id} props ${Object.keys(p).join("/")}`);
  if (cue.lowerThird) out.push(cue.lowerThird.clear ? "lower third clear" : `lower third "${cue.lowerThird.headline}"`);
  if (cue.graphic) out.push(cue.graphic.clear ? `graphic clear ${cue.graphic.slot ?? "all"}` : `graphic ${cue.graphic.spec?.slot ?? cue.graphic.set?.spec?.slot ?? "right"}`);
  return out.join(", ");
}

/**
 * The runner's own lines (bank segments, bridges, stalls, handoffs, re-entry)
 * get a sensible cue from what kind of line they are. Never invents a value:
 * only ids and names given in ctx.
 * @param {string} kind
 * @param {{ alertId?: string | null, event?: string | null, place?: string | null, warningsInEffect?: boolean, nextRiskDay?: number | null }} [ctx]
 */
export function defaultVisual(kind, ctx = {}) {
  const k = String(kind ?? "");
  if (k === "warning" || k === "urgent") {
    if (!ctx.alertId) return { scene: "Warning Focus", overlays: { "alert-box": "on" } };
    const cue = { scene: "Warning Focus", radar: `warning:${ctx.alertId}`, overlays: { "alert-box": "on" }, props: { "alert-box": { alertId: ctx.alertId } } };
    const h = ctx.event && ctx.place ? `${ctx.event} for ${ctx.place}` : null;
    if (h && h.length <= LOWER_THIRD_MAX) cue.lowerThird = { headline: h, ...(ctx.details ? { details: ctx.details } : {}), alertType: ctx.event, alertIds: [ctx.alertId] };
    return cue;
  }
  if (["counts", "count-one", "recap", "next-hour", "other-alert"].includes(k)) return { scene: "Radar Wide", radar: "auto", overlays: { "alert-counter": "on" } };
  if (k === "radar") return { scene: "Radar Wide", radar: "auto" };
  if (["watch", "watch-area", "watch-county", "watches"].includes(k)) return { scene: "Outlook", spc: { action: "layer", layer: "watches" } };
  if (k === "outlook" || k === "spc") return { scene: "Outlook", spc: { action: "layer", layer: "day1" } };
  if (k === "discussions") return { scene: "Outlook", spc: { action: "layer", layer: "mds" } };
  if (k === "next-risk") return { scene: "Outlook", spc: { action: "layer", layer: ctx.nextRiskDay === 3 ? "day3" : "day2" } };
  if (k === "handoff" || k === "handback" || k === "reentry" || k === "cheif-gale") return { overlays: { crew: "on" } };
  if (k === "about" || k === "source" || k === "stay" || k === "quiet") return ctx.warningsInEffect ? { same: true } : { scene: "Quiet Weather" };
  // forecast lines keep a meteorologist's graphic card on screen (the runner never builds one: it has no forecast data of its own)
  if (k === "forecast") return { same: true, note: "forecast: keep the meteorologist's card" };
  return { same: true };
}

/** A cue a presenter may pass on their own line: the meteorologists' parts (lower third, graphic) left out. */
export function forPresenter(cue) {
  if (!cue || cue.same) return cue;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { lowerThird, graphic, ...rest } = cue;
  const props = rest.props ? Object.fromEntries(Object.entries(rest.props).filter(([id]) => id !== "lower-third" && id !== "graphics")) : undefined;
  const overlays = rest.overlays ? Object.fromEntries(Object.entries(rest.overlays).filter(([id]) => id !== "lower-third" && id !== "graphics")) : undefined;
  const out = { ...rest, ...(props && Object.keys(props).length ? { props } : {}), ...(overlays && Object.keys(overlays).length ? { overlays } : {}) };
  if (props && !Object.keys(props).length) delete out.props;
  if (overlays && !Object.keys(overlays).length) delete out.overlays;
  return Object.keys(out).filter((k) => k !== "note").length ? out : { same: true };
}

/** The visual hint in a show-runner message: a suggested cue for the presenter's speak call. */
export function visualHint(cue) {
  return { suggested: forPresenter(cue), how: 'Pass it as visual on your speak call (each lines[] item needs one too), adapt it to what you say, or use {"same":true} only if [On air now] already shows it.' };
}
