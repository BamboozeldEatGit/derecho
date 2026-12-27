// The hub's graphics desk: the one record of the meteorologists' on-air
// graphics (Agent Mode graphics.set / graphics.clear / graphics.list, socket
// event graphics:update), so every /N page and /streamout draw the same thing.
//
// Rules (docs/DESIGN.md §12):
//   - One graphic per slot (right, left, full, band); at most two on screen;
//     the full panel is alone.
//   - Owner: Cheif's meteorologist while a warning or emergency is in effect,
//     Gale's otherwise. A graphic's author may always clear it.
//   - Pace: at least 20 s between changes to a slot (GRAPHICS_MIN_INTERVAL_MS);
//     a clear is never held back.
//   - Auto-clear: each graphic has a timer (default 90 s, max 10 min).
//   - Stale data: a graphic that cites an alert clears when that alert ends.
//   - A new warning clears the full panel (it yields to the warning).
//   - Replay: a graphic belongs to the mode it was made in; switching between
//     live and replay clears it.
// Layout and design rules: lib/graphics/spec.mjs. Grounding in tool results:
// the meteorologists' tool (lib/graphics/tool.mjs) before it gets here.

import { specProblem, layoutGraphic, slotAllowed, visibleOn, specAlertNames, isWarningName, LIMITS, SLOT_IDS } from "./spec.mjs";

export const METEOROLOGISTS = ["cheif-meteorologist", "gale-meteorologist"];
export const MAX_ON_SCREEN = 2;
export const MIN_INTERVAL_MS = (env = process.env) => Math.max(0, Number(env.GRAPHICS_MIN_INTERVAL_MS ?? 20_000));

const refuse = (status, error, extra = {}) => ({ ok: false, refused: true, status, error, ...extra });

/**
 * @param {{
 *   now?: () => number,
 *   emit?: (snapshot: any, change: any) => void,
 *   alertState?: (id: string) => ({ id: string, event: string, emergencyLabel?: string | null, state: string, areas?: string[] } | null),
 *   minIntervalMs?: number,
 * }} [o]
 */
export function createGraphicsDesk(o = {}) {
  const now = o.now ?? (() => Date.now());
  const emit = o.emit ?? (() => {});
  const alertState = o.alertState ?? (() => null);
  const minIntervalMs = o.minIntervalMs ?? MIN_INTERVAL_MS();
  /** @type {Map<string, any>} slot -> entry */
  const live = new Map();
  const lastChangeAt = new Map();
  const lastIds = new Map();
  let seq = 0;
  const ctx = { mode: "live", scene: null, warningsInEffect: false, cameraLive: false };
  const history = [];

  const owner = () => (ctx.warningsInEffect ? "cheif-meteorologist" : "gale-meteorologist");

  function publicEntry(e) {
    const v = visibleOn(e, ctx.scene, ctx);
    return {
      id: e.id,
      slot: e.slot,
      by: e.by,
      title: e.spec.title ?? e.spec.kicker ?? null,
      spec: e.spec,
      layout: e.layout,
      alertIds: e.alertIds,
      sources: e.sources,
      mode: e.mode,
      setAt: new Date(e.setAt).toISOString(),
      updatedAt: new Date(e.updatedAt).toISOString(),
      expiresAt: new Date(e.expiresAt).toISOString(),
      secondsLeft: Math.max(0, Math.round((e.expiresAt - now()) / 1000)),
      visible: v.visible,
      hiddenReason: v.reason,
      pointTarget: `graphic:${e.slot}`,
    };
  }

  function snapshot() {
    return {
      ok: true,
      mode: ctx.mode,
      scene: ctx.scene,
      warningsInEffect: ctx.warningsInEffect,
      cameraLive: ctx.cameraLive,
      owner: owner(),
      graphics: [...live.values()].sort((a, b) => a.setAt - b.setAt).map(publicEntry),
      at: new Date(now()).toISOString(),
    };
  }

  function changed(change) {
    history.push({ at: now(), ...change });
    while (history.length > 100) history.shift();
    emit(snapshot(), change);
  }

  function remove(slot, reason, by = null) {
    const e = live.get(slot);
    if (!e) return false;
    live.delete(slot);
    changed({ type: "clear", slot, id: e.id, reason, by });
    return true;
  }

  /** The cited alerts, each in effect, and the alert names the spec shows covered by them. */
  function alertsProblem(spec, alertIds) {
    const states = [];
    for (const id of alertIds) {
      const a = alertState(id);
      if (!a) return `Cited alert ${id} is not in the alert sync. Cite only alerts in effect (nws_active_alerts).`;
      if (a.state !== "active" && a.state !== "expiring") return `Cited alert ${id} (${a.event}) is ${a.state}, not in effect. Show only what is in effect now.`;
      states.push(a);
    }
    const names = new Set(states.flatMap((a) => [a.event, a.emergencyLabel].filter(Boolean)));
    for (const n of specAlertNames(spec)) {
      if (!names.has(n)) return `The graphic shows "${n}" but no cited alert (alertIds) is a ${n} in effect. Cite it, or leave it out: an alert colour or name appears only while that alert is in effect.`;
    }
    return null;
  }

  return {
    snapshot,
    history: () => [...history],
    owner,
    context: () => ({ ...ctx }),

    /**
     * Put a graphic on air (set: an empty slot; update: replace the one there).
     * @param {{ by: string, spec: any, alertIds?: string[], sources?: string[], update?: boolean }} a
     */
    set({ by, spec, alertIds = [], sources = [], update = false }) {
      if (!METEOROLOGISTS.includes(by)) return refuse(403, "Only the meteorologists put graphics on air (their graphic tool).");
      const p = specProblem(spec);
      if (p) return refuse(400, p);
      const slot = spec.slot ?? "right";
      const ids = [...new Set((alertIds ?? []).map(String))].slice(0, 10);
      const names = specAlertNames(spec);
      const warningGraphic = names.some(isWarningName);
      const own = owner();
      if (by !== own) return refuse(409, own === "cheif-meteorologist" ? "A warning is in effect, so graphics are Cheif's meteorologist's right now. Brief them if one would help." : "No warning is in effect, so graphics are Gale's meteorologist's right now. Brief them if one would help.", { owner: own });
      if (warningGraphic && by !== "cheif-meteorologist") return refuse(409, "Warning graphics are Cheif's meteorologist's.", { owner: "cheif-meteorologist" });
      const cur = live.get(slot);
      if (update && !cur) return refuse(404, `No ${slot} graphic is on air to update. Use action "set".`);
      if (!update && cur) return refuse(409, `A ${slot} graphic is already on air ("${cur.spec.title ?? cur.spec.kicker ?? cur.id}"). Use action "update" to change it, or clear it first. One graphic per slot.`);
      if (!slotAllowed(slot, ctx.scene, ctx)) {
        return refuse(409, slot === "full" ? `The full-screen panel shows only on Quiet Weather or Outlook, or when no warning is in effect (scene now: ${ctx.scene ?? "unknown"}${ctx.warningsInEffect ? ", a warning is in effect" : ""}). Use the right card or the lower band.` : `The ${slot} slot is not shown on ${ctx.scene}. ${ctx.scene === "Outlook" ? "The SPC cards hold the right column there; use left, full or band." : ctx.scene === "Split View" || ctx.scene === "Multi-Cam" ? "Its panels fill the frame; use the lower band." : "Use another slot."}`);
      }
      const others = [...live.values()].filter((e) => e.slot !== slot);
      if (slot === "full" && others.length) return refuse(409, `The full-screen panel stands alone; clear the ${others.map((e) => e.slot).join(" and ")} graphic first.`);
      if (slot !== "full" && others.some((e) => e.slot === "full")) return refuse(409, "The full-screen panel is on air; it stands alone. Update or clear it instead.");
      if (!cur && live.size >= MAX_ON_SCREEN) return refuse(409, `At most ${MAX_ON_SCREEN} graphics on screen at once; clear one first.`);
      const ap = alertsProblem(spec, ids);
      if (ap) return refuse(400, ap);
      const last = lastChangeAt.get(slot);
      // A new warning is never held back by the pace (as with the lower third): a warning graphic citing an alert the slot did not have.
      const newWarning = warningGraphic && ids.some((id) => !(lastIds.get(slot) ?? []).includes(id));
      const wait = last != null && !newWarning ? last + minIntervalMs - now() : 0;
      if (wait > 0) return refuse(429, `The ${slot} graphic changed ${Math.round((now() - last) / 1000)} s ago; one change per ${Math.round(minIntervalMs / 1000)} s per slot. Try again in ${Math.ceil(wait / 1000)} s if it still needs changing.`, { retryAfterMs: wait });
      const lay = layoutGraphic(spec, { others, scene: ctx.scene, cameraLive: ctx.cameraLive });
      if (!lay.ok) return refuse(400, lay.error);
      const t = now();
      const duration = Math.min(LIMITS.durationMax, Math.max(LIMITS.durationMin, Number(spec.durationSeconds ?? LIMITS.durationDefault))) * 1000;
      const entry = { id: cur?.id && update ? cur.id : `g${t.toString(36)}${(++seq).toString(36)}`, slot, spec, layout: lay.layout, by, alertIds: ids, sources: [...new Set(sources)].slice(0, 8), mode: ctx.mode, setAt: cur && update ? cur.setAt : t, updatedAt: t, expiresAt: t + duration };
      live.set(slot, entry);
      lastChangeAt.set(slot, t);
      lastIds.set(slot, ids);
      changed({ type: update ? "update" : "set", slot, id: entry.id, by });
      return { ok: true, status: 200, slot, id: entry.id, rect: lay.layout.rect, expiresInSeconds: Math.round(duration / 1000), graphic: publicEntry(entry) };
    },

    /** Take a graphic down (slot, or every one of `by`'s when slot is "all"). Never held back. */
    clear({ by, slot = "all", reason = "cleared" }) {
      if (!METEOROLOGISTS.includes(by)) return refuse(403, "Only the meteorologists clear graphics.");
      const slots = slot === "all" ? [...live.keys()] : [slot];
      if (slot !== "all" && !SLOT_IDS.includes(slot)) return refuse(400, `slot must be one of ${SLOT_IDS.join(", ")} or all.`);
      const done = [];
      for (const s of slots) {
        const e = live.get(s);
        if (!e) continue;
        if (e.by !== by && owner() !== by) {
          if (slot !== "all") return refuse(409, `The ${s} graphic is ${e.by}'s, and graphics are ${owner()}'s right now. Brief them if it needs clearing.`);
          continue;
        }
        remove(s, reason, by);
        lastChangeAt.set(s, now());
        done.push(s);
      }
      if (!done.length) return { ok: true, status: 200, unchanged: true, note: slot === "all" ? "No graphic of yours is on air." : `No ${slot} graphic is on air.` };
      return { ok: true, status: 200, cleared: done };
    },

    /** Auto-clear timers and cited alerts that ended. */
    tick() {
      const t = now();
      for (const e of [...live.values()]) {
        if (e.expiresAt <= t) {
          remove(e.slot, "timer");
          continue;
        }
        for (const id of e.alertIds) {
          const a = alertState(id);
          if (!a || (a.state !== "active" && a.state !== "expiring")) {
            remove(e.slot, `alert ${id} ${a?.state ?? "gone"}`);
            break;
          }
        }
      }
    },

    /** An alert ended (cancelled or expired): every graphic citing it goes. */
    alertEnded(id) {
      for (const e of [...live.values()]) if (e.alertIds.includes(String(id))) remove(e.slot, `alert ${id} ended`);
    },

    /** A new warning: the full panel yields at once. */
    newWarning(evt = {}) {
      if (live.has("full")) remove("full", `new warning (${evt.event ?? "warning"})`);
    },

    /** What the hub knows about the show; a mode change clears graphics made in the other mode. */
    setContext(next = {}) {
      const before = JSON.stringify(ctx);
      if (next.mode && next.mode !== ctx.mode) {
        ctx.mode = next.mode;
        for (const e of [...live.values()]) if (e.mode !== ctx.mode) remove(e.slot, `mode is now ${ctx.mode}`);
      }
      if ("scene" in next) ctx.scene = next.scene ?? null;
      if ("warningsInEffect" in next) ctx.warningsInEffect = !!next.warningsInEffect;
      if ("cameraLive" in next) ctx.cameraLive = !!next.cameraLive;
      if (ctx.warningsInEffect && live.has("full") && !slotAllowed("full", ctx.scene, ctx)) remove("full", "a warning is in effect");
      if (JSON.stringify(ctx) !== before) changed({ type: "context" });
    },
  };
}
