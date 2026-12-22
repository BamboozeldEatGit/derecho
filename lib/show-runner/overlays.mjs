// Presenter overlay tools (overlay_list, overlay_stage, overlay_take): thin
// wrappers over Agent Mode (overlays.list, state.get, tab.stage, tab.go).
//
// - Only the presenter on air may call them (voice.status onAir); anyone else
//   gets a clear refusal and nothing is sent.
// - They touch editorial overlays only. Data overlays (radar, the alert
//   counter, ticker, new-alert box, bug time) are listed as read-only and
//   every write that would change one is refused before it reaches the hub.
// - The lower third is the first designed editorial overlay. Every registered
//   overlay that is not a data overlay counts as editorial; the registry's
//   `kind: "data"` (from overlays.list) also marks an overlay as data.
// - Nothing here hides, patches or clears; live.patch and live.hide stay with
//   the operator for now.

import { onAirCheck as cameraOnAirCheck, audit as cameraAudit } from "../cameras/auto.mjs";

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
  const [ov, st, cq] = await Promise.all([ctx.command("overlays.list"), ctx.command("state.get"), ctx.command("cameras.queue").catch(() => null)]);
  if (!ov.ok) return { ok: false, status: ov.status, error: ov.body?.error ?? "overlays.list failed" };
  if (!st.ok) return { ok: false, status: st.status, error: st.body?.error ?? "state.get failed" };
  const overlays = ov.body.overlays ?? [];
  const editorial = overlays
    .filter((o) => !isDataOverlay(o.id, extra) && o.kind !== "data")
    .map((o) => ({ id: o.id, name: o.name, animation: o.animation ?? null, props: (o.props ?? []).map((p) => ({ key: p.key, type: p.type, ...(p.options ? { options: p.options.map((x) => x?.value ?? x) } : {}), ...(p.min != null ? { min: p.min } : {}), ...(p.max != null ? { max: p.max } : {}) })) }));
  const data = overlays.filter((o) => isDataOverlay(o.id, extra) || o.kind === "data").map((o) => o.id);
  const tabs = {};
  for (const [id, t] of Object.entries(st.body.tabs ?? {})) {
    tabs[id] = { name: t.name, overlays: t.overlays ?? [], explicitOff: t.explicitOff ?? [] };
  }
  return {
    ok: true,
    editorial,
    dataOverlays: data,
    note: editorial.length ? "Stage and take only editorial overlays. Data overlays are read-only." : "No editorial overlays are registered yet. Data overlays are read-only.",
    live: (st.body.live ?? []).map((o) => o.id),
    tabs,
    activePreviewTab: st.body.activePreviewTab ?? null,
    // The camera cut queue (hub cameras.queue): licence-checked LIVE cameras near a warning in effect.
    ...(cq?.ok ? { cameraQueue: { entries: cq.body.entries ?? [], note: cq.body.note ?? null } } : {}),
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
  if (touched.length) {
    return refuse(`Taking tab "${tab}" would change data overlays: ${touched.join(", ")}. Not sent. Ask the operator to fix the tab, or keep talking without it.`, { status: 403 });
  }
  if (!(t.overlays ?? []).some((id) => !isDataOverlay(id, extra)) && !(t.explicitOff ?? []).some((id) => !isDataOverlay(id, extra))) {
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

/** Words NWS never puts in an alert name; a headline with them is not the NWS name. */
const NOT_NWS_NAME = /[()[\]]|\b(updated?|expired?|expires|cancell?ed|extended|upgraded|ended|continues|continued|remains|new|issued|alert|now)\b/i;

/**
 * Headline rule (alert names exactly as NWS gives them): a lower third that
 * names an alert carries the NWS event name only, with no "(Updated)" or
 * "Expired" added. When alertType is set, the headline is that NWS name (or
 * its emergency label).
 * @returns {string | null} the refusal reason, or null
 */
export function headlineProblem(props = {}) {
  const h = typeof props.headline === "string" ? props.headline.trim() : "";
  if (!h) return null;
  const alertish = /\b(Warning|Watch|Advisory|Statement|Emergency)\b/i.test(h) || (props.alertType && props.alertType !== "none");
  if (!alertish) return null;
  if (NOT_NWS_NAME.test(h)) return `Headline "${h}" is not an NWS alert name. Use the NWS name only (for example "Tornado Warning"), with nothing added; put the place or state in details.`;
  if (props.alertType && props.alertType !== "none" && h !== props.alertType && !/^(Tornado|Flash Flood) Emergency$/.test(h)) return `Headline "${h}" must be the NWS name "${props.alertType}" exactly.`;
  return null;
}
