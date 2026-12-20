// The show runner: wakes the presenter on air when the alert sync reports a new
// alert, hands the air to Cheif for warnings, and carries the meteorologists'
// briefings to the presenters. See docs/SHOW-RUNNER.md.
//
// It never speaks, never touches overlays and never writes alert data. Its
// only actions are: sending a structured message to a presenter's eve session,
// and switching the voice on-air state to Cheif for a warning (Agent Mode
// voice.onAir, admin key). The human operator's kill switch (frozen) stops
// both.

import {
  PRESENTERS,
  isWarningClass,
  alertFacts,
  mergeOverlapping,
  createAnnouncementLog,
  alertMessage,
  handoffNote,
  briefingMessage,
} from "./policy.mjs";
import { createFifo } from "./queue.mjs";

export const RUNNER_DEFAULTS = {
  mergeMs: 1500, // alerts arriving within this window go out as one message
  queueCap: 20,
  queueTtlMs: 10 * 60_000,
  dedupeTtlMs: 12 * 3600_000,
  pollMs: 1000,
};

/**
 * @param {{
 *   eve: Record<"cheif" | "gale", { send: (m: string, o?: any) => Promise<any>, poll: () => Promise<any>, isIdle: () => boolean, status: () => any }>,
 *   switchOnAir: (speaker: "cheif") => Promise<{ ok: boolean, error?: string, onAir?: string | null }>,
 *   now?: () => number,
 *   log?: (m: string) => void,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (t: any) => void,
 *   mergeMs?: number, queueCap?: number, queueTtlMs?: number, dedupeTtlMs?: number,
 * }} o
 */
export function createShowRunner(o) {
  const cfg = { ...RUNNER_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
  const { eve, switchOnAir } = cfg;
  const now = cfg.now ?? (() => Date.now());
  const log = cfg.log ?? (() => {});
  const setTimer = cfg.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = cfg.clearTimer ?? ((t) => clearTimeout(t));

  let onAir = "cheif"; // the hub's default until the hub says otherwise
  let frozen = false;
  const announced = createAnnouncementLog({ ttlMs: cfg.dedupeTtlMs, now });
  const queue = createFifo({
    cap: cfg.queueCap,
    ttlMs: cfg.queueTtlMs,
    now,
    onExpire: (it) => {
      log(`[runner] expired before ${it.target} was free: ${it.label}`);
      record({ kind: "expired", target: it.target, label: it.label });
    },
  });
  /** @type {{ evt: any, facts: any }[]} */
  let batch = [];
  let batchTimer = null;
  let busySending = Promise.resolve();
  /** history of what the runner did (tests and /status) */
  const history = [];

  function record(entry) {
    history.push({ at: new Date(now()).toISOString(), ...entry });
    if (history.length > 500) history.splice(0, history.length - 500);
  }

  // Serialise everything that sends, so ordering is exactly arrival order.
  function serial(fn) {
    const p = busySending.then(fn, fn);
    busySending = p.catch(() => {});
    return p;
  }

  // ---------------------------------------------------------------- alerts

  function onAlertEvent(evt) {
    if (!evt || (evt.type !== "alert.new" && evt.type !== "alert.update")) return;
    const d = announced.consider(evt);
    if (!d.announce) {
      if (d.reason !== "update-unchanged" && d.reason !== "update-of-unannounced") log(`[runner] skip ${evt.event} ${evt.id}: ${d.reason}`);
      record({ kind: "skipped", id: evt.id, reason: d.reason });
      return;
    }
    announced.remember(evt);
    const facts = alertFacts(evt);
    if (evt.type === "alert.update") facts.kind = "update";
    if (d.changes && Object.keys(d.changes).length) facts.changes = d.changes;
    batch.push({ evt, facts });
    if (!batchTimer) batchTimer = setTimer(() => void flushBatch(), cfg.mergeMs);
  }

  function flushBatch() {
    if (batchTimer) clearTimer(batchTimer);
    batchTimer = null;
    const items = batch;
    batch = [];
    if (!items.length) return Promise.resolve();
    const mode = items.some((x) => x.evt.mode === "replay") ? "replay" : items[0].evt.mode ?? "live";
    const warn = items.filter((x) => isWarningClass(x.evt));
    const routine = items.filter((x) => !isWarningClass(x.evt));
    const jobs = [];
    if (warn.length) {
      const alerts = mergeOverlapping(warn.map((x) => ({ facts: x.facts, key: x.evt.key })));
      jobs.push(serial(() => deliverWarning({ alerts, mode })));
    }
    if (routine.length) {
      const alerts = mergeOverlapping(routine.map((x) => ({ facts: x.facts, key: x.evt.key })));
      const label = alerts.map((a) => a.event).join(", ");
      const r = queue.push({ type: "alert", target: "on-air", alerts, mode, label });
      if (!r.ok) {
        log(`[runner] routine alert not queued (${r.error}): ${label}`);
        record({ kind: "dropped", reason: r.error, label });
      }
      jobs.push(pump());
    }
    return Promise.all(jobs);
  }

  /** Cheif reads it. If Gale has the air, the runner hands it to Cheif first. */
  async function deliverWarning({ alerts, mode, briefing = null }) {
    const label = briefing ? `urgent briefing from ${briefing.from}` : alerts.map((a) => a.emergencyLabel ?? a.event).join(", ");
    if (frozen) {
      log(`[runner] frozen by the operator: not waking Cheif for ${label}`);
      record({ kind: "suppressed-frozen", label });
      return { ok: false, error: "frozen" };
    }
    let handoff = null;
    if (onAir !== "cheif") {
      const from = onAir;
      const r = await switchOnAir("cheif");
      if (r.ok) {
        onAir = "cheif";
        handoff = { from, to: "cheif" };
        log(`[runner] handoff: on-air ${from ?? "nobody"} -> cheif for ${label}`);
        record({ kind: "handoff", from, to: "cheif", label });
      } else {
        log(`[runner] could not switch on-air to Cheif (${r.error}); Cheif is told who is on air`);
        record({ kind: "handoff-failed", from, error: r.error, label });
      }
    }
    const text = briefing
      ? briefingMessage({ ...briefing, priority: "urgent", warning: true, onAir, handoff })
      : alertMessage({ alerts, mode, warning: true, onAir, handoff });
    const sent = await eve.cheif.send(text, { turnPolicy: "steer", idempotencyKey: key("warn") });
    record({ kind: "sent", target: "cheif", turnPolicy: "steer", label, ok: sent.ok, error: sent.error, message: text });
    if (!sent.ok) log(`[runner] Cheif not reached (${sent.error}) for ${label}`);
    if (handoff?.from && PRESENTERS.includes(handoff.from)) {
      const note = handoffNote({ from: handoff.from, to: "cheif", alerts: briefing ? [{ event: "urgent briefing" }] : alerts, mode });
      const n = await eve[handoff.from].send(note, { turnPolicy: "steer", idempotencyKey: key("handoff") });
      record({ kind: "sent", target: handoff.from, turnPolicy: "steer", label: "handoff note", ok: n.ok, error: n.error, message: note });
    }
    return { ok: sent.ok, target: "cheif", delivery: "sent", handoff, error: sent.error };
  }

  let keySeq = 0;
  function key(kind) {
    return `runner-${kind}-${now()}-${++keySeq}`;
  }

  // ---------------------------------------------------------------- queue

  function resolveTarget(it) {
    return it.target === "on-air" ? onAir : it.target;
  }

  /** Deliver queued items to presenters that are idle, in arrival order. */
  function pump() {
    return serial(async () => {
      if (frozen) return;
      const busy = new Set();
      for (;;) {
        const it = queue.takeFirst((x) => {
          const t = resolveTarget(x);
          return !!t && !busy.has(t) && eve[t].isIdle();
        });
        if (!it) return;
        const target = resolveTarget(it);
        const text =
          it.type === "alert"
            ? alertMessage({ alerts: it.alerts, mode: it.mode, warning: false, onAir })
            : briefingMessage({ ...it.briefing, priority: "queued", onAir });
        const sent = await eve[target].send(text, { turnPolicy: "queue", idempotencyKey: key("queued") });
        record({ kind: "sent", target, turnPolicy: "queue", label: it.label, ok: sent.ok, error: sent.error, message: text });
        if (!sent.ok) {
          log(`[runner] ${target} not reached (${sent.error}); keeping ${it.label} queued`);
          queue.unshift(it);
          return;
        }
        busy.add(target); // one queued item per presenter until it is idle again
      }
    });
  }

  /** Poll each presenter's session, then deliver what can go. Called on an interval. */
  async function tick() {
    await Promise.all(PRESENTERS.map((p) => eve[p].poll().catch(() => null)));
    if (queue.size()) await pump();
  }

  // ---------------------------------------------------------------- briefings

  /**
   * A meteorologist's briefing.
   * @param {{ from: string, presenter: "cheif" | "gale", text: string, priority: "urgent" | "queued", warning?: boolean, alertIds?: string[] }} b
   */
  async function brief(b) {
    const from = String(b.from ?? "");
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) return { ok: false, status: 400, error: "text is required" };
    if (text.length > 4000) return { ok: false, status: 400, error: "text is longer than 4000 characters" };
    if (!PRESENTERS.includes(b.presenter)) return { ok: false, status: 400, error: "presenter must be cheif or gale" };
    if (b.priority !== "urgent" && b.priority !== "queued") return { ok: false, status: 400, error: 'priority must be "urgent" or "queued"' };
    const alertIds = Array.isArray(b.alertIds) ? b.alertIds.filter((x) => typeof x === "string").slice(0, 20) : [];
    const warning = b.warning === true;
    const briefing = { from, text, warning, alertIds };
    if (frozen) return { ok: false, status: 423, error: "The operator froze Agent Mode (kill switch): briefings are held off" };

    if (b.priority === "urgent") {
      if (warning) {
        const r = await serial(() => deliverWarning({ alerts: [], briefing }));
        return r.ok ? { ok: true, delivery: "sent", target: "cheif", handoff: r.handoff ?? null } : { ok: false, status: 502, error: r.error };
      }
      const target = onAir ?? b.presenter;
      const r = await serial(async () => {
        const msg = briefingMessage({ ...briefing, priority: "urgent", onAir });
        const s = await eve[target].send(msg, { turnPolicy: "steer", idempotencyKey: key("urgent") });
        record({ kind: "sent", target, turnPolicy: "steer", label: `urgent briefing from ${from}`, ok: s.ok, error: s.error, message: msg });
        return s;
      });
      return r.ok ? { ok: true, delivery: "sent", target } : { ok: false, status: 502, error: r.error };
    }

    // queued: the meteorologist's own presenter, or Cheif when it is about a warning
    const target = warning ? "cheif" : b.presenter;
    const r = queue.push({ type: "briefing", target, briefing, label: `briefing from ${from}` });
    if (!r.ok) return { ok: false, status: 429, error: r.error };
    void pump();
    return { ok: true, delivery: "queued", target, position: r.position, expiresInSeconds: Math.round(cfg.queueTtlMs / 1000) };
  }

  return {
    onAlertEvent,
    flushBatch,
    brief,
    tick,
    pump,
    setOnAir(s) {
      onAir = s === null || PRESENTERS.includes(s) ? s : onAir;
    },
    setFrozen(f) {
      frozen = !!f;
    },
    status: () => ({
      onAir,
      frozen,
      queued: queue.list().map(({ type, target, label, enqueuedAt }) => ({ type, target, label, enqueuedAt: new Date(enqueuedAt).toISOString() })),
      presenters: Object.fromEntries(PRESENTERS.map((p) => [p, eve[p].status()])),
      announced: announced.size(),
    }),
    history: () => history.slice(),
    idle: () => busySending,
  };
}
