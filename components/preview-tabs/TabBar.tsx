"use client";

import { useCallback, useSyncExternalStore } from "react";
import { MoreHorizontal, Square, Play } from "lucide-react";

import { store } from "@/lib/store";
import type { AppState, PreviewTabState } from "@/lib/store";

const ribbonSubscribe = (cb: () => void) => store.subscribe(cb);
const ribbonGetSnapshot = () => store.getState();
const ribbonServerSnapshot: AppState = {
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

interface TabBarProps {
  className?: string;
}

/**
 * Color-coded tab bar for the five independent staging buses (ME buses).
 * Clicking a tab switches the active staging environment. The active tab's
 * overlays/props are mirrored into the global preview bus so the previewout
 * page always shows what is staged in the selected tab.
 */
export default function TabBar({ className }: TabBarProps) {
  const state = useSyncExternalStore(
    ribbonSubscribe,
    ribbonGetSnapshot,
    () => ribbonServerSnapshot
  );
  const tabs: PreviewTabState[] = Object.values(state.previewTabs);
  const active = state.activePreviewTab;

  const setActive = useCallback(
    (id: string) => store.setActivePreviewTab(id),
    []
  );

  return (
    <div
      className={[
        "flex flex-row gap-1 shrink-0 border border-zinc-800 bg-zinc-900 rounded-xl px-1 py-1",
        className,
      ].join(" ")}
    >
      {tabs.map((tab) => {
        const isActive = active === tab.id;
        // Extract the color name from the tab's color class for the active indicator
        const colorKey = tab.color.split(" ")[0].replace("text-", "").replace("-400", "");
        return (
          <button
            key={tab.id}
            onClick={() => setActive(tab.id)}
            title={`${tab.name} — click to stage this bus`}
            className={[
              "flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all duration-200 border",
              isActive
                ? `${tab.color} bg-zinc-800/60 shadow-[0_0_0_1px_rgba(255,255,255,0.08)]`
                : "border-transparent text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/50",
            ].join(" ")}
          >
            <Square
              className={`size-3 shrink-0 ${
                isActive ? "text-current" : "text-zinc-700"
              }`}
            />
            <span className="truncate">{tab.name}</span>
            {isActive && (
              <Play className="size-2.5 shrink-0 text-emerald-400 ml-1" />
            )}
            {!isActive && (
              <MoreHorizontal className="size-3 shrink-0 opacity-40" />
            )}
          </button>
        );
      })}
    </div>
  );
}
