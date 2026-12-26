// The alert sync engine: poll a feed, diff it, build the overlay data, publish.
//
// No presenter is involved. publish() gets the whole overlay data object on
// every tick; emit("alert.new", payload) fires once for each alert issued
// after the baseline (payload.box says whether it raises the new-alert box).
// A failed poll keeps the last real data, marks status.stale and retries with
// backoff; it never fills in values.

import { createAlertTracker } from "./diff.mjs";
import { inArea } from "./area.mjs";
import { buildOverlayData, boxItem, raisesBox, tierOf, untilLabel, areasOf, placeOf, emergencyLabel, chipsOf, eventKeyOf } from "./overlay-data.mjs";
import { buildFactSheet } from "./fact-sheet.mjs";
import { mergeSegmentSheets, unionAreas } from "./segments.mjs";

export const DEFAULTS = {
  pollMs: 45_000, // about every 30-60 s
  minPollMs: 30_000,
  maxBackoffMs: 120_000,
  staleAfterMs: 3 * 60_000,
  boxWindowMs: 10 * 60_000,
  timeZone: "America/Chicago",
  alertBoxSeconds: 5, // new-alert box: each item shows this long (seconds); 0 = the boxWindowMs window
};

/**
 * @param {{
 *   feed: { mode: string, source: string, fetch: () => Promise<any> },
 *   area: { name: string, states: string[] | null },
 *   now: () => number,
 *   publish: (data: any) => void,
 *   emit?: (event: string, payload: any) => void,
 *   log?: (msg: string) => void,
 *   speed?: number,
 *   pollMs?: number, minPollMs?: number, maxBackoffMs?: number, staleAfterMs?: number,
 *   boxWindowMs?: number, alertBoxSeconds?: number, timeZone?: string, announceInitial?: boolean,
 *   counterMaxTier?: number, tickerMaxTier?: number,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void,
 * }} o
 */
export function createAlertSync(o) {
  const cfg = { ...DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
  const { feed, area, now, publish } = cfg;
  const emit = cfg.emit ?? (() => {});
  const log = cfg.log ?? (() => {});
  const speed = cfg.speed ?? 1;
  const setTimer = cfg.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = cfg.clearTimer ?? ((t) => clearTimeout(t));
  const tracker = createAlertTracker();

  /** @type {any[]} box queue entries with addedAtMs */
  let boxQueue = [];
  // How long one item stays in the new-alert box (sync clock ms). alertBoxSeconds 0
  // (or unset/invalid) keeps the old boxWindowMs window.
  const alertBoxSec = Number(cfg.alertBoxSeconds);
  const boxMs = Number.isFinite(alertBoxSec) && alertBoxSec > 0 ? Math.min(alertBoxSec * 1000, cfg.boxWindowMs) : cfg.boxWindowMs;
  function pruneBox(nowMs) {
    boxQueue = boxQueue.filter((b) => nowMs - b.addedAtMs < boxMs);
  }
  let boxTimer = null;
  const status = {
    state: "starting",
    stale: true,
    mode: feed.mode,
    source: feed.source,
    area: area.name,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastChangeAt: null,
    feedUpdated: null,
    error: null,
    consecutiveFailures: 0,
    lastChanges: null,
    activeCount: null,
  };
  let lastSuccessMs = null;
  let timer = null;
  let running = false;
  let lastData = null;

  /** The event's other parts still in effect (another office's part of a watch, another zone segment). */
  function otherParts(a, key = eventKeyOf(a)) {
    return tracker.active().filter((x) => x.id !== a.id && eventKeyOf(x) === key);
  }

  /** The event as a whole: this message's sheet plus the counties of its other active parts. */
  function eventSheet(a, opts, parts) {
    return mergeSegmentSheets(
      buildFactSheet(a, opts),
      parts.map((x) => buildFactSheet(x, { status: "update", nowMs: opts.nowMs, mode: opts.mode })),
    );
  }

  function alertNewPayload(a, kind, extraAreas = []) {
    const parts = otherParts(a);
    const areas = [...new Set([...areasOf(a.areaDesc), ...extraAreas, ...unionAreas(parts)])];
    return {
      type: "alert.new",
      kind, // "new" | "upgrade" | "update"
      id: a.id,
      key: eventKeyOf(a), // one key per real event (VTEC), stable across updates
      event: a.event,
      emergencyLabel: emergencyLabel(a),
      tier: tierOf(a),
      box: raisesBox(a),
      areas,
      place: placeOf(areas),
      until: a.until,
      untilLabel: untilLabel(a, cfg.timeZone),
      chips: chipsOf(a, a._text ?? ""),
      severity: a.severity,
      urgency: a.urgency,
      certainty: a.certainty,
      senderName: a.senderName,
      headline: a.headline,
      sent: a.sent,
      url: a.url,
      mode: feed.mode, // "replay" events must never be read as live
      at: new Date(now()).toISOString(),
      // Built in code from the NWS message (lib/alerts/fact-sheet.mjs): what a
      // presenter reads from. Times in the county's local zone.
      // For an event issued in parts (a watch by several offices), the union of every part in effect.
      factSheet: eventSheet(a, { status: kind === "update" ? "update" : "new", nowMs: now(), mode: feed.mode }, parts),
    };
  }

  /** A warning or watch that ended: cancelled by NWS, or expired (NWS EXP or its time passed). */
  function alertEndPayload(alert, by, reason) {
    const isExp = by?.vtec?.length > 0 && by.vtec.every((v) => v.action === "EXP");
    const sheetStatus = reason === "cancelled" && !isExp ? "cancel" : "expire";
    const sheet = buildFactSheet(alert, { status: sheetStatus, nowMs: now(), mode: feed.mode, endedBy: by ?? alert });
    const areas = areasOf(alert.areaDesc);
    // Other parts of the same event still in effect: this end is only this part's (one office's counties).
    const remaining = otherParts(alert, eventKeyOf(alert)).filter((x) => x.id !== by?.id);
    const remainingAreas = unionAreas(remaining);
    return {
      type: "alert.end",
      kind: sheetStatus, // "cancel" | "expire"
      reason, // "cancelled" (an NWS CAN/EXP message) | "ended" (its time passed) | "dropped" (left the feed)
      id: alert.id,
      endedBy: by?.id ?? null,
      key: eventKeyOf(alert),
      event: alert.event,
      emergencyLabel: emergencyLabel(alert),
      tier: tierOf(alert),
      areas,
      endedAreas: by ? areasOf(by.areaDesc) : areas,
      until: alert.until,
      sent: by?.sent ?? null,
      senderName: alert.senderName,
      mode: feed.mode,
      at: new Date(now()).toISOString(),
      factSheet: sheet,
      // true when other parts of the event stay in effect (remainingAreas): only endedAreas ended.
      partial: remaining.length > 0,
      remainingAreas,
      remainingIds: remaining.map((x) => x.id),
    };
  }

  function handleChanges(ch, nowMs) {
    const announce = !ch.baseline || cfg.announceInitial;
    const fresh = ch.baseline && cfg.announceInitial ? ch.initial : ch.new;
    // One alert.new per real event: the zone segments of one warning, or the
    // offices' messages for one watch, arrive as separate alerts with one key.
    const freshIds = new Set(fresh.map((a) => a.id));
    const knownKeys = new Set(tracker.active().filter((a) => !freshIds.has(a.id)).map(eventKeyOf));
    /** @type {Map<string, any[]>} */
    const byKey = new Map();
    /** An event already on air gained a part (another office's counties): key -> its new messages */
    const gained = new Map();
    for (const a of announce ? fresh : []) {
      const k = eventKeyOf(a);
      if (knownKeys.has(k)) {
        gained.set(k, [...(gained.get(k) ?? []), a]);
        continue;
      }
      byKey.set(k, [...(byKey.get(k) ?? []), a]);
    }
    // The baseline (alerts already in effect when the sync starts) is not announced,
    // but the hub's registry must still know them: the speak guard checks every
    // line against their fact sheets ("alert.known": facts only, never read on air).
    if (ch.baseline && !cfg.announceInitial) {
      const known = new Map();
      for (const a of ch.initial ?? []) known.set(eventKeyOf(a), [...(known.get(eventKeyOf(a)) ?? []), a]);
      for (const list of known.values()) {
        emit("alert.known", { ...alertNewPayload(list[0], "known", list.slice(1).flatMap((x) => areasOf(x.areaDesc))), type: "alert.known" });
      }
    }
    for (const list of byKey.values()) {
      const a = list[0];
      const more = list.slice(1).flatMap((x) => areasOf(x.areaDesc));
      if (raisesBox(a)) {
        const item = boxItem(a, { timeZone: cfg.timeZone, kind: "new" });
        item.areas = [...new Set([...item.areas, ...more])];
        item.place = placeOf(item.areas);
        boxQueue.push({ ...item, addedAtMs: nowMs });
      }
      emit("alert.new", alertNewPayload(a, "new", more));
    }
    // Not a new alert to announce, but the hub must hold the event's new counties:
    // one alert.update per event, marked segmentAdded (the show runner does not re-read it).
    for (const list of gained.values()) {
      const a = list.find((x) => areasOf(x.areaDesc).some((ar) => /,\s*[A-Z]{2}$/.test(ar))) ?? list[0];
      emit("alert.update", { ...alertNewPayload(a, "update"), type: "alert.update", replaces: [], upgradedToEmergency: false, segmentAdded: true });
    }
    for (const u of ch.updated) {
      // Keep a box entry alive when its alert is updated (the id changes on every update).
      let inQueue = false;
      boxQueue = boxQueue.map((b) => {
        if (!u.replaces.includes(b.id)) return b;
        inQueue = true;
        return { ...boxItem(u.alert, { timeZone: cfg.timeZone, kind: b.kind }), addedAtMs: b.addedAtMs };
      });
      if (u.upgradedToEmergency) {
        if (!inQueue) boxQueue.push({ ...boxItem(u.alert, { timeZone: cfg.timeZone, kind: "upgrade" }), addedAtMs: nowMs });
        emit("alert.new", alertNewPayload(u.alert, "upgrade"));
      }
      // Every update, as facts, for the show runner (it decides whether an
      // update is worth re-announcing: severity up or NWS tags changed).
      if (!ch.baseline) emit("alert.update", { ...alertNewPayload(u.alert, "update"), type: "alert.update", replaces: u.replaces, upgradedToEmergency: !!u.upgradedToEmergency });
    }
    // Ends, for the show runner (Cheif says when a warning is cancelled or expires).
    if (!ch.baseline) {
      for (const c of ch.cancelled) if (c.alert) emit("alert.end", alertEndPayload(c.alert, c.by, "cancelled"));
      for (const x of ch.expired) if (x.alert) emit("alert.end", alertEndPayload(x.alert, null, x.reason));
    }
    // New-alert box auto-hide: each item shows for alertBoxSeconds, then leaves
    // (the overlay data recomputes from boxQueue; no event needed).
    pruneBox(nowMs);
    const n = { new: ch.new.length, updated: ch.updated.length, cancelled: ch.cancelled.length, expired: ch.expired.length };
    if (ch.baseline) n.initial = ch.initial.length;
    if (n.new || n.updated || n.cancelled || n.expired || ch.baseline) status.lastChangeAt = new Date(nowMs).toISOString();
    status.lastChanges = n;
  }

  /** One poll. Returns the published data. */
  async function tick() {
    const nowMs = now();
    status.lastAttemptAt = new Date(nowMs).toISOString();
    let maxAgeSeconds = null;
    try {
      const r = await feed.fetch();
      maxAgeSeconds = r.maxAgeSeconds ?? null;
      const t = now();
      let ch;
      if (r.status === 304) ch = tracker.tick(t);
      else ch = tracker.apply(r.features.filter((f) => inArea(f, area)), t);
      if (r.status !== 304 && r.updated) status.feedUpdated = r.updated;
      handleChanges(ch, t);
      lastSuccessMs = t;
      status.lastSuccessAt = new Date(t).toISOString();
      status.error = null;
      status.consecutiveFailures = 0;
    } catch (e) {
      const t = now();
      handleChanges(tracker.tick(t), t);
      status.error = e?.message ? String(e.message) : String(e);
      status.consecutiveFailures++;
      log(`[alerts] poll failed (${status.consecutiveFailures}): ${status.error}`);
    }
    const data = buildAndPublish(now());
    return { data, maxAgeSeconds };
  }

  /** Build the overlay data from what the sync holds now and publish it. */
  function buildAndPublish(t) {
    const failed = status.consecutiveFailures > 0;
    status.stale = lastSuccessMs == null || failed || t - lastSuccessMs > cfg.staleAfterMs;
    status.state = lastSuccessMs == null ? (failed ? "error" : "starting") : status.stale ? "stale" : "ok";
    status.activeCount = lastSuccessMs == null ? null : tracker.active().length;
    const data = buildOverlayData({
      active: tracker.active(),
      nowMs: t,
      timeZone: cfg.timeZone,
      status: { ...status },
      mode: feed.mode,
      boxQueue: boxQueue.map(({ addedAtMs, ...b }) => ({ ...b, addedAt: new Date(addedAtMs).toISOString() })),
      counterMaxTier: cfg.counterMaxTier,
      tickerMaxTier: cfg.tickerMaxTier,
    });
    data.bug.rate = speed; // replay clocks run faster than real time
    lastData = data;
    publish(data);
    scheduleBoxHide(t);
    return data;
  }

  /**
   * Polls are 30-60 s apart, so the box would stay up until the next poll: while
   * the sync runs, republish (no poll) when the oldest box item's time is up.
   */
  function scheduleBoxHide(t) {
    if (boxTimer) clearTimer(boxTimer);
    boxTimer = null;
    if (!running || !boxQueue.length) return;
    const due = Math.min(...boxQueue.map((b) => b.addedAtMs + boxMs));
    boxTimer = setTimer(() => {
      boxTimer = null;
      if (!running) return;
      const n = now();
      const before = boxQueue.length;
      pruneBox(n);
      if (boxQueue.length !== before) buildAndPublish(n);
      else scheduleBoxHide(n);
    }, Math.max(50, Math.round((due - t) / speed)));
  }

  /** Next delay in ms (real time), honouring Cache-Control max-age and backing off on failure. */
  function nextDelay(maxAgeSeconds) {
    let ms;
    if (status.consecutiveFailures > 0) {
      ms = Math.min(cfg.pollMs * 2 ** (status.consecutiveFailures - 1), cfg.maxBackoffMs);
    } else {
      ms = Math.max(cfg.pollMs, cfg.minPollMs, (maxAgeSeconds ?? 0) * 1000);
    }
    return Math.max(200, Math.round(ms / speed));
  }

  async function loop() {
    if (!running) return;
    let maxAge = null;
    try {
      ({ maxAgeSeconds: maxAge } = await tick());
    } catch (e) {
      log(`[alerts] tick error: ${e?.stack ?? e}`);
    }
    if (!running) return;
    if (cfg.onTick) {
      const stop = await cfg.onTick();
      if (stop === false) return;
    }
    timer = setTimer(loop, nextDelay(maxAge));
  }

  return {
    tick,
    nextDelay,
    start() {
      if (running) return;
      running = true;
      loop();
    },
    stop() {
      running = false;
      if (timer) clearTimer(timer);
      timer = null;
      if (boxTimer) clearTimer(boxTimer);
      boxTimer = null;
    },
    reset() {
      tracker.reset();
      boxQueue = [];
      if (boxTimer) clearTimer(boxTimer);
      boxTimer = null;
      lastSuccessMs = null;
      Object.assign(status, { state: "starting", stale: true, lastSuccessAt: null, lastChangeAt: null, feedUpdated: null, error: null, consecutiveFailures: 0, lastChanges: null, activeCount: null });
    },
    status: () => ({ ...status }),
    lastData: () => lastData,
    tracker,
  };
}
