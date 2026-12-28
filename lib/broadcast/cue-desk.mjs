// The hub's cue desk: every queued voice line's `visual` (lib/broadcast/visual.mjs)
// waits here until its line STARTS airing, then is applied part by part:
// scene, radar / SPC view, overlays on/off and live props, lower third,
// graphic. A part that is refused (scene hold, a warning holding the screen,
// AGENT_ALLOWED_SCENES, a camera licence, an unknown prop, a part owned by a
// meteorologist) is skipped and logged; the line airs anyway, and the speaker
// gets the reason in their next on-air state (refusedCues) and runner cue.
//
// Ownership (unchanged from before cues): the lower third and the on-air
// graphics are the meteorologists'; Cheif reads warnings; the runner (admin)
// may set anything a default cue needs.

import { parseVisual, describeVisual } from "./visual.mjs";

export const MET_OWNED = ["lower-third", "graphics"];
export const WARNING_SCENES = ["Warning Focus", "Split View", "Multi-Cam"];
const PRESENTERS = ["cheif", "gale"];
const METS = ["cheif-meteorologist", "gale-meteorologist"];

/** The agent name a cue's speaker answers to (on-air state, refusals). */
export function agentOf(by) {
  if (PRESENTERS.includes(by)) return `${by}-presenter`;
  return by;
}

/**
 * @param {{
 *   now?: () => number,
 *   log?: (m: string) => void,
 *   emit?: (e: any) => void,
 *   sceneMinMs?: number,
 *   briefTtlMs?: number,
 *   programScene: () => string | null,
 *   setScene: (name: string, o: { by: string }) => Promise<{ ok: boolean, status?: number, error?: string }>,
 *   setRadar: (target: string, o: { by: string, force: boolean }) => Promise<{ ok: boolean, status?: number, error?: string }>,
 *   setSpc: (args: any, o: { by: string }) => Promise<{ ok: boolean, status?: number, error?: string }>,
 *   checkLive: (change: { id: string, on?: boolean, props?: any }, o: { by: string, speaker: string | null }) => Promise<string | null> | string | null,
 *   applyLive: (change: { on: string[], off: string[], props: Record<string, any> }) => { ok: boolean, error?: string },
 *   lowerThird: (input: any, o: { by: string }) => Promise<{ ok: boolean, error?: string }>,
 *   graphic: (input: any, o: { by: string }) => Promise<{ ok: boolean, error?: string }>,
 *   warningsInEffect?: () => boolean,
 * }} d
 */
export function createCueDesk(d) {
  const now = d.now ?? (() => Date.now());
  const log = d.log ?? (() => {});
  const emit = d.emit ?? (() => {});
  const sceneMinMs = d.sceneMinMs ?? 20_000;
  const briefTtlMs = d.briefTtlMs ?? 15 * 60_000;
  /** lineId -> { cue, by, speaker, priority, alertId, queuedAt, text } */
  const pending = new Map();
  /** brief ref -> { cue, by, at, used } */
  const briefs = new Map();
  /** agent -> refusals not yet read */
  const refusals = new Map();
  /** agent -> last applied results */
  const lastApplied = new Map();
  let lastSceneAt = -Infinity;
  let warningLine = null; // the urgent line on air now
  let briefSeq = 0;
  const history = []; // last applied cues (for tests and logs)

  function noteRefusal(by, entry) {
    const a = agentOf(by);
    const list = refusals.get(a) ?? [];
    list.push(entry);
    while (list.length > 20) list.shift();
    refusals.set(a, list);
  }

  /** Register a meteorologist's cue from a briefing; the presenter points at it with visual {brief: ref}. */
  function registerBrief(visual, by) {
    const p = parseVisual(visual);
    if (!p.ok) return { ok: false, status: 400, error: p.error };
    if (!METS.includes(by)) return { ok: false, status: 400, error: "brief cues come from a meteorologist" };
    if (p.cue.brief) return { ok: false, status: 400, error: "a briefing's visual cannot point at another briefing" };
    const ref = `b${(++briefSeq).toString(36)}-${now().toString(36).slice(-4)}`;
    briefs.set(ref, { cue: p.cue, by, at: now(), used: false });
    for (const [k, v] of briefs) if (now() - v.at > briefTtlMs) briefs.delete(k);
    return { ok: true, ref, cue: p.cue, description: describeVisual(p.cue) };
  }

  /**
   * Store a line's cue until it starts. visual is checked first: a schema
   * error refuses the line (the caller returns 400 before queueing).
   */
  function check(visual, path = "visual") {
    return parseVisual(visual, { path });
  }

  function register(lineId, cue, meta = {}) {
    if (!lineId || !cue) return;
    pending.set(String(lineId), { cue, by: meta.by ?? meta.speaker ?? "runner", speaker: meta.speaker ?? null, priority: meta.priority ?? "normal", alertId: meta.alertId ?? null, queuedAt: now(), text: meta.text ?? "" });
  }

  function drop(lineId) {
    pending.delete(String(lineId));
  }

  /** What can be told now (before the line airs) about a cue: refusals that are certain. */
  async function precheck(cue, meta = {}) {
    const by = meta.by ?? meta.speaker ?? "runner";
    const out = [];
    if (!cue || cue.same) return out;
    const c = await resolve(cue, by, { peek: true });
    for (const r of c.refused) out.push(r);
    if (PRESENTERS.includes(by)) {
      if (c.cue.lowerThird && c.by === by) out.push({ part: "lowerThird", reason: "The meteorologists run the lower third; presenters don't change it. Ask your meteorologist." });
      if (c.cue.graphic && c.by === by) out.push({ part: "graphic", reason: "The meteorologists run the on-air graphics; presenters don't change them." });
    }
    for (const id of [...Object.keys(c.cue.overlays ?? {}), ...Object.keys(c.cue.props ?? {})]) {
      if (PRESENTERS.includes(c.by) && MET_OWNED.includes(id)) out.push({ part: `overlay ${id}`, reason: `${id} is the meteorologists'; presenters don't change it.` });
    }
    return out;
  }

  /** A brief ref replaced by that briefing's cue (applied with the meteorologist's authority). */
  async function resolve(cue, by, { peek = false } = {}) {
    if (!cue?.brief) return { cue, by, refused: [] };
    const b = briefs.get(cue.brief);
    if (!b) return { cue: { same: true }, by, refused: [{ part: "brief", reason: `No briefing cue "${cue.brief}" (it may have expired). Give your own visual.` }] };
    if (b.used && !peek) return { cue: { same: true }, by, refused: [] }; // later lines of the same briefing keep the picture
    if (!peek) b.used = true;
    return { cue: b.cue, by: b.by, refused: [] };
  }

  /** The line started: apply its cue now. */
  async function onLineStart(evt) {
    const id = String(evt?.id ?? "");
    if (evt?.priority === "urgent") warningLine = { id, at: now() };
    const p = pending.get(id);
    if (!p) return null;
    pending.delete(id);
    const result = await apply(p.cue, { by: p.by, speaker: p.speaker, priority: p.priority, alertId: p.alertId, lineId: id });
    return result;
  }

  function onLineEnd(evt) {
    if (warningLine && warningLine.id === String(evt?.id ?? "")) warningLine = null;
  }

  /**
   * Apply one cue now (at its line's start; tests call it directly).
   * @returns {Promise<{ lineId: string | null, by: string, cue: any, applied: string[], refused: { part: string, reason: string }[], same: boolean }>}
   */
  async function apply(cue0, meta = {}) {
    const speaker = meta.speaker ?? null;
    const r0 = await resolve(cue0, meta.by ?? speaker ?? "runner");
    const cue = r0.cue;
    const by = r0.by;
    const applied = [];
    const refused = [...r0.refused];
    const isPresenter = PRESENTERS.includes(by);
    const isRunner = by === "runner" || by === "operator";
    const urgentLine = meta.priority === "urgent";
    if (!cue || cue.same) {
      const res = { lineId: meta.lineId ?? null, by: meta.by ?? by, cue, applied, refused, same: true, at: now() };
      finish(res, meta);
      return res;
    }

    // 1) scene
    if (cue.scene) {
      const prog = d.programScene();
      if (prog === cue.scene) applied.push(`scene ${cue.scene} (already on)`);
      else if (cue.scene === "Standby" && !isRunner) refused.push({ part: "scene", reason: "Standby is only for a real problem: use obs_scene with the reason." });
      else if (warningLine && warningLine.id !== meta.lineId && !urgentLine && !WARNING_SCENES.includes(cue.scene) && !isRunner) refused.push({ part: "scene", reason: `A warning is being read: the screen stays on ${prog ?? "the warning"} until it ends.` });
      else {
        const force = (urgentLine || isRunner) && WARNING_SCENES.includes(cue.scene);
        const left = sceneMinMs - (now() - lastSceneAt);
        if (!force && left > 0) refused.push({ part: "scene", reason: `Scene hold: ${prog ?? "this scene"} went on air ${Math.round((now() - lastSceneAt) / 1000)} s ago (minimum ${Math.round(sceneMinMs / 1000)} s). Try again in ${Math.ceil(left / 1000)} s.` });
        else {
          const r = await d.setScene(cue.scene, { by }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          if (r?.ok) {
            lastSceneAt = now();
            applied.push(`scene ${cue.scene}`);
          } else refused.push({ part: "scene", reason: r?.error ?? "scene change failed" });
        }
      }
    }

    // 2) radar and SPC views
    if (cue.radar) {
      const radarTarget = typeof cue.radar === "string" ? cue.radar : cue.radar.target ?? "auto";
      const r = await d.setRadar(cue.radar, { by, force: isRunner && /^warning:/.test(radarTarget) }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      if (r?.ok) applied.push(`radar ${typeof cue.radar === "string" ? cue.radar : `${radarTarget}${cue.radar.product ? ` ${cue.radar.product}` : ""}${cue.radar.site ? ` ${cue.radar.site}` : ""}`}`);
      else refused.push({ part: "radar", reason: r?.error ?? "radar view refused" });
    }
    if (cue.spc) {
      const r = await d.setSpc(cue.spc, { by }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      if (r?.ok) applied.push(`spc ${cue.spc.layer ?? cue.spc.focus ?? cue.spc.action}`);
      else refused.push({ part: "spc", reason: r?.error ?? "SPC view refused" });
    }

    // 3) overlays on/off and live props: each overlay checked on its own, then one state change
    const ids = [...new Set([...Object.keys(cue.overlays ?? {}), ...Object.keys(cue.props ?? {})])];
    const change = { on: [], off: [], props: {} };
    for (const id of ids) {
      const on = cue.overlays?.[id] === "on" ? true : cue.overlays?.[id] === "off" ? false : undefined;
      const props = cue.props?.[id];
      if (isPresenter && MET_OWNED.includes(id)) {
        refused.push({ part: `overlay ${id}`, reason: `${id === "graphics" ? "The on-air graphics are" : "The lower third is"} the meteorologists'; presenters don't change ${id === "graphics" ? "them" : "it"}. Ask your meteorologist.` });
        continue;
      }
      const no = await Promise.resolve(d.checkLive({ id, on, props }, { by, speaker })).catch((e) => String(e?.message ?? e));
      if (no) {
        refused.push({ part: `overlay ${id}`, reason: no });
        continue;
      }
      if (on === true) change.on.push(id);
      if (on === false) change.off.push(id);
      if (props) change.props[id] = props;
    }
    if (change.on.length || change.off.length || Object.keys(change.props).length) {
      const r = d.applyLive(change);
      if (r.ok) {
        for (const id of change.on) applied.push(`${id} on`);
        for (const id of change.off) applied.push(`${id} off`);
        for (const [id, p] of Object.entries(change.props)) applied.push(`${id} props ${Object.keys(p).join(",")}`);
      } else refused.push({ part: "overlays", reason: r.error ?? "overlay change refused" });
    }

    // 4) lower third (meteorologists; the runner for a warning's default cue)
    if (cue.lowerThird) {
      if (isPresenter) refused.push({ part: "lowerThird", reason: "The meteorologists run the lower third; presenters don't change it. Ask your meteorologist." });
      else {
        const r = await d.lowerThird(cue.lowerThird, { by }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        if (r?.ok) applied.push(r.kept ?? (cue.lowerThird.clear ? "lower third cleared" : `lower third "${cue.lowerThird.headline}"`));
        else refused.push({ part: "lowerThird", reason: r?.error ?? "lower third refused" });
      }
    }

    // 5) graphic (meteorologists only)
    if (cue.graphic) {
      if (!METS.includes(by)) refused.push({ part: "graphic", reason: "Only the meteorologists put graphics on air (their graphic tool, or a briefing's visual)." });
      else {
        const r = await d.graphic(cue.graphic, { by }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        if (r?.ok) applied.push(cue.graphic.clear ? `graphic cleared (${cue.graphic.slot ?? "all"})` : `graphic ${r.slot ?? "on"}`);
        else refused.push({ part: "graphic", reason: r?.error ?? "graphic refused" });
      }
    }

    const res = { lineId: meta.lineId ?? null, by: meta.by ?? by, cue, applied, refused, same: false, at: now() };
    finish(res, meta);
    return res;
  }

  function finish(res, meta) {
    const who = meta.by ?? res.by;
    lastApplied.set(agentOf(who), res);
    history.push(res);
    while (history.length > 50) history.shift();
    for (const r of res.refused) {
      noteRefusal(who, { lineId: res.lineId, part: r.part, reason: r.reason, at: new Date(res.at).toISOString() });
      log(`[cue] ${res.lineId ?? "-"} ${who}: refused ${r.part}: ${r.reason}`);
    }
    if (res.applied.length) log(`[cue] ${res.lineId ?? "-"} ${who}: ${res.applied.join("; ")}`);
    emit({ type: "cue.applied", lineId: res.lineId, by: who, applied: res.applied, refused: res.refused, same: res.same, scene: res.applied.find((a) => /^scene /.test(a) && !/already/.test(a))?.slice(6) ?? null });
  }

  return {
    check,
    register,
    registerBrief,
    drop,
    precheck,
    apply,
    onLineStart,
    onLineEnd,
    noteSceneSwitch: () => {
      lastSceneAt = now();
    },
    /** Refusals since the agent last read them (consume: forget them once read). */
    refusalsFor(agent, { consume = true } = {}) {
      const list = refusals.get(agent) ?? [];
      if (consume) refusals.delete(agent);
      return list;
    },
    lastAppliedFor: (agent) => lastApplied.get(agent) ?? null,
    pendingCount: () => pending.size,
    pendingFor: (lineId) => pending.get(String(lineId)) ?? null,
    warningLine: () => warningLine,
    sceneForMs: () => (Number.isFinite(lastSceneAt) ? now() - lastSceneAt : null),
    history: () => [...history],
  };
}
