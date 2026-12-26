// The hub's alert registry: the latest fact sheet for every alert the sync
// announced, updated or ended, by id and by event key, read on the sync clock.
// Read-only for agents (Agent Mode alerts.fact / alerts.recap); written only
// from the sync's /data events. Also keeps the guard's context: texts the
// presenters were given (briefings, SPC and radar tool results), so the speak
// guard can check a line that is not about one alert.

import { refreshFactSheet } from "./fact-sheet.mjs";

/**
 * @param {{ now: () => number, keepMs?: number, contextMs?: number, contextCap?: number }} o
 *   now: the sync clock (replay clock in a replay)
 */
export function createAlertRegistry({ now, keepMs = 6 * 3600_000, contextMs = 3 * 3600_000, contextCap = 200 }) {
  /** key -> { sheet, ids: Set<string>, partial: any[], updatedAt } */
  const byKey = new Map();
  /** id -> key */
  const keyOfId = new Map();
  /** @type {{ at: number, text: string, source: string, speaker: string | null }[]} */
  let context = [];

  function prune() {
    const cut = now() - keepMs;
    for (const [k, v] of byKey) {
      if (v.sheet.state !== "active" && v.updatedAt < cut) {
        byKey.delete(k);
        for (const id of v.ids) keyOfId.delete(id);
      }
    }
    const ccut = now() - contextMs;
    context = context.filter((c) => c.at >= ccut).slice(-contextCap);
  }

  const countyKeys = (cs) => (cs ?? []).map((c) => c.area ?? c.label ?? String(c));

  /** Take a sync event: alert.new, alert.known, alert.update or alert.end (each carries factSheet). */
  function ingest(evt) {
    const sheet = evt?.factSheet;
    if (!sheet || !sheet.key) return null;
    prune();
    const t = now();
    const cur = byKey.get(sheet.key);
    // alert.known (the sync's baseline) never replaces what an announcement, update or end already set.
    if (evt.type === "alert.known" && cur) return { key: sheet.key, partial: false, known: true };
    for (const id of [evt.id, sheet.id, evt.endedBy, ...(evt.replaces ?? [])].filter(Boolean)) keyOfId.set(id, sheet.key);
    if (evt.type === "alert.end" && cur && cur.sheet.status !== "cancel" && cur.sheet.status !== "expire") {
      // One part ended and the rest continue (a cancel for some counties, or one
      // office's part of a watch issued by several): the event stays active
      // with the other parts' counties. The sync marks such an end partial.
      const endedCounties = sheet.end?.counties?.length ? sheet.end.counties : sheet.counties ?? [];
      const ended = new Set(countyKeys(endedCounties));
      const remaining = countyKeys(cur.sheet.counties).filter((c) => !ended.has(c));
      const partialBySync = evt.partial === true && (evt.remainingAreas ?? []).length > 0;
      if ((partialBySync || evt.reason === "cancelled") && remaining.length && endedCounties.length && (partialBySync || sheet.end?.counties?.length)) {
        cur.partial.push({ at: t, kind: evt.kind, counties: endedCounties, by: evt.endedBy });
        cur.sheet = { ...cur.sheet, counties: cur.sheet.counties.filter((c) => !ended.has(c.area ?? c.label)) };
        cur.updatedAt = t;
        return { key: sheet.key, partial: true };
      }
    }
    const entry = cur ?? { sheet, ids: new Set(), partial: [], updatedAt: t, firstSeen: t, near: [] };
    // Every "will be near" time NWS gave for this event, across its updates (the guard checks old ones too).
    for (const n of sheet.willBeNearAll ?? []) if (!entry.near.some((x) => x.at === n.at && x.places.join() === n.places.join())) entry.near.push(n);
    entry.sheet = sheet;
    entry.updatedAt = t;
    for (const id of [evt.id, sheet.id].filter(Boolean)) entry.ids.add(id);
    byKey.set(sheet.key, entry);
    return { key: sheet.key, partial: false };
  }

  function entryOf(idOrKey) {
    if (!idOrKey) return null;
    return byKey.get(idOrKey) ?? byKey.get(keyOfId.get(idOrKey)) ?? null;
  }

  /** The current state of an alert by any id it ever had (or its key), on the sync clock. */
  function get(idOrKey) {
    const e = entryOf(String(idOrKey ?? "").trim());
    if (!e) return null;
    const s = refreshFactSheet(e.sheet, now());
    return { ...s, latestId: e.sheet.id, superseded: idOrKey !== e.sheet.id && idOrKey !== e.sheet.key, partialEnds: e.partial, nearHistory: e.near };
  }

  /** Latest sheet per key, on the sync clock. */
  function all({ includeEnded = true, endedWithinMs = null } = {}) {
    prune();
    const t = now();
    const out = [];
    for (const e of byKey.values()) {
      const s = refreshFactSheet(e.sheet, t);
      if (s.state !== "active" && s.state !== "expiring") {
        if (!includeEnded) continue;
        if (endedWithinMs != null && t - e.updatedAt > endedWithinMs) continue;
      }
      out.push({ ...s, latestId: e.sheet.id, partialEnds: e.partial, nearHistory: e.near, firstSeen: new Date(e.firstSeen).toISOString() });
    }
    return out.sort((a, b) => a.rank - b.rank);
  }

  function addContext(text, source, speaker = null) {
    const s = String(text ?? "").trim();
    if (!s) return { ok: false };
    context.push({ at: now(), text: s.slice(0, 20000), source: String(source ?? "unknown"), speaker });
    prune();
    return { ok: true, size: context.length };
  }

  return {
    ingest,
    get,
    all,
    active: () => all({ includeEnded: false }),
    addContext,
    contextTexts: (speaker = null) => (prune(), context.filter((c) => !speaker || !c.speaker || c.speaker === speaker).map((c) => c.text)),
    size: () => byKey.size,
    clear() {
      byKey.clear();
      keyOfId.clear();
      context = [];
    },
  };
}
