"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, Eye, EyeOff, Play, Trash2, Settings } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { store, type AppState } from "@/lib/store";
import { selectPreview, goTransition } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { overlays, overlayImports, type PropDefinition } from "@/user/overlays/registry";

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

interface StagingPanelProps {
  tabId: string;
  className?: string;
}

/**
 * Staging panel for a single preview tab (ME bus). Shows every overlay that
 * is staged in this tab with toggles, offsets, and a prop editor. Changes
 * here are staged only inside this tab — nothing reaches live until the
 * tab's transition is triggered.
 */
export default function StagingPanel({
  tabId,
  className,
}: StagingPanelProps) {
  const state = useSyncExternalStore(
    ribbonSubscribe,
    ribbonGetSnapshot,
    () => ribbonServerSnapshot
  );
  const tab = state.previewTabs[tabId];
  const isActive = state.activePreviewTab === tabId;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState<string | null>(null);

  // All hooks must run unconditionally (Rules of Hooks)
  const setOverlayEnabled = useCallback(
    (id: string, enabled: boolean) => store.setTabOverlayEnabled(tabId, id, enabled),
    [tabId]
  );
  const setOverlayOffset = useCallback(
    (id: string, x: number, y: number) =>
      store.setTabOverlayOffset(tabId, id, x, y),
    [tabId]
  );
  const setOverlayProp = useCallback(
    (id: string, key: string, value: any) =>
      store.setTabOverlayProp(tabId, id, key, value),
    [tabId]
  );
  const setNextSource = useCallback(
    (key: string | null) => store.setTabNextSourceKey(tabId, key),
    [tabId]
  );

  if (!tab) return null;

  const activeOverlays = tab.overlays.filter((o) => o.enabled);

  const overlayConfigs = overlays.filter((o) =>
    tab.overlays.some((s) => s.id === o.id && s.enabled)
  );

  return (
    <div className={["flex flex-col min-h-0", className].join(" ")}>
      <div className="flex items-center justify-between px-3 pt-3 pb-1.5 shrink-0">
        <div className="flex items-center gap-2">
          <div
            className={`w-2.5 h-2.5 rounded-full ${tab.color.split(" ")[0]}`}
          />
          <span
            className={`text-xs font-medium ${
              isActive ? "text-zinc-100" : "text-zinc-400"
            }`}
          >
            {tab.name}
          </span>
        </div>
        <Badge
          variant="secondary"
          className="text-[10px] px-2 py-0.5"
        >
          {activeOverlays.length} staged
        </Badge>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
        {tab.overlays.length === 0 && (
          <div className="px-2 py-2 text-xs text-zinc-600 text-center">
            No overlays staged in this bus yet.
          </div>
        )}
        {tab.overlays.map((s) => {
          const overlay = overlays.find((o) => o.id === s.id);
          if (!overlay) return null;
          const props = tab.overlayProps[s.id] ?? {};
          const enabled = !!s.enabled;
          return (
            <TabOverlayRow
              key={s.id}
              overlay={overlay}
              state={state}
              tabId={tabId}
              overlayState={s}
              props={props}
              enabled={enabled}
              expanded={expandedId === s.id}
              onToggleExpanded={() =>
                setExpandedId(expandedId === s.id ? null : s.id)
              }
              onToggleEnabled={() => setOverlayEnabled(s.id, !enabled)}
              onSetOffset={(x, y) => setOverlayOffset(s.id, x, y)}
              onSetProp={(k, v) => setOverlayProp(s.id, k, v)}
              onDialogOpen={() => setDialogOpen(s.id)}
              onDialogClose={() => setDialogOpen(null)}
            />
          );
        })}
      </div>

      {/* Next-source selector for this tab */}
      <div className="border-t border-zinc-800 bg-zinc-900/80 backdrop-blur px-3 py-2 shrink-0">
        <div className="flex items-center gap-2 px-1">
          <span className="text-[9px] text-zinc-500 font-medium">Next source</span>
          <button
            onClick={() => {
              const key = tab.nextSourceKey;
              if (key) {
                selectPreview(key);
                store.previewTabInputOverlayConfig(tabId, key);
              }
            }}
            disabled={!tab.nextSourceKey}
            className={`text-xs ${
              tab.nextSourceKey
                ? "text-emerald-400 hover:text-emerald-300"
                : "text-zinc-600 cursor-not-allowed"
            } px-2 py-1 rounded hover:bg-zinc-800/50`}
            title={tab.nextSourceKey ? "Set as this tab's next transition target" : "No next source selected"}
          >
            {tab.nextSourceKey ? (
              <>
                <Play className="size-3 mr-1" /> NEXT
              </>
            ) : (
              "Select a scene/input"
            )}
          </button>
          {tab.nextSourceKey && (
            <button
              onClick={() => setNextSource(null)}
              className="text-zinc-500 hover:text-zinc-300 px-1"
              title="Clear next source"
            >
              <span className="text-[10px]">×</span>
            </button>
          )}
        </div>
        <div className="mt-1.5 px-1 flex gap-2">
          <button
            onClick={() => {
              const key = tab.nextSourceKey;
              if (!key) return;
              goTransition(key);
              store.transitionTabToLive(tabId, "manual", false);
            }}
            disabled={!tab.nextSourceKey}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              tab.nextSourceKey
                ? "bg-white text-zinc-900 hover:bg-zinc-200 border-transparent"
                : "bg-zinc-900 text-zinc-600 border-zinc-800 cursor-not-allowed"
            }`}
          >
            <ArrowRight className="size-3.5" /> TRANSITION {tab.name.split(" ")[1]}
          </button>
          <span className="text-[9px] text-zinc-600">
            stages this bus only — other tabs untouched
          </span>
        </div>
      </div>

      <Dialog open={!!dialogOpen} onOpenChange={(open) => {
        if (!open) setDialogOpen(null);
      }}>
        <DialogContent
          showCloseButton
          className="sm:max-w-lg bg-zinc-900 text-zinc-100 ring-zinc-800"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-zinc-100">
              {tab.name} · {overlays.find((o) => o.id === dialogOpen)?.name}
            </DialogTitle>
            <DialogDescription className="text-zinc-500">
              Edit this overlay's props for {tab.name} only.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto space-y-4">
            {dialogOpen && (
              <OverlayPropEditor
                overlay={overlays.find((o) => o.id === dialogOpen)!}
                state={state}
                tabId={tabId}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface TabOverlayRowProps {
  overlay: (typeof overlays)[number];
  state: AppState;
  tabId: string;
  overlayState: { id: string; enabled: boolean; offsetX: number; offsetY: number };
  props: Record<string, any>;
  enabled: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  onToggleEnabled: () => void;
  onSetOffset: (x: number, y: number) => void;
  onSetProp: (key: string, value: any) => void;
  onDialogOpen: () => void;
  onDialogClose: () => void;
}

function TabOverlayRow({
  overlay,
  state,
  tabId,
  overlayState,
  props,
  enabled,
  expanded,
  onToggleExpanded,
  onToggleEnabled,
  onSetOffset,
  onSetProp,
  onDialogOpen,
  onDialogClose,
}: TabOverlayRowProps) {
  const [dialogOpen, setDialogOpen] = useState(false);

  const bindable = (overlay.props ?? []).filter(
    (p) => p.type === "button" || p.type === "boolean"
  );

  return (
    <div className="rounded-lg border overflow-hidden transition-shadow border-zinc-800 bg-zinc-900">
      <div
        className="flex items-center gap-1.5 px-1.5 py-1.5 cursor-pointer select-none"
        onClick={onToggleExpanded}
      >
        <div className="relative shrink-0">
          <div
            className="absolute inset-0 overflow-hidden pointer-events-none rounded-md ring-1 ring-zinc-800"
            style={{
              width: 48,
              height: 32,
            }}
          >
            {/* Render a tiny thumbnail of the overlay with its tab props */}
            <div className="absolute inset-0 flex items-center justify-center bg-zinc-950 text-[10px] text-zinc-600">
              {overlay.name[0]}
            </div>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <div className="text-xs font-medium truncate text-zinc-200">
              {overlay.name}
            </div>
            <Badge
              variant="outline"
              className="text-[9px] px-1.5 py-0"
            >
              {enabled ? "ON" : "OFF"}
            </Badge>
          </div>
          <div className="text-[9px] text-zinc-500 truncate">
            {overlay.position} · P{overlay.priority}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleEnabled();
          }}
          title={enabled ? "Hide in this bus" : "Show in this bus"}
          className={`p-1 rounded transition-colors ${
            enabled ? "text-emerald-400 hover:bg-zinc-800" : "text-zinc-500 hover:text-red-400 hover:bg-zinc-800"
          }`}
        >
          {enabled ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDialogOpen();
          }}
          title={`Configure ${overlay.name} in ${overlayState.id === tabId ? "this bus" : ""}`}
          className="p-1 rounded text-zinc-500 hover:text-white hover:bg-zinc-800 transition-colors shrink-0 opacity-0 group-hover:opacity-100"
        >
          <Settings className="size-3.5" />
        </button>
      </div>
      {expanded && (
        <div className="border-t border-zinc-800 p-2 max-h-72 overflow-y-auto">
          <div className="space-y-2">
            {(overlay.props ?? [])
              .filter((p) => p.type !== "button")
              .map((p) => (
                <div key={p.key} className="flex items-center justify-between gap-2">
                  <label
                    className="text-[10px] text-zinc-400 shrink-0 flex-1 truncate"
                    title={p.label}
                  >
                    {p.label}
                  </label>
                  <div className="w-24 shrink-0">
                    <PropField
                      overlayId={overlay.id}
                      prop={p}
                      value={props[p.key]}
                      onValue={(v) => onSetProp(p.key, v)}
                    />
                  </div>
                </div>
              ))}
            {(overlay.props ?? [])
              .filter((p) => p.type === "button")
              .map((p) => (
                <Button
                  key={p.key}
                  onClick={() =>
                    store.runPropAction(overlay.id, p.key)
                  }
                  size="sm"
                  variant="ghost"
                  className="bg-zinc-800 text-zinc-200 hover:bg-zinc-700 w-full"
                >
                  {p.label}
                </Button>
              ))}
          </div>
          <div className="border-t border-zinc-800 mt-2 pt-2 flex items-center justify-between gap-2">
            <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">
              Offset
            </div>
            <div className="flex gap-1">
              <input
                type="number"
                value={overlayState.offsetX}
                onChange={(e) => onSetOffset(Number(e.target.value), overlayState.offsetY)}
                className="h-6 w-12 bg-zinc-950 rounded text-[10px] text-center text-zinc-300 border border-zinc-700 focus:outline-none focus:border-zinc-500"
              />
              <input
                type="number"
                value={overlayState.offsetY}
                onChange={(e) => onSetOffset(overlayState.offsetX, Number(e.target.value))}
                className="h-6 w-12 bg-zinc-950 rounded text-[10px] text-center text-zinc-300 border border-zinc-700 focus:outline-none focus:border-zinc-500"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PropField({
  overlayId,
  prop,
  value,
  onValue,
}: {
  overlayId: string;
  prop: PropDefinition;
  value: any;
  onValue: (v: any) => void;
}) {
  const base =
    "h-6 bg-zinc-950 rounded text-[10px] text-zinc-300 border border-zinc-700 focus:outline-none focus:border-zinc-500";
  const fallback = prop.default;

  switch (prop.type) {
    case "number":
      return (
        <input
          type="number"
          value={value ?? fallback ?? 0}
          min={prop.min}
          max={prop.max}
          step={prop.step}
          onChange={(e) => onValue(Number(e.target.value))}
          className={`${base} w-full px-1 text-center`}
        />
      );
    case "boolean":
      return (
        <button
          onClick={() => onValue(!value)}
          className={`w-7 h-4 rounded-full relative transition-colors ${value ? "bg-emerald-600" : "bg-zinc-700"}`}
        >
          <span
            className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white transition-transform ${
              value ? "translate-x-[13px]" : "translate-x-0.5"
            }`}
          />
        </button>
      );
    case "color":
      return (
        <input
          type="color"
          value={value ?? fallback ?? "#000000"}
          onChange={(e) => onValue(e.target.value)}
          className="h-6 w-10 bg-zinc-950 rounded border border-zinc-700 cursor-pointer p-0"
        />
      );
    case "select":
      return (
        <select
          value={value ?? ""}
          onChange={(e) => onValue(e.target.value)}
          className={`${base} w-full px-1`}
        >
          {(prop.options ?? []).map((opt) => (
            <option key={String(opt.value)} value={opt.value as any}>
              {opt.label}
            </option>
          ))}
        </select>
      );
    case "string":
    default:
      return (
        <Input
          value={value ?? ""}
          onChange={(e) => onValue(e.target.value)}
          className="h-6 bg-zinc-950 border-zinc-700 text-zinc-300 text-[10px] w-full px-1.5"
        />
      );
  }
}

function OverlayPropEditor({
  overlay,
  state,
  tabId,
}: {
  overlay: (typeof overlays)[number];
  state: AppState;
  tabId: string;
}) {
  const props = state.previewTabs[tabId]?.overlayProps[overlay.id] ?? {};
  const bindable = (overlay.props ?? []).filter(
    (p) => p.type === "button" || p.type === "boolean"
  );

  return (
    <div className="space-y-3">
      {(overlay.props ?? [])
        .filter((p) => p.type !== "button")
        .length > 0 && (
        <>
          <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">
            Props ({tabId})
          </div>
          {(overlay.props ?? [])
            .filter((p) => p.type !== "button")
            .map((p) => (
              <div key={p.key} className="flex items-center justify-between gap-2">
                <label
                  className="text-[10px] text-zinc-400 shrink-0 flex-1 truncate"
                  title={p.key}
                >
                  {p.label}
                </label>
                <div className="w-28 shrink-0">
                  <PropField
                    overlayId={overlay.id}
                    prop={p}
                    value={props[p.key]}
                    onValue={(v) =>
                      store.setTabOverlayProp(tabId, overlay.id, p.key, v)
                    }
                  />
                </div>
              </div>
            ))}
        </>
      )}

      {(overlay.props ?? [])
        .filter((p) => p.type === "button")
        .map((p) => (
          <Button
            key={p.key}
            onClick={() => store.runPropAction(overlay.id, p.key)}
            size="sm"
            variant="ghost"
            className="bg-zinc-800 text-zinc-200 hover:bg-zinc-700 w-full"
          >
            {p.label}
          </Button>
        ))}

      <div className="border-t border-zinc-800 pt-2 flex items-center justify-between gap-2">
        <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">
          Shortcuts
        </div>
        <Button
          onClick={() => {}}
          size="sm"
          variant="outline"
          className="text-[10px] px-2 opacity-50 cursor-not-allowed"
          disabled
        >
          Bind shortcut
        </Button>
      </div>
    </div>
  );
}
