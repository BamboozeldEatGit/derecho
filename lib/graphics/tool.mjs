// The meteorologists' `graphic` tool: compose an on-air graphic from the
// design system (lib/graphics/spec.mjs), grounded in this session's tool
// results (lib/graphics/trace.mjs), and put it on air through the hub
// (Agent Mode graphics.set / graphics.clear / graphics.list), which keeps the
// one record every output draws.
//
//   set     a new graphic in an empty slot
//   update  replace the graphic in a slot (resets its timer)
//   clear   take one slot (or all of yours) down; never held back
//   list    what is on air, who owns graphics now, and the slots
//
// Every refusal is short, says why, and says to keep going without it.

import { specProblem, layoutGraphic, specAlertNames, SLOT_IDS, SLOTS, LIMITS } from "./spec.mjs";
import { evidenceFor, groundingProblem } from "./trace.mjs";

const NEXT = "Keep talking: brief your presenter as usual. Fix the spec before trying again; do not resend the same one.";
const refuse = (error, extra = {}) => ({ ok: false, refused: true, error, next: NEXT, ...extra });

/** One cited alert from the hub's alert sync: { id, event, emergencyLabel, state, areas, facts } or { error }. */
async function lookupAlert(command, id) {
  const r = await command("alerts.fact", { id });
  if (r.ok) {
    const sheet = r.body.factSheet ?? {};
    return { id, event: sheet.event ?? null, emergencyLabel: sheet.emergencyLabel ?? null, state: r.body.state ?? sheet.state ?? null, areas: (sheet.counties ?? []).map((c) => c.label ?? c).filter(Boolean), facts: JSON.stringify(sheet) };
  }
  const recap = await command("alerts.recap", { endedWithinMinutes: 0 });
  const hit = recap.ok ? (recap.body.inEffect ?? []).find((x) => x.id === id) ?? (recap.body.active ?? []).find((x) => x.id === id) : null;
  if (hit) return { id, event: hit.event ?? null, emergencyLabel: null, state: "active", areas: hit.areas ?? hit.counties ?? [], facts: JSON.stringify(hit) };
  return { id, error: r.body?.error ?? `alert ${id} not found in the alert sync` };
}

/**
 * @param {{ met: "cheif" | "gale", command: (c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }>, messages?: readonly any[], now?: () => number }} ctx
 * @param {{ action: "set" | "update" | "clear" | "list", slot?: string, spec?: any, sources?: string[], alertIds?: string[] }} input
 */
export async function graphicTool(ctx, input = {}) {
  const by = `${ctx.met}-meteorologist`;
  const now = ctx.now ?? Date.now;
  const action = input.action ?? "set";
  const command = ctx.command;

  if (action === "list") {
    const r = await command("graphics.list");
    if (!r.ok) return { ok: false, error: `graphics.list failed (${r.status}: ${r.body?.error ?? "hub error"})` };
    const b = r.body;
    return {
      ok: true,
      owner: b.owner,
      yours: b.owner === by,
      scene: b.scene,
      mode: b.mode,
      onAir: (b.graphics ?? []).map((g) => ({ slot: g.slot, title: g.title, by: g.by, secondsLeft: g.secondsLeft, visible: g.visible, ...(g.hiddenReason ? { hiddenReason: g.hiddenReason } : {}) })),
      slots: Object.fromEntries(SLOT_IDS.map((s) => [s, { width: SLOTS[s].w, top: SLOTS[s].tops[0], maxBottom: SLOTS[s].maxBottom }])),
      note: `${b.owner === by ? "Graphics are yours right now." : `Graphics are ${b.owner}'s right now.`} Default timer ${LIMITS.durationDefault} s (max ${LIMITS.durationMax}); one change per 20 s per slot.`,
    };
  }

  if (action === "clear") {
    const slot = input.slot ?? input.spec?.slot ?? "all";
    const r = await command("graphics.clear", { by, slot });
    if (!r.ok) return r.body?.refused ? refuse(r.body.error, { status: r.status }) : { ok: false, error: r.body?.error ?? "graphics.clear failed" };
    return r.body;
  }

  if (action !== "set" && action !== "update") return refuse(`action must be set, update, clear or list (not "${action}").`);
  const prep = await prepareGraphic(ctx, input);
  if (!prep.ok) return prep;
  const r = await command("graphics.set", prep.args);
  return setResult(r);
}

/**
 * Every check the graphic tool makes before graphics.set (spec, layout,
 * grounding in this session's tool results, cited alerts in effect), without
 * putting it on air: the args for graphics.set, or the refusal. Also used by
 * brief_presenter, whose briefing's visual puts the graphic on air when the
 * presenter's line starts.
 * @returns {Promise<{ ok: true, args: { by: string, spec: any, alertIds: string[], sources: string[], update: boolean } } | { ok: false, refused: true, error: string }>}
 */
export async function prepareGraphic(ctx, input = {}) {
  const by = `${ctx.met}-meteorologist`;
  const now = ctx.now ?? Date.now;
  const command = ctx.command;
  const action = input.action ?? "set";
  const spec = { ...(input.spec ?? {}) };
  if (input.slot) spec.slot = input.slot;
  if (!spec.slot) spec.slot = "right";
  const p = specProblem(spec);
  if (p) return refuse(p, { status: 400 });
  // Lay it out here too, so a spec that cannot fit is refused before anything is read.
  const lay = layoutGraphic(spec, {});
  if (!lay.ok) return refuse(lay.error, { status: 400 });

  const clk = await command("alerts.clock").catch(() => null);
  const mode = clk?.ok ? clk.body?.mode ?? "live" : "live";
  const ev = evidenceFor(ctx.messages ?? [], { sources: input.sources ?? [], mode });
  if (!ev.ok) return refuse(ev.error, { status: 400 });

  const alertIds = [...new Set((input.alertIds ?? []).map(String))];
  const names = specAlertNames(spec);
  if (names.length && !alertIds.length) return refuse(`The graphic shows ${names.map((n) => `"${n}"`).join(", ")}; cite that alert in alertIds (from nws_active_alerts).`, { status: 400 });
  const alerts = [];
  for (const id of alertIds) {
    const a = await lookupAlert(command, id);
    if (a.error) return refuse(`Cited alert ${id}: ${a.error}. Cite only alerts in effect.`, { status: 400 });
    if (a.state !== "active" && a.state !== "expiring") return refuse(`Cited alert ${id} (${a.event}) is ${a.state}, not in effect. Show only what is in effect now.`, { status: 400 });
    alerts.push(a);
  }
  const g = groundingProblem(spec, { evidence: ev.text, alerts, now: now() });
  if (g) return refuse(g, { status: 400 });
  return { ok: true, args: { by, spec, alertIds, sources: ev.tools, update: action === "update" } };
}

function setResult(r) {
  if (!r.ok) return r.body?.refused || (r.status >= 400 && r.status < 500) ? refuse(r.body?.error ?? `graphics.set refused (${r.status})`, { status: r.status, ...(r.body?.retryAfterMs ? { retryAfterMs: r.body.retryAfterMs } : {}) }) : { ok: false, error: r.body?.error ?? "graphics.set failed", next: NEXT };
  const b = r.body;
  return {
    ok: true,
    live: true,
    slot: b.slot,
    id: b.id,
    expiresInSeconds: b.expiresInSeconds,
    visible: b.graphic?.visible ?? true,
    ...(b.graphic?.hiddenReason ? { hiddenReason: b.graphic.hiddenReason } : {}),
    note: `On air in the ${b.slot} slot for ${b.expiresInSeconds} s (it clears itself). Your presenter can point at it with crew_point graphic:${b.slot}. Clear it the moment it stops being true.`,
  };
}
