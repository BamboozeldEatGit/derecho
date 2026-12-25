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
 * @param {{ text: string, priority?: "normal" | "urgent", alertId?: string, alertIds?: string[], takeTab?: string, lines?: { text: string, speaker?: string, alertId?: string, alertIds?: string[], priority?: string }[], sequenceKind?: string }} input
 */
export async function speakLine(ctx, { text, priority = "normal", alertId, alertIds, takeTab, lines, sequenceKind }) {
  if (Array.isArray(lines) && lines.length) return speakSequence(ctx, { text, priority, alertId, alertIds, lines, sequenceKind });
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

/**
 * Lines that only make sense together (a handoff, a list, a Q&A, a warning and
 * its safety action): text is the first line, lines[] the rest, aired as one
 * locked sequence: voiced first, then back to back, nothing in between. Only
 * a new warning can cut in, and then the rest is dropped.
 * @param {{ speaker: "cheif" | "gale", command: (c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }> }} ctx
 */
export async function speakSequence(ctx, { text, priority = "normal", alertId, alertIds, lines, sequenceKind }) {
  // Each line may name its speaker, but only exactly "cheif" or "gale"; anything else is refused, never guessed.
  const bad = lines.findIndex((l) => l.speaker !== undefined && l.speaker !== "cheif" && l.speaker !== "gale");
  if (bad >= 0) return { ok: false, status: 400, sequence: true, error: `lines[${bad}].speaker must be exactly "cheif" or "gale" (or left out for yourself).` };
  const first = { speaker: ctx.speaker, text, priority, ...(alertId ? { alertId } : {}), ...(Array.isArray(alertIds) && alertIds.length ? { alertIds } : {}) };
  const rest = lines.map((l) => ({
    speaker: l.speaker ?? ctx.speaker,
    text: l.text,
    priority: l.priority === "urgent" ? "urgent" : "normal",
    ...(l.alertId ? { alertId: l.alertId } : {}),
    ...(Array.isArray(l.alertIds) && l.alertIds.length ? { alertIds: l.alertIds } : {}),
  }));
  const r = await ctx.command("voice.sequence", { kind: sequenceKind ?? "custom", owner: ctx.speaker, lines: [first, ...rest] });
  const b = r.body ?? {};
  if (!r.ok && b.blocked) throw new Error(`${b.error ?? "Blocked by the speak guard."} Write the whole sequence again from your tool results, once.`);
  const out = { ok: r.ok, status: r.status, sequence: true };
  for (const k of ["id", "error", "lines", "estMs", "onAir"]) if (b[k] !== undefined) out[k] = b[k];
  if (r.ok) out.note = "Queued as one locked sequence: it airs when every line is voiced, back to back. Do not repeat these lines.";
  return out;
}
