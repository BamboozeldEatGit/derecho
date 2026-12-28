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

//
// - visual (required, every line): what the viewer sees while it is said
//   (lib/broadcast/visual.mjs). It goes on screen when the line STARTS. A
//   missing or malformed visual throws (a schema error: say it again once with
//   a visual); a part refused at air time still airs the line, and the reason
//   comes back in the next on-air state.
// - Every result carries onAir: the on-air state after the cue (or while it
//   waits for its line), with refused cues and what changed since last look.

import { overlayTakeCheck } from "../show-runner/overlays.mjs";
import { parseVisual } from "../broadcast/visual.mjs";
import { onAirFor, cueOutcome } from "../broadcast/onair-client.mjs";

const agentName = (speaker) => `${speaker}-presenter`;
function visualOrThrow(v, path) {
  const p = parseVisual(v, { path });
  if (!p.ok) throw new Error(`${p.error} Call speak again once, with the visual.`);
  return p.cue;
}

/**
 * @param {{ speaker: "cheif" | "gale", command: (c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }> }} ctx
 * @param {{ text: string, visual?: any, priority?: "normal" | "urgent", alertId?: string, alertIds?: string[], takeTab?: string, lines?: { text: string, visual?: any, speaker?: string, alertId?: string, alertIds?: string[], priority?: string }[], sequenceKind?: string }} input
 */
export async function speakLine(ctx, { text, priority = "normal", alertId, alertIds, takeTab, lines, sequenceKind, visual }) {
  if (Array.isArray(lines) && lines.length) return speakSequence(ctx, { text, priority, alertId, alertIds, lines, sequenceKind, visual });
  const cue = visualOrThrow(visual, "visual");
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
  const r = await ctx.command("voice.speak", { speaker: ctx.speaker, text, priority, visual: cue, ...(ids.length ? { alertId: ids[0] } : {}), ...(ids.length > 1 ? { alertIds: ids } : {}), ...(tab ? { takeTab: tab } : {}) });
  const b = r.body ?? {};
  if (!r.ok && b.blocked && !b.final) {
    // Thrown so the model sees it as a failed call and says the line again once.
    const sheet = b.factSheet ? `\nFact sheet: ${JSON.stringify(b.factSheet)}` : "";
    throw new Error(`${b.error ?? "Blocked by the speak guard."}${sheet}`);
  }
  const out = { ok: r.ok, status: r.status };
  for (const k of ["id", "error", "mode", "position", "fallback", "spokenText", "final", "take"]) if (b[k] !== undefined) out[k] = b[k];
  if (b.onAir !== undefined) out.speakerOnAir = b.onAir;
  if (b.reasons && !r.ok) out.reasons = b.reasons;
  if (takeNote) out.takeNote = takeNote;
  if (b.cue) out.cue = { description: b.cue.description, appliesWhen: b.cue.appliesWhen, ...(b.cue.precheck?.length ? { willBeRefused: b.cue.precheck } : {}), ...((await cueOutcome(ctx.command, b.id, ctx.cueWait)) ?? {}) };
  out.onAir = await onAirFor(ctx.command, agentName(ctx.speaker));
  return out;
}

/**
 * Lines that only make sense together (a handoff, a list, a Q&A, a warning and
 * its safety action): text is the first line, lines[] the rest, aired as one
 * locked sequence: voiced first, then back to back, nothing in between. Only
 * a new warning can cut in, and then the rest is dropped.
 * @param {{ speaker: "cheif" | "gale", command: (c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }> }} ctx
 */
export async function speakSequence(ctx, { text, priority = "normal", alertId, alertIds, lines, sequenceKind, visual }) {
  // Each line may name its speaker, but only exactly "cheif" or "gale"; anything else is refused, never guessed.
  const bad = lines.findIndex((l) => l.speaker !== undefined && l.speaker !== "cheif" && l.speaker !== "gale");
  if (bad >= 0) return { ok: false, status: 400, sequence: true, error: `lines[${bad}].speaker must be exactly "cheif" or "gale" (or left out for yourself).` };
  const firstCue = visualOrThrow(visual, "visual");
  const cues = lines.map((l, k) => visualOrThrow(l.visual, `lines[${k}].visual`));
  const first = { speaker: ctx.speaker, text, priority, visual: firstCue, ...(alertId ? { alertId } : {}), ...(Array.isArray(alertIds) && alertIds.length ? { alertIds } : {}) };
  const rest = lines.map((l, k) => ({
    visual: cues[k],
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
  for (const k of ["id", "error", "lines", "estMs"]) if (b[k] !== undefined) out[k] = b[k];
  if (b.cues) out.cues = b.cues.map((c) => ({ lineId: c.lineId, visual: c.description, ...(c.precheck?.length ? { willBeRefused: c.precheck } : {}) }));
  if (r.ok) out.note = "Queued as one locked sequence: it airs when every line is voiced, back to back; each line's visual goes on screen when that line starts. Do not repeat these lines.";
  out.onAir = await onAirFor(ctx.command, agentName(ctx.speaker));
  return out;
}
