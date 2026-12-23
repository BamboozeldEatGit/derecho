// The presenters' crew_point tool: send Cheif or Gale from home to point at a
// warning or a place on the radar map with the tail pointer. It is the
// overlay_stage + overlay_take path for the crew overlay's point props
// (pointTarget, pointWho, pointHoldMs, pointId), with the checks first:
//
// - Only the presenter on air may point (voice.status onAir).
// - The program scene must have a radar map: Radar Wide, Warning Focus, or
//   Split View (panel A, with two warnings on screen).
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
import { POINT_SCENES, parseTarget, pointWarnings, sceneMapView, fullRadarBounds, planPoint, POINT_MOTION, mercatorFit } from "../overlays/crew-point.mjs";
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
  if (t.kind === "none" || t.kind === "invalid") return refuse(t.kind === "none" ? "No target. Use alert:<id>, place:<name>, panel:a, panel:b or <lat>,<lon>." : t.error, { status: 400 });

  const prog = await ctx.command("obs.program").catch(() => null);
  const scene = prog?.ok ? prog.body?.scene ?? null : null;
  if (!scene) return refuse("Cannot tell which scene is on program, so there is no map to point at.", { status: 503 });
  if (!POINT_SCENES.includes(scene)) return refuse(`${scene} has no radar map to point at. Pointing works on ${POINT_SCENES.join(", ")}.`, { status: 409, scene });

  const [al, st] = await Promise.all([ctx.command("alerts.get"), ctx.command("state.get")]);
  if (!al.ok) return refuse(`Cannot read the alerts (${al.status}).`, { status: al.status });
  if (!st.ok) return refuse(`Cannot read the overlay state (${st.status}).`, { status: st.status });
  const warnings = pointWarnings(al.body?.data ?? null, now, now);
  let panelTarget = null;
  if (t.kind === "panel") {
    if (scene !== "Split View") return refuse("panel:a and panel:b work only on Split View.", { status: 409, scene });
    const splitState = await ctx.command("split.state");
    const selected = splitState?.body?.panels?.[t.panel];
    const autoWarnings = warnings.slice(0, 2);
    const w = autoWarnings[t.panel === "a" ? 0 : 1];
    const chosen = selected?.type === "warning" ? warnings.find((x) => x.id === selected.value || x.key === selected.value) : w;
    if (!chosen) return refuse(`Split View panel ${t.panel.toUpperCase()} has no warning map to point at.`, { status: 409, scene });
    if (selected?.type === "camera") return refuse(`Split View panel ${t.panel.toUpperCase()} is showing a camera, not a radar warning.`, { status: 409, scene });
    panelTarget = chosen.id || chosen.key;
    const b = chosen.bounds;
    const rect = t.panel === "a" ? { x: 96, y: 118, w: 856, h: 640 } : { x: 968, y: 118, w: 856, h: 640 };
    const view = { viewBox: mercatorFit(b, rect.w, rect.h), rect, projection: "mercator", source: `split-panel-${t.panel}`, places: null, avoid: [] };
    const home = pointer === "gale" ? { x: GALE_X, y: HOME.y } : HOME;
    const plan = planPoint({ id: "check", who: pointer, target: { kind: "alert", id: panelTarget }, holdMs: hold, view, warnings, home });
    if (!plan.ok) return refuse(plan.error, { status: 409, scene });
  }
  const radarProps = st.body?.liveOverlayProps?.radar ?? {};
  const presetBounds = ctx.viewBounds ? ctx.viewBounds(typeof radarProps.view === "string" && radarProps.view ? radarProps.view : "national") : null;
  const radarBounds = fullRadarBounds({ scene, warnings, focusAlert: radarProps.focusAlert ?? null, presetBounds });
  const mv = sceneMapView({ scene, radarBounds, warnings });
  if (!mv.ok) return refuse(mv.error, { status: 409, scene });

  let resolved = null;
  let verified = true;
  if (t.kind === "place") {
    if (scene === "Split View") return refuse("On Split View point at the warning (alert:<id>) or a lat,lon; place names are matched only on Radar Wide and Warning Focus.", { status: 409, scene });
    verified = false;
  } else {
    const home = pointer === "gale" ? { x: GALE_X, y: HOME.y } : HOME;
    const plan = planPoint({ id: "check", who: pointer, target: t, holdMs: hold, view: mv.view, warnings, home });
    if (!plan.ok) return refuse(plan.error, { status: 409, scene });
    resolved = plan.target;
  }

  const pointId = ctx.newId ? ctx.newId() : `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const liveCrew = st.body?.liveOverlayProps?.[CREW_OVERLAY_ID] ?? {};
  const resolvedTarget = t.kind === "panel" ? `alert:${panelTarget}` : String(target).trim();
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

