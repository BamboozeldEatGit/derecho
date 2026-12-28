// The presenters' map tools, on the hub's shared view state
// (lib/scenes/view-hub.mjs: radar.view, split.view, spc.view, view.get):
//
//   radar_view  the full-frame radar on Radar Wide / Warning Focus: a warning,
//               a place the radar map labels, a county, a state, an MD, a
//               watch, a regional preset, or auto (the scene's default).
//   split_view  Split View's panels A and B and its layout (two-panel,
//               radar-cam, auto); swap; reset.
//   spc_view    the Outlook scene's layer (day1, day2, day3, mds, watches),
//               an MD or watch in focus (with SPC's card), or clear. Switches
//               to Outlook first (obs.scene, the hub's scene rules apply).
//
// Every target is checked by the hub against real data (never geocoded). Only
// the presenter on air may move the picture. A presenter's choice holds for
// SCENE_MIN_SECONDS against the runner's shot plans and map-follow; a new
// warning still wins. Every refusal says to keep talking and not to retry.

import { obsScene } from "./scenes-tool.mjs";

const KEEP = "Keep talking; do not call this again for the same thing in this turn.";
const refuse = (error, extra = {}) => ({ ok: false, error, next: KEEP, ...extra });

async function onAirCheck(ctx) {
  const vs = await ctx.command("voice.status").catch(() => null);
  if (!vs?.ok) return refuse(`Cannot check who is on air (${vs?.status ?? 502}).`);
  if ((vs.body?.onAir ?? null) !== ctx.speaker) return refuse(`${ctx.speaker} is not on air (on air: ${vs.body?.onAir ?? "nobody"}). Only the presenter on air moves the picture.`, { status: 409 });
  return null;
}

async function programScene(ctx) {
  const p = await ctx.command("obs.program").catch(() => null);
  return p?.ok ? p.body?.scene ?? null : null;
}

const hubError = (r, what) => {
  const st = r?.status ?? 502;
  const e = r?.body?.error ?? `${what} failed (${st})`;
  if (st === 409 && /held/.test(e)) return refuse(`Another presenter just set this (${e}).`, { status: 409 });
  if (st === 423) return refuse(`The operator froze Agent Mode (${e}).`, { status: 423 });
  return refuse(e, { status: st });
};

/** A crew_point target for a resolved map target (none for states, presets, counties). */
export function pointHint(t) {
  if (!t) return null;
  if (t.kind === "warning" && t.alertId) return `alert:${t.alertId}`;
  if (t.kind === "md" || t.kind === "watch") return `${t.kind}:${t.number}`;
  if (t.kind === "place") return `place:${String(t.label).split(",")[0]}`;
  return null;
}

/**
 * radar_view.
 * @param {{ speaker: "cheif" | "gale", command: Function }} ctx
 * @param {{ target?: string }} input
 */
export async function radarView(ctx, { target = "auto", product = undefined, site = undefined, hour = undefined } = {}) {
  const no = await onAirCheck(ctx);
  if (no) return no;
  const scene = await programScene(ctx);
  if (scene === "Split View") return refuse("On Split View use split_view (panel a or b) to change what a panel shows.", { status: 409, scene });
  if (scene === "Outlook") return refuse("On Outlook use spc_view (focus md:<n> or watch:<n>, or a layer).", { status: 409, scene });
  if (scene !== "Radar Wide" && scene !== "Warning Focus") return refuse(`${scene ?? "This scene"} has no full-frame radar. radar_view works on Radar Wide and Warning Focus (switch with obs_scene first).`, { status: 409, scene });
  const args = { target: String(target ?? "auto").trim() || "auto" };
  if (product != null && String(product).trim()) args.product = String(product).trim();
  if (site != null && String(site).trim()) args.site = String(site).trim();
  if (hour != null && hour !== "") args.hour = Number(hour);
  const r = await ctx.command("radar.view", args);
  if (!r?.ok) return hubError(r, "radar.view");
  const t = r.body?.radar?.target ?? null;
  const hint = pointHint(t);
  const p = r.body?.product ?? null;
  const productNote = p
    ? ` Product: ${p.label}${p.site ? ` from ${p.site} (${p.siteName})` : ""}${p.model ? ` (${p.model} model forecast${p.hour != null ? `, hour ${p.hour}` : ", looping its forecast hours"})` : ""}; it loads in a few seconds (the composite stays until it is drawn; on_air_state radar.product says what is shown) and goes back to the composite after about ${Math.round(((p.expiresAt ?? 0) - (p.at ?? 0)) / 1000) || 180} s. Describe only what it shows.`
    : args.product ? " Product: the composite." : "";
  return {
    ok: true,
    scene,
    view: t ? { kind: t.kind, label: t.label } : "the scene's default view",
    product: p ? { id: p.id, label: p.label, site: p.site ?? null, model: p.model ?? null, hour: p.hour ?? null } : "composite",
    unchanged: !!r.body?.unchanged,
    note: (t ? `The radar flies to ${t.label}.${hint ? ` Point at it with crew_point target ${hint}.` : ""}` : "The radar goes back to the scene's default view.") + productNote + (r.body?.note ? ` ${r.body.note}` : ""),
  };
}

/**
 * split_view.
 * @param {{ speaker: "cheif" | "gale", command: Function }} ctx
 * @param {{ action?: "set" | "swap" | "reset", panel?: "a" | "b", target?: string, layout?: "two-panel" | "radar-cam" | "auto" }} input
 */
export async function splitView(ctx, { action = "set", panel, target, layout } = {}) {
  const no = await onAirCheck(ctx);
  if (no) return no;
  if (!["set", "swap", "reset"].includes(action)) return refuse("action is set, swap or reset.", { status: 400 });
  if (action === "set" && !panel && target != null) return refuse("Say which panel (a or b) the target goes in.", { status: 400 });
  if (action === "set" && !panel && !layout) return refuse("Give a panel and target, or a layout.", { status: 400 });
  const scene = await programScene(ctx);
  const r = await ctx.command("split.view", { action, panel: panel ?? null, target: target ?? null, layout: layout ?? null });
  if (!r?.ok) return hubError(r, "split.view");
  const sp = r.body?.split ?? {};
  const desc = (p) => (!p || p.type === "auto" ? "auto" : p.label ?? p.key ?? p.type);
  return {
    ok: true,
    scene,
    layout: sp.layout ?? "auto",
    a: desc(sp.a),
    b: desc(sp.b),
    note: `${scene === "Split View" ? "Split View now shows" : "Split View is set (it shows when the scene is on air:"} A ${desc(sp.a)}, B ${desc(sp.b)}, layout ${sp.layout ?? "auto"}${scene === "Split View" ? "." : "; switch with obs_scene Split View)."} Point at a panel with crew_point target panel:a or panel:b.`,
  };
}

/**
 * spc_view.
 * @param {{ speaker: "cheif" | "gale", command: Function }} ctx
 * @param {{ action?: "layer" | "focus" | "clear", layer?: string, focus?: string }} input
 */
export async function spcView(ctx, { action = "layer", layer, focus } = {}) {
  const no = await onAirCheck(ctx);
  if (no) return no;
  if (!["layer", "focus", "clear"].includes(action)) return refuse("action is layer, focus or clear.", { status: 400 });
  if (action === "layer" && !["day1", "day2", "day3", "mds", "watches"].includes(layer)) return refuse("layer is day1, day2, day3, mds or watches.", { status: 400 });
  if (action === "focus" && !/^(md|watch)\s*:\s*#?\d{1,4}$/i.test(String(focus ?? ""))) return refuse("focus is md:<number> or watch:<number>, the number SPC gave it.", { status: 400 });
  // Set the view first (so a refusal changes nothing on air), then bring Outlook up.
  const r = await ctx.command("spc.view", { action, layer: layer ?? null, focus: focus ?? null });
  if (!r?.ok) return hubError(r, "spc.view");
  const scene = await programScene(ctx);
  let switched = false;
  let sceneNote = null;
  if (scene !== "Outlook") {
    const s = await obsScene(ctx, { scene: "Outlook" });
    switched = !!s.switched;
    if (!s.ok) sceneNote = `The Outlook view is set, but the scene did not switch: ${s.error}`;
  }
  const f = r.body?.spc?.focus ?? null;
  return {
    ok: true,
    layer: r.body?.spc?.layer ?? layer ?? "day1",
    focus: f ? { kind: f.kind, number: f.number, label: f.label } : null,
    switchedToOutlook: switched,
    note: sceneNote ?? (f ? `Outlook flies to ${f.label} and opens its card with SPC's wording. Point at it with crew_point target ${f.kind}:${f.number}.` : `Outlook shows ${r.body?.spc?.layer ?? layer}.`),
  };
}
