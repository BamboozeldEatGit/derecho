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

import { createSceneGate } from "./scene-gate.mjs";
import { defaultVisual, parseVisual, describeVisual } from "../broadcast/visual.mjs";
import { formatOnAir } from "../broadcast/onair.mjs";
import { graphicsSceneHold } from "../graphics/scene-hold.mjs";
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
  BRIDGE_LINES,
  fillerMessage,
  lookaheadMessage,
  cameraReactMessage,
} from "./policy.mjs";
import { createScenePolicy, decideScene } from "./scene-policy.mjs";
import { createSilenceTracker, eligibleFillers, pickFiller, fillerContent, silenceThreshold, FILLER_DEFAULTS, STALL_DEFAULTS, stallLines, pickStallLine, TALK_DEFAULTS, createAudioBuffer, bridgePool, pickBridge } from "./fillers.mjs";
import { createFifo } from "./queue.mjs";
import { STATE_VERSION } from "./state-store.mjs";
import { BANK_MIN_SECONDS } from "./segment-bank.mjs";
import { createDirector, DIRECTOR_DEFAULTS } from "./director.mjs";

export const RUNNER_DEFAULTS = {
  mergeMs: 1500, // alerts arriving within this window are sorted by severity before the first goes out
  queueCap: 20,
  queueTtlMs: 10 * 60_000,
  dedupeTtlMs: 12 * 3600_000,
  pollMs: 1000,
  handbackMs: 3_000, // Cheif keeps the air this long after the last warning work (was 20 s: dead air before "Gale, back to you.")
  steerWarnings: true, // a warning joins Cheif's running non-warning turn (steer) instead of waiting for it to end
  galeSegmentMs: 60_000, // a new segment cue for Gale this long after the last one
  turnTimeoutMs: 45_000, // a Cheif turn that never settles is given up on (reminded once, then the template); was 120 s
  // Handoff silence (docs/SHOW-RUNNER.md, "Handoffs without dead air"):
  bridges: true, // the incoming presenter's short bridge line at every handoff, said by the runner
  sequences: true, // handoffs and handbacks as locked sequences (SHOW_RUNNER_SEQUENCES=off: the old front lines)
  stallMs: STALL_DEFAULTS.stallMs, // a cue on air unanswered this long: template read (warning) or a runner-spoken grounded line
  silenceLogMs: TALK_DEFAULTS.silenceLogMs, // every silence longer than this is logged with its cause (5 s)
  // Continuous talk (docs/SHOW-RUNNER.md, "Continuous talk"): work ahead of the model.
  lookahead: true, // cue the next lines while speech is still queued (replaces the segment timer and the silence fillers)
  lookaheadMs: TALK_DEFAULTS.lookaheadMs,
  cueTimeoutMs: TALK_DEFAULTS.cueTimeoutMs,
  bridgePool: true, // instant runner-spoken lines (no model) when the buffer is about to run dry
  bridgeAtMs: TALK_DEFAULTS.bridgeAtMs,
  bridgeNoRepeatMs: TALK_DEFAULTS.bridgeNoRepeatMs,
  msPerWord: TALK_DEFAULTS.msPerWord,
  recapCacheMs: 10_000, // how old the alerts.recap behind the bridge pool may be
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
  // Shot plans, map-follow and the visual cadence (lib/show-runner/director.mjs)
  director: "on", // "on" | "off" (SHOT_PLANS)
  followGapMs: DIRECTOR_DEFAULTS.followGapMs,
  followReturnMs: DIRECTOR_DEFAULTS.followReturnMs,
  cadenceMs: DIRECTOR_DEFAULTS.cadenceMs,
  pointTab: DIRECTOR_DEFAULTS.pointTab,
  reentryMs: 12_000, // a cut sequence's re-entry: the presenter's own lines, else the runner's after this long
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
  const { switchOnAir } = cfg;
  const hub = cfg.hub ?? (async () => ({ ok: false, status: 503, body: { error: "no hub" } }));
  // Every message to the crew carries what is on screen now (the hub's on-air state, as applied and
  // drawn), what changed since their last look and any cue of theirs that was refused (lib/broadcast/onair.mjs).
  const withOnAirState = (client, agent) => {
    if (!client || cfg.onAirInCues === false) return client;
    const w = Object.create(client);
    w.send = async (msg, opts) => {
      let block = null;
      const r = await hub("onair.state", { for: agent }).catch(() => null);
      if (r?.ok && r.body?.onAir) {
        const st = r.body.onAir;
        block = formatOnAir(st, { changes: st.changesSinceLastLook ?? [], refused: st.refusedCues ?? [] });
      }
      if (!block) return client.send(msg, opts);
      // A structured message (renderMessage: header + JSON body) gets it as body.onScreen; plain text gets it appended.
      const i = String(msg).indexOf("\n");
      if (i > 0) {
        try {
          const body = JSON.parse(String(msg).slice(i + 1));
          if (body && typeof body === "object" && !Array.isArray(body)) return client.send(`${String(msg).slice(0, i)}\n${JSON.stringify({ ...body, onScreen: block.split("\n") }, null, 2)}`, opts);
        } catch {
          /* not JSON: append */
        }
      }
      return client.send(`${msg}\n\n${block}`, opts);
    };
    return w;
  };
  const eve = Object.fromEntries(Object.entries(cfg.eve ?? {}).map(([k, v]) => [k, PRESENTERS.includes(k) ? withOnAirState(v, `${k}-presenter`) : v]));
  const mets = Object.fromEntries(Object.entries(cfg.meteorologists ?? {}).map(([k, v]) => [k, withOnAirState(v, `${k}-meteorologist`)]));
  // The cue a runner line gets from what kind of line it is (lib/broadcast/visual.mjs defaultVisual).
  let cueCtx = { warningsInEffect: false, nextRiskDay: null };
  const cueFor = (kind, extra = {}) => defaultVisual(kind, { ...cueCtx, ...extra });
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
  /**
   * Handoff silence: the last message each presenter got that asks for words
   * (a warning, a cue, a filler, a briefing; not a handoff note), and the
   * last line each presenter's own model queued (the runner's own lines and
   * the hub's template reads do not count).
   */
  const lastCue = { cheif: null, gale: null };
  const lastLineAt = { cheif: -Infinity, gale: -Infinity };
  let lastStallKind = null;
  /** How long the presenters' model takes from a cue to its line (moving average), once seen. */
  let modelMs = null;
  let runnerLineSeq = 0;
  /** The silence the runner is in, once it passed silenceLogMs: { since, cause } */
  let gapOpen = null;
  /** Continuous talk: speech ahead, bridge lines said (text -> at), the recap and camera credits behind the pool. */
  const audio = createAudioBuffer({ now, msPerWord: cfg.msPerWord });
  const bridgeSaidAt = new Map();
  let lastBridgeKind = null;
  let bridgeSpeaking = false;
  let poolExhaustedLogged = false;
  let recapCache = { at: -Infinity, value: null };
  let cameraCredits = { at: -Infinity, credits: [] };
  /** Locked sequences the voice holds (voice.seq events): id -> { kind, state, lines } */
  const seqs = new Map();
  /** A sequence cut by a warning: its re-entry is due once the warning is read. */
  let reentry = null;

  function record(entry) {
    if (entry.kind === "sent" && entry.ok && (entry.target === "cheif" || entry.target === "gale")) {
      lastSentTo[entry.target] = now();
      if (entry.cue !== false) lastCue[entry.target] = { at: now(), label: entry.label ?? entry.itemType ?? "message" };
    }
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
    if (evt.type === "alert.new" || evt.type === "alert.update" || evt.type === "alert.end") cfg.segmentBank?.invalidateMode?.(modeOf(evt), `${evt.type} ${evt.event ?? "alert"} changed bank data`);
    if (bankPlaying && (evt.type === "alert.new" || evt.type === "alert.update") && isWarningClass(evt) && modeOf(evt) === bankPlayingMode) bankInterruptVersion++;
    if (evt.type === "voice.started") {
      noteSilenceEnd(evt);
      if (director) void director.onLineStart(evt).catch((e) => log(`[runner] shot error: ${e?.message ?? e}`));
    }
    if (director && typeof evt.type === "string" && evt.type.startsWith("voice.")) director.onVoiceEvent(evt);
    if (evt.type === "voice.seq") onSeqEvent(evt);
    // A cue put a scene on program: the runner's own switches wait out the same hold.
    if (evt.type === "cue.applied" && evt.scene) {
      sceneGate.switched(evt.scene, true);
      scenes?.switched?.(evt.scene, true);
    }
    if (typeof evt.type === "string" && evt.type.startsWith("voice.")) audio.onEvent(evt);
    if (evt.type === "voice.queued" && (evt.speaker === "cheif" || evt.speaker === "gale") && !evt.template && !String(evt.id ?? "").startsWith("runner-")) {
      // The model's answer time (cue to line), for how far ahead the runner must cue.
      const cue = lastCue[evt.speaker];
      if (cue && !(lastLineAt[evt.speaker] >= cue.at)) {
        const ms = now() - cue.at;
        modelMs = modelMs == null ? ms : Math.round(modelMs * 0.7 + ms * 0.3);
      }
      lastLineAt[evt.speaker] = now();
    }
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
    let bridge = null;
    let seqDone = false;
    // Locked sequence: Gale's toss and Cheif's answer, written together, voiced
    // before they start and aired back to back (gate "all": Cheif's read waits for them).
    if (from === "gale" && cfg.bridges && cfg.sequences) {
      const toss = HANDOFF_LINES[kind] ?? HANDOFF_LINES.warning;
      const answer = BRIDGE_LINES[kind] ?? BRIDGE_LINES.warning;
      const q = await speakSeq("handoff", [{ speaker: "gale", text: toss }, { speaker: "cheif", text: answer }], { gate: "all" });
      if (q?.ok) {
        said = toss;
        bridge = answer;
        seqDone = true;
      }
      record({ kind: "handoff-sequence", lines: [toss, answer], ok: !!q?.ok, error: q?.body?.error ?? null });
    }
    if (from === "gale" && !seqDone) {
      const text = HANDOFF_LINES[kind] ?? HANDOFF_LINES.warning;
      const s = await speakAs("gale", text, { kind: "handoff", handoff: true });
      if (s?.ok) said = text;
      record({ kind: "handoff-line", speaker: "gale", text, ok: !!s?.ok, error: s?.body?.error ?? null });
    }
    const r = await switchOnAir("cheif");
    if (r.ok) {
      onAir = "cheif";
      // Cheif's bridge, right behind Gale's line: the air never waits on Cheif's model.
      if (from === "gale" && cfg.bridges && !seqDone) {
        const text = BRIDGE_LINES[kind] ?? BRIDGE_LINES.warning;
        const b = await speakAs("cheif", text, { kind: "bridge", handoff: true });
        if (b?.ok) bridge = text;
        record({ kind: "bridge-line", speaker: "cheif", text, ok: !!b?.ok, error: b?.body?.error ?? null });
      }
      log(`[runner] handoff: on-air ${from ?? "nobody"} -> cheif for ${label}${said ? ` (Gale said: "${said}")` : ""}${bridge ? ` (Cheif's bridge: "${bridge}")` : ""}`);
      record({ kind: "handoff", from, to: "cheif", label, said, bridge });
      if (from && PRESENTERS.includes(from)) {
        const note = handoffNote({ from, to: "cheif", alerts: [{ event: label }], mode, said });
        const n = await eve[from].send(note, { turnPolicy: "steer", idempotencyKey: key("handoff") });
        record({ kind: "sent", target: from, turnPolicy: "steer", label: "handoff note", cue: false, ok: n.ok, error: n.error, message: note });
      }
      return bridge ? { from, to: "cheif", bridge, bridgeNote: "The runner already said this bridge in your voice: don't repeat it; go straight to the read." } : { from, to: "cheif" };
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
      // steerWarnings: a warning never waits for Cheif's other turn (a filler, the next lines) to end: a
      // steer joins it. One warning in flight at a time either way.
      if (inFlight || !cheifQueue.length || (!cfg.steerWarnings && !cheifFree())) return;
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
      if (!cheifFree() || now() - lastCheifWork < cfg.handbackMs) return;
      if (queue.list().some((x) => resolveTarget(x) === "cheif")) return;
      if (lastCheifWork === 0) return; // nothing happened yet: the operator decides who opens the show
      // Continuous talk: hand back as soon as Cheif's read is queued, so Gale's model writes while it
      // plays (the voice gate is at queue time; Cheif's queued lines still play, then the handback line).
      if (!cfg.lookahead && (await voiceBusy("cheif"))) return;
      await doHandback("handback");
    });
  }

  /** Cheif's line, the air to Gale, and Gale's recap cue. Callers check that Cheif is free. */
  async function doHandback(why) {
    {
      const text = HANDOFF_LINES.handback;
      let seqDone = false;
      let s = null;
      if (cfg.bridges && cfg.sequences) {
        // Locked sequence: Cheif's toss and Gale's answer, back to back; Gale's next lines wait behind them.
        const q = await speakSeq("handback", [{ speaker: "cheif", text }, { speaker: "gale", text: BRIDGE_LINES.handback }], { gate: "normal" });
        seqDone = !!q?.ok;
        s = q;
        record({ kind: "handback-sequence", lines: [text, BRIDGE_LINES.handback], ok: seqDone, error: q?.body?.error ?? null });
      }
      if (!seqDone) {
        s = await speakAs("cheif", text, { kind: "handback" });
        record({ kind: "handback-line", speaker: "cheif", text, ok: !!s?.ok, error: s?.body?.error ?? null });
      }
      const r = await switchOnAir("gale");
      if (!r.ok) {
        record({ kind: "handback-failed", error: r.error });
        lastCheifWork = now();
        return;
      }
      onAir = "gale";
      // Gale's bridge, right behind Cheif's line: the air never waits on Gale's model.
      let bridge = seqDone ? BRIDGE_LINES.handback : null;
      if (cfg.bridges && !seqDone) {
        const b = await speakAs("gale", BRIDGE_LINES.handback, { kind: "bridge" });
        if (b?.ok) bridge = BRIDGE_LINES.handback;
        record({ kind: "bridge-line", speaker: "gale", text: BRIDGE_LINES.handback, ok: !!b?.ok, error: b?.body?.error ?? null });
      }
      log(`[runner] handback${why === "filler" ? " (filler: the air was quiet)" : why === "stall" ? " (Cheif's turn stalled)" : ""}: on-air cheif -> gale (Cheif said: "${text}")${bridge ? ` (Gale's bridge: "${bridge}")` : ""}`);
      record({ kind: "handoff", from: "cheif", to: "gale", label: "handback", said: s?.ok ? text : null, bridge });
      await askMeteorologist();
      const recap = await recapFor();
      const msg = segmentMessage({ topic: recap?.recentlyEnded?.length ? "ended" : "recap", mode: recap?.mode, recap, handback: true, bridge, wantSeconds: cfg.lookahead ? wantSecondsNow() : null });
      const sent = await eve.gale.send(msg, { turnPolicy: "queue", idempotencyKey: key("handback") });
      record({ kind: "sent", target: "gale", turnPolicy: "queue", label: "handback cue", ok: sent.ok, error: sent.error, message: msg });
      lastGaleCue = now();
    }
  }

  async function recapFor() {
    const r = await hub("alerts.recap", { endedWithinMinutes: 30 }).catch(() => null);
    if (!r?.ok) return null;
    const { ok, command, ...rest } = r.body;
    cueCtx = { ...cueCtx, warningsInEffect: (rest.active ?? rest.inEffect ?? []).some((a) => /(Warning|Emergency)$/.test(a?.event ?? "")) };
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
      if (cfg.lookahead || !cfg.segments || frozen || onAir !== "gale" || !eve.gale.isIdle()) return;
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
      if (sent.ok) galeSegments.push({ topic, at: now() });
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

  // ---------------------------------------------------------------- shot plans and map-follow

  // One SCENE_MIN_SECONDS hold for every runner switch (scene policy and director alike).
  const sceneGate = createSceneGate({ minMs: cfg.sceneMinSeconds * 1000, now });
  const director =
    cfg.director === "off" || cfg.director === false
      ? null
      : createDirector({
          hub,
          recap: () => recapFor(),
          now,
          log,
          gate: sceneGate,
          frozen: () => frozen,
          cfg: { sceneMinMs: cfg.sceneMinSeconds * 1000, followGapMs: cfg.followGapMs, followReturnMs: cfg.followReturnMs, cadenceMs: cfg.cadenceMs, pointTab: cfg.pointTab },
        });

  // ---------------------------------------------------------------- locked sequences: queue and re-entry

  function onSeqEvent(evt) {
    if (!evt?.id) return;
    if (evt.state === "queued" || evt.state === "ready" || evt.state === "start") seqs.set(evt.id, { kind: evt.kind, state: evt.state, lines: evt.lines, owner: evt.owner ?? null, at: now() });
    else seqs.delete(evt.id);
    if (evt.state === "cut-by-warning" && (evt.droppedLines?.length ?? 0) > 0 && evt.kind !== "reentry") {
      // Never resume mid-sequence: once the warning is read, a short re-entry instead.
      const speaker = (evt.lineSpeakers ?? [])[Math.min((evt.playedLines ?? 1) - 1, (evt.lineSpeakers ?? []).length - 1)] ?? onAir;
      reentry = { at: now(), kind: evt.kind, speaker: PRESENTERS.includes(speaker) ? speaker : onAir, cuedAt: null, dropped: (evt.droppedLines ?? []).length };
      log(`[runner] seq ${evt.id} kind=${evt.kind} cut-by-warning: ${reentry.dropped} line(s) dropped; re-entry after the warning`);
    }
  }

  /** After a cut sequence: once warning work is done, the presenter on air writes a short re-entry (one sequence); the runner says one itself if none comes. */
  async function maybeReentry() {
    if (!reentry || frozen || !onAir) return;
    if (inFlight || cheifQueue.length || batch.length) return;
    if (await voiceBusy("cheif")) return;
    const who = onAir;
    if (!reentry.cuedAt) {
      reentry.cuedAt = now();
      const msg = [
        `[Show runner] Your ${reentry.kind} sequence was cut by the warning Cheif just read; ${reentry.dropped} line(s) were dropped and will not air.`,
        "Do not pick up where it stopped. Write a short re-entry: one or two lines that bring viewers back (what we were on, in one breath) and move on, given as ONE speak call with lines[] and sequenceKind \"reentry\".",
        "Tools that fit: obs_scene to the scene you are back on, radar_view auto or a warning:<id>, crew_point at what you name.",
      ].join("\n");
      const sent = await eve[who].send(msg, { turnPolicy: "queue", idempotencyKey: key("reentry") }).catch(() => ({ ok: false }));
      record({ kind: "sent", target: who, turnPolicy: "queue", label: "re-entry", itemType: "reentry", ok: !!sent?.ok, error: sent?.error ?? null, message: msg });
      return;
    }
    if (lastLineAt[who] >= reentry.cuedAt) {
      log(`[runner] re-entry: ${who} wrote it`);
      reentry = null;
      return;
    }
    if (now() - reentry.cuedAt >= cfg.reentryMs) {
      const lines = [{ speaker: who, kind: "reentry", visual: { scene: "Radar Wide", radar: "auto" }, text: who === "gale" ? "Okay, picking things back up after that warning." : "All right, back to the rest of the board after that warning." }];
      const r = await speakSeq("reentry", lines);
      log(`[runner] re-entry: no line from ${who} in ${Math.round(cfg.reentryMs / 1000)} s; the runner said one (${r?.ok ? "queued" : r?.body?.error ?? "refused"})`);
      reentry = null;
    }
  }

  // ---------------------------------------------------------------- scene policy

  // The program scene follows the alerts (lib/show-runner/scene-policy.mjs):
  // looked at every few seconds, at once when Cheif starts a new warning;
  // never while the operator has frozen Agent Mode; never over a scene a
  // presenter or the operator chose until the alerts change.
  const scenes = cfg.scenePolicy === "off" || cfg.scenePolicy === false ? null : createScenePolicy({ minSeconds: cfg.sceneMinSeconds, evalMs: cfg.sceneEvalMs, now });
  let sceneBusy = false;
  let lastGraphicHold = null;
  /** Gale's segment topics (outlook, discussions, ...) and when each starts on air. */
  const galeSegments = [];
  /** The topic Gale is on now: the latest that has started, for galeSegmentMs. */
  function galeTopicNow() {
    const t = now();
    while (galeSegments.length > 8) galeSegments.shift();
    const cur = galeSegments.filter((x) => x.at <= t).reduce((a, x) => (!a || x.at >= a.at ? x : a), null);
    return cur && t - cur.at < cfg.galeSegmentMs ? cur.topic : null;
  }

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
      const galeTopic = onAir === "gale" ? galeTopicNow() : null;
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
      // The director's shots and the policy share one hold; only a warning cutting in skips it.
      const force = warningKey != null && /new warning/.test(d.reason);
      const held = sceneGate.check({ force });
      if (held) return { scene: null, reason: held };
      // A meteorologist's graphic on air holds the scene until it clears (its timer); a new warning cuts in.
      const gh = force ? null : await graphicsSceneHold(hub, d.scene);
      if (gh) {
        if (gh.replace(/\d+ more s/, "") !== lastGraphicHold) log(`[runner] scene ${d.scene} waits: ${gh}`);
        lastGraphicHold = gh.replace(/\d+ more s/, "");
        return { scene: null, reason: gh };
      }
      lastGraphicHold = null;
      const r = await hub("obs.scene", { name: d.scene }).catch(() => null);
      scenes.switched(d.scene, !!r?.ok);
      sceneGate.switched(d.scene, !!r?.ok);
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
    await maybePlayBank();
    await maybeReentry().catch((e) => log(`[runner] re-entry error: ${e?.message ?? e}`));
    if (director) await director.tick().catch((e) => log(`[runner] director error: ${e?.message ?? e}`));
    await refreshPoolData();
    await maybeStall();
    await maybeHandback();
    await maybeLookahead();
    await maybeBridge();
    await maybeGaleSegment();
    await maybeFiller();
    watchSilence();
    await maybeScene().catch((e) => log(`[runner] scene policy error: ${e?.message ?? e}`));
  }

  let bankPlaying = false;
  let bankPlayingMode = null;
  let bankInterruptVersion = 0;
  async function maybePlayBank() {
    const bank = cfg.segmentBank;
    if (!bank || !bank.list().length || frozen || bankPlaying || !onAir || inFlight || cheifQueue.length || batch.length || queue.size()) return;
    const recap = await recapFor();
    const mode = recap?.mode === "replay" ? "replay" : "live";
    if (bank.list().some((s) => s.mode !== mode)) bank.invalidateAll("live/replay mode changed");
    if (await voiceBusy("cheif") || await voiceBusy("gale")) return;
    const segment = bank.take(mode);
    if (!segment) return;
    bankPlaying = true;
    bankPlayingMode = mode;
    const interruptVersion = bankInterruptVersion;
    try {
      if (onAir !== segment.speaker) {
        const sw = await switchOnAir(segment.speaker);
        if (!sw?.ok) { bank.add(segment); return; }
        onAir = segment.speaker;
      }
      // One locked sequence: voiced already (pre-synthesized), aired back to back, nothing in between; a warning cuts it.
      if (bankInterruptVersion !== interruptVersion) return;
      const lines = segment.lines.map((line) => ({ speaker: line.speaker ?? segment.speaker, text: line.text, visual: line.visual ?? cueFor(segment.kind), ...(line.audio ? { preSynthesized: line.audio } : {}), ...(line.alertIds ? { alertIds: line.alertIds } : {}) }));
      const r = await speakSeq("bank", lines, { id: `bank-${segment.id}` });
      if (!r?.ok) log(`[bank] segment ${segment.id} refused: ${r?.body?.error ?? r?.status ?? "hub unavailable"}`);
      else log(`[runner] seq bank-${segment.id} kind=bank lines=${lines.length} queued`);
    } finally { bankPlaying = false; bankPlayingMode = null; }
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
      if (cfg.lookahead || !cfg.fillers || frozen || !onAir || !PRESENTERS.includes(onAir)) return;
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
      if (sent.ok && target === "gale") galeSegments.push({ topic: type, at: now() }); // the scene policy's Outlook rule
    });
  }

  // ---------------------------------------------------------------- handoff silence

  /** A line the runner says itself in a presenter's voice (handoff, bridge, stall), through the hub's speak guard. */
  async function speakAs(speaker, text, { kind = "line", handoff = false, visual = null } = {}) {
    const id = `runner-${kind}-${now()}-${++runnerLineSeq}`;
    // Admin key: the cue is the runner's (by "runner"), applied when this line starts.
    const r = await hub("voice.speak", { speaker, text, id, visual: visual ?? cueFor(kind), ...(handoff ? { handoff: true } : {}) }, { admin: true }).catch(() => null);
    // Count it in the buffer now: the hub's voice.queued event may land after the next tick.
    if (r?.ok) audio.onEvent({ type: "voice.queued", id: r.body?.id ?? id, speaker, estMs: Math.max(cfg.msPerWord, text.split(/\s+/).filter(Boolean).length * cfg.msPerWord) });
    return r;
  }

  /** A locked sequence the runner queues itself (handoffs, handbacks, re-entries, banked segments). */
  async function speakSeq(kind, lines, { gate = null, id = null } = {}) {
    const sid = id ?? `runner-seq-${kind}-${now()}-${++runnerLineSeq}`;
    // Every line carries its visual: its own, else the default for its kind (or the sequence's).
    const cued = lines.map(({ kind: lk, ...l }) => ({ ...l, visual: l.visual ?? cueFor(lk ?? kind) }));
    const r = await hub("voice.sequence", { id: sid, kind, owner: "runner", lines: cued, ...(gate ? { gate } : {}) }, { admin: true }).catch(() => null);
    if (!r?.ok) log(`[runner] seq ${sid} kind=${kind} lines=${lines.length} refused (${r?.body?.error ?? r?.status ?? "no answer"})`);
    return r;
  }

  /** The presenter was cued, and its model has queued no line since, for at least stallMs. */
  function stalled(p) {
    const cue = lastCue[p];
    if (!cue || !(cfg.stallMs > 0)) return false;
    return now() - cue.at >= cfg.stallMs && !(lastLineAt[p] >= cue.at);
  }

  /** Cheif can take the next warning: idle, or stuck on a turn that produced nothing (a steer joins it). */
  function cheifFree() {
    return eve.cheif.isIdle() || stalled("cheif");
  }

  /** Why the air is silent right now, for the silence log. */
  function silenceCause() {
    if (frozen) return "the operator froze Agent Mode (kill switch)";
    if (!onAir) return "nobody is on air (voice.onAir is null)";
    if (silence.mode() === "off") return "VOICE_MODE is off";
    const stopped = silence.stoppedAt();
    if (stopped != null && now() - stopped < cfg.fillerStopHoldMs) return `the operator's voice.stop hold (${Math.round((now() - stopped) / 1000)} s ago)`;
    if (batch.length) return "warnings in the merge window";
    if (inFlight) return `Cheif's model turn for ${inFlight.item.label} has run ${Math.round((now() - inFlight.sentAt) / 1000)} s with no line yet (attempt ${inFlight.attempts}${eve.cheif.isIdle() ? ", turn ended" : ", turn still open"})`;
    if (cheifQueue.length) return `${cheifQueue.length} warning item(s) waiting for Cheif (Cheif's turn still open)`;
    const cue = lastCue[onAir];
    if (cue && !(lastLineAt[onAir] >= cue.at)) return `${onAir}'s model turn for "${cue.label}" was cued ${Math.round((now() - cue.at) / 1000)} s ago and has queued no line (${eve[onAir].isIdle() ? "turn ended without a line" : "turn still open: model latency or a stuck turn"})`;
    if (!eve[onAir].isIdle()) return `${onAir}'s model turn is open (last line ${Number.isFinite(lastLineAt[onAir]) ? `${Math.round((now() - lastLineAt[onAir]) / 1000)} s ago` : "never"})`;
    if (onAir === "cheif" && lastCheifWork && !inFlight && !cheifQueue.length) return `Cheif idle on air: handback hold (${Math.round(cfg.handbackMs / 1000)} s after Cheif's last warning work)`;
    if (onAir === "gale") return `Gale idle on air: waiting for the next segment (every ${Math.round(cfg.galeSegmentMs / 1000)} s) or filler (${Math.round(cfg.severeSilenceMs / 1000)}/${Math.round(cfg.quietSilenceMs / 1000)} s)`;
    return `${onAir} idle on air, under the filler threshold`;
  }

  /** Each tick: a silence past silenceLogMs is logged once, with its cause. */
  function watchSilence() {
    if (!(cfg.silenceLogMs > 0) || gapOpen) return;
    const q = silence.silenceMs();
    if (q <= cfg.silenceLogMs) return;
    gapOpen = { since: silence.lastSoundAt(), cause: silenceCause() };
    log(`[runner] silence ${Math.round(q / 1000)} s so far: ${gapOpen.cause}`);
  }

  /** A line started: if it ends a silence longer than silenceLogMs, log the gap and its cause. */
  function noteSilenceEnd(evt) {
    if (!(cfg.silenceLogMs > 0)) return;
    const gap = silence.playingNow() > 0 ? 0 : now() - silence.lastSoundAt();
    if (gap > cfg.silenceLogMs) {
      const cause = gapOpen?.cause ?? silenceCause();
      const by = String(evt.id ?? "").startsWith("runner-") ? " (a line the runner said)" : evt.template ? " (a template read)" : "";
      log(`[runner] silence gap ${Math.round(gap / 1000)} s ended by ${evt.speaker ?? "?"}${by}; cause: ${cause}`);
      record({ kind: "silence-gap", seconds: Math.round(gap / 1000), endedBy: evt.speaker ?? null, cause });
    }
    gapOpen = null;
  }

  /**
   * The presenter on air was cued and has said nothing for stallMs while the
   * air is silent: never wait on its model. Cheif with a warning in flight:
   * the hub reads the NWS template now (warnings first; Cheif only). Anyone
   * else: the runner says one grounded line in that presenter's voice
   * (fillers.mjs stallLines). Runs even while the presenter's turn is open,
   * which is what blocks the filler path.
   */
  function maybeStall() {
    return serial(async () => {
      if (frozen || !onAir || !PRESENTERS.includes(onAir) || !(cfg.stallMs > 0) || batch.length) return;
      if (!stalled(onAir)) return;
      const quiet = silence.silenceMs();
      const warningWaits = onAir === "cheif" && !!inFlight;
      // With the bridge pool the air is never silent that long: a warning still gets its template at stallMs.
      if (cfg.bridgePool ? !warningWaits : quiet < cfg.stallMs) return;
      const stopped = silence.stoppedAt();
      if (stopped != null && now() - stopped < cfg.fillerStopHoldMs) return;
      const vs = await hub("voice.status", {}).catch(() => null);
      if (!vs?.ok) return;
      if ((vs.body?.mode ?? silence.mode()) === "off") return;
      if (!cfg.bridgePool && (vs.body?.current || (vs.body?.queue ?? []).length)) return;
      const cue = lastCue[onAir];
      const secs = Math.round((now() - cue.at) / 1000);
      if (onAir === "cheif" && inFlight) {
        const { item } = inFlight;
        if (covered(item, inFlight.firstSentAt ?? inFlight.sentAt)) return; // its line is on its way: settleInFlight records it
        const id = item.evt?.id;
        if (id && (item.type === "warning" || item.type === "end")) {
          const r = await hub("voice.template", { alertId: id, speaker: "cheif", reason: `no line ${secs} s after the cue (stall)` }).catch(() => null);
          log(`[runner] stall: Cheif has no line for ${item.label} ${secs} s after the cue: template read ${r?.ok ? "queued" : `failed (${r?.body?.error ?? r?.status})`}`);
          record({ kind: "template", label: item.label, key: item.key ?? null, ok: !!r?.ok, error: r?.body?.error ?? null, text: r?.body?.spokenText ?? null, stall: true, afterSeconds: secs });
          if (r?.ok) {
            const note = `[Show runner] The NWS template read for ${item.label} is on air now (no line ${secs} s after the message). Don't read that one again; the next message is the next item.`;
            const n = await eve.cheif.send(note, { turnPolicy: "steer", idempotencyKey: key("template-note") });
            record({ kind: "sent", target: "cheif", turnPolicy: "steer", label: "template note", cue: false, ok: n.ok, error: n.error, message: note });
            inFlight = null;
            lastCheifWork = now();
            lastCue.cheif = null; // answered (by the template)
            return;
          }
        }
      }
      if (cfg.bridgePool) return; // the bridge pool fills the air (maybeBridge)
      const recap = await recapFor();
      const mode = recap?.mode === "replay" ? "replay" : "live";
      const line = pickStallLine(stallLines({ speaker: onAir, recap, mode }), lastStallKind);
      if (!line) return;
      const speaker = onAir;
      const r = await speakAs(speaker, line.text, { kind: "stall", visual: cueFor(line.kind) });
      lastStallKind = line.kind;
      log(`[runner] stall: ${speaker} was cued for "${cue.label}" ${secs} s ago and has said nothing; the runner said a ${line.kind} line in ${speaker}'s voice${r?.ok ? "" : ` (not aired: ${r?.body?.error ?? r?.status ?? "no answer"})`}: "${line.text}"`);
      record({ kind: "stall-line", speaker, line: line.kind, text: line.text, ok: !!r?.ok, error: r?.body?.error ?? null, cueLabel: cue.label, afterSeconds: secs });
    });
  }

  // ---------------------------------------------------------------- continuous talk

  /** How much speech one cue should ask for: enough to cover the model's next answer time. */
  function wantSecondsNow() {
    return Math.min(60, Math.max(30, Math.round(((modelMs ?? 0) * 1.25) / 1000) + 5));
  }

  /** The presenter has an unanswered cue younger than cueTimeoutMs (its model is writing). */
  function pendingCue(p) {
    const cue = lastCue[p];
    return !!cue && !(lastLineAt[p] >= cue.at) && now() - cue.at < cfg.cueTimeoutMs;
  }

  function voiceHeld() {
    if (silence.mode() === "off") return true;
    const stopped = silence.stoppedAt();
    return stopped != null && now() - stopped < cfg.fillerStopHoldMs;
  }

  /** Keep the data behind the bridge pool fresh (off the speech path, so a bridge is instant). */
  async function refreshPoolData() {
    if (!(cfg.lookahead || cfg.bridgePool) || now() - recapCache.at < cfg.recapCacheMs) return;
    recapCache = { at: now(), value: recapCache.value };
    const r = await recapFor();
    if (r) recapCache = { at: now(), value: r };
    if (r) await nextRiskNow(r.mode === "replay" ? "replay" : "live");
  }

  /**
   * Less than lookaheadMs of speech is queued and the presenter on air has
   * no cue outstanding: cue the next lines now, so they are written while the
   * current speech plays. Warnings first: never while Cheif has warning work
   * or the merge window is open; a presenter's own FIFO items go first.
   */
  function maybeLookahead() {
    return serial(async () => {
      if (!cfg.lookahead || frozen || !onAir || !PRESENTERS.includes(onAir)) return;
      if (inFlight || cheifQueue.length || batch.length) return;
      if (queue.list().some((x) => resolveTarget(x) === onAir)) return;
      if (pendingCue(onAir) || voiceHeld()) return;
      if (onAir === "cheif" && cfg.handback && lastCheifWork) return; // Cheif's air goes back to Gale (maybeHandback)
      const ahead = audio.aheadMs();
      // Cue early enough for the model's real answer time (it was 32 s in rehearsal), and ask for
      // enough speech that one answer covers the next answer's wait.
      const leadMs = Math.max(cfg.lookaheadMs, (modelMs ?? 0) + 10_000);
      if (ahead >= leadMs) return;
      const wantSeconds = wantSecondsNow();
      const recap = recapCache.value ?? (await recapFor());
      if (!recap) return; // nothing to ground the next lines in
      const mode = recap.mode === "replay" ? "replay" : "live";
      const nextRisk = await nextRiskNow(mode);
      const kinds = eligibleFillers({ onAir, recap, nextRisk, mode, galeAvailable: false });
      const type = pickFiller(kinds, fillerHistory);
      if (!type) return;
      fillerHistory.push(type);
      if (fillerHistory.length > 50) fillerHistory.splice(0, fillerHistory.length - 50);
      const { data, cue } = fillerContent(type, { onAir, recap, nextRisk, mode });
      const secs = Math.round(ahead / 1000);
      const msg = lookaheadMessage({ type, onAir, mode, aheadSeconds: secs, data, cue, seconds: wantSeconds, sentences: wantSeconds > 40 ? "4 or 5 short sentences" : "3 or 4 short sentences" });
      const target = onAir;
      const sent = await eve[target].send(msg, { turnPolicy: "queue", idempotencyKey: key("lookahead") });
      record({ kind: "sent", target, turnPolicy: "queue", label: `next lines: ${type}`, itemType: "lookahead", ok: sent.ok, error: sent.error, message: msg });
      if (sent.ok) log(`[runner] look-ahead: ${type} -> ${target} with ${secs} s of speech queued`);
      if (target === "gale") lastGaleCue = now();
      // The scene policy's Outlook rule: these lines play after the speech already queued.
      if (sent.ok && target === "gale") galeSegments.push({ topic: type, at: now() + ahead });
    });
  }

  /**
   * The speech ahead is about to run out (bridgeAtMs) and nothing else is
   * queued: say one instant bridge line in the on-air presenter's voice, from
   * the pool (templates and hub data only, never a warning's text), never the
   * same line twice within bridgeNoRepeatMs.
   */
  function maybeBridge() {
    return serial(async () => {
      if (!cfg.bridgePool || frozen || !onAir || !PRESENTERS.includes(onAir) || bridgeSpeaking) return;
      if (voiceHeld() || audio.queuedCount() > 0 || audio.aheadMs() > cfg.bridgeAtMs) return;
      const recap = recapCache.value;
      const mode = recap?.mode === "replay" ? "replay" : "live";
      const credits = now() - cameraCredits.at < 5 * 60_000 ? cameraCredits.credits : [];
      const pool = bridgePool({ speaker: onAir, recap, nextRisk: mode === "live" ? nextRiskCache.value : null, mode, cameraCredits: credits });
      const line = pickBridge(pool, bridgeSaidAt, { now: now(), noRepeatMs: cfg.bridgeNoRepeatMs, lastKind: lastBridgeKind });
      if (!line) {
        if (!poolExhaustedLogged) log(`[runner] bridge pool exhausted: every line was said in the last ${Math.round(cfg.bridgeNoRepeatMs / 60_000)} min; waiting on the presenter`);
        poolExhaustedLogged = true;
        return;
      }
      poolExhaustedLogged = false;
      const speaker = onAir;
      bridgeSpeaking = true;
      try {
        const r = await speakAs(speaker, line.text, { kind: "pool", visual: cueFor(line.kind, line.kind === "next-risk" ? { nextRiskDay: nextRiskCache.value?.day ?? null } : {}) });
        bridgeSaidAt.set(line.text, now());
        for (const [k, at] of bridgeSaidAt) if (now() - at > cfg.bridgeNoRepeatMs) bridgeSaidAt.delete(k);
        lastBridgeKind = line.kind;
        record({ kind: "bridge-pool", speaker, line: line.kind, text: line.text, ok: !!r?.ok, error: r?.body?.error ?? null });
        if (!r?.ok) log(`[runner] bridge line not aired (${r?.body?.error ?? r?.status ?? "no answer"}): "${line.text}"`);
      } finally {
        bridgeSpeaking = false;
      }
    });
  }

  // ---------------------------------------------------------------- camera cut queue

  /** A queued camera went on air (hub camera.cut): the presenter on air reacts, after any warning work. */
  function onCameraCut(evt) {
    if (frozen) return;
    const entries = Array.isArray(evt.entries) ? evt.entries.filter((e) => e && e.sourceId && e.cameraId) : [];
    if (!entries.length) return;
    if (evt.mode === "replay") return; // never in a replay (the hub never queues one there either)
    cameraCredits = { at: now(), credits: entries.map((e) => (typeof e.credit === "string" ? e.credit.slice(0, 120) : null)).filter(Boolean) };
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
    // A meteorologist's briefing carries its visual: registered at the hub, shown when the presenter's line that reads it starts.
    let cueRef = null;
    if (/-meteorologist$/.test(from)) {
      const pv = parseVisual(b.visual);
      if (!pv.ok) return { ok: false, status: 400, error: pv.error, schema: "visual" };
      if (!pv.cue.same) {
        const reg = await hub("cue.register", { visual: pv.cue, by: from }, { admin: true }).catch(() => null);
        if (reg?.ok) {
          cueRef = reg.body.ref;
          briefing.visual = { ref: cueRef, shows: reg.body.description ?? describeVisual(pv.cue) };
        } else briefing.visual = { ref: null, shows: describeVisual(pv.cue), note: `not registered (${reg?.body?.error ?? "hub unavailable"}); give your own visual` };
      } else briefing.visual = { ref: null, shows: "the picture already fits: visual {\"same\":true}" };
    }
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
        return { ok: true, delivery: sent ? "sent" : "queued-for-cheif", target: "cheif", ...(cueRef ? { cueRef } : {}), ...(sent ? { handoff: h && h.label === item.label ? { from: h.from, to: "cheif" } : null } : { position: cheifQueue.indexOf(item) + 1 }) };
      }
      const target = onAir ?? b.presenter;
      const r = await serial(async () => {
        const msg = briefingMessage({ ...briefing, priority: "urgent", onAir });
        const s = await eve[target].send(msg, { turnPolicy: "steer", idempotencyKey: key("urgent") });
        record({ kind: "sent", target, turnPolicy: "steer", label: `urgent briefing from ${from}`, ok: s.ok, error: s.error, message: msg });
        return s;
      });
      return r.ok ? { ok: true, delivery: "sent", target, ...(cueRef ? { cueRef } : {}) } : { ok: false, status: 502, error: r.error };
    }

    // queued: the meteorologist's own presenter, or Cheif when it is about a warning
    const target = warning ? "cheif" : b.presenter;
    const r = queue.push({ type: "briefing", target, briefing, label: `briefing from ${from}` });
    if (!r.ok) return { ok: false, status: 429, error: r.error, ...(cameraQueueResult ? { cameraQueue: cameraQueueResult } : {}) };
    void pump();
    return { ok: true, delivery: "queued", target, position: r.position, expiresInSeconds: Math.round(cfg.queueTtlMs / 1000), ...(cueRef ? { cueRef } : {}), ...(cameraQueueResult ? { cameraQueue: cameraQueueResult } : {}) };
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
    maybeStall,
    maybeLookahead,
    maybeBridge,
    aheadMs: () => audio.aheadMs(),
    silenceMs: () => silence.silenceMs(),
    latestBriefing: (p) => latestBriefing[p] ?? null,
    setOnAir(s) {
      onAir = s === null || PRESENTERS.includes(s) ? s : onAir;
    },
    setFrozen(f) {
      frozen = !!f;
    },
    status: () => {
      cfg.segmentBank?.prune?.();
      return ({
      onAir,
      frozen,
      galeTopic: galeTopicNow(), // what the scene policy takes Gale to be on (Outlook rule)
      cheifQueue: cheifQueue.map((x) => ({ type: x.type, label: x.label, rank: x.rank })),
      inFlight: inFlight ? { label: inFlight.item.label, attempts: inFlight.attempts, sentAt: new Date(inFlight.sentAt).toISOString() } : null,
      queued: queue.list().map(({ type, target, label, enqueuedAt }) => ({ type, target, label, enqueuedAt: new Date(enqueuedAt).toISOString() })),
      presenters: Object.fromEntries(PRESENTERS.map((p) => [p, eve[p].status()])),
      talk: { modelSeconds: modelMs == null ? null : Math.round(modelMs / 100) / 10, lookahead: !!cfg.lookahead, bridgePool: !!cfg.bridgePool, aheadSeconds: Math.round(audio.aheadMs() / 100) / 10, queuedLines: audio.queuedCount(), lookaheadSeconds: cfg.lookaheadMs / 1000, bridgeAtSeconds: cfg.bridgeAtMs / 1000 },
      visuals: director ? director.stats() : { off: true },
      sequences: { depth: seqs.size, queue: [...seqs].map(([id, x]) => ({ id, kind: x.kind, state: x.state, lines: x.lines, owner: x.owner })), reentryPending: !!reentry },
      stall: { seconds: Math.round(cfg.stallMs / 1000), turnTimeoutSeconds: Math.round(cfg.turnTimeoutMs / 1000), lastCue: Object.fromEntries(PRESENTERS.map((p) => [p, lastCue[p] ? { label: lastCue[p].label, secondsAgo: Math.round((now() - lastCue[p].at) / 1000), answered: lastLineAt[p] >= lastCue[p].at } : null])), silenceGap: gapOpen },
      fillers: { on: !!cfg.fillers, silenceSeconds: Math.round(silence.silenceMs() / 1000), severeSeconds: Math.round(cfg.severeSilenceMs / 1000), quietSeconds: Math.round(cfg.quietSilenceMs / 1000), recent: fillerHistory.slice(-5) },
      bank: cfg.segmentBank ? { enabled: true, seconds: Math.round(cfg.segmentBank.seconds() * 10) / 10, liveSeconds: Math.round(cfg.segmentBank.seconds("live") * 10) / 10, replaySeconds: Math.round(cfg.segmentBank.seconds("replay") * 10) / 10, segments: cfg.segmentBank.list().length, lastWriteAt: cfg.segmentBank.list().at(-1)?.writtenAt ?? null, underMinimum: cfg.segmentBank.seconds() < BANK_MIN_SECONDS } : { enabled: false, seconds: 0, lastWriteAt: null },
      announced: [...modes.values()].reduce((n, st) => n + st.announced.size(), 0),
      announcedByMode: Object.fromEntries([...modes].map(([m, st]) => [m, st.announced.announcedKeys().length])),
      });
    },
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
