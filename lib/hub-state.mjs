// The hub's empty default state (socket-server.mjs defaultState): no overlay
// registered live and none in any preview tab. A hub that just (re)started
// holds it until a browser gives it the real state; a browser that adopted it
// would wipe its own overlays (lib/store.ts pushes its state instead).

/** @param {any} st */
export function isEmptyHubState(st) {
  if (!st || typeof st !== "object") return true;
  const live = Array.isArray(st.live) ? st.live : [];
  const tabs = Object.values(st.previewTabs ?? {});
  return live.length === 0 && tabs.every((t) => !Array.isArray(t?.overlays) || t.overlays.length === 0);
}

// ---------------------------------------------------------------------------
// Who owns the show state (the props bug, 2026-12-27)
// ---------------------------------------------------------------------------
// The hub used to take any browser's whole state:update as the truth. Every
// page (the layout's BroadcastAutoApplyProvider runs on the OBS outputs too)
// pushes its whole state on every OBS scene / stinger event, so an agent's
// overlay change made in the ~1-2 s around a scene change was overwritten by a
// page's older copy (last writer wins) and never reached the screen. Now:
//   - output pages never push (lib/store.ts isOutputPath), and keep their own
//     scene fields when they adopt the hub's state;
//   - every hub state carries hubRev; a browser's update is merged three ways
//     against the state it was based on: only what that browser changed is
//     taken, everything the hub changed since stays.

/** The fields agents and the operator change; merged three ways. */
export const SHOW_KEYS = ["live", "liveOverlayProps", "preview", "previewOverlayProps", "previewTabs", "activePreviewTab", "inputOverlayConfigs", "previousLiveOverlayProps", "transitionSource", "disableAnimation", "addedOverlays", "sceneRules"];
/** Keyed maps merged per key (one overlay's props, one tab, one scene config). */
const MAP_KEYS = new Set(["liveOverlayProps", "previewOverlayProps", "previewTabs", "inputOverlayConfigs", "previousLiveOverlayProps", "sceneRules"]);
/** Fields an output page keeps from its own OBS / vMix connection when it adopts the hub's state. */
export const OUTPUT_LOCAL_KEYS = ["obsActiveSceneUuid", "vmixActiveInputKey", "sceneTransitionVideoEndedAt", "obsConnected"];

/** OBS / vMix output pages: they draw the state, they never change it. */
export function isOutputPath(pathname) {
  return /^\/(\d+|streamout|previewout|voice|scene\/[\w-]+|replay\/render[\w/-]*)\/?$/.test(String(pathname ?? ""));
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Merge a browser's state into the hub's.
 * @param {any} hub the hub's state now
 * @param {any} incoming the browser's state (incoming.hubRev = the hub state it was based on)
 * @param {(rev: number) => any} baseOf the hub's state at a past rev, or null when it is no longer kept
 * @returns {{ state: any, mode: "current" | "merged" | "stale" }}
 */
export function mergeBrowserState(hub, incoming, baseOf) {
  const rev = Number.isFinite(incoming?.hubRev) ? incoming.hubRev : null;
  if (!hub || isEmptyHubState(hub)) return { state: { ...incoming }, mode: "current" };
  if (rev != null && rev === hub.hubRev) return { state: { ...incoming }, mode: "current" };
  const base = rev != null ? baseOf(rev) : null;
  const out = { ...incoming };
  if (!base) {
    // Too old to merge: the browser keeps its own page fields, the hub keeps the show.
    for (const k of SHOW_KEYS) if (k in hub) out[k] = hub[k];
    return { state: out, mode: "stale" };
  }
  for (const k of SHOW_KEYS) {
    if (!(k in hub) && !(k in incoming)) continue;
    if (same(incoming[k], base[k])) {
      out[k] = hub[k]; // the browser did not touch it: the hub's (newer) value stays
      continue;
    }
    if (MAP_KEYS.has(k) && incoming[k] && typeof incoming[k] === "object" && hub[k] && typeof hub[k] === "object") {
      const m = { ...hub[k] };
      const keys = new Set([...Object.keys(incoming[k]), ...Object.keys(base[k] ?? {})]);
      for (const sub of keys) {
        if (same(incoming[k][sub], base[k]?.[sub])) continue;
        if (incoming[k][sub] === undefined) delete m[sub];
        else m[sub] = incoming[k][sub];
      }
      out[k] = m;
    } else out[k] = incoming[k]; // the browser changed it (an operator's click): theirs
  }
  return { state: out, mode: "merged" };
}
