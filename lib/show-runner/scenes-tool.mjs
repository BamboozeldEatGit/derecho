// The presenters' obs_scene tool: switch the OBS program scene through the
// hub's Agent Mode obs.scene (agent key), or read the program scene
// (obs.program). The OBS stinger is the collection's default transition, so it
// plays on every program scene change; there is no separate transition step.
//
// - Only the presenter on air may switch (voice.status onAir), as with the
//   overlay tools. Reading is allowed off air.
// - Only the seven Derecho scenes (docs/SCENES.md); the hub's
//   AGENT_ALLOWED_SCENES has the last word (403).
// - Multi-Cam needs 2+ live approved camera feeds: the hub refuses (409) with
//   the scene to use instead; the result says it in one line and says not to
//   retry.
// - Every failure tells the presenter to keep talking and not to try again in
//   this turn: no retry loops on air.

export const PRESENTER_SCENES = ["Radar Wide", "Warning Focus", "Split View", "Multi-Cam", "Outlook", "Quiet Weather", "Standby"];

function keepTalking(error, extra = {}) {
  return { ok: false, switched: false, error, next: "Keep talking without the scene change. Do not call obs_scene again for this in this turn.", ...extra };
}

/**
 * @param {{ speaker: "cheif" | "gale", command: (command: string, args?: any, idempotencyKey?: string) => Promise<{ ok: boolean, status: number, body: any }> }} ctx
 * @param {{ scene?: string, reason?: string, idempotencyKey?: string }} input
 */
export async function obsScene(ctx, { scene, reason, idempotencyKey } = {}) {
  const prog = await ctx.command("obs.program").catch(() => null);
  const current = prog?.ok ? prog.body?.scene ?? null : null;
  if (!scene) {
    if (!prog?.ok) return { ok: false, error: `Cannot read the program scene (${prog?.status ?? 502}: ${prog?.body?.error ?? "hub error"}).`, scenes: PRESENTER_SCENES };
    return { ok: true, scene: current, obsConnected: !!prog.body?.connected, scenes: PRESENTER_SCENES };
  }
  if (!PRESENTER_SCENES.includes(scene)) return keepTalking(`"${scene}" is not a Derecho scene. Scenes: ${PRESENTER_SCENES.join(", ")}.`, { status: 400 });
  const vs = await ctx.command("voice.status");
  if (!vs.ok) return keepTalking(`Cannot check who is on air (${vs.status}: ${vs.body?.error ?? "hub error"}). No scene change sent.`, { status: vs.status });
  const onAir = vs.body?.onAir ?? null;
  if (onAir !== ctx.speaker) return keepTalking(`${ctx.speaker} is not on air (on air: ${onAir ?? "nobody"}). Only the presenter on air may change scenes.`, { status: 409, onAir });
  if (current && current === scene) return { ok: true, switched: false, scene, note: `${scene} is already on program. Nothing changed.` };
  if (scene === "Standby" && !(typeof reason === "string" && reason.trim().length >= 8)) {
    return keepTalking('Standby is only for a real problem (the picture or data is broken). Give the problem in "reason" if that is the case.', { status: 400 });
  }
  const r = await ctx.command("obs.scene", { name: scene }, idempotencyKey);
  if (r.ok) return { ok: true, switched: true, scene, from: current, note: "Switched. The Derecho stinger plays automatically on the change." };
  const err = r.body?.error ?? `obs.scene failed (${r.status})`;
  if (r.status === 409 && r.body?.fallback) {
    return keepTalking(`${err}`, { status: 409, fallback: r.body.fallback, liveFeeds: r.body.liveFeeds ?? null, suggestion: `Use ${r.body.fallback} instead (one call), or stay on ${current ?? "the current scene"}.` });
  }
  if (r.status === 403) return keepTalking(`${scene} is not allowed for agents on this stream (${err}).`, { status: 403 });
  if (r.status === 503) return keepTalking(`OBS is not connected (${err}).`, { status: 503 });
  if (r.status === 502) return keepTalking(`OBS refused the switch (${err}).`, { status: 502 });
  if (r.status === 423) return keepTalking(`The operator froze Agent Mode (${err}).`, { status: 423 });
  if (r.status === 429) return keepTalking(`Too many commands just now (${err}).`, { status: 429 });
  return keepTalking(err, { status: r.status });
}
