// The show runner: wakes the presenter on air when the alert sync reports a new
// alert, hands the air to Cheif for warnings and back to Gale between them,
// and carries the meteorologists' briefings to the presenters. See
// docs/SHOW-RUNNER.md.
//
// It never drives overlays and never writes alert data. Its actions are:
// sending a structured message to a presenter's eve session; switching the
// voice on-air state (Agent Mode voice.onAir, admin key); and, at a handoff,
// one short fixed line in the outgoing presenter's voice ("Cheif has a new
// warning.", "Gale, back to you.") through the hub's speak guard. When Cheif
// did not read a warning after a reminder, it asks the hub for the safe
// template read built from the NWS fact sheet. The human operator's kill
// switch (frozen) stops all of it.
//
// Cheif's queue: warnings (and their cancellations and expiries) are
// delivered one per message, most severe first (tornado emergency > tornado
// warning > severe thunderstorm warning ...), one at a time: the next goes
// when Cheif's turn for the last one has ended. Every new warning gets its own
// line: if Cheif's turn ends without a line for it, the runner reminds Cheif
// once, then has the hub read the template.

import {
  PRESENTERS,
  isWarningClass,
  alertFacts,
  mergeOverlapping,
  createAnnouncementLog,
  alertMessage,
  endMessage,
  segmentMessage,
  handoffNote,
  briefingMessage,
  HANDOFF_LINES,
  fillerMessage,
  cameraReactMessage,
} from "./policy.mjs";
import { createScenePolicy, decideScene } from "./scene-policy.mjs";
import { createSilenceTracker, eligibleFillers, pickFiller, fillerContent, silenceThreshold, FILLER_DEFAULTS } from "./fillers.mjs";
import { createFifo } from "./queue.mjs";
import { STATE_VERSION } from "./state-store.mjs";

export const RUNNER_DEFAULTS = {
  mergeMs: 1500, // alerts arriving within this window are sorted by severity before the first goes out
  queueCap: 20,
  queueTtlMs: 10 * 60_000,
  dedupeTtlMs: 12 * 3600_000,
  pollMs: 1000,
  handbackMs: 20_000, // Cheif keeps the air this long after the last warning work
  galeSegmentMs: 60_000, // a new segment cue for Gale this long after the last one
  turnTimeoutMs: 120_000, // a Cheif turn that never settles is given up on
  meteorologistAskMs: 10 * 60_000, // how often Gale's meteorologist is asked for a radar briefing
  replayRewindMs: 10 * 60_000, // a replay whose sync clock is this far behind the saved state started over
  handback: true,
  segments: true,
  // No dead air (lib/show-runner/fillers.mjs): a grounded filler cue when the air is silent this long.
  fillers: true,
  severeSilenceMs: FILLER_DEFAULTS.severeSilenceMs, // while a warning is in effect
  quietSilenceMs: FILLER_DEFAULTS.quietSilenceMs, // otherwise
  fillerStopHoldMs: FILLER_DEFAULTS.stopHoldMs, // no filler this long after the operator's voice.stop
  nextRiskEveryMs: 30 * 60_000, // how often SPC's next risk day is read (live only)
  cameraReactTtlMs: 2 * 60_000, // a camera reaction not delivered by then is dropped (the cut is old news)
  // Scene policy (lib/show-runner/scene-policy.mjs)
  scenePolicy: "on", // "on" | "off" (SCENE_POLICY)
  sceneMinSeconds: 20, // SCENE_MIN_SECONDS: at most one switch this often (a new warning skips it)
  sceneEvalMs: 2000, // how often the policy looks at the alerts (hub calls: recap, then program/scene only when needed)
};

const GALE_TOPICS = ["recap", "outlook", "watches", "radar", "discussions"];

/**
 * @param {{
 *   eve: Record<"cheif" | "gale", { send: (m: string, o?: any) => Promise<any>, poll: () => Promise<any>, isIdle: () => boolean, status: () => any }>,
 *   switchOnAir: (speaker: "cheif" | "gale") => Promise<{ ok: boolean, error?: string, onAir?: string | null }>,
 *   hub?: (command: string, args?: any, o?: { admin?: boolean }) => Promise<{ ok: boolean, status: number, body: any }>,
 *   meteorologists?: Partial<Record<"cheif" | "gale", { send: (m: string, o?: any) => Promise<any> }>>,
 *   now?: () => number,
 *   log?: (m: string) => void,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (t: any) => void,
 *   mergeMs?: number, queueCap?: number, queueTtlMs?: number, dedupeTtlMs?: number,
 *   handbackMs?: number, galeSegmentMs?: number, turnTimeoutMs?: number, handback?: boolean, segments?: boolean,
 *   store?: { load: () => any, save: (data: any) => boolean }, // the state file (lib/show-runner/state-store.mjs); none: memory only
 * }} o
 */
export function createShowRunner(o) {
  const cfg = { ...RUNNER_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
  const { eve, switchOnAir } = cfg;
  const hub = cfg.hub ?? (async () => ({ ok: false, status: 503, body: { error: "no hub" } }));
  const mets = cfg.meteorologists ?? {};
  const now = cfg.now ?? (() => Date.now());
  const log = cfg.log ?? (() => {});
  const setTimer = cfg.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = cfg.clearTimer ?? ((t) => clearTimeout(t));

  let onAir = "cheif"; // the hub's default until the hub says otherwise
  let frozen = false;
  // What was announced and which ends were handled, per mode, so a replay
  // never mutes (or unlocks) a live alert and the other way round. Saved to
  // the state file after every change and reloaded at start (docs/SHOW-RUNNER.md, Restarts).
  /** mode -> { announced, endsSeen: Map<endKey, at>, lastSyncAt } */
  const modes = new Map();
  const modeOf = (evt) => (evt?.mode === "replay" ? "replay" : "live");
  function modeState(m) {
    let st = modes.get(m);
    if (!st) {
      st = { announced: createAnnouncementLog({ ttlMs: cfg.dedupeTtlMs, now }), endsSeen: new Map(), lastSyncAt: null };
      modes.set(m, st);
    }
    return st;
  }
  function pruneEnds(st) {
    for (const [k, t] of st.endsSeen) if (now() - t > cfg.dedupeTtlMs) st.endsSeen.delete(k);
  }
  function noteSyncTime(st, evt) {
    const t = Date.parse(evt?.at ?? "");
    if (Number.isFinite(t) && (st.lastSyncAt == null || t > st.lastSyncAt)) st.lastSyncAt = t;
  }
  function persist() {
    if (!cfg.store) return;
    const out = { version: STATE_VERSION, savedAt: new Date(now()).toISOString(), modes: {} };
    for (const [m, st] of modes) {
      pruneEnds(st);
      out.modes[m] = { announced: st.announced.snapshot(), endsSeen: [...st.endsSeen], lastSyncAt: st.lastSyncAt };
    }
    cfg.store.save(out);
  }
  function restoreState() {
    const saved = cfg.store?.load?.();
    if (!saved || saved.version !== STATE_VERSION || !saved.modes) return null;
    const summary = {};
    for (const m of ["live", "replay"]) {
      const x = saved.modes[m];
      if (!x) continue;
      const st = modeState(m);
      st.announced.restore(x.announced);
      for (const [k, t] of Array.isArray(x.endsSeen) ? x.endsSeen : []) if (typeof k === "string" && Number.isFinite(t) && now() - t <= cfg.dedupeTtlMs) st.endsSeen.set(k, t);
      st.lastSyncAt = Number.isFinite(x.lastSyncAt) ? x.lastSyncAt : null;
      summary[m] = { announced: st.announced.announcedKeys().length, endsSeen: st.endsSeen.size };
    }
    return summary;
  }
  const restored = restoreState();
  if (restored) log(`[runner] state restored: ${Object.entries(restored).map(([m, x]) => `${m} ${x.announced} announced, ${x.endsSeen} ends handled`).join("; ") || "empty"}`);
  const queue = createFifo({
    cap: cfg.queueCap,
    ttlMs: cfg.queueTtlMs,
    now,
    onExpire: (it) => {
      log(`[runner] expired before ${it.target} was free: ${it.label}`);
      record({ kind: "expired", target: it.target, label: it.label });
    },
  });
  /** Cheif's warning queue, most severe first. */
  let cheifQueue = [];
  let cheifSeq = 0;
  /** The warning item Cheif is working on: { item, sentAt, attempts } */
  let inFlight = null;
  /** Lines Cheif queued, by alert id and key: [{ at, alertId, alertKey }] */
  const cheifLines = [];
  let lastCheifWork = 0;
  let lastGaleCue = 0;
  let galeTopic = 0;
  let lastMetAsk = -Infinity;
  /** latest briefing per presenter */
  const latestBriefing = {};
  /** @type {{ evt: any, facts: any }[]} */
  let batch = [];
  let batchTimer = null;
  let busySending = Promise.resolve();
  /** history of what the runner did (tests and /status) */
  const history = [];
  /** No dead air: the hub's voice events, and the last message each presenter got. */
  const silence = createSilenceTracker({ now });
  const lastSentTo = { cheif: now(), gale: now() };
  const fillerHistory = [];
  let nextRiskCache = { at: -Infinity, value: null };
  let voiceOffLogged = false;

  function record(entry) {
    if (entry.kind === "sent" && entry.ok && (entry.target === "cheif" || entry.target === "gale")) lastSentTo[entry.target] = now();
    history.push({ at: new Date(now()).toISOString(), ...entry });
    if (history.length > 1000) history.splice(0, history.length - 1000);
  }

  // Serialise everything that sends, so ordering is exactly as decided.
  function serial(fn) {
    const p = busySending.then(fn, fn);
    busySending = p.catch(() => {});
    return p;
  }

  let keySeq = 0;
  function key(kind) {
    return `runner-${kind}-${now()}-${++keySeq}`;
  }

  // ---------------------------------------------------------------- events

  function onAlertEvent(evt) {
    if (!evt) return;
    if (typeof evt.type === "string" && evt.type.startsWith("voice.")) silence.onEvent(evt);
    if (evt.type === "camera.cut") return onCameraCut(evt);
    if (evt.type === "voice.queued") {
      if (evt.speaker === "cheif" && (evt.alertId || evt.alertKey)) cheifLines.push({ at: now(), alertId: evt.alertId ?? null, alertKey: evt.alertKey ?? null });
      // A wrap-up line names several alerts: each one counts as read.
      if (evt.speaker === "cheif" && Array.isArray(evt.alertIds)) for (const id of evt.alertIds) if (id && id !== evt.alertId) cheifLines.push({ at: now(), alertId: id, alertKey: null });
      if (cheifLines.length > 500) cheifLines.splice(0, cheifLines.length - 500);
      return;
    }
    if (evt.type === "alert.end") return onAlertEnd(evt);
    if (evt.type !== "alert.new" && evt.type !== "alert.update") return;
    const st = modeState(modeOf(evt));
    noteSyncTime(st, evt);
    const d = st.announced.consider(evt);
    if (!d.announce) {
      if (d.reason !== "update-unchanged" && d.reason !== "update-of-unannounced" && d.reason !== "segment-added") log(`[runner] skip ${evt.event} ${evt.id}: ${d.reason}`);
      record({ kind: "skipped", id: evt.id, reason: d.reason });
      persist();
      return;
    }
    st.announced.remember(evt);
    persist();
    const facts = alertFacts(evt);
    if (evt.type === "alert.update") facts.kind = "update";
    if (d.changes && Object.keys(d.changes).length) facts.changes = d.changes;
    batch.push({ evt, facts });
    if (!batchTimer) batchTimer = setTimer(() => void flushBatch(), cfg.mergeMs);
  }

  function onAlertEnd(evt) {
    if (!evt.key || evt.reason === "dropped") return;
    const st = modeState(modeOf(evt));
    noteSyncTime(st, evt);
    const endKey = `${evt.id}|${evt.endedBy ?? ""}|${evt.kind}`;
    if (st.endsSeen.has(endKey)) return; // the same end again (a replay loop, a reconnect, a restart)
    st.endsSeen.set(endKey, now());
    pruneEnds(st);
    persist();
    if (!st.announced.wasAnnounced(evt.key)) {
      log(`[runner] skip end ${evt.kind} ${evt.event} ${evt.key}: never announced`);
      record({ kind: "skipped-end", id: evt.id, reason: "not-announced" });
      return;
    }
    if (isWarningClass(evt)) {
      // A warning that ended before Cheif read it: say it ended, never read it as active.
      const pending = cheifQueue.find((x) => x.key === evt.key && x.type === "warning");
      const neverRead = !!pending && pending.facts?.kind !== "update";
      cheifQueue = cheifQueue.filter((x) => !(x.key === evt.key && x.type === "warning"));
      pushCheif({ type: "end", key: evt.key, rank: 1000 + (evt.factSheet?.rank ?? 500), evt, neverRead, label: `${evt.kind} ${evt.event}` });
      void pumpCheif();
      return;
    }
    const r = queue.push({ type: "alert-end", target: "on-air", evt, mode: evt.mode, label: `${evt.kind} ${evt.event}` });
    if (!r.ok) record({ kind: "dropped", reason: r.error, label: evt.event });
    void pump();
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
    // Every warning gets its own message and its own line: no merging.
    for (const x of warn) {
      pushCheif({ type: "warning", key: x.evt.key ?? `id:${x.evt.id}`, rank: x.evt.factSheet?.rank ?? rankFallback(x.evt), evt: x.evt, facts: x.facts, mode, label: x.facts.emergencyLabel ?? x.facts.event });
    }
    if (warn.length) jobs.push(pumpCheif());
    for (const x of warn) askCameraScout(x.evt, mode);
    if (routine.length) {
      const alerts = mergeOverlapping(routine.map((x) => ({ facts: x.facts, key: x.evt.key })));
      const label = alerts.map((a) => a.event).join(", ");
      const r = queue.push({ type: "alert", target: "on-air", alerts, mode, label, sheets: routine.map((x) => x.evt.factSheet).filter(Boolean) });
      if (!r.ok) {
        log(`[runner] routine alert not queued (${r.error}): ${label}`);
        record({ kind: "dropped", reason: r.error, label });
      }
      jobs.push(pump());
    }
    return Promise.all(jobs);
  }

  /** Warnings camera-scout was already asked about (once per warning). */
  const cameraAsked = new Map();
  let lastScoutAsk = null;

  /**
   * Ask camera-scout (once per warning) for licence-checked public cameras
   * near it. Never blocks Cheif's queue; skipped while camera auto-approval
   * is off. In replay the message says the cameras are live now.
   */
  function askCameraScout(evt, mode) {
    const scout = cfg.cameraScout;
    if (!scout) return;
    if (cfg.camerasAuto && !cfg.camerasAuto()) return;
    const k = evt.key ?? `id:${evt.id}`;
    const t = now();
    for (const [kk, at] of cameraAsked) if (t - at > cfg.dedupeTtlMs) cameraAsked.delete(kk);
    if (cameraAsked.has(k)) return;
    cameraAsked.set(k, t);
    lastScoutAsk = { key: evt.key ?? evt.id ?? null, at: t };
    const text = cameraScoutMessage(evt, mode);
    void Promise.resolve(scout.send(text, { turnPolicy: "queue", idempotencyKey: key("camera-scout") }))
      .then((sent) => {
        record({ kind: "sent", target: "camera-scout", turnPolicy: "queue", label: `cameras: ${evt.event}`, ok: !!sent?.ok, error: sent?.error, message: text });
        if (!sent?.ok) log(`[runner] camera-scout not reached (${sent?.error ?? "error"}) for ${evt.event}`);
      })
      .catch((e) => log(`[runner] camera-scout not reached (${e?.message ?? e}) for ${evt.event}`));
  }

  function rankFallback(evt) {
    if (evt.emergencyLabel) return 0;
    if (evt.event === "Tornado Warning") return 130;
    if (/Severe Thunderstorm Warning|Flash Flood Warning/.test(evt.event ?? "")) return 131;
    return 300;
  }

  /** Add to Cheif's queue, replacing an older undelivered item about the same event; keep it most severe first. */
  function pushCheif(item) {
    if (item.type === "warning") {
      const old = cheifQueue.find((x) => x.key === item.key && x.type === "warning");
      if (old) {
        // Newer facts replace older ones that were never read; a new warning stays new.
        if (old.facts?.kind !== "update" && item.facts) item.facts = { ...item.facts, kind: old.facts.kind };
        cheifQueue = cheifQueue.filter((x) => x !== old);
        record({ kind: "replaced-queued", key: item.key, label: item.label });
      }
    }
    item.seq = ++cheifSeq;
    item.enqueuedAt = now();
    cheifQueue.push(item);
    cheifQueue.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
  }

  // ---------------------------------------------------------------- Cheif

  async function freshSheet(id, fallback) {
    if (!id) return fallback ?? null;
    const r = await hub("alerts.fact", { id }).catch(() => null);
    if (r?.ok && r.body?.factSheet) return { ...r.body.factSheet, latestId: r.body.latestId, state: r.body.state };
    return fallback ?? null;
  }

  /** Hand the air to Cheif, with Gale's short spoken handoff first. */
  async function takeAirForCheif(kind, label, mode = "live") {
    if (onAir === "cheif") return null;
    const from = onAir;
    let said = null;
    if (from === "gale") {
      const text = HANDOFF_LINES[kind] ?? HANDOFF_LINES.warning;
      const s = await hub("voice.speak", { speaker: "gale", text, handoff: true }, { admin: true }).catch(() => null);
      if (s?.ok) said = text;
      record({ kind: "handoff-line", speaker: "gale", text, ok: !!s?.ok, error: s?.body?.error ?? null });
    }
    const r = await switchOnAir("cheif");
    if (r.ok) {
      onAir = "cheif";
      log(`[runner] handoff: on-air ${from ?? "nobody"} -> cheif for ${label}${said ? ` (Gale said: "${said}")` : ""}`);
      record({ kind: "handoff", from, to: "cheif", label, said });
      if (from && PRESENTERS.includes(from)) {
        const note = handoffNote({ from, to: "cheif", alerts: [{ event: label }], mode, said });
        const n = await eve[from].send(note, { turnPolicy: "steer", idempotencyKey: key("handoff") });
        record({ kind: "sent", target: from, turnPolicy: "steer", label: "handoff note", ok: n.ok, error: n.error, message: note });
      }
      return { from, to: "cheif" };
    }
    log(`[runner] could not switch on-air to Cheif (${r.error}); Cheif is told who is on air`);
    record({ kind: "handoff-failed", from, error: r.error, label });
    return null;
  }

  /** Deliver the most severe waiting item to Cheif when Cheif is free. */
  function pumpCheif() {
    return serial(async () => {
      if (frozen) {
        if (cheifQueue.length) {
          for (const it of cheifQueue) record({ kind: "suppressed-frozen", label: it.label });
          log(`[runner] frozen by the operator: not waking Cheif for ${cheifQueue.map((x) => x.label).join(", ")}`);
          cheifQueue = [];
        }
        return;
      }
      if (inFlight || !cheifQueue.length || !eve.cheif.isIdle()) return;
      const item = cheifQueue.shift();
      const handoff = await takeAirForCheif(item.type === "end" ? "end" : item.type === "briefing" ? "briefing" : item.facts?.kind === "update" ? "update" : "warning", item.label, item.mode ?? item.evt?.mode ?? "live");
      const text = await messageFor(item, { handoff });
      const sent = await eve.cheif.send(text, { turnPolicy: "steer", idempotencyKey: key(item.type) });
      record({ kind: "sent", target: "cheif", turnPolicy: "steer", label: item.label, itemType: item.type, key: item.key ?? null, ok: sent.ok, error: sent.error, message: text });
      if (!sent.ok) {
        log(`[runner] Cheif not reached (${sent.error}) for ${item.label}; kept`);
        cheifQueue.unshift(item);
        return;
      }
      inFlight = { item, sentAt: now(), attempts: 1 };
      lastCheifWork = now();
    });
  }

  async function messageFor(item, { handoff = null, reminder = false } = {}) {
    if (item.type === "warning") {
      const sheet = await freshSheet(item.evt.id, item.evt.factSheet);
      return alertMessage({ alerts: [item.facts], mode: item.mode, warning: true, onAir, handoff, factSheet: sheet, reminder });
    }
    if (item.type === "end") {
      const sheet = await freshSheet(item.evt.id, item.evt.factSheet);
      return endMessage({ evt: item.evt, factSheet: sheet, onAir, handoff, neverRead: item.neverRead, reminder });
    }
    return briefingMessage({ ...item.briefing, priority: "urgent", warning: true, onAir, handoff });
  }

  /** Did Cheif queue a line about this item since it was sent? */
  function covered(item, since) {
    const ids = new Set([item.evt?.id, item.evt?.endedBy, item.facts?.ids, ...(item.facts?.ids ?? [])].flat().filter(Boolean));
    return cheifLines.some((l) => l.at >= since && ((l.alertId && ids.has(l.alertId)) || (l.alertKey && l.alertKey === item.key)));
  }

  /** Cheif's turn for the in-flight item ended (or timed out): check it got its line. */
  function settleInFlight() {
    return serial(async () => {
      if (!inFlight) return;
      const timedOut = now() - inFlight.sentAt > cfg.turnTimeoutMs;
      if (!eve.cheif.isIdle() && !timedOut) return;
      const { item } = inFlight;
      if (item.type === "briefing" || covered(item, inFlight.firstSentAt ?? inFlight.sentAt)) {
        record({ kind: "covered", label: item.label, key: item.key ?? null });
      } else if (inFlight.attempts < 2 && !frozen) {
        const text = await messageFor(item, { reminder: true });
        const sent = await eve.cheif.send(text, { turnPolicy: "steer", idempotencyKey: key("reminder") });
        record({ kind: "sent", target: "cheif", turnPolicy: "steer", label: `reminder: ${item.label}`, itemType: item.type, ok: sent.ok, error: sent.error, message: text });
        log(`[runner] Cheif's turn ended without a line for ${item.label}; reminded once`);
        inFlight = { item, sentAt: now(), firstSentAt: inFlight.firstSentAt ?? inFlight.sentAt, attempts: 2 };
        lastCheifWork = now();
        return;
      } else if (!frozen) {
        const id = item.evt?.id;
        const r = await hub("voice.template", { alertId: id, speaker: "cheif", reason: "no line after a reminder" }).catch(() => null);
        log(`[runner] no line for ${item.label} after a reminder: template read ${r?.ok ? "queued" : `failed (${r?.body?.error ?? r?.status})`}`);
        record({ kind: "template", label: item.label, key: item.key ?? null, ok: !!r?.ok, error: r?.body?.error ?? null, text: r?.body?.spokenText ?? null });
      }
      inFlight = null;
      lastCheifWork = now();
    });
  }

  // ---------------------------------------------------------------- queue

  function resolveTarget(it) {
    return it.target === "on-air" ? onAir : it.target;
  }

  /** Deliver queued items to presenters that are idle, in arrival order. Cheif's warning work comes first. */
  function pump() {
    return serial(async () => {
      if (frozen) return;
      const busy = new Set();
      if (inFlight || cheifQueue.length) busy.add("cheif");
      for (;;) {
        const warningWork = !!inFlight || cheifQueue.length > 0 || batch.length > 0;
        const it = queue.takeFirst((x) => {
          // A camera reaction waits for every warning to be read (warnings first).
          if (x.type === "camera-react" && warningWork) return false;
          const t = resolveTarget(x);
          return !!t && !busy.has(t) && eve[t].isIdle();
        });
        if (!it) return;
        const target = resolveTarget(it);
        let text;
        if (it.type === "alert") {
          const sheet = it.sheets?.length === 1 ? await freshSheet(it.sheets[0].id, it.sheets[0]) : null;
          text = alertMessage({ alerts: it.alerts, mode: it.mode, warning: false, onAir, factSheet: sheet });
        } else if (it.type === "alert-end") text = endMessage({ evt: it.evt, factSheet: await freshSheet(it.evt.id, it.evt.factSheet), onAir });
        else if (it.type === "segment") text = it.text;
        else if (it.type === "camera-react") {
          if (now() - it.enqueuedAt > cfg.cameraReactTtlMs) {
            log(`[runner] camera reaction dropped (the cut is ${Math.round((now() - it.enqueuedAt) / 1000)} s old): ${it.label}`);
            record({ kind: "expired", target, label: it.label });
            continue;
          }
          text = cameraReactMessage({ entries: it.entries, via: it.via, onAir: target, mode: it.mode });
          // The speak guard learns the camera's place name and credit (they are in no fact sheet).
          await hub("guard.context", { text: it.entries.map((e) => `Camera: ${e.place}. Credit: ${e.credit}.`).join(" "), source: "camera queue", speaker: target }).catch(() => null);
        }
        else text = briefingMessage({ ...it.briefing, priority: "queued", onAir });
        const sent = await eve[target].send(text, { turnPolicy: "queue", idempotencyKey: key("queued") });
        record({ kind: "sent", target, turnPolicy: "queue", label: it.label, itemType: it.type, ok: sent.ok, error: sent.error, message: text });
        if (!sent.ok) {
          log(`[runner] ${target} not reached (${sent.error}); keeping ${it.label} queued`);
          queue.unshift(it);
          return;
        }
        if (target === "gale") lastGaleCue = now();
        busy.add(target); // one queued item per presenter until it is idle again
      }
    });
  }

  // ---------------------------------------------------------------- Gale

  async function voiceBusy(speaker) {
    const r = await hub("voice.status", {}).catch(() => null);
    if (!r?.ok) return false;
    const b = r.body ?? {};
    return (b.current?.speaker === speaker) || (b.queue ?? []).some((q) => q.speaker === speaker);
  }

  /** Cheif's queue is empty: the air goes back to Gale with a short line. */
  function maybeHandback() {
    return serial(async () => {
      if (!cfg.handback || frozen || onAir !== "cheif" || inFlight || cheifQueue.length || batch.length) return;
      if (!eve.cheif.isIdle() || now() - lastCheifWork < cfg.handbackMs) return;
      if (queue.list().some((x) => resolveTarget(x) === "cheif")) return;
      if (lastCheifWork === 0) return; // nothing happened yet: the operator decides who opens the show
      if (await voiceBusy("cheif")) return;
      await doHandback("handback");
    });
  }

  /** Cheif's line, the air to Gale, and Gale's recap cue. Callers check that Cheif is free. */
  async function doHandback(why) {
    {
      const text = HANDOFF_LINES.handback;
      const s = await hub("voice.speak", { speaker: "cheif", text }).catch(() => null);
      record({ kind: "handback-line", speaker: "cheif", text, ok: !!s?.ok, error: s?.body?.error ?? null });
      const r = await switchOnAir("gale");
      if (!r.ok) {
        record({ kind: "handback-failed", error: r.error });
        lastCheifWork = now();
        return;
      }
      onAir = "gale";
      log(`[runner] handback${why === "filler" ? " (filler: the air was quiet)" : ""}: on-air cheif -> gale (Cheif said: "${text}")`);
      record({ kind: "handoff", from: "cheif", to: "gale", label: "handback", said: s?.ok ? text : null });
      await askMeteorologist();
      const recap = await recapFor();
      const msg = segmentMessage({ topic: recap?.recentlyEnded?.length ? "ended" : "recap", mode: recap?.mode, recap, handback: true });
      const sent = await eve.gale.send(msg, { turnPolicy: "queue", idempotencyKey: key("handback") });
      record({ kind: "sent", target: "gale", turnPolicy: "queue", label: "handback cue", ok: sent.ok, error: sent.error, message: msg });
      lastGaleCue = now();
    }
  }

  async function recapFor() {
    const r = await hub("alerts.recap", { endedWithinMinutes: 30 }).catch(() => null);
    if (!r?.ok) return null;
    const { ok, command, ...rest } = r.body;
    return rest;
  }

  /** Ask Gale's meteorologist for a radar briefing (at most every meteorologistAskMs). */
  async function askMeteorologist() {
    const met = mets.gale;
    if (!met || now() - lastMetAsk < cfg.meteorologistAskMs) return;
    lastMetAsk = now();
    const text =
      "[Show runner] Gale is on air between warnings. Look at the radar view on air (view_radar, view southeast) and send Gale a queued briefing with brief_presenter (priority queued) that says what the radar shows: where the strongest storms are and which way they move, and which alerts are in effect (nws_active_alerts), facts only from your tools. Never say there are no alerts while nws_active_alerts lists any. If this is a REPLAY rehearsal, say so.";
    const r = await met.send(text, { turnPolicy: "queue", idempotencyKey: key("met") }).catch((e) => ({ ok: false, error: String(e) }));
    record({ kind: "sent", target: "gale-meteorologist", label: "radar briefing ask", ok: !!r?.ok, error: r?.error ?? null, message: text });
  }

  /** Gale is on air and free: cue the next segment. */
  function maybeGaleSegment() {
    return serial(async () => {
      if (!cfg.segments || frozen || onAir !== "gale" || !eve.gale.isIdle()) return;
      if (now() - lastGaleCue < cfg.galeSegmentMs) return;
      if (queue.list().some((x) => resolveTarget(x) === "gale")) return;
      if (await voiceBusy("gale")) return;
      const recap = await recapFor();
      const hasWatch = (recap?.active ?? []).some((a) => /Watch$/.test(a.event));
      let topic = GALE_TOPICS[galeTopic++ % GALE_TOPICS.length];
      if (topic === "watches" && !hasWatch) topic = GALE_TOPICS[galeTopic++ % GALE_TOPICS.length];
      if (topic === "radar") await askMeteorologist();
      const msg = segmentMessage({ topic, mode: recap?.mode, recap });
      const sent = await eve.gale.send(msg, { turnPolicy: "queue", idempotencyKey: key("segment") });
      record({ kind: "sent", target: "gale", turnPolicy: "queue", label: `segment: ${topic}`, ok: sent.ok, error: sent.error, message: msg });
      lastGaleCue = now();
      if (sent.ok) galeSegmentNow = { topic, at: now() };
    });
  }

  /**
   * Line the saved state up with the hub after a (re)start or reconnect. The
   * hub's alerts.recap gives its mode, sync clock and the alerts it holds.
   * - A warning active on the hub whose key the state shows as announced
   *   stays announced: its updates and its end reach Cheif as usual, and it is
   *   never read again as new.
   * - A warning active on the hub that the state does not show is NOT treated
   *   as announced (nothing proves it was read): it is never read as new
   *   either (the sync sends no alert.new for alerts already in effect), and
   *   its end is skipped as before. Reported in history and the log.
   * - A replay whose sync clock is well behind the saved replay state started
   *   over: the saved replay state is dropped so the rehearsal is read again.
   *   Live state is never dropped here.
   */
  async function reconcile() {
    const r = await hub("alerts.recap", { endedWithinMinutes: 240 }).catch(() => null);
    if (!r?.ok || !r.body) {
      log(`[runner] reconcile: hub alerts.recap not available (${r?.body?.error ?? r?.status ?? "no answer"}); keeping the saved state as it is`);
      return { ok: false };
    }
    const b = r.body;
    const mode = b.mode === "replay" ? "replay" : "live";
    const st = modeState(mode);
    const clock = Date.parse(b.syncClock ?? "");
    let rewound = false;
    if (mode === "replay" && st.lastSyncAt != null && Number.isFinite(clock) && clock < st.lastSyncAt - cfg.replayRewindMs) {
      st.announced.clear();
      st.endsSeen.clear();
      st.lastSyncAt = clock;
      rewound = true;
      log("[runner] reconcile: the replay started over (sync clock behind the saved state); saved replay state dropped");
    }
    const isWarn = (a) => /Warning$|Emergency$/.test(a?.event ?? "");
    const active = (b.active ?? []).filter(isWarn);
    const announcedOnHub = active.filter((a) => a.key && st.announced.wasAnnounced(a.key)).map((a) => a.key);
    const notInState = active.filter((a) => !a.key || !st.announced.wasAnnounced(a.key)).map((a) => a.key ?? a.id);
    record({ kind: "reconciled", mode, rewound, announced: announcedOnHub, notInState });
    log(`[runner] reconcile (${mode}): ${announcedOnHub.length} active warning(s) announced before the restart${notInState.length ? `; ${notInState.length} active warning(s) not in the saved state (not treated as read): ${notInState.join(", ")}` : ""}`);
    persist();
    return { ok: true, mode, rewound, announced: announcedOnHub, notInState };
  }

  // ---------------------------------------------------------------- scene policy

  // The program scene follows the alerts (lib/show-runner/scene-policy.mjs):
  // looked at every few seconds, at once when Cheif starts a new warning;
  // never while the operator has frozen Agent Mode; never over a scene a
  // presenter or the operator chose until the alerts change.
  const scenes = cfg.scenePolicy === "off" || cfg.scenePolicy === false ? null : createScenePolicy({ minSeconds: cfg.sceneMinSeconds, evalMs: cfg.sceneEvalMs, now });
  let sceneBusy = false;
  /** Gale's current segment topic (outlook, discussions, ...) and when it was cued. */
  let galeSegmentNow = null;

  async function maybeScene() {
    if (!scenes || frozen || sceneBusy) return null;
    const warningItem = inFlight?.item?.type === "warning" ? inFlight.item : null;
    const warningKey = warningItem ? warningItem.key ?? warningItem.label : null;
    if (!scenes.due(warningKey)) return null;
    sceneBusy = true;
    try {
      const recap = await recapFor();
      if (!recap) return null; // no alert picture: leave the scene alone
      const cheifWarningWork = !!inFlight || cheifQueue.some((x) => x.type === "warning" || x.type === "end");
      const galeTopic = onAir === "gale" && galeSegmentNow && now() - galeSegmentNow.at < cfg.galeSegmentMs ? galeSegmentNow.topic : null;
      // Only read the program scene when the alerts call for one.
      const want = decideScene({ recap, warningStarted: warningKey != null, cheifWarningWork, onAir, galeTopic });
      if (!want.scene) {
        scenes.evaluate({ recap, warningKey: null, cheifWarningWork, onAir, galeTopic, program: null });
        return null;
      }
      const prog = await hub("obs.program", {}).catch(() => null);
      if (!prog?.ok) return null; // OBS not connected / hub down: nothing to switch
      const program = prog.body?.scene ?? null;
      const d = scenes.evaluate({ recap, warningKey, cheifWarningWork, onAir, galeTopic, program });
      if (!d.scene) return d;
      const r = await hub("obs.scene", { name: d.scene }).catch(() => null);
      scenes.switched(d.scene, !!r?.ok);
      record({ kind: "scene", scene: d.scene, from: program, reason: d.reason, ok: !!r?.ok, error: r?.ok ? null : r?.body?.error ?? r?.status ?? "hub error" });
      log(r?.ok ? `[runner] scene ${program ?? "?"} -> ${d.scene} (${d.reason})` : `[runner] scene ${d.scene} refused (${r?.status ?? "no answer"} ${r?.body?.error ?? ""}); next try in ${Math.round(scenes.minMs / 1000)} s`);
      return d;
    } finally {
      sceneBusy = false;
    }
  }

  /** Poll each presenter's session, then deliver what can go. Called on an interval. */
  async function tick() {
    await Promise.all(PRESENTERS.map((p) => eve[p].poll().catch(() => null)));
    if (inFlight) await settleInFlight();
    if (cheifQueue.length) await pumpCheif();
    if (queue.size()) await pump();
    await maybeHandback();
    await maybeGaleSegment();
    await maybeFiller();
    await maybeScene().catch((e) => log(`[runner] scene policy error: ${e?.message ?? e}`));
  }

  // ---------------------------------------------------------------- no dead air

  async function nextRiskNow(mode) {
    if (mode === "replay" || !cfg.nextRisk) return null; // replay: only the replay's data
    if (now() - nextRiskCache.at < cfg.nextRiskEveryMs) return nextRiskCache.value;
    nextRiskCache = { at: now(), value: null };
    const v = await Promise.resolve(cfg.nextRisk()).catch(() => null);
    nextRiskCache = { at: now(), value: v && typeof v === "object" ? v : null };
    return nextRiskCache.value;
  }

  /**
   * The air has been silent past the threshold: cue the presenter on air with
   * one grounded filler. Warnings first: never while Cheif has warning work,
   * a merge batch is open, or the presenter has a queued item; always with
   * turnPolicy "queue". Never while the voice is off or after the operator's
   * voice.stop (for fillerStopHoldMs, or until a line plays again).
   */
  function maybeFiller() {
    return serial(async () => {
      if (!cfg.fillers || frozen || !onAir || !PRESENTERS.includes(onAir)) return;
      if (inFlight || cheifQueue.length || batch.length) return;
      if (queue.list().some((x) => resolveTarget(x) === onAir)) return;
      if (!eve[onAir].isIdle()) return;
      const stopped = silence.stoppedAt();
      if (stopped != null && now() - stopped < cfg.fillerStopHoldMs) return;
      const quiet = silence.silenceMs();
      const minThreshold = Math.min(cfg.severeSilenceMs, cfg.quietSilenceMs);
      if (quiet < minThreshold || now() - lastSentTo[onAir] < minThreshold) return;
      const vs = await hub("voice.status", {}).catch(() => null);
      if (!vs?.ok) return; // cannot see the voice: say nothing rather than talk over it
      const mode0 = vs.body?.mode ?? silence.mode();
      if (mode0 === "off") {
        if (!voiceOffLogged) log("[runner] fillers paused: VOICE_MODE is off");
        voiceOffLogged = true;
        return;
      }
      voiceOffLogged = false;
      if (vs.body?.current || (vs.body?.queue ?? []).length) return;
      const recap = await recapFor();
      if (!recap) return; // no data to ground a filler in
      const threshold = silenceThreshold(recap, cfg);
      if (quiet < threshold || now() - lastSentTo[onAir] < threshold) return;
      const mode = recap.mode === "replay" ? "replay" : "live";
      const nextRisk = await nextRiskNow(mode);
      const type = pickFiller(eligibleFillers({ onAir, recap, nextRisk, mode, galeAvailable: cfg.handback }), fillerHistory);
      if (!type) return;
      fillerHistory.push(type);
      if (fillerHistory.length > 50) fillerHistory.splice(0, fillerHistory.length - 50);
      const secs = Math.round(quiet / 1000);
      const thr = Math.round(threshold / 1000);
      log(`[runner] filler ${type} -> ${onAir} after ${secs} s of silence (threshold ${thr} s, ${mode})`);
      record({ kind: "filler", filler: type, target: onAir, silenceSeconds: secs, thresholdSeconds: thr, mode });
      if (type === "handoff") {
        if (await voiceBusy("cheif")) return;
        await doHandback("filler");
        return;
      }
      const { data, cue } = fillerContent(type, { onAir, recap, nextRisk, mode });
      const msg = fillerMessage({ type, onAir, mode, silenceSeconds: secs, thresholdSeconds: thr, data, cue });
      const target = onAir;
      const sent = await eve[target].send(msg, { turnPolicy: "queue", idempotencyKey: key("filler") });
      record({ kind: "sent", target, turnPolicy: "queue", label: `filler: ${type}`, itemType: "filler", ok: sent.ok, error: sent.error, message: msg });
      if (target === "gale") lastGaleCue = now();
    });
  }

  // ---------------------------------------------------------------- camera cut queue

  /** A queued camera went on air (hub camera.cut): the presenter on air reacts, after any warning work. */
  function onCameraCut(evt) {
    if (frozen) return;
    const entries = Array.isArray(evt.entries) ? evt.entries.filter((e) => e && e.sourceId && e.cameraId) : [];
    if (!entries.length) return;
    if (evt.mode === "replay") return; // never in a replay (the hub never queues one there either)
    const label = `camera cut: ${entries.map((e) => e.place ?? `${e.sourceId}/${e.cameraId}`).join(", ")}`;
    const r = queue.push({ type: "camera-react", target: "on-air", entries, via: String(evt.via ?? "camera"), mode: evt.mode ?? "live", label });
    log(`[runner] ${label} (${evt.via}): reaction ${r.ok ? "queued" : `not queued (${r.error})`}`);
    record({ kind: "camera-cut", via: evt.via, ids: entries.map((e) => e.id ?? `${e.sourceId}/${e.cameraId}`), ok: r.ok });
    void pump();
  }

  /** camera-scout's camera_recommend: ask the hub to queue the cameras (it re-checks each one). */
  async function enqueueCameras(cameras, alertId) {
    const list = (Array.isArray(cameras) ? cameras : [])
      .filter((c) => c && typeof c.sourceId === "string" && c.cameraId != null)
      .slice(0, 5)
      .map((c) => ({ sourceId: c.sourceId, cameraId: String(c.cameraId), ...(typeof c.shows === "string" ? { shows: c.shows.slice(0, 200) } : {}), ...(typeof c.frameTime === "string" ? { frameTime: c.frameTime.slice(0, 40) } : {}) }));
    if (!list.length) return null;
    if (cfg.camerasAuto && !cfg.camerasAuto()) return { ok: false, error: "cameras are off" };
    const hint = typeof alertId === "string" ? alertId : lastScoutAsk?.key ?? null;
    const r = await hub("cameras.enqueue", { cameras: list, ...(hint ? { alertId: hint } : {}) }).catch(() => null);
    const added = r?.body?.added ?? [];
    const refused = r?.body?.refused ?? [];
    log(`[runner] camera queue: ${added.length} added${refused.length ? `, ${refused.length} refused` : ""}${r?.ok ? "" : ` (hub: ${r?.body?.error ?? r?.status ?? "no answer"})`}`);
    record({ kind: "camera-enqueue", ok: !!r?.ok, added: added.map((e) => e.id), refused: refused.map((x) => `${x.sourceId}/${x.cameraId}: ${(x.reasons ?? [])[0] ?? ""}`) });
    return r?.ok ? { ok: true, added, refused } : { ok: false, error: r?.body?.error ?? "hub error" };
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
    const target0 = warning ? "cheif" : b.presenter;
    latestBriefing[target0] = { from, text, warning, alertIds, at: new Date(now()).toISOString() };
    // The speak guard learns the places this briefing names.
    void hub("guard.context", { text, source: `briefing from ${from}`, speaker: target0 }).catch(() => null);
    // camera-scout's suggestions also go to the camera cut queue (the hub re-checks each camera).
    let cameraQueueResult = null;
    if (from === "camera-scout" && Array.isArray(b.cameras)) cameraQueueResult = await enqueueCameras(b.cameras, b.alertId);

    if (b.priority === "urgent") {
      if (warning) {
        // In Cheif's queue after the warnings themselves (they are read first).
        const item = { type: "briefing", key: null, rank: 500, briefing, label: `urgent briefing from ${from}` };
        pushCheif(item);
        await pumpCheif();
        const sent = inFlight?.item === item;
        const h = sent ? history.filter((x) => x.kind === "handoff" && x.to === "cheif").at(-1) : null;
        return { ok: true, delivery: sent ? "sent" : "queued-for-cheif", target: "cheif", ...(sent ? { handoff: h && h.label === item.label ? { from: h.from, to: "cheif" } : null } : { position: cheifQueue.indexOf(item) + 1 }) };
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
    if (!r.ok) return { ok: false, status: 429, error: r.error, ...(cameraQueueResult ? { cameraQueue: cameraQueueResult } : {}) };
    void pump();
    return { ok: true, delivery: "queued", target, position: r.position, expiresInSeconds: Math.round(cfg.queueTtlMs / 1000), ...(cameraQueueResult ? { cameraQueue: cameraQueueResult } : {}) };
  }

  return {
    onAlertEvent,
    reconcile,
    flushBatch,
    brief,
    tick,
    pump,
    pumpCheif,
    settleInFlight,
    maybeHandback,
    maybeGaleSegment,
    maybeFiller,
    maybeScene,
    silenceMs: () => silence.silenceMs(),
    latestBriefing: (p) => latestBriefing[p] ?? null,
    setOnAir(s) {
      onAir = s === null || PRESENTERS.includes(s) ? s : onAir;
    },
    setFrozen(f) {
      frozen = !!f;
    },
    status: () => ({
      onAir,
      frozen,
      cheifQueue: cheifQueue.map((x) => ({ type: x.type, label: x.label, rank: x.rank })),
      inFlight: inFlight ? { label: inFlight.item.label, attempts: inFlight.attempts, sentAt: new Date(inFlight.sentAt).toISOString() } : null,
      queued: queue.list().map(({ type, target, label, enqueuedAt }) => ({ type, target, label, enqueuedAt: new Date(enqueuedAt).toISOString() })),
      presenters: Object.fromEntries(PRESENTERS.map((p) => [p, eve[p].status()])),
      fillers: { on: !!cfg.fillers, silenceSeconds: Math.round(silence.silenceMs() / 1000), severeSeconds: Math.round(cfg.severeSilenceMs / 1000), quietSeconds: Math.round(cfg.quietSilenceMs / 1000), recent: fillerHistory.slice(-5) },
      announced: [...modes.values()].reduce((n, st) => n + st.announced.size(), 0),
      announcedByMode: Object.fromEntries([...modes].map(([m, st]) => [m, st.announced.announcedKeys().length])),
    }),
    history: () => history.slice(),
    idle: () => busySending,
  };
}

/**
 * The show runner's ask to camera-scout for one warning.
 * @param {{ event?: string, emergencyLabel?: string, place?: string, areas?: string[], id?: string, untilLabel?: string }} evt
 * @param {"live" | "replay"} mode
 */
export function cameraScoutMessage(evt, mode) {
  const name = evt.emergencyLabel ?? evt.event ?? "warning";
  const where = evt.place || (evt.areas ?? []).slice(0, 4).join("; ") || "the warned area";
  const lines = [
    `[Show runner] New ${name} for ${where}${evt.untilLabel ? `, ${evt.untilLabel}` : ""} (NWS alert id ${evt.id ?? "unknown"}).`,
    "Find licence-checked public cameras near it: nws_alert with this id for the polygon, then cameras_near (alertId, or lat/lon), and camera_search for new public sources when the cache has none nearby (read their terms and record a verdict). Look at the best frames with camera_snapshot and send camera_recommend with the best few, stormNote naming the warning.",
  ];
  if (mode === "replay") {
    lines.push("REPLAY rehearsal: this warning is from an archived storm, but the cameras are live now and show today's conditions, not this storm. Say so in stormNote.");
  }
  return lines.join("\n");
}
