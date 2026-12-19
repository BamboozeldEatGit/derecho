// lib/state-ops.js
// Pure state transformation functions for the overlay controller.
// Plain JavaScript version for use by the hub (socket-server.mjs).
// Mirrors lib/state-ops.ts — keep them in sync.

"use strict";

function _deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function setOverlayProp(state, overlayId, key, value) {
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

function togglePreview(state, id) {
  const exists = state.preview.some((o) => o.id === id);
  if (!exists) return state;
  return {
    ...state,
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, enabled: !o.enabled } : o
    ),
  };
}

function setPreviewOffset(state, id, offsetX, offsetY) {
  return {
    ...state,
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, offsetX, offsetY } : o
    ),
  };
}

function setKeybind(state, key, overlayId) {
  const next = { ...state.keybinds };
  if (overlayId) next[key] = overlayId;
  else delete next[key];
  return { ...state, keybinds: next };
}

function clearKeybind(state, action) {
  const next = { ...state.keybinds };
  for (const k of Object.keys(next)) {
    if (next[k] === action) delete next[k];
  }
  return { ...state, keybinds: next };
}

function stageOverlay(state, id) {
  const added = state.addedOverlays || [];
  return {
    ...state,
    addedOverlays: added.includes(id) ? added : [...added, id],
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, enabled: true } : o
    ),
  };
}

function unstageOverlay(state, id) {
  return {
    ...state,
    addedOverlays: (state.addedOverlays || []).filter((x) => x !== id),
    preview: state.preview.map((o) =>
      o.id === id ? { ...o, enabled: false } : o
    ),
  };
}

function setBroadcastActiveKey(state, key) {
  return {
    ...state,
    vmixActiveInputKey:
      state.broadcastMode === "vmix" ? key : state.vmixActiveInputKey,
    obsActiveSceneUuid:
      state.broadcastMode === "obs" ? key : state.obsActiveSceneUuid,
    previousLiveOverlayProps: _deepClone(state.liveOverlayProps),
  };
}

function setBroadcastMode(state, mode) {
  return { ...state, broadcastMode: mode };
}

function setObsUrl(state, url) {
  return { ...state, obsUrl: url };
}

function setObsConnected(state, connected) {
  return { ...state, obsConnected: connected };
}

function setSceneTransitionVideoEnded(state) {
  return { ...state, sceneTransitionVideoEndedAt: Date.now() };
}

function resetSceneTransitionVideoEnded(state) {
  return { ...state, sceneTransitionVideoEndedAt: null };
}

function setHubDisconnectSeconds(state, seconds) {
  const n = Math.max(3, Math.min(30, Math.round(seconds)));
  return { ...state, hubDisconnectSeconds: n };
}

function setNextSourceKey(state, key) {
  return { ...state, nextSourceKey: key };
}

function transitionToLive(state, source, disableAnimation) {
  return {
    ...state,
    live: state.preview.map((o) => ({ ...o })),
    liveOverlayProps: _deepClone(state.previewOverlayProps),
    transitionSource: source || "manual",
    disableAnimation: disableAnimation || false,
  };
}

function setActivePreviewTab(state, tabId) {
  if (!(tabId in state.previewTabs)) return state;
  const tab = state.previewTabs[tabId];
  return {
    ...state,
    activePreviewTab: tabId,
    preview: tab.overlays.map((o) => ({ ...o })),
    previewOverlayProps: _deepClone(tab.overlayProps),
  };
}

function setTabOverlayProp(state, tabId, overlayId, key, value) {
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
      previewOverlayProps: _deepClone(nextProps),
    };
  }
  return next;
}

function setTabOverlayEnabled(state, tabId, overlayId, enabled) {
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

function setTabOverlayOffset(state, tabId, overlayId, offsetX, offsetY) {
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

function setTabNextSourceKey(state, tabId, key) {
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

function transitionTabToLive(state, tabId, source, disableAnimation) {
  const tab = state.previewTabs[tabId];
  if (!tab) return state;
  return {
    ...state,
    live: tab.overlays.map((o) => ({ ...o })),
    liveOverlayProps: _deepClone(tab.overlayProps),
    transitionSource: source || "manual",
    disableAnimation: disableAnimation || false,
  };
}

function setInputOverlayConfig(state, inputKey, config) {
  const next = { ...state.inputOverlayConfigs };
  if (config) next[inputKey] = config;
  else delete next[inputKey];
  return { ...state, inputOverlayConfigs: next };
}

function applyInputOverlayConfig(state, inputKey) {
  const config = state.inputOverlayConfigs && state.inputOverlayConfigs[inputKey];
  if (!config) return null;
  const nextPreview = state.preview.map((s) => {
    const entry = config.overlays && config.overlays[s.id];
    if (entry) return { ...s, enabled: entry.enabled };
    return s;
  });
  const nextProps = { ...state.previewOverlayProps };
  if (config.overlays) {
    for (const [overlayId, entry] of Object.entries(config.overlays)) {
      nextProps[overlayId] = { ...nextProps[overlayId], ...entry.props };
    }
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

function previewTabInputOverlayConfig(state, tabId, inputKey) {
  if (!inputKey) return state;
  const tab = state.previewTabs[tabId];
  const config = state.inputOverlayConfigs && state.inputOverlayConfigs[inputKey];
  if (!tab || !config) return state;
  const nextOverlays = tab.overlays.map((s) => {
    const entry = config.overlays && config.overlays[s.id];
    if (entry) return { ...s, enabled: entry.enabled };
    return s;
  });
  const nextProps = { ...tab.overlayProps };
  if (config.overlays) {
    for (const [overlayId, entry] of Object.entries(config.overlays)) {
      nextProps[overlayId] = { ...nextProps[overlayId], ...entry.props };
    }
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
      previewOverlayProps: _deepClone(nextProps),
    };
  }
  return next;
}

function applyTabInputOverlayConfig(state, tabId, inputKey) {
  const staged = previewTabInputOverlayConfig(state, tabId, inputKey);
  return transitionTabToLive(staged, tabId, "input", false);
}

function runPropAction(state, overlayId, propKey, overlayMap) {
  const config = overlayMap && overlayMap[overlayId];
  const propDef = config && config.props && config.props.find((p) => p.key === propKey);
  if (!propDef || !propDef.action) return { state, changedProps: null };
  const action = propDef.action;
  const currentProps = { ...(state.previewOverlayProps[overlayId] || {}) };
  const nextProps = { ...currentProps };

  switch (action.type) {
    case "increment":
      for (const target of action.targets || []) {
        nextProps[target] = (currentProps[target] || 0) + (action.by || 1);
      }
      break;
    case "set":
      for (const target of action.targets || []) {
        nextProps[target] = action.value;
      }
      break;
    case "cycle": {
      const steps = action.steps;
      if (steps && steps.length) {
        const idx = steps.findIndex((s) =>
          Object.entries(s).every(([k, v]) => currentProps[k] === v)
        );
        const nextStep = steps[(idx + 1) % steps.length];
        for (const [k, v] of Object.entries(nextStep)) nextProps[k] = v;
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

module.exports = {
  setOverlayProp,
  togglePreview,
  setPreviewOffset,
  setKeybind,
  clearKeybind,
  stageOverlay,
  unstageOverlay,
  setBroadcastActiveKey,
  setBroadcastMode,
  setObsUrl,
  setObsConnected,
  setSceneTransitionVideoEnded,
  resetSceneTransitionVideoEnded,
  setHubDisconnectSeconds,
  setNextSourceKey,
  transitionToLive,
  setActivePreviewTab,
  setTabOverlayProp,
  setTabOverlayEnabled,
  setTabOverlayOffset,
  setTabNextSourceKey,
  transitionTabToLive,
  setInputOverlayConfig,
  applyInputOverlayConfig,
  previewTabInputOverlayConfig,
  applyTabInputOverlayConfig,
  runPropAction,
};
