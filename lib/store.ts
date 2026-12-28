import { overlays, overlayMap } from "@/user/overlays/registry";
import { isEmptyHubState, isOutputPath, OUTPUT_LOCAL_KEYS } from "./hub-state.mjs";
import {
  type AppState,
  type OverlayState,
  type KeybindMap,
  type InputOverlayEntry,
  type InputOverlayConfig,
  type PreviewTabState,
  setOverlayProp as opsSetOverlayProp,
  togglePreview as opsTogglePreview,
  setPreviewOffset as opsSetPreviewOffset,
  setKeybind as opsSetKeybind,
  clearKeybind as opsClearKeybind,
  stageOverlay as opsStageOverlay,
  unstageOverlay as opsUnstageOverlay,
  setBroadcastActiveKey as opsSetBroadcastActiveKey,
  setBroadcastMode as opsSetBroadcastMode,
  setObsUrl as opsSetObsUrl,
  setObsConnected as opsSetObsConnected,
  setSceneTransitionVideoEnded as opsSetSceneTransitionVideoEnded,
  resetSceneTransitionVideoEnded as opsResetSceneTransitionVideoEnded,
  setHubDisconnectSeconds as opsSetHubDisconnectSeconds,
  setNextSourceKey as opsSetNextSourceKey,
  transitionToLive as opsTransitionToLive,
  setActivePreviewTab as opsSetActivePreviewTab,
  setTabOverlayProp as opsSetTabOverlayProp,
  setTabOverlayEnabled as opsSetTabOverlayEnabled,
  setTabOverlayOffset as opsSetTabOverlayOffset,
  setTabNextSourceKey as opsSetTabNextSourceKey,
  transitionTabToLive as opsTransitionTabToLive,
  setInputOverlayConfig as opsSetInputOverlayConfig,
  applyInputOverlayConfig as opsApplyInputOverlayConfig,
  previewTabInputOverlayConfig as opsPreviewTabInputOverlayConfig,
  applyTabInputOverlayConfig as opsApplyTabInputOverlayConfig,
  runPropAction as opsRunPropAction,
} from "@/lib/state-ops";

// Re-export types so existing imports keep working.
export type { OverlayState, KeybindMap, InputOverlayEntry, InputOverlayConfig, PreviewTabState, AppState };

const STORAGE_KEY = "vmix-ov-state-v2";

function buildDefaultOverlayProps(): Record<string, Record<string, any>> {
  const result: Record<string, Record<string, any>> = {};
  for (const overlay of overlays) {
    const props: Record<string, any> = {};
    if (overlay.props) {
      for (const p of overlay.props) {
        props[p.key] = p.default;
      }
    }
    result[overlay.id] = props;
  }
  return result;
}

function mergeOverlayProps(
  saved: Record<string, Record<string, any>>,
  defaults: Record<string, Record<string, any>>
): Record<string, Record<string, any>> {
  const result: Record<string, Record<string, any>> = {};
  const allKeys = new Set([...Object.keys(saved), ...Object.keys(defaults)]);
  for (const id of allKeys) {
    result[id] = { ...defaults[id], ...saved[id] };
  }
  return result;
}

function buildPreviewTabs(defaults: Record<string, Record<string, any>>): Record<string, PreviewTabState> {
  const PREVIEW_TABS: PreviewTabState[] = [
    {
      id: "green",
      name: "Preview Green",
      color: "text-emerald-400 border-emerald-500/40",
      overlays: overlays.map((o) => ({ id: o.id, enabled: false, offsetX: 0, offsetY: 0 })),
      overlayProps: {},
      nextSourceKey: null,
    },
    {
      id: "yellow",
      name: "Preview Yellow",
      color: "text-amber-400 border-amber-500/40",
      overlays: overlays.map((o) => ({ id: o.id, enabled: false, offsetX: 0, offsetY: 0 })),
      overlayProps: {},
      nextSourceKey: null,
    },
    {
      id: "blue",
      name: "Preview Blue",
      color: "text-blue-400 border-blue-500/40",
      overlays: overlays.map((o) => ({ id: o.id, enabled: false, offsetX: 0, offsetY: 0 })),
      overlayProps: {},
      nextSourceKey: null,
    },
    {
      id: "purple",
      name: "Preview Purple",
      color: "text-violet-400 border-violet-500/40",
      overlays: overlays.map((o) => ({ id: o.id, enabled: false, offsetX: 0, offsetY: 0 })),
      overlayProps: {},
      nextSourceKey: null,
    },
    {
      id: "red",
      name: "Preview Red",
      color: "text-rose-400 border-rose-500/40",
      overlays: overlays.map((o) => ({ id: o.id, enabled: false, offsetX: 0, offsetY: 0 })),
      overlayProps: {},
      nextSourceKey: null,
    },
  ];

  const tabs: Record<string, PreviewTabState> = {};
  for (const tab of PREVIEW_TABS) {
    tabs[tab.id] = {
      ...tab,
      overlayProps: JSON.parse(JSON.stringify(defaults)),
    };
  }
  return tabs;
}

function mergePreviewTabs(
  saved: Record<string, PreviewTabState>,
  defaults: Record<string, Record<string, any>>
): Record<string, PreviewTabState> {
  const result: Record<string, PreviewTabState> = { ...saved };
  for (const [tabId, tabDef] of Object.entries(buildPreviewTabs(defaults))) {
    const savedTab = saved[tabId];
    if (!savedTab) {
      result[tabId] = tabDef;
      continue;
    }
    result[tabId] = {
      ...tabDef,
      ...savedTab,
      overlays: tabDef.overlays.map((o) => {
        const found = savedTab.overlays?.find((s) => s.id === o.id);
        return found ?? o;
      }),
      overlayProps: savedTab.overlayProps
        ? mergeOverlayProps(savedTab.overlayProps, defaults)
        : JSON.parse(JSON.stringify(defaults)),
      nextSourceKey: savedTab.nextSourceKey ?? null,
    };
  }
  return result;
}

const defaults = buildDefaultOverlayProps();

const defaultState: AppState = {
  preview: overlays.map((o) => ({
    id: o.id,
    enabled: false,
    offsetX: 0,
    offsetY: 0,
  })),
  live: overlays.map((o) => ({
    id: o.id,
    enabled: !!o.defaultLive,
    offsetX: 0,
    offsetY: 0,
  })),
  keybinds: {},
  previewOverlayProps: JSON.parse(JSON.stringify(defaults)),
  liveOverlayProps: JSON.parse(JSON.stringify(defaults)),
  inputOverlayConfigs: {},
  vmixActiveInputKey: null,
  obsActiveSceneUuid: null,
  previousLiveOverlayProps: JSON.parse(JSON.stringify(defaults)),
  broadcastMode: "vmix",
  obsUrl: "ws://localhost:4455",
  obsConnected: false,
  sceneTransitionVideoEndedAt: null,
  addedOverlays: [],
  hubDisconnectSeconds: 6,
  nextSourceKey: null,
  previewTabs: buildPreviewTabs(defaults),
  activePreviewTab: "green",
};

function createStore() {
  let state: AppState;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppState;
      const ids = overlays.map((o) => o.id);
      const d = buildDefaultOverlayProps();
      state = {
        preview: ids.map((id) => {
          const found = parsed.preview?.find((s) => s.id === id);
          return found ?? { id, enabled: false, offsetX: 0, offsetY: 0 };
        }),
        live: ids.map((id) => {
          const found = parsed.live?.find((s) => s.id === id);
          // An overlay added since this state was saved starts as its registry says (defaultLive).
          return found ?? { id, enabled: !!overlays.find((o) => o.id === id)?.defaultLive, offsetX: 0, offsetY: 0 };
        }),
        keybinds: parsed.keybinds ?? {},
        previewOverlayProps: parsed.previewOverlayProps ? mergeOverlayProps(parsed.previewOverlayProps, d) : JSON.parse(JSON.stringify(d)),
        liveOverlayProps: parsed.liveOverlayProps ? mergeOverlayProps(parsed.liveOverlayProps, d) : JSON.parse(JSON.stringify(d)),
        inputOverlayConfigs: parsed.inputOverlayConfigs ?? {},
        sceneRules: parsed.sceneRules ?? {},
        vmixActiveInputKey: parsed.vmixActiveInputKey ?? null,
        obsActiveSceneUuid: parsed.obsActiveSceneUuid ?? null,
        previousLiveOverlayProps: parsed.previousLiveOverlayProps ? mergeOverlayProps(parsed.previousLiveOverlayProps, d) : JSON.parse(JSON.stringify(d)),
        broadcastMode: parsed.broadcastMode ?? "vmix",
        obsUrl: parsed.obsUrl ?? "ws://localhost:4455",
        obsConnected: parsed.obsConnected ?? false,
        sceneTransitionVideoEndedAt: parsed.sceneTransitionVideoEndedAt ?? null,
        addedOverlays: parsed.addedOverlays ?? [],
        hubDisconnectSeconds: parsed.hubDisconnectSeconds ?? 6,
        nextSourceKey: parsed.nextSourceKey ?? null,
        previewTabs: parsed.previewTabs ? mergePreviewTabs(parsed.previewTabs, d) : buildPreviewTabs(d),
        activePreviewTab: parsed.activePreviewTab ?? "green",
      };
    } else {
      state = JSON.parse(JSON.stringify(defaultState));
    }
  } catch {
    state = JSON.parse(JSON.stringify(defaultState));
  }

  const listeners = new Set<() => void>();

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function emit() {
    save();
    listeners.forEach((fn) => fn());
    emitSocket(state);
  }

  let socketEmitter: ((s: AppState) => void) | null = null;
  const outputPage = typeof window !== "undefined" && isOutputPath(window.location.pathname);

  if (typeof window !== "undefined") {
    import("socket.io-client").then(({ io }) => {
      const s = io("http://localhost:3002");
      socketEmitter = (st: AppState) => s.emit("state:update", st);
      // Listen for remote state updates (from other tabs/pages, e.g. OBS browser sources)
      s.on("state:update", (remoteState: AppState) => {
        // A hub that just started holds an empty default (nothing registered, nothing live).
        // Adopting it would wipe this browser's overlays; give the hub ours instead.
        if (isEmptyHubState(remoteState) && !isEmptyHubState(state)) {
          s.emit("state:update", state);
          return;
        }
        if (remoteState) {
          // An output page keeps the scene it follows from its own OBS / vMix events.
          if (outputPage) {
            const local: Record<string, unknown> = {};
            for (const k of OUTPUT_LOCAL_KEYS) local[k] = (state as unknown as Record<string, unknown>)[k];
            state = { ...remoteState, ...local } as AppState;
          } else state = remoteState;
          save();
          listeners.forEach((fn) => fn());
        }
      });
    });
  }

  // OBS / vMix output pages (/1../7, /streamout, /scene/*, /voice) draw the state; they never push it.
  // Each of them used to push its whole state on every scene change and stinger, and the hub took
  // the last one: an agent's overlay change made around a scene change was overwritten by a page's
  // older copy (lib/hub-state.mjs). Only the operator pages push now, merged by hubRev.
  function emitSocket(st: AppState) {
    if (outputPage) return;
    socketEmitter?.(st);
  }

  function getState() {
    return state;
  }

  function subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function togglePreview(id: string) {
    state = opsTogglePreview(state, id);
    emit();
  }

  function setPreviewOffset(id: string, offsetX: number, offsetY: number) {
    state = opsSetPreviewOffset(state, id, offsetX, offsetY);
    emit();
  }

  function setKeybind(key: string, overlayId: string | null) {
    state = opsSetKeybind(state, key, overlayId);
    emit();
  }

  function clearKeybind(action: string) {
    state = opsClearKeybind(state, action);
    emit();
  }

  function stageOverlay(id: string) {
    state = opsStageOverlay(state, id);
    emit();
  }

  function unstageOverlay(id: string) {
    state = opsUnstageOverlay(state, id);
    emit();
  }

  function runPropAction(overlayId: string, propKey: string) {
    const result = opsRunPropAction(state, overlayId, propKey, overlayMap);
    state = result.state;
    emit();
  }

  function setOverlayProp(overlayId: string, key: string, value: any) {
    state = opsSetOverlayProp(state, overlayId, key, value);
    emit();
  }

  function setInputOverlayConfig(inputKey: string, config: InputOverlayConfig | null) {
    state = opsSetInputOverlayConfig(state, inputKey, config);
    emit();
  }

  function applyInputOverlayConfig(inputKey: string) {
    const result = opsApplyInputOverlayConfig(state, inputKey);
    if (result) {
      state = result;
      emit();
    }
  }

  function previewInputOverlayConfig(inputKey: string | null) {
    if (!inputKey) return;
    // Same as apply but only stages into preview; live is untouched.
    // We use the tab version on the active tab for simplicity.
    const active = state.activePreviewTab;
    state = opsPreviewTabInputOverlayConfig(state, active, inputKey);
    emit();
  }

  function setBroadcastActiveKey(key: string | null) {
    state = opsSetBroadcastActiveKey(state, key);
    emit();
  }

  function setBroadcastMode(mode: "vmix" | "obs") {
    state = opsSetBroadcastMode(state, mode);
    emit();
  }

  function setObsUrl(url: string) {
    state = opsSetObsUrl(state, url);
    emit();
  }

  function setObsConnected(connected: boolean) {
    state = opsSetObsConnected(state, connected);
    emit();
  }

  function setSceneTransitionVideoEnded() {
    state = opsSetSceneTransitionVideoEnded(state);
    emit();
  }

  function setHubDisconnectSeconds(seconds: number) {
    state = opsSetHubDisconnectSeconds(state, seconds);
    emit();
  }

  function setNextSourceKey(key: string | null) {
    state = opsSetNextSourceKey(state, key);
    emit();
  }

  function resetSceneTransitionVideoEnded() {
    state = opsResetSceneTransitionVideoEnded(state);
    emit();
  }

  function transitionToLive(source?: "manual" | "input", disableAnimation?: boolean) {
    state = opsTransitionToLive(state, source, disableAnimation);
    emit();
  }

  // -------------------- Preview Tab (ME bus) API --------------------

  function setActivePreviewTab(tabId: string) {
    state = opsSetActivePreviewTab(state, tabId);
    emit();
  }

  function getPreviewTab(tabId: string): PreviewTabState | undefined {
    return state.previewTabs[tabId];
  }

  function setTabOverlayProp(tabId: string, overlayId: string, key: string, value: any) {
    state = opsSetTabOverlayProp(state, tabId, overlayId, key, value);
    emit();
  }

  function setTabOverlayEnabled(tabId: string, overlayId: string, enabled: boolean) {
    state = opsSetTabOverlayEnabled(state, tabId, overlayId, enabled);
    emit();
  }

  function setTabOverlayOffset(tabId: string, overlayId: string, offsetX: number, offsetY: number) {
    state = opsSetTabOverlayOffset(state, tabId, overlayId, offsetX, offsetY);
    emit();
  }

  function setTabNextSourceKey(tabId: string, key: string | null) {
    state = opsSetTabNextSourceKey(state, tabId, key);
    emit();
  }

  function previewTabInputOverlayConfig(tabId: string, inputKey: string | null) {
    state = opsPreviewTabInputOverlayConfig(state, tabId, inputKey);
    emit();
  }

  function applyTabInputOverlayConfig(tabId: string, inputKey: string) {
    state = opsApplyTabInputOverlayConfig(state, tabId, inputKey);
    emit();
  }

  function transitionTabToLive(tabId: string, source?: "manual" | "input", disableAnimation?: boolean) {
    state = opsTransitionTabToLive(state, tabId, source, disableAnimation);
    emit();
  }

  return {
    getState,
    subscribe,
    togglePreview,
    setPreviewOffset,
    setKeybind,
    clearKeybind,
    stageOverlay,
    unstageOverlay,
    runPropAction,
    transitionToLive,
    setOverlayProp,
    setInputOverlayConfig,
    applyInputOverlayConfig,
    previewInputOverlayConfig,
    setBroadcastActiveKey,
    setBroadcastMode,
    setObsUrl,
    setObsConnected,
    setSceneTransitionVideoEnded,
    resetSceneTransitionVideoEnded,
    setHubDisconnectSeconds,
    setNextSourceKey,
    // Preview tab API
    setActivePreviewTab,
    getPreviewTab,
    setTabOverlayProp,
    setTabOverlayEnabled,
    setTabOverlayOffset,
    setTabNextSourceKey,
    previewTabInputOverlayConfig,
    applyTabInputOverlayConfig,
    transitionTabToLive,
  };
}

export const store = createStore();
