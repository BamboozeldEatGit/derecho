"use client";

import { useEffect, useSyncExternalStore } from "react";
import { io, type Socket } from "socket.io-client";
import { store } from "./store";

export interface HubVmixInput {
  key: string;
  number: number;
  type: string;
  title: string;
  state: string;
}

export interface HubVmixState {
  connected: boolean;
  url: string;
  inputs: HubVmixInput[];
  activeInputKey: string | null;
  previewInputNumber: number | null;
  activeInputNumber: number | null;
}

export interface HubScene {
  sceneName: string;
  sceneUuid: string;
}

export interface HubObsState {
  connected: boolean;
  url: string;
  scenes: HubScene[];
  programSceneUuid: string | null;
  programSceneName: string | null;
  previewSceneUuid: string | null;
  previewSceneName: string | null;
}

export interface BrowserNeededItem {
  kind: "obs" | "vmix";
  id: string;
  label: string;
  url: string;
}

export interface ObsEvent {
  type: string;
  data: any;
}

const SOCKET_URL = "http://localhost:3002";

let socket: Socket | null = null;
let vmixState: HubVmixState = {
  connected: false,
  url: "http://127.0.0.1:8088/api",
  inputs: [],
  activeInputKey: null,
  previewInputNumber: null,
  activeInputNumber: null,
};
let obsState: HubObsState = {
  connected: false,
  url: "ws://localhost:4455",
  scenes: [],
  programSceneUuid: null,
  programSceneName: null,
  previewSceneUuid: null,
  previewSceneName: null,
};
let browserNeeded: BrowserNeededItem[] = [];
let lastPing = 0;
let socketConnected = false;
let lastAddResults: { id: string; ok: boolean; error?: string }[] = [];

const listeners = new Set<() => void>();
const eventListeners = new Set<(e: ObsEvent) => void>();

const vmixServerSnapshot: HubVmixState = {
  connected: false,
  url: "http://127.0.0.1:8088/api",
  inputs: [],
  activeInputKey: null,
  previewInputNumber: null,
  activeInputNumber: null,
};
const obsServerSnapshot: HubObsState = {
  connected: false,
  url: "ws://localhost:4455",
  scenes: [],
  programSceneUuid: null,
  programSceneName: null,
  previewSceneUuid: null,
  previewSceneName: null,
};

function emit() {
  listeners.forEach((fn) => fn());
}

function sendConfig(cfg: { broadcastMode: "vmix" | "obs"; obsUrl: string; origin: string }) {
  socket?.emit("config:update", cfg);
}

function ensureSocket() {
  if (socket || typeof window === "undefined") return;
  socket = io(SOCKET_URL, {
    transports: ["websocket", "polling"],
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
  });

  socket.on("connect", () => {
    socketConnected = true;
    const s = store.getState();
    sendConfig({
      broadcastMode: s.broadcastMode,
      obsUrl: s.obsUrl,
      origin: window.location.origin,
    });
    emit();
  });

  socket.on("disconnect", () => {
    socketConnected = false;
    lastPing = 0;
    emit();
  });

  socket.on("vmix:state", (state: HubVmixState) => {
    vmixState = state;
    emit();
  });

  socket.on("obs:state", (state: HubObsState) => {
    obsState = state;
    emit();
  });

  socket.on("browser:needed", (items: BrowserNeededItem[]) => {
    browserNeeded = items;
    emit();
  });

  socket.on("browser:added", (r: { id: string; ok: boolean; error?: string }) => {
    lastAddResults = [...lastAddResults, r].slice(-20);
    emit();
  });

  socket.on("browser:processed", () => {
    lastAddResults = [];
  });

  socket.on("obs:event", (e: ObsEvent) => {
    if (e?.type === "__ping__") {
      lastPing = Date.now();
      emit();
      return;
    }
    eventListeners.forEach((fn) => fn(e));
  });

  setInterval(() => {
    if (socketConnected && lastPing > 0 && Date.now() - lastPing > (store.getState().hubDisconnectSeconds ?? 6) * 1000) {
      emit();
    }
  }, 500);
}

function subscribe(cb: () => void) {
  ensureSocket();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getVmixState() {
  return vmixState;
}

export function getObsState() {
  return obsState;
}

// Server snapshots must be the same object on every call: a fresh `[]` each
// time makes React re-render forever during hydration ("getServerSnapshot
// should be cached"). The client snapshots are the module values, which change
// only when the hub sends new ones.
const NO_BROWSERS: BrowserNeededItem[] = [];
const NO_ADD_RESULTS: { id: string; ok: boolean; error?: string }[] = [];

export function getBrowserNeeded() {
  return browserNeeded;
}

export function getLastAddResults() {
  return lastAddResults;
}

export function useBrowserAddResults() {
  ensureSocket();
  return useSyncExternalStore(subscribe, getLastAddResults, () => NO_ADD_RESULTS);
}

export function getLastPing() {
  return lastPing;
}

export function isSocketConnected() {
  return socketConnected;
}

function hubAlive() {
  const timeoutMs = (store.getState().hubDisconnectSeconds ?? 6) * 1000;
  return socketConnected && lastPing > 0 && Date.now() - lastPing <= timeoutMs;
}

export function useSocketStatus(): "connecting" | "connected" | "disconnected" {
  ensureSocket();
  const status: "connecting" | "connected" | "disconnected" = useSyncExternalStore(
    subscribe,
    () => (hubAlive() ? "connected" : "disconnected"),
    () => "connecting"
  );
  return status;
}

export function useVmixState() {
  ensureSocket();
  return useSyncExternalStore(subscribe, getVmixState, () => vmixServerSnapshot);
}

export function useObsState() {
  ensureSocket();
  return useSyncExternalStore(subscribe, getObsState, () => obsServerSnapshot);
}

export function useBrowserNeeded() {
  ensureSocket();
  return useSyncExternalStore(subscribe, getBrowserNeeded, () => NO_BROWSERS);
}

export function useHubConnected() {
  ensureSocket();
  const state = useSyncExternalStore(subscribe, getLastPing, () => 0);
  return state > 0;
}

let hydratedFlag = false;
const hydrateListeners = new Set<() => void>();

function ensureHydrated() {
  if (typeof window !== "undefined" && !hydratedFlag) {
    hydratedFlag = true;
    hydrateListeners.forEach((fn) => fn());
  }
}

function subscribeHydrated(cb: () => void) {
  ensureHydrated();
  hydrateListeners.add(cb);
  return () => {
    hydrateListeners.delete(cb);
  };
}

export function useHydrated() {
  return useSyncExternalStore(subscribeHydrated, () => hydratedFlag, () => false);
}

export function useObsEvents(handler: (e: ObsEvent) => void) {
  ensureSocket();
  useEffect(() => {
    eventListeners.add(handler);
    return () => {
      eventListeners.delete(handler);
    };
  }, [handler]);
}

export function approveBrowserAdds(items: BrowserNeededItem[]) {
  ensureSocket();
  socket?.emit("browser:approve", { items });
}

export function dismissBrowserAdds(items: BrowserNeededItem[]) {
  ensureSocket();
  socket?.emit("browser:dismiss", { items });
}

function currentKind(): "obs" | "vmix" {
  return store.getState().broadcastMode === "obs" ? "obs" : "vmix";
}

/** Mark a scene/input as the next (preview) transition target in the broadcast software */
export function selectPreview(key: string | null) {
  ensureSocket();
  if (!key) return;
  socket?.emit("transition:preview-select", { key, kind: currentKind() });
}

/** Run the default/current transition to the selected next source */
export function goTransition(key: string | null) {
  ensureSocket();
  if (!key) return;
  socket?.emit("transition:go", { key, kind: currentKind() });
}

/** Refresh every overlay browser source in OBS or vMix */
export function refreshOverlaySources(): Promise<{ ok: boolean; count?: number; error?: string }> {
  ensureSocket();
  return new Promise((resolve) => {
    if (!socket || !socketConnected) {
      resolve({ ok: false, error: "Hub not connected" });
      return;
    }
    socket.timeout(10000).emit("refresh:overlays", (err: any, result: any) => {
      if (err) resolve({ ok: false, error: String(err) });
      else resolve(result ?? { ok: true });
    });
  });
}