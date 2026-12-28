// What a per-scene output page (app/[inputNumber]) draws from the master
// state: the live overlays its scene config does not hide, each with its live
// props (the scene's own props underneath, the master's on top). The page and
// the tests use this one function, so "what the hub says is on air" and "what
// the page draws" are computed the same way.

/**
 * @param {{ live?: { id: string, enabled?: boolean, offsetX?: number, offsetY?: number }[], liveOverlayProps?: Record<string, any>, inputOverlayConfigs?: Record<string, any> }} state
 * @param {string | null} inputKey the page's scene (OBS scene uuid / vMix input key)
 * @param {{ isActive?: boolean, showInputSpecific?: boolean }} [o]
 * @returns {{ live: { id: string, enabled: true, offsetX: number, offsetY: number }[], props: Record<string, Record<string, any>> }}
 */
export function effectiveOutput(state, inputKey, { isActive = false, showInputSpecific = false } = {}) {
  if (!inputKey) return { live: [], props: {} };
  const config = state?.inputOverlayConfigs?.[inputKey];
  const live = [];
  for (const master of state?.live ?? []) {
    const entry = config?.overlays?.[master.id];
    if (entry?.enabled === false) continue;
    if (master.enabled) live.push({ id: master.id, enabled: true, offsetX: master.offsetX ?? 0, offsetY: master.offsetY ?? 0 });
  }
  const props = {};
  for (const s of live) {
    const entry = config?.overlays?.[s.id];
    const own = state?.liveOverlayProps?.[s.id] ?? {};
    props[s.id] = isActive && entry?.enabled === true && showInputSpecific && entry?.props ? { ...entry.props, ...own } : { ...own };
  }
  return { live, props };
}

/** Stable JSON (sorted keys) for comparing props. */
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/**
 * The page's render report (socket "render:report"): what it drew, for the
 * hub's on-air state to say whether the page matches the master state.
 * @param {{ path: string, inputKey: string | null, active: boolean, hubRev?: number | null, overlays: { id: string, phase?: string, props?: any }[] }} r
 */
export function renderReport(r) {
  return {
    path: String(r.path ?? ""),
    inputKey: r.inputKey ?? null,
    active: !!r.active,
    hubRev: Number.isFinite(r.hubRev) ? r.hubRev : null,
    overlays: (r.overlays ?? []).map((o) => ({ id: String(o.id), phase: o.phase ?? "entered", props: o.props ?? {} })),
  };
}

/**
 * Does a page's report match what the master state says that page should draw?
 * @returns {{ matches: boolean, missing: string[], extra: string[], propsDiffer: string[] }}
 */
export function compareRendered(state, report) {
  const want = effectiveOutput(state, report.inputKey, { isActive: report.active, showInputSpecific: false });
  const drawn = report.overlays.filter((o) => o.phase !== "leaving");
  const wantIds = new Set(want.live.map((o) => o.id));
  const drawnIds = new Set(drawn.map((o) => o.id));
  const missing = [...wantIds].filter((id) => !drawnIds.has(id));
  const extra = [...drawnIds].filter((id) => !wantIds.has(id));
  const propsDiffer = drawn.filter((o) => wantIds.has(o.id) && stableJson(o.props) !== stableJson(want.props[o.id] ?? {})).map((o) => o.id);
  // per-scene props (showInputSpecific) sit under the master's: compare only the master's keys when they differ that way
  const realDiff = propsDiffer.filter((id) => {
    const p = drawn.find((o) => o.id === id)?.props ?? {};
    const w = want.props[id] ?? {};
    return Object.keys(w).some((k) => stableJson(p[k]) !== stableJson(w[k]));
  });
  return { matches: !missing.length && !extra.length && !realDiff.length, missing, extra, propsDiffer: realDiff };
}
