// lib/state-ops.ts
// Pure state transformation functions for the overlay controller.
// Used by both the browser store (lib/store.ts) and the hub (socket-server.mjs).
// No browser APIs (localStorage, window), no socket imports — just pure
// state transformations: (state, ...args) => newState.

export interface OverlayState {
  id: string;
  enabled: boolean;
  offsetX: number;
  offsetY: number;
}

export interface KeybindMap {
  [key: string]: string;
}

export interface InputOverlayEntry {
  enabled: boolean;
  props: Record<string, any>;
}

export interface InputOverlayConfig {
  overlays: Record<string, InputOverlayEntry>;
  overlayProps?: Record<string, Record<string, any>>;
  autoApply?: boolean;
  transitionDelay?: number;
}

export interface PreviewTabState {
  id: string;
  name: string;
  color: string;
  overlays: OverlayState[];
  overlayProps: Record<string, Record<string, any>>;
  nextSourceKey: string | null;
}

/** A scene's required / forbidden components (lib/scenes/scene-rules.mjs). */
export interface SceneRule {
  required: { id: string; props?: Record<string, any>; fill?: "always" | "if-empty" }[];
  forbidden: string[];
}

export interface AppState {
  /** The hub state this copy is based on (socket-server.mjs publishState; lib/hub-state.mjs merge). */
  hubRev?: number;
  preview: OverlayState[];
  live: OverlayState[];
  keybinds: KeybindMap;
  previewOverlayProps: Record<string, Record<string, any>>;
  liveOverlayProps: Record<string, Record<string, any>>;
  inputOverlayConfigs: Record<string, InputOverlayConfig>;
  /** Scene rules edited in /controls, by scene name (lib/scenes/scene-rules.mjs); a scene not here uses its default. */
  sceneRules?: Record<string, SceneRule>;
  transitionSource?: "manual" | "input";
  disableAnimation?: boolean;
  vmixActiveInputKey: string | null;
  obsActiveSceneUuid: string | null;
  previousLiveOverlayProps: Record<string, Record<string, any>>;
  broadcastMode: "vmix" | "obs";
  obsUrl: string;
  obsConnected: boolean;
  sceneTransitionVideoEndedAt: number | null;
  addedOverlays?: string[];
  hubDisconnectSeconds?: number;
  nextSourceKey?: string | null;
  previewTabs: Record<string, PreviewTabState>;
  activePreviewTab: string;
}

/* ------------------------------------------------------------------ */
/*  Core overlay / preview operations                                 */
/* ------------------------------------------------------------------ */

export function setOverlayProp(
  state: AppState,
  overlayId: string,
  key: string,
  value: any
): AppState {
  return {
    ...state,
    previewOverlayProps: {
      ...state.previewOverlayProps,
      [overlayId]: {
        ...state.previewOverlayProps[overlayId],
        [key]: value,
      },
    },
  };
}

export function togglePreview(state: AppState, id: string): AppState {
  const exists = state.preview.some((o) => o.id === id);
  if (!exists) return state;
  return {
    ...state,
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, enabled: !o.enabled } : o
    ),
  };
}

export function setPreviewOffset(
  state: AppState,
  id: string,
  offsetX: number,
  offsetY: number
): AppState {
  return {
    ...state,
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, offsetX, offsetY } : o
    ),
  };
}

export function setKeybind(
  state: AppState,
  key: string,
  overlayId: string | null
): AppState {
  const next = { ...state.keybinds };
  if (overlayId) next[key] = overlayId;
  else delete next[key];
  return { ...state, keybinds: next };
}

export function clearKeybind(state: AppState, action: string): AppState {
  const next = { ...state.keybinds };
  for (const k of Object.keys(next)) {
    if (next[k] === action) delete next[k];
  }
  return { ...state, keybinds: next };
}

export function stageOverlay(state: AppState, id: string): AppState {
  const added = state.addedOverlays ?? [];
  return {
    ...state,
    addedOverlays: added.includes(id) ? added : [...added, id],
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, enabled: true } : o
    ),
  };
}

export function unstageOverlay(state: AppState, id: string): AppState {
  return {
    ...state,
    addedOverlays: (state.addedOverlays ?? []).filter((x) => x !== id),
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, enabled: false } : o
    ),
  };
}

export function setBroadcastActiveKey(
  state: AppState,
  key: string | null
): AppState {
  return {
    ...state,
    vmixActiveInputKey:
      state.broadcastMode === "vmix" ? key : state.vmixActiveInputKey,
    obsActiveSceneUuid:
      state.broadcastMode === "obs" ? key : state.obsActiveSceneUuid,
    previousLiveOverlayProps: JSON.parse(
      JSON.stringify(state.liveOverlayProps)
    ),
  };
}

export function setBroadcastMode(state: AppState, mode: "vmix" | "obs"): AppState {
  return { ...state, broadcastMode: mode };
}

export function setObsUrl(state: AppState, url: string): AppState {
  return { ...state, obsUrl: url };
}

export function setObsConnected(state: AppState, connected: boolean): AppState {
  return { ...state, obsConnected: connected };
}

export function setSceneTransitionVideoEnded(state: AppState): AppState {
  return { ...state, sceneTransitionVideoEndedAt: Date.now() };
}

export function resetSceneTransitionVideoEnded(state: AppState): AppState {
  return { ...state, sceneTransitionVideoEndedAt: null };
}

export function setHubDisconnectSeconds(state: AppState, seconds: number): AppState {
  const n = Math.max(3, Math.min(30, Math.round(seconds)));
  return { ...state, hubDisconnectSeconds: n };
}

export function setNextSourceKey(state: AppState, key: string | null): AppState {
  return { ...state, nextSourceKey: key };
}

export function transitionToLive(
  state: AppState,
  source?: "manual" | "input",
  disableAnimation?: boolean
): AppState {
  return {
    ...state,
    live: state.preview.map((o) => ({ ...o })),
    liveOverlayProps: JSON.parse(JSON.stringify(state.previewOverlayProps)),
    transitionSource: source ?? "manual",
    disableAnimation: disableAnimation ?? false,
  };
}

/* ------------------------------------------------------------------ */
/*  Preview Tab (ME bus) operations                                   */
/* ------------------------------------------------------------------ */

export function setActivePreviewTab(state: AppState, tabId: string): AppState {
  if (!(tabId in state.previewTabs)) return state;
  const tab = state.previewTabs[tabId];
  return {
    ...state,
    activePreviewTab: tabId,
    preview: tab.overlays.map((o) => ({ ...o })),
    previewOverlayProps: JSON.parse(JSON.stringify(tab.overlayProps)),
  };
}

export function setTabOverlayProp(
  state: AppState,
  tabId: string,
  overlayId: string,
  key: string,
  value: any
): AppState {
  const tab = state.previewTabs[tabId];
  if (!tab) return state;
  const nextProps = {
    ...tab.overlayProps,
    [overlayId]: { ...tab.overlayProps[overlayId], [key]: value },
  };
  let next = {
    ...state,
    previewTabs: {
      ...state.previewTabs,
      [tabId]: { ...tab, overlayProps: nextProps },
    },
  };
  if (next.activePreviewTab === tabId) {
    next = {
      ...next,
      previewOverlayProps: JSON.parse(JSON.stringify(nextProps)),
    };
  }
  return next;
}

export function setTabOverlayEnabled(
  state: AppState,
  tabId: string,
  overlayId: string,
  enabled: boolean
): AppState {
  const tab = state.previewTabs[tabId];
  if (!tab) return state;
  const nextOverlays = tab.overlays.map((o) =>
    o.id === overlayId ? { ...o, enabled } : o
  );
  let next = {
    ...state,
    previewTabs: {
      ...state.previewTabs,
      [tabId]: { ...tab, overlays: nextOverlays },
    },
  };
  if (next.activePreviewTab === tabId) {
    next = {
      ...next,
      preview: state.preview.map((o) =>
        o.id === overlayId ? { ...o, enabled } : o
      ),
    };
  }
  return next;
}

export function setTabOverlayOffset(
  state: AppState,
  tabId: string,
  overlayId: string,
  offsetX: number,
  offsetY: number
): AppState {
  const tab = state.previewTabs[tabId];
  if (!tab) return state;
  const nextOverlays = tab.overlays.map((o) =>
    o.id === overlayId ? { ...o, offsetX, offsetY } : o
  );
  let next = {
    ...state,
    previewTabs: {
      ...state.previewTabs,
      [tabId]: { ...tab, overlays: nextOverlays },
    },
  };
  if (next.activePreviewTab === tabId) {
    next = {
      ...next,
      preview: state.preview.map((o) =>
        o.id === overlayId ? { ...o, offsetX, offsetY } : o
      ),
    };
  }
  return next;
}

export function setTabNextSourceKey(
  state: AppState,
  tabId: string,
  key: string | null
): AppState {
  const tab = state.previewTabs[tabId];
  if (!tab) return state;
  return {
    ...state,
    previewTabs: {
      ...state.previewTabs,
      [tabId]: { ...tab, nextSourceKey: key },
    },
  };
}

export function transitionTabToLive(
  state: AppState,
  tabId: string,
  source?: "manual" | "input",
  disableAnimation?: boolean
): AppState {
  const tab = state.previewTabs[tabId];
  if (!tab) return state;
  return {
    ...state,
    live: tab.overlays.map((o) => ({ ...o })),
    liveOverlayProps: JSON.parse(JSON.stringify(tab.overlayProps)),
    transitionSource: source ?? "manual",
    disableAnimation: disableAnimation ?? false,
  };
}

/* ------------------------------------------------------------------ */
/*  Input overlay config operations (need overlayMap/config passed in) */
/* ------------------------------------------------------------------ */

export function setInputOverlayConfig(
  state: AppState,
  inputKey: string,
  config: InputOverlayConfig | null
): AppState {
  const next = { ...state.inputOverlayConfigs };
  if (config) next[inputKey] = config;
  else delete next[inputKey];
  return { ...state, inputOverlayConfigs: next };
}

export function applyInputOverlayConfig(
  state: AppState,
  inputKey: string
): AppState | null {
  const config = state.inputOverlayConfigs?.[inputKey];
  if (!config) return null;
  const nextPreview = state.preview.map((s) => {
    const entry = config.overlays[s.id];
    if (entry) return { ...s, enabled: entry.enabled };
    return s;
  });
  const nextProps: Record<string, Record<string, any>> = {
    ...state.previewOverlayProps,
  };
  for (const [overlayId, entry] of Object.entries(config.overlays)) {
    nextProps[overlayId] = { ...nextProps[overlayId], ...entry.props };
  }
  if (config.overlayProps) {
    for (const [overlayId, props] of Object.entries(config.overlayProps)) {
      nextProps[overlayId] = { ...nextProps[overlayId], ...props };
    }
  }
  const staged = {
    ...state,
    preview: nextPreview,
    previewOverlayProps: nextProps,
  };
  return transitionToLive(staged, "input", false);
}

export function previewTabInputOverlayConfig(
  state: AppState,
  tabId: string,
  inputKey: string | null
): AppState {
  if (!inputKey) return state;
  const tab = state.previewTabs[tabId];
  const config = state.inputOverlayConfigs?.[inputKey];
  if (!tab || !config) return state;
  const nextOverlays = tab.overlays.map((s) => {
    const entry = config.overlays[s.id];
    if (entry) return { ...s, enabled: entry.enabled };
    return s;
  });
  const nextProps: Record<string, Record<string, any>> = { ...tab.overlayProps };
  for (const [overlayId, entry] of Object.entries(config.overlays)) {
    nextProps[overlayId] = { ...nextProps[overlayId], ...entry.props };
  }
  if (config.overlayProps) {
    for (const [overlayId, props] of Object.entries(config.overlayProps)) {
      nextProps[overlayId] = { ...nextProps[overlayId], ...props };
    }
  }
  let next = {
    ...state,
    previewTabs: {
      ...state.previewTabs,
      [tabId]: { ...tab, overlays: nextOverlays, overlayProps: nextProps },
    },
  };
  if (next.activePreviewTab === tabId) {
    next = {
      ...next,
      preview: nextOverlays,
      previewOverlayProps: JSON.parse(JSON.stringify(nextProps)),
    };
  }
  return next;
}

export function applyTabInputOverlayConfig(
  state: AppState,
  tabId: string,
  inputKey: string
): AppState {
  const staged = previewTabInputOverlayConfig(state, tabId, inputKey);
  return transitionTabToLive(staged, tabId, "input", false);
}

/* ------------------------------------------------------------------ */
/*  Prop action (needs overlayMap passed in)                          */
/* ------------------------------------------------------------------ */

export interface PropActionResult {
  state: AppState;
  changedProps: Record<string, any> | null;
}

export function runPropAction(
  state: AppState,
  overlayId: string,
  propKey: string,
  overlayMap: Record<string, { props?: Array<{ key: string; action?: any }> }>
): PropActionResult {
  const config = overlayMap[overlayId];
  const propDef = config?.props?.find((p) => p.key === propKey);
  if (!propDef?.action) return { state, changedProps: null };
  const action = propDef.action;
  const currentProps = { ...(state.previewOverlayProps[overlayId] ?? {}) };
  const nextProps: Record<string, any> = { ...currentProps };

  switch (action.type) {
    case "increment":
      for (const target of action.targets ?? []) {
        nextProps[target] = (currentProps[target] ?? 0) + (action.by ?? 1);
      }
      break;
    case "set":
      for (const target of action.targets ?? []) {
        nextProps[target] = action.value;
      }
      break;
    case "cycle": {
      const steps = action.steps;
      if (steps?.length) {
        const idx = steps.findIndex((s: any) =>
          Object.entries(s).every(([k, v]) => currentProps[k] === v)
        );
        const next = steps[(idx + 1) % steps.length];
        for (const [k, v] of Object.entries(next)) nextProps[k] = v;
      }
      break;
    }
  }

  return {
    state: {
      ...state,
      previewOverlayProps: {
        ...state.previewOverlayProps,
        [overlayId]: nextProps,
      },
    },
    changedProps: nextProps,
  };
}
