// The presenters' speak tool: one line on air through the hub's speak guard.
//
// - alertId names the alert the line reads (its fact sheet is what the guard
//   checks; the voice queue orders urgent lines by its severity). alertIds
//   names several, for a line that covers more than one alert (a wrap-up):
//   the guard checks it against their combined fact sheets.
// - takeTab takes a staged preview tab live when this line starts playing,
//   not before (the graphic matches the words). The take is checked first
//   with the same rules as overlay_take.
// - A line the guard blocks throws, with the reasons and the fact sheet, so
//   the presenter can say it again once. A second block makes the hub read a
//   safe template from the fact sheet instead.

import { overlayTakeCheck } from "../show-runner/overlays.mjs";

/**
 * @param {{ speaker: "cheif" | "gale", command: (c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }> }} ctx
 * @param {{ text: string, priority?: "normal" | "urgent", alertId?: string, alertIds?: string[], takeTab?: string }} input
 */
export async function speakLine(ctx, { text, priority = "normal", alertId, alertIds, takeTab }) {
  let takeNote = null;
  let tab = takeTab ?? null;
  if (tab) {
    const no = await overlayTakeCheck(ctx, { tab });
    if (no) {
      takeNote = `Tab "${tab}" was not taken: ${no.error}`;
      tab = null;
    }
  }
  const ids = [...new Set([alertId, ...(Array.isArray(alertIds) ? alertIds : [])].filter((x) => typeof x === "string" && x))];
  const r = await ctx.command("voice.speak", { speaker: ctx.speaker, text, priority, ...(ids.length ? { alertId: ids[0] } : {}), ...(ids.length > 1 ? { alertIds: ids } : {}), ...(tab ? { takeTab: tab } : {}) });
  const b = r.body ?? {};
  if (!r.ok && b.blocked && !b.final) {
    // Thrown so the model sees it as a failed call and says the line again once.
    const sheet = b.factSheet ? `\nFact sheet: ${JSON.stringify(b.factSheet)}` : "";
    throw new Error(`${b.error ?? "Blocked by the speak guard."}${sheet}`);
  }
  const out = { ok: r.ok, status: r.status };
  for (const k of ["id", "error", "mode", "position", "onAir", "fallback", "spokenText", "final", "take"]) if (b[k] !== undefined) out[k] = b[k];
  if (b.reasons && !r.ok) out.reasons = b.reasons;
  if (takeNote) out.takeNote = takeNote;
  return out;
}
