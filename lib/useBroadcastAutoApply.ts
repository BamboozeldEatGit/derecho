"use client";

import { useEffect, useRef } from "react";
import { store } from "./store";
import {
  useVmixState,
  useObsState,
  useObsEvents,
  useHydrated,
  getVmixState,
  getObsState,
} from "./realtime";

export function useBroadcastAutoApply() {
  const prevActiveRef = useRef<string | null>(null);
  const pendingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydrated = useHydrated();

  const vmixState = useVmixState();
  const obsState = useObsState();

  function clearPending() {
    if (pendingRef.current) {
      clearTimeout(pendingRef.current);
      pendingRef.current = null;
    }
  }

  function applyConfigForKey(key: string) {
    const configs = store.getState().inputOverlayConfigs;
    const config = configs[key];
    if (config && config.autoApply !== false) {
      const delay = config.transitionDelay ?? 0;
      if (pendingRef.current) clearTimeout(pendingRef.current);
      if (delay > 0) {
        pendingRef.current = setTimeout(() => {
          store.applyInputOverlayConfig(key);
          pendingRef.current = null;
        }, delay);
      } else {
        store.applyInputOverlayConfig(key);
      }
    }
  }

  function setActive(key: string) {
    if (key && key !== prevActiveRef.current) {
      prevActiveRef.current = key;
      store.setBroadcastActiveKey(key);
      if (store.getState().broadcastMode === "obs") {
        store.resetSceneTransitionVideoEnded();
      }
      applyConfigForKey(key);
    }
  }

  // OBS events pushed live from the hub (no polling, no own connection)
  useObsEvents((e) => {
    if (store.getState().broadcastMode !== "obs") return;
    if (e.type === "CurrentProgramSceneChanged") {
      const uuid = e.data.sceneUuid ?? e.data.sceneName;
      if (uuid) setActive(uuid);
    }
    if (e.type === "SceneTransitionVideoEnded") {
      store.setSceneTransitionVideoEnded();
    }
  });

  // On initial hydration + any state change, sync the active key and OBS connected flag
  useEffect(() => {
    if (!hydrated) return;
    if (store.getState().broadcastMode === "obs") {
      store.setObsConnected(obsState.connected);
      if (obsState.connected && obsState.programSceneUuid) {
        setActive(obsState.programSceneUuid);
      }
    } else {
      const key = vmixState.activeInputKey;
      if (key) setActive(key);
    }
  }, [hydrated, obsState, vmixState]);

  useEffect(() => () => clearPending(), []);

  return { vmixState, obsState };
}