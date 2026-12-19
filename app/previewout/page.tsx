"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store, type AppState } from "@/lib/store";
import { overlays, overlayImports } from "@/user/overlays/registry";

const subscribe = (cb: () => void) => store.subscribe(cb);
const getSnapshot = () => store.getState();
const serverSnapshot: AppState = {
  preview: [],
  live: [],
  keybinds: {},
  previewOverlayProps: {},
  liveOverlayProps: {},
  inputOverlayConfigs: {},
  vmixActiveInputKey: null,
  obsActiveSceneUuid: null,
  previousLiveOverlayProps: {},
  broadcastMode: "vmix",
  obsUrl: "ws://localhost:4455",
  obsConnected: false,
  sceneTransitionVideoEndedAt: null,
  previewTabs: {},
  activePreviewTab: "green",
};
const getServerSnapshot = () => serverSnapshot;

export default function PreviewOutPage() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const bgSet = useRef(false);

  useEffect(() => {
    if (!bgSet.current) {
      document.body.style.background = "transparent";
      document.documentElement.style.background = "transparent";
      bgSet.current = true;
    }
  }, []);

  const sorted = state.preview
    .filter((s) => s.enabled)
    .map((s) => ({ state: s, config: overlays.find((o) => o.id === s.id)! }))
    .filter((x) => x.config)
    .sort((a, b) => b.config.priority - a.config.priority);

  return (
    <div
      className="w-screen h-screen relative overflow-hidden"
      style={{ background: "transparent" }}
    >
      {sorted.map(({ state: s, config }) => (
        <PreviewLayer
          key={s.id}
          config={config}
          offsetX={s.offsetX}
          offsetY={s.offsetY}
          props={state.previewOverlayProps[s.id] ?? {}}
        />
      ))}
    </div>
  );
}

function PreviewLayer({
  config,
  offsetX,
  offsetY,
  props,
}: {
  config: (typeof overlays)[number];
  offsetX: number;
  offsetY: number;
  props: Record<string, any>;
}) {
  const [Component, setComponent] = useState<React.ComponentType | null>(null);

  useEffect(() => {
    config.import().then((mod) => setComponent(() => mod.default));
  }, [config]);

  return (
    <div
      className="absolute inset-0"
      style={{ zIndex: config.priority, transform: `translate(${offsetX}px, ${offsetY}px)` }}
    >
      {Component && <Component {...props} />}
    </div>
  );
}