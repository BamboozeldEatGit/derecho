// What the alert sync has in effect, for the presenters and the speak guard:
// the sync's own published data (the on-screen counter, ticker and radar
// warnings layer), never the hub's alert registry. The registry only holds
// alerts the sync announced while the hub was up, so it misses everything
// that was already in effect when the show started (in the 2026-12-20
// rehearsal its list was empty while the counter showed a Flash Flood
// Warning and a Tornado Watch, and Gale told viewers there were no alerts).
//
// inView: alerts with an NWS polygon that overlaps the radar view's bounds
// ([west, south, east, north]). Zone-based alerts (most watches) carry no
// polygon, so whether they are in view is unknown; they are listed apart.

const WARNING_TIERS = new Set(["emergency", "short-fused-warning", "life-threatening-warning", "warning"]);

/** [w, s, e, n] of a list of rings ([lon, lat] pairs), or null. */
export function ringsBbox(rings) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const r of rings ?? []) for (const [lon, lat] of r ?? []) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat);
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/** Do two [w, s, e, n] boxes overlap? */
export function bboxOverlap(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 4 || b.length < 4) return false;
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

const isWarningTier = (t) => WARNING_TIERS.has(t);

/**
 * The sync's alerts in effect, and those in a radar view.
 * @param {any} data   the alert sync's published data (hub alertData)
 * @param {{ bounds?: number[] | null }} [o]
 */
export function syncedAlerts(data, { bounds = null } = {}) {
  if (!data || !data.counter) return { known: false, totals: null, counts: [], inEffect: [], inView: [], zoneBased: [], inViewKnown: false };
  const polys = new Map();
  for (const w of data.warnings?.items ?? []) {
    const bb = ringsBbox(w.polygons);
    if (!bb) continue;
    polys.set(w.key ?? w.id, bb);
    polys.set(w.id, bb);
  }
  const haveBounds = Array.isArray(bounds) && bounds.length >= 4;
  const inEffect = (data.ticker?.items ?? []).map((t) => {
    const bb = polys.get(t.key) ?? polys.get(t.id) ?? null;
    return {
      id: t.id,
      key: t.key ?? null,
      event: t.emergencyLabel ?? t.event,
      tier: t.tier ?? null,
      warning: isWarningTier(t.tier) || /Warning$|Emergency$/.test(t.emergencyLabel ?? t.event ?? ""),
      areas: t.areas ?? [],
      place: t.place ?? null,
      until: t.untilLabel ?? null,
      inView: bb && haveBounds ? bboxOverlap(bb, bounds) : null,
    };
  });
  const totals = data.counter?.totals ?? null;
  return {
    known: true,
    totals,
    counts: (data.counter?.items ?? []).map((i) => ({ label: i.label, count: i.count, event: i.event ?? null })),
    inEffect,
    inView: inEffect.filter((a) => a.inView === true),
    zoneBased: inEffect.filter((a) => a.inView === null),
    inViewKnown: haveBounds,
  };
}

/** The guard's summary: how many alerts (and warnings, watches) the sync has in effect, nationally and in view. */
export function syncSummary(data, { bounds = null } = {}) {
  const s = syncedAlerts(data, { bounds });
  if (!s.known) return null;
  const t = s.totals ?? {};
  const nat = s.inEffect;
  return {
    alerts: Math.max(Number(t.all) || 0, nat.length),
    warnings: Math.max(Number(t.warnings) || 0, nat.filter((a) => a.warning).length),
    watches: Math.max(Number(t.watches) || 0, nat.filter((a) => /Watch$/.test(a.event ?? "")).length),
    inView: s.inView.length,
    inViewWarnings: s.inView.filter((a) => a.warning).length,
    // Every event's count on the sync's counter (all tiers), by its NWS name: { "Tornado Warning": 2 }.
    byEvent: Object.fromEntries((data.counter?.byEvent?.length ? data.counter.byEvent : data.counter?.items ?? []).map((i) => [i.emergencyLabel ?? i.event ?? String(i.label ?? "").replace(/(Warning|Watch|Advisory|Statement|Emergency)(e?s)$/, "$1"), Number(i.count) || 0])),
  };
}
