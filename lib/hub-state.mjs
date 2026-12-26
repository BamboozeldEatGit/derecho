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
