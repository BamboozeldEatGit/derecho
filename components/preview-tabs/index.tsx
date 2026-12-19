"use client";

import { useState, useSyncExternalStore } from "react";
import { PanelLeft, PanelRight } from "lucide-react";

import { store } from "@/lib/store";
import type { AppState } from "@/lib/store";
import TabBar from "./TabBar";
import StagingPanel from "./StagingPanel";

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

interface PreviewTabsProps {
  className?: string;
}

/**
 * PreviewTabs combines the color-coded TabBar (five independent staging
 * buses / ME buses) with a StagingPanel for the active tab.
 *
 * Layout:
 *   [ TabBar (sticky top) ]
 *   [ StagingPanel for active tab (scrollable) ]
 *
 * Each tab is a fully isolated staging environment: its overlays, props,
 * offsets, and next-source key are stored independently. Switching tabs
 * preserves each tab's exact state (zero-loss context switching).
 */
export default function PreviewTabs({ className }: PreviewTabsProps) {
  const state = useSyncExternalStore(
    ribbonSubscribe,
    ribbonGetSnapshot,
    () => ribbonServerSnapshot
  );
  const activeTab = state.activePreviewTab;
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className={["flex flex-col h-full min-w-0", className].join(" ")}>
      <div className="flex items-center justify-between px-2 py-1.5 shrink-0 border-b border-zinc-800 bg-zinc-950">
        <div className="flex items-center gap-2">
          <PanelLeft className="size-4 text-zinc-400" />
          <span className="text-xs font-medium text-zinc-200 uppercase tracking-wider">
            Preview Buses (M/E)
          </span>
        </div>
        <button
          onClick={() => setCollapsed((c) => !c)}
          className="p-1 rounded text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
          title="Toggle staging panel"
        >
          {collapsed ? (
            <PanelRight className="size-4" />
          ) : (
            <PanelLeft className="size-4" />
          )}
        </button>
      </div>

      <TabBar className="shrink-0" />

      {!collapsed && (
        <div className="flex-1 min-h-0 flex flex-col">
          <StagingPanel tabId={activeTab} className="flex-1 min-h-0" />
        </div>
      )}
    </div>
  );
}
