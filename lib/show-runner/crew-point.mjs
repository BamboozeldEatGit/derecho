// The presenters' crew_point tool: send Cheif or Gale from home to point at a
// warning or a place on the radar map with the tail pointer. It is the
// overlay_stage + overlay_take path for the crew overlay's point props
// (pointTarget, pointWho, pointHoldMs, pointId), with the checks first:
//
// - Only the presenter on air may point (voice.status onAir).
// - The program scene must have a map: Radar Wide, Warning Focus, Split View
//   (either map panel, as the Split View page reported it drew them) or
//   Outlook (MDs and watches).
// - md:<number> / watch:<number>: an MD or watch in effect (the hub's SPC
//   data), on Outlook or a Split View panel showing it. panel:a / panel:b:
//   what that panel holds (its warning, MD, watch or the middle of its map).
// - alert:<id> must be a warning in effect with a polygon, and its centroid on
//   the map on screen; a lat,lon must be on the map too. Off view: refused,
//   never guessed. The map is fitted exactly as RadarOverlay fits it (Web
//   Mercator fitBounds of the live view preset, the Warning Focus zoom, or
//   Split View panel A's zoom).
// - place:<name> is matched by the overlay against the radar map's own place
//   labels on that output (they are read in the browser from the basemap), so
//   the tool cannot confirm it: the result says so. Not on Split View (its
//   panel map is on another page).
// - The take waits for the presenter's latest line to start (tab.go
//   afterLine), so the point lands with the words; the hold lasts until that
//   line ends (or holdMs, max 12 s).
// - Every refusal says to keep talking and not to retry in this turn.

import { overlayTakeCheck } from "./overlays.mjs";
import { POINT_SCENES, parseTarget, pointWarnings, sceneMapViews, panelTargetOf, fullRadarBounds, planPoint, planGraphicPoint, POINT_MOTION } from "../overlays/crew-point.mjs";
import { visibleOn } from "../graphics/view.mjs";
import { HOME, GALE_X } from "../overlays/crew.mjs";

export const CREW_OVERLAY_ID = "crew";

function refuse(error, extra = {}) {
  return { ok: false, refused: true, pointed: false, error, next: "Keep talking without pointing. Do not call crew_point again for this in this turn.", ...extra };
}

/**
 * @param {{ speaker: "cheif" | "gale", command: (command: string, args?: any, idempotencyKey?: string) => Promise<{ ok: boolean, status: number, body: any }>, viewBounds?: (viewId: string) => [number, number, number, number] | null, now?: () => number, newId?: () => string }} ctx
 * @param {{ target: string, who?: "cheif" | "gale", holdMs?: number, tab: string, idempotencyKey?: string }} input
 */
export async function crewPoint(ctx, { target, who, holdMs, tab, idempotencyKey } = {}) {
  const now = ctx.now ? ctx.now() : Date.now();
  const vs = await ctx.command("voice.status");
  if (!vs.ok) return refuse(`Cannot check who is on air (${vs.status}: ${vs.body?.error ?? "hub error"}).`, { status: vs.status });
  if ((vs.body?.onAir ?? null) !== ctx.speaker) return refuse(`${ctx.speaker} is not on air (on air: ${vs.body?.onAir ?? "nobody"}). Only the presenter on air may point.`, { status: 409 });
  const pointer = who === "gale" || who === "cheif" ? who : ctx.speaker;
  const hold = holdMs == null ? 0 : Number(holdMs);
  if (!Number.isFinite(hold) || hold < 0 || hold > POINT_MOTION.maxHoldMs) return refuse(`holdMs must be 0 (until your line ends) to ${POINT_MOTION.maxHoldMs}.`, { status: 400 });
  if (!tab) return refuse("Give the preview tab to take (overlay_list).", { status: 400 });

  const t = parseTarget(target);
  if (t.kind === "none" || t.kind === "invalid") return refuse(t.kind === "none" ? "No target. Use alert:<id>, place:<name>, md:<number>, watch:<number>, panel:a, panel:b, graphic:<slot> or <lat>,<lon>." : t.error, { status: 400 });

  const prog = await ctx.command("obs.program").catch(() => null);
  const scene = prog?.ok ? prog.body?.scene ?? null : null;
  if (t.kind === "graphic") return pointAtGraphic(ctx, { slot: t.slot, scene, pointer, hold, tab, target, idempotencyKey, now });
  if (!scene) return refuse("Cannot tell which scene is on program, so there is no map to point at.", { status: 503 });
  if (!POINT_SCENES.includes(scene)) return refuse(`${scene} has no radar map to point at. Pointing works on ${POINT_SCENES.join(", ")}.`, { status: 409, scene });

  const [al, st, vw] = await Promise.all([ctx.command("alerts.get"), ctx.command("state.get"), ctx.command("view.get").catch(() => null)]);
  if (!al.ok) return refuse(`Cannot read the alerts (${al.status}).`, { status: al.status });
  if (!st.ok) return refuse(`Cannot read the overlay state (${st.status}).`, { status: st.status });
  const view = vw?.ok ? vw.body : null;
  const warnings = pointWarnings(al.body?.data ?? null, now, now);
  const spc = { mds: view?.spcData?.mds ?? [], watches: view?.spcData?.watches ?? [] };

  // panel:a / panel:b: what that Split View panel holds (as the Split View page drew it).
  let resolvedTarget = String(target).trim();
  if (t.kind === "panel") {
    if (scene !== "Split View") return refuse("panel:a and panel:b work only on Split View.", { status: 409, scene });
    const pt = panelTargetOf(view, t.panel);
    if (!pt.ok) return refuse(pt.error, { status: 409, scene });
    resolvedTarget = pt.target;
  }
  if ((t.kind === "md" || t.kind === "watch") && scene !== "Outlook" && scene !== "Split View") return refuse(`${t.kind === "md" ? "MDs" : "Watches"} are pointed at on Outlook (spc_view focus) or on a Split View panel showing them.`, { status: 409, scene });

  const radarProps = st.body?.liveOverlayProps?.radar ?? {};
  const presetBounds = ctx.viewBounds ? ctx.viewBounds(typeof radarProps.view === "string" && radarProps.view ? radarProps.view : "national") : null;
  const hubRadar = view?.radar?.target?.bounds ?? null;
  const radarBounds = hubRadar ?? fullRadarBounds({ scene, warnings, focusAlert: radarProps.focusAlert ?? null, presetBounds });
  const mv = sceneMapViews({ scene, radarBounds, warnings, view });
  if (!mv.ok) return refuse(mv.error, { status: 409, scene });

  let resolved = null;
  let verified = true;
  if (t.kind === "place") {
    if (scene !== "Radar Wide" && scene !== "Warning Focus") return refuse(`Place names are matched only on Radar Wide and Warning Focus (the radar's own labels), not on ${scene}. Point at the warning, MD, watch or panel instead.`, { status: 409, scene });
    verified = false;
  } else {
    const home = pointer === "gale" ? { x: GALE_X, y: HOME.y } : HOME;
    let plan = { ok: false, error: "No map on screen." };
    for (const v of mv.views) {
      plan = planPoint({ id: "check", who: pointer, target: resolvedTarget, holdMs: hold, view: v, warnings, home, spc });
      if (plan.ok) break;
    }
    if (!plan.ok) return refuse(plan.error, { status: 409, scene });
    resolved = plan.target;
  }

  const pointId = ctx.newId ? ctx.newId() : `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const liveCrew = st.body?.liveOverlayProps?.[CREW_OVERLAY_ID] ?? {};
  const props = { ...liveCrew, pointTarget: resolvedTarget, pointWho: pointer, pointHoldMs: hold, pointId };
  const staged = await ctx.command("tab.stage", { tab, overlayId: CREW_OVERLAY_ID, props, enabled: true }, idempotencyKey ? `${idempotencyKey}:stage` : undefined);
  if (!staged.ok) return refuse(`Staging the point failed (${staged.status}: ${staged.body?.error ?? "tab.stage failed"}).`, { status: staged.status });
  const no = await overlayTakeCheck(ctx, { tab });
  if (no) return { ...refuse(no.error ?? "The take was refused."), status: no.status };
  const go = await ctx.command("tab.go", { tab, afterLine: ctx.speaker }, idempotencyKey ? `${idempotencyKey}:go` : undefined);
  if (!go.ok) return refuse(`Taking the point live failed (${go.status}: ${go.body?.error ?? "tab.go failed"}).`, { status: go.status, ...(go.body?.retryAfterMs ? { retryAfterMs: go.body.retryAfterMs } : {}) });
  return {
    ok: true,
    pointed: true,
    who: pointer,
    scene,
    target: String(target).trim(),
    ...(resolved ? { at: { x: Math.round(resolved.x), y: Math.round(resolved.y), label: resolved.label } } : {}),
    verified,
    deferred: !!go.body?.deferred,
    pointId,
    note: verified
      ? `${pointer === "cheif" ? "Cheif" : "Gale"} points at ${resolved.label} ${go.body?.deferred ? "when your line starts" : "now"} and holds ${hold ? `${Math.round(hold / 100) / 10} s` : "until the line ends"} (max 12 s). A new warning sends them home at once.`
      : `The overlay looks for "${t.name}" among the radar map's place labels on screen; if it is not on the map, ${pointer === "cheif" ? "Cheif" : "Gale"} stays home, so name the place in words rather than "right here".`,
  };
}


/** crew_point graphic:<slot>: the meteorologists' graphic on screen, on any scene that shows it. */
async function pointAtGraphic(ctx, { slot, scene, pointer, hold, tab, target, idempotencyKey, now }) {
  if (scene === "Standby") return refuse("Standby shows no graphics.", { status: 409, scene });
  const [gl, st] = await Promise.all([ctx.command("graphics.list"), ctx.command("state.get")]);
  if (!gl?.ok) return refuse(`Cannot read the graphics on air (${gl?.status ?? "no answer"}).`, { status: gl?.status ?? 502 });
  if (!st.ok) return refuse(`Cannot read the overlay state (${st.status}).`, { status: st.status });
  const graphics = (gl.body?.graphics ?? []).map((g) => ({ ...g, visible: visibleOn(g, scene, { cameraLive: gl.body?.cameraLive, warningsInEffect: gl.body?.warningsInEffect }).visible }));
  const home = pointer === "gale" ? { x: GALE_X, y: HOME.y } : HOME;
  const plan = planGraphicPoint({ id: "check", who: pointer, slot, graphics, home, holdMs: hold });
  if (!plan.ok) return refuse(plan.error, { status: 409, scene });
  const pointId = ctx.newId ? ctx.newId() : `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const liveCrew = st.body?.liveOverlayProps?.[CREW_OVERLAY_ID] ?? {};
  const props = { ...liveCrew, pointTarget: `graphic:${slot}`, pointWho: pointer, pointHoldMs: hold, pointId };
  const staged = await ctx.command("tab.stage", { tab, overlayId: CREW_OVERLAY_ID, props, enabled: true }, idempotencyKey ? `${idempotencyKey}:stage` : undefined);
  if (!staged.ok) return refuse(`Staging the point failed (${staged.status}: ${staged.body?.error ?? "tab.stage failed"}).`, { status: staged.status });
  const no = await overlayTakeCheck(ctx, { tab });
  if (no) return { ...refuse(no.error ?? "The take was refused."), status: no.status };
  const go = await ctx.command("tab.go", { tab, afterLine: ctx.speaker }, idempotencyKey ? `${idempotencyKey}:go` : undefined);
  if (!go.ok) return refuse(`Taking the point live failed (${go.status}: ${go.body?.error ?? "tab.go failed"}).`, { status: go.status });
  const g = graphics.find((x) => x.slot === slot);
  return {
    ok: true,
    pointed: true,
    who: pointer,
    scene,
    target: String(target).trim(),
    at: { x: Math.round(plan.target.x), y: Math.round(plan.target.y), label: plan.target.label },
    verified: true,
    deferred: !!go.body?.deferred,
    pointId,
    note: `${pointer === "cheif" ? "Cheif" : "Gale"} points at the ${slot} graphic${g?.title ? ` ("${g.title}")` : ""} ${go.body?.deferred ? "when your line starts" : "now"}. Say what it shows; it clears itself in ${g?.secondsLeft ?? "a few"} s.`,
  };
}
