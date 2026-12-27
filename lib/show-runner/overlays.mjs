// Presenter overlay tools (overlay_list, overlay_stage, overlay_take): thin
// wrappers over Agent Mode (overlays.list, state.get, tab.stage, tab.go).
//
// - Only the presenter on air may call them (voice.status onAir); anyone else
//   gets a clear refusal and nothing is sent.
// - They touch editorial overlays only. Data overlays (radar, the alert
//   counter, ticker, new-alert box, bug time) are listed as read-only and
//   every write that would change one is refused before it reaches the hub.
// - Every registered overlay that is not a data overlay counts as editorial;
//   the registry's `kind: "data"` (from overlays.list) also marks an overlay
//   as data.
// - The lower third is editorial but the meteorologists run it (their
//   lower_third tool, lib/show-runner/lower-third.mjs). Presenters may not
//   stage it, and a take that would change it is refused.
// - Nothing here hides, patches or clears; live.patch and live.hide stay with
//   the operator (and the meteorologists' lower_third clear).

import { onAirCheck as cameraOnAirCheck, audit as cameraAudit } from "../cameras/auto.mjs";
import { NWS_COLORS } from "../overlays/format.mjs";

/** The lower third: editorial, run by the meteorologists, never by a presenter. */
export const LOWER_THIRD_ID = "lower-third";
/** The meteorologists' on-air graphics layer (lib/graphics/, their graphic tool): drawn from the hub's record, never staged. */
export const GRAPHICS_ID = "graphics";
export const MET_OWNED_OVERLAY_IDS = [LOWER_THIRD_ID, GRAPHICS_ID];
export const MET_RUN_MESSAGE = "The meteorologists run the lower third and the on-air graphics; presenters don't stage, change or hide them. Ask your meteorologist in your own words if one is wrong, and keep talking.";
const isMetOwned = (id) => MET_OWNED_OVERLAY_IDS.includes(String(id ?? ""));

/** Data overlay ids (code-driven; never touched by a presenter). */
export const DATA_OVERLAY_IDS = ["radar", "alert-counter", "alert-ticker", "alert-box", "new-alert-box", "bug", "bug-time"];

/** When unsure, an overlay is data: ids that look like radar, alert, ticker, counter or bug data. */
const DATA_ID_RE = /(^|[-_\s])(radar|alerts?|ticker|counter|bug)($|[-_\s])/i;

/** Extra data overlay ids from DERECHO_DATA_OVERLAYS (comma list). */
export function extraDataIds(env = process.env) {
  return String(env.DERECHO_DATA_OVERLAYS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isDataOverlay(id, extra = extraDataIds()) {
  const s = String(id ?? "");
  return DATA_OVERLAY_IDS.includes(s) || extra.includes(s) || DATA_ID_RE.test(s);
}

function refuse(error, extra = {}) {
  return { ok: false, refused: true, error, ...extra };
}

/**
 * @typedef {{ speaker: "cheif" | "gale", command: (command: string, args?: any, idempotencyKey?: string) => Promise<{ ok: boolean, status: number, body: any }>, extra?: string[] }} OverlayCtx
 */

/** @param {OverlayCtx} ctx */
async function onAirCheck({ speaker, command }) {
  const r = await command("voice.status");
  if (!r.ok) return refuse(`Cannot check who is on air (${r.status}: ${r.body?.error ?? "hub error"}). No overlay change sent.`, { status: r.status });
  const onAir = r.body?.onAir ?? null;
  if (onAir !== speaker) {
    return refuse(`${speaker} is not on air (on air: ${onAir ?? "nobody"}). Only the presenter on air may use the overlay tools.`, { status: 409, onAir });
  }
  return null;
}

function sameJson(a, b) {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}

/**
 * overlay_list: what is registered (editorial vs data), what is live, what each tab holds. Read-only.
 * @param {OverlayCtx} ctx
 */
export async function overlayList(ctx) {
  const no = await onAirCheck(ctx);
  if (no) return no;
  const extra = ctx.extra ?? extraDataIds();
  const [ov, st, cq, gl] = await Promise.all([ctx.command("overlays.list"), ctx.command("state.get"), ctx.command("cameras.queue").catch(() => null), ctx.command("graphics.list").catch(() => null)]);
  // The meteorologists' graphics on air (read-only): what each shows and where, to point at with crew_point graphic:<slot>.
  const graphics = gl?.ok ? (gl.body?.graphics ?? []).map((g) => ({ slot: g.slot, title: g.title, by: g.by, secondsLeft: g.secondsLeft, visible: g.visible, pointTarget: g.pointTarget ?? `graphic:${g.slot}`, ...(g.hiddenReason ? { hiddenReason: g.hiddenReason } : {}) })) : null;
  if (!ov.ok) return { ok: false, status: ov.status, error: ov.body?.error ?? "overlays.list failed" };
  if (!st.ok) return { ok: false, status: st.status, error: st.body?.error ?? "state.get failed" };
  const overlays = ov.body.overlays ?? [];
  const editorial = overlays
    .filter((o) => !isDataOverlay(o.id, extra) && o.kind !== "data" && !isMetOwned(o.id))
    .map((o) => ({ id: o.id, name: o.name, animation: o.animation ?? null, props: (o.props ?? []).map((p) => ({ key: p.key, type: p.type, ...(p.options ? { options: p.options.map((x) => x?.value ?? x) } : {}), ...(p.min != null ? { min: p.min } : {}), ...(p.max != null ? { max: p.max } : {}) })) }));
  const data = overlays.filter((o) => isDataOverlay(o.id, extra) || o.kind === "data").map((o) => o.id);
  const metRun = overlays.filter((o) => isMetOwned(o.id) && !data.includes(o.id)).map((o) => o.id);
  const tabs = {};
  for (const [id, t] of Object.entries(st.body.tabs ?? {})) {
    tabs[id] = { name: t.name, overlays: t.overlays ?? [], explicitOff: t.explicitOff ?? [] };
  }
  return {
    ok: true,
    editorial,
    dataOverlays: data,
    ...(metRun.length ? { meteorologistOverlays: metRun } : {}),
    note: `${editorial.length ? "Stage and take only editorial overlays. Data overlays are read-only." : "No editorial overlays are registered yet. Data overlays are read-only."}${metRun.length ? " The meteorologists run the lower third and the on-air graphics; they are read-only for you." : ""}${graphics?.length ? " Point at a graphic with crew_point graphic:<slot>." : ""}`,
    live: (st.body.live ?? []).map((o) => o.id),
    tabs,
    activePreviewTab: st.body.activePreviewTab ?? null,
    // The camera cut queue (hub cameras.queue): licence-checked LIVE cameras near a warning in effect.
    ...(cq?.ok ? { cameraQueue: { entries: cq.body.entries ?? [], note: cq.body.note ?? null } } : {}),
    ...(graphics?.length ? { graphics } : {}),
  };
}

/**
 * overlay_stage: tab.stage for an editorial overlay.
 * @param {OverlayCtx} ctx
 * @param {{ tab: string, overlayId: string, props?: Record<string, unknown>, enabled?: boolean, idempotencyKey?: string }} input
 */
export async function overlayStage(ctx, { tab, overlayId, props, enabled, idempotencyKey }) {
  const no = await onAirCheck(ctx);
  if (no) return no;
  const extra = ctx.extra ?? extraDataIds();
  if (isDataOverlay(overlayId, extra)) return refuse(`"${overlayId}" is a data overlay. Presenters never stage, patch or hide data overlays.`, { status: 403 });
  const ov = await ctx.command("overlays.list");
  if (!ov.ok) return { ok: false, status: ov.status, error: ov.body?.error ?? "overlays.list failed" };
  if (!(ov.body.overlays ?? []).some((o) => o.id === overlayId)) return refuse(`Unknown overlay "${overlayId}". Use overlay_list for the ids.`, { status: 400 });
  if ((ov.body.overlays ?? []).some((o) => o.id === overlayId && o.kind === "data")) return refuse(`"${overlayId}" is a data overlay. Presenters never stage, patch or hide data overlays.`, { status: 403 });
  if (isMetOwned(overlayId)) return refuse(MET_RUN_MESSAGE, { status: 403 });
  const hp = headlineProblem(props ?? {});
  if (hp) return refuse(hp, { status: 400 });
  if (overlayId === CAMERA_OVERLAY_ID) {
    const cp = await cameraStageProblem(ctx, props ?? {});
    if (cp) return refuse(cp, { status: 403 });
  }
  const args = { tab, overlayId, ...(props ? { props } : {}), ...(enabled !== undefined ? { enabled } : {}) };
  const r = await ctx.command("tab.stage", args, idempotencyKey);
  return r.ok ? { ok: true, ...r.body } : { ok: false, status: r.status, error: r.body?.error ?? "tab.stage failed", ...(r.body?.retryAfterMs ? { retryAfterMs: r.body.retryAfterMs } : {}) };
}

/**
 * overlay_take: tab.go, refused when it would change any data overlay
 * (turn one on or off, or replace its live props with the tab's).
 * @param {OverlayCtx} ctx
 * @param {{ tab: string, animate?: boolean, idempotencyKey?: string }} input
 */
export async function overlayTake(ctx, { tab, animate, idempotencyKey }) {
  const no = await overlayTakeCheck(ctx, { tab });
  if (no) return no;
  // The take waits for the presenter's latest line to start playing (hub tab.go afterLine).
  const r = await ctx.command("tab.go", { tab, ...(animate !== undefined ? { animate } : {}), afterLine: ctx.speaker }, idempotencyKey);
  return r.ok ? { ok: true, ...r.body } : { ok: false, status: r.status, error: r.body?.error ?? "tab.go failed", ...(r.body?.retryAfterMs ? { retryAfterMs: r.body.retryAfterMs } : {}) };
}

/**
 * The overlay_take rules without the take: null when the tab may be taken,
 * else the refusal. Also used by speak's takeTab.
 * @param {OverlayCtx} ctx
 * @param {{ tab: string }} input
 */
export async function overlayTakeCheck(ctx, { tab }) {
  const no = await onAirCheck(ctx);
  if (no) return no;
  const extra = ctx.extra ?? extraDataIds();
  const st = await ctx.command("state.get");
  if (!st.ok) return { ok: false, status: st.status, error: st.body?.error ?? "state.get failed" };
  const t = st.body.tabs?.[tab];
  if (!t) return refuse(`Unknown tab "${tab}".`, { status: 400 });
  const live = new Set((st.body.live ?? []).map((o) => o.id));
  const touched = [];
  for (const id of t.overlays ?? []) {
    if (!isDataOverlay(id, extra)) continue;
    if (!live.has(id)) touched.push(`${id} (would go on air)`);
    else if (t.overlayProps?.[id] !== undefined && !sameJson(t.overlayProps[id], st.body.liveOverlayProps?.[id])) touched.push(`${id} (props would change)`);
    else if (t.overlayProps?.[id] === undefined && st.body.liveOverlayProps?.[id] !== undefined) touched.push(`${id} (props would be cleared)`);
  }
  for (const id of t.explicitOff ?? []) {
    if (isDataOverlay(id, extra) && live.has(id)) touched.push(`${id} (would go off air)`);
  }
  // The lower third is the meteorologists': a presenter's take must leave it exactly as it is.
  const metTouched = [];
  for (const id of MET_OWNED_OVERLAY_IDS) {
    const on = (t.overlays ?? []).includes(id);
    if (on && !live.has(id)) metTouched.push(`${id} (would go on air)`);
    else if (on && t.overlayProps?.[id] !== undefined && !sameJson(t.overlayProps[id], st.body.liveOverlayProps?.[id])) metTouched.push(`${id} (props would change)`);
    else if (on && t.overlayProps?.[id] === undefined && st.body.liveOverlayProps?.[id] !== undefined) metTouched.push(`${id} (props would be cleared)`);
    if ((t.explicitOff ?? []).includes(id) && live.has(id)) metTouched.push(`${id} (would go off air)`);
  }
  if (metTouched.length) {
    return refuse(`Taking tab "${tab}" would change the lower third: ${metTouched.join(", ")}. Not sent. ${MET_RUN_MESSAGE}`, { status: 403 });
  }
  if (touched.length) {
    return refuse(`Taking tab "${tab}" would change data overlays: ${touched.join(", ")}. Not sent. Ask the operator to fix the tab, or keep talking without it.`, { status: 403 });
  }
  const presenterEditorial = (id) => !isDataOverlay(id, extra) && !isMetOwned(id);
  if (!(t.overlays ?? []).some(presenterEditorial) && !(t.explicitOff ?? []).some(presenterEditorial)) {
    return refuse(`Tab "${tab}" has no editorial overlay staged. Stage one with overlay_stage first.`, { status: 400 });
  }
  return null;
}

/** The editorial camera overlay (user/overlays/camera): props are only sourceId and cameraId. */
export const CAMERA_OVERLAY_ID = "camera";
const CAMERA_PROP_KEYS = ["sourceId", "cameraId"];

/**
 * The camera overlay may be staged only for a camera that is usable right now
 * (lib/cameras/auto.mjs onAirCheck: kill switch, terms re-check, an allowed
 * verdict with a verified quote, the camera in its source's list, a still
 * image). No other props: the credit and place come from the licence check.
 * ctx.cameraCheck can stand in for onAirCheck (tests).
 * @returns {Promise<string | null>} the refusal reason, or null
 */
export async function cameraStageProblem(ctx, props = {}) {
  const extra = Object.keys(props).filter((k) => !CAMERA_PROP_KEYS.includes(k));
  if (extra.length) return `The camera overlay takes only sourceId and cameraId (not ${extra.join(", ")}). The credit line and the place come from the licence check.`;
  if (!props.sourceId || !props.cameraId) return "The camera overlay needs sourceId and cameraId (from camera-scout's suggestion).";
  let check;
  try {
    const fn = ctx.cameraCheck ?? cameraOnAirCheck;
    check = await fn({ sourceId: String(props.sourceId), cameraId: String(props.cameraId) });
  } catch (e) {
    return `Camera check failed (${e?.message ?? e}); not staged.`;
  }
  if (!check?.ok) return `Camera ${props.sourceId}/${props.cameraId} is not usable on air: ${(check?.reasons ?? ["not usable"]).join("; ")}. Not staged.`;
  try {
    if (!ctx.cameraCheck) cameraAudit({ event: "staged", by: ctx.speaker, sourceId: String(props.sourceId), cameraId: String(props.cameraId), verdict: check.source?.verdict ?? null, termsUrl: check.source?.termsUrl ?? null, attribution: check.source?.attribution ?? null });
  } catch {
    /* the audit never blocks a stage */
  }
  return null;
}

/** The longest lower-third headline: one line at Geist Medium 30 beside the place and time chips. */
export const HEADLINE_MAX_CHARS = 48;

/** Every NWS event name (nws-colors.json, from the NWS hazard map table) plus the two emergency labels. */
export const NWS_ALERT_NAMES = [...new Set([...NWS_COLORS.events.map((e) => e.event), "Tornado Emergency", "Flash Flood Emergency"])].sort((a, b) => b.length - a.length);

const ALERT_WORD_RE = /\b(Warning|Watch|Advisory|Statement|Emergency|Message)\b/gi;
/** Status words never shown with an alert name: the lower third is cleared or rewritten, never relabelled. */
const STATUS_WORDS = /[()[\]]|\b(updated?|expired?|expiring|cancell?ed|cancel|extended|upgraded|downgraded|ended|ends|lifted|issued|reissued)\b/i;
/** Words never glued directly to an alert name (before or after it). */
const ADJACENT_WORDS = /^(new|now|continues|continued|continuing|remains|remain|alert|update|still|another|latest|active|official|severe|extreme|flash|winter|heat|wind|flood|storm|thunderstorm|t-?storm|tstorm|tornado|fire|freeze|frost|ice|snow|coastal|high|dense|fog|tropical|special|nws)$/i;
const HAZARD_WORDS = /^(severe|extreme|flash|winter|heat|wind|flood|storm|thunderstorm|t-?storm|tstorm|tornado|fire|freeze|frost|ice|snow|coastal|dense|fog|tropical|hurricane|blizzard|surge|weather|lake|brisk|hail)$/i;
const SMALL_WORDS = new Set(["a", "an", "the", "for", "in", "into", "of", "on", "at", "to", "and", "or", "near", "across", "over", "until", "til", "till", "by", "with", "from", "is", "are", "-", "&"]);

/** Digit runs with separators dropped ("4:45" -> "445"), for grounding numbers. */
export function numberTokens(text) {
  return (String(text ?? "").match(/\d[\d:.,]*/g) ?? []).map((n) => n.replace(/[^\d]/g, "")).filter(Boolean);
}

/**
 * The alert names in a headline: [{ name, start, end }] for each exact NWS
 * name, and bad: the alert-ish phrases that are not an exact NWS name.
 */
export function alertNamesIn(h) {
  const names = [];
  const bad = [];
  for (const m of String(h).matchAll(ALERT_WORD_RE)) {
    const end = m.index + m[0].length;
    // Lower case "watch" or "warning" is an ordinary word unless a hazard word comes right before it ("wind advisory").
    if (!/^[A-Z]/.test(m[0])) {
      const prev = (h.slice(0, m.index).trim().split(/\s+/).pop() ?? "").replace(/[^A-Za-z-]/g, "");
      if (!HAZARD_WORDS.test(prev)) continue;
    }
    const name = NWS_ALERT_NAMES.find((n) => end - n.length >= 0 && h.slice(end - n.length, end) === n && (end - n.length === 0 || /[^A-Za-z0-9-]/.test(h[end - n.length - 1])));
    if (name) names.push({ name, start: end - name.length, end });
    else bad.push(h.slice(Math.max(0, h.lastIndexOf(" ", Math.max(0, m.index - 2)) + 1), end).trim() || m[0]);
  }
  return { names, bad };
}

/**
 * Headline rule for the lower third (the meteorologists' lower_third tool and
 * any overlay prop called headline): a short present-tense summary of what is
 * happening now ("Damaging winds pushing into Lubbock"), one line
 * (<= HEADLINE_MAX_CHARS), never ONLY an alert name. An alert name inside it
 * is the exact NWS name with nothing added: no "(Updated)", "Expired", "New".
 * Numbers only when they appear in the cited source text (opts.facts): none
 * are invented. The place list goes in details.
 * @param {Record<string, unknown>} props
 * @param {{ facts?: string }} [opts]
 * @returns {string | null} the refusal reason, or null
 */
export function headlineProblem(props = {}, { facts = "" } = {}) {
  const raw = typeof props.headline === "string" ? props.headline : "";
  const h = raw.trim();
  if (!h) return null;
  if (/[\r\n]/.test(raw)) return "The headline is one line (no line breaks).";
  if (h.length > HEADLINE_MAX_CHARS) return `Headline "${h}" is ${h.length} characters; keep it to ${HEADLINE_MAX_CHARS} so it fits one line. Put the place in details.`;
  const { names, bad } = alertNamesIn(h);
  if (bad.length) return `Headline "${h}": "${bad[0]}" is not an exact NWS alert name. Use the NWS name exactly as NWS gives it (for example "Tornado Warning"), or describe the weather without it.`;
  if (names.length) {
    if (STATUS_WORDS.test(h)) return `Headline "${h}" adds a status to an NWS alert name ("(Updated)", "Expired" and the like are refused). Use the NWS name only, exactly as NWS gives it, and describe what is happening now; clear the lower third when the alert ends.`;
    for (const n of names) {
      const before = h.slice(0, n.start).trim().split(/\s+/).pop() ?? "";
      const after = h.slice(n.end).trim().split(/\s+/)[0] ?? "";
      for (const w of [before, after]) {
        if (w && ADJACENT_WORDS.test(w.replace(/[^A-Za-z-]/g, ""))) return `Headline "${h}": "${w}" is added to the NWS name "${n.name}". Use the NWS name only, exactly as NWS gives it, with nothing added.`;
      }
    }
  }
  let rest = h;
  for (const n of [...names].reverse()) rest = rest.slice(0, n.start) + " " + rest.slice(n.end);
  const own = rest.split(/[\s:;,.!?–—/]+/).filter((w) => w && !SMALL_WORDS.has(w.toLowerCase()));
  if (own.length < 2) return `Headline "${h}" is ${names.length ? "only an alert name" : "too thin"}. Summarize what is happening right now in a few words (for example "Damaging winds pushing into Lubbock"), with the place in details.`;
  const known = new Set(numberTokens(facts));
  const invented = numberTokens(h).filter((n) => !known.has(n));
  if (invented.length) return `Headline "${h}" has numbers (${invented.join(", ")}) that are not in the cited alerts. Use only numbers from an alert you cite in alertIds, or leave numbers out.`;
  return null;
}
