// The meteorologists' brief_presenter, with its visual: what viewers should
// see while the presenter reads this briefing. A graphic in the visual is
// checked and grounded now (this session's tool results, lib/graphics/tool.mjs
// prepareGraphic) and goes on air when the presenter's line that reads it
// starts. The runner registers the cue at the hub and gives the presenter its
// ref (visual {"brief": ref}).

import { parseVisual } from "./visual.mjs";
import { prepareGraphic } from "../graphics/tool.mjs";
import { onAirFor } from "./onair-client.mjs";

/**
 * @param {{ met: "cheif" | "gale", command: (c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }>, send: (body: any) => Promise<any>, messages?: readonly any[] }} ctx
 * @param {{ text: string, priority: "urgent" | "queued", warning?: boolean, alertIds?: string[], visual: unknown }} input
 */
export async function briefPresenter(ctx, input) {
  const p = parseVisual(input.visual);
  if (!p.ok) throw new Error(`${p.error} Call brief_presenter again once, with the visual.`);
  const cue = { ...p.cue };
  const dropped = [];
  if (cue.brief) {
    delete cue.brief;
    dropped.push({ part: "brief", reason: "A briefing's visual cannot point at another briefing." });
  }
  if (cue.graphic && !cue.graphic.clear) {
    const g = await prepareGraphic({ met: ctx.met, command: ctx.command, messages: ctx.messages ?? [] }, { action: cue.graphic.action ?? "set", spec: cue.graphic.spec, sources: cue.graphic.sources ?? [], alertIds: cue.graphic.alertIds ?? [] });
    if (g.ok) cue.graphic = { set: g.args };
    else {
      delete cue.graphic;
      dropped.push({ part: "graphic", reason: g.error });
    }
  }
  const visual = Object.keys(cue).filter((k) => k !== "note").length ? cue : { same: true };
  const r = await ctx.send({ text: input.text, priority: input.priority, warning: input.warning, alertIds: input.alertIds, visual });
  const out = { ...r };
  if (dropped.length) out.visualDropped = dropped;
  out.onAir = await onAirFor(ctx.command, `${ctx.met}-meteorologist`);
  return out;
}
