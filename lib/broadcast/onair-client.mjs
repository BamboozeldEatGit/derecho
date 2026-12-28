// Agent-side helpers: read the hub's on-air state (onair.state) and attach it
// to a tool result, so every speak / brief_presenter / cue tool answers with
// what is on screen NOW (as applied and drawn), any cue refused since the
// agent's last turn, and what changed since their last look.

/**
 * @param {(c: string, a?: any) => Promise<{ ok: boolean, status: number, body: any }>} command
 * @param {string} agent cheif-presenter | gale-presenter | cheif-meteorologist | gale-meteorologist
 */
export async function onAirFor(command, agent, { consume = true } = {}) {
  try {
    const r = await command("onair.state", { for: agent, consume });
    if (r?.ok && r.body?.onAir) return r.body.onAir;
    return { unknown: true, error: r?.body?.error ?? `onair.state failed (${r?.status ?? "no answer"})`, note: "Describe nothing on screen you have not seen." };
  } catch (e) {
    return { unknown: true, error: String(e?.message ?? e), note: "Describe nothing on screen you have not seen." };
  }
}

/** result + { onAir } (never throws; a failed read says so). */
export async function withOnAir(command, agent, result) {
  const onAir = await onAirFor(command, agent);
  return { ...(result ?? {}), onAir };
}

/**
 * Wait (briefly) for a queued line's cue to go on screen: a line that starts
 * at once has its cue applied within a moment, so the result can carry the
 * state after it. A line still waiting its turn says so.
 */
export async function cueOutcome(command, lineId, { waitMs = 1500, stepMs = 400, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!lineId) return null;
  const t0 = Date.now();
  for (;;) {
    const r = await command("cue.status", { lineId }).catch(() => null);
    const b = r?.body ?? {};
    if (b.applied) return { lineId, status: "applied", applied: b.applied.applied, refused: b.applied.refused, same: b.applied.same };
    if (Date.now() - t0 >= waitMs) return { lineId, status: b.pending ? "waiting for the line to start" : "unknown" };
    await sleep(stepMs);
  }
}
