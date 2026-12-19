"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, Eye, EyeOff, Film, Pause, Play, RefreshCw, Search, Settings, StopCircle, Trash2 } from "lucide-react";
import { io, type Socket } from "socket.io-client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import BrowserAddDialog from "@/components/BrowserAddDialog";
import ReplayProjectPicker from "@/components/ReplayProjectPicker";
import SceneConfigDialog from "@/components/SceneConfigDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { store, type AppState } from "@/lib/store";
import { useVmixState, useObsState, useSocketStatus, selectPreview, goTransition, refreshOverlaySources, type HubVmixInput, type HubScene } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { overlays, overlayImports, type PropDefinition } from "@/user/overlays/registry";
import PreviewTabs from "@/components/preview-tabs";

const DEFAULT_SIDEBAR_WIDTH = 224;
const DEFAULT_PANEL_HEIGHT = 400;
const DEFAULT_SCENES_WIDTH = 256;
const SIDEBAR_KEY = "vmix-ov-controls-sidebar-width";
const PANEL_KEY = "vmix-ov-controls-panel-height";
const SCENES_KEY = "vmix-ov-controls-scenes-width";

function loadStored(key: string, fallback: number, min: number, max: number) {
  if (typeof window === "undefined") return fallback;
  const v = Number(localStorage.getItem(key));
  return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

function VerticalGrip() {
  return (
    <div className="h-full w-full flex items-stretch">
      <div className="w-px bg-zinc-800 group-hover:bg-zinc-500 transition-colors" />
      <div className="w-1 flex flex-col items-center justify-center gap-1">
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
      </div>
      <div className="w-px bg-zinc-800 group-hover:bg-zinc-500 transition-colors" />
    </div>
  );
}

function HorizontalGrip() {
  return (
    <div className="h-full w-full flex flex-col items-center">
      <div className="h-px w-full bg-zinc-800 group-hover:bg-zinc-500 transition-colors" />
      <div className="h-1 flex flex-row items-center justify-center gap-1">
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
        <span className="w-0.5 h-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
      </div>
      <div className="h-px w-full bg-zinc-800 group-hover:bg-zinc-500 transition-colors" />
    </div>
  );
}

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

const DEFAULT_VMIX_URL = "http://127.0.0.1:8088/api";

function eventToShortcut(e: { key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }): string {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("ctrl");
  if (e.shiftKey) parts.push("shift");
  if (e.altKey) parts.push("alt");
  if (e.metaKey) parts.push("meta");
  const key = e.key;
  if (key === "Control" || key === "Shift" || key === "Alt" || key === "Meta") return "";
  if (key.length === 1) {
    parts.push(key.toLowerCase());
  } else {
    parts.push(key);
  }
  return parts.join("+");
}

function formatShortcut(s: string): string {
  return s
    .split("+")
    .map((p) => {
      if (p === "ctrl") return "Ctrl";
      if (p === "shift") return "Shift";
      if (p === "alt") return "Alt";
      if (p === "meta") return "Meta";
      if (p === " ") return "Space";
      if (p === "enter") return "Enter";
      if (p === "escape") return "Esc";
      if (p === "arrowup") return "↑";
      if (p === "arrowdown") return "↓";
      if (p === "arrowleft") return "←";
      if (p === "arrowright") return "→";
      if (p === "tab") return "Tab";
      if (p === "backspace") return "Bksp";
      if (p === "delete") return "Del";
      return p.toUpperCase();
    })
    .join("+");
}

function dispatchShortcut(action: string) {
  let overlayId: string | null = null;
  if (action === "__transition__") {
    doTransition();
    return;
  }
  if (action.startsWith("__toggle__:")) {
    overlayId = action.slice("__toggle__:".length);
    const st = store.getState();
    if ((st.addedOverlays ?? []).includes(overlayId)) store.togglePreview(overlayId);
    else store.stageOverlay(overlayId);
  } else if (action.startsWith("__prop_toggle__:")) {
    const [, id, propKey] = action.split(":");
    overlayId = id;
    const cur = store.getState().previewOverlayProps[id]?.[propKey];
    store.setOverlayProp(id, propKey, !cur);
  } else if (action.startsWith("__action__:")) {
    const [, id, propKey] = action.split(":");
    overlayId = id;
    store.runPropAction(id, propKey);
  } else {
    overlayId = action;
    const st = store.getState();
    if ((st.addedOverlays ?? []).includes(overlayId)) store.togglePreview(overlayId);
    else store.stageOverlay(overlayId);
  }
  if (overlayId) emitFlash(overlayId);
}

// ---- sidebar flash: momentarily highlight the overlay row that a shortcut touched ----
const flashListeners = new Set<(id: string) => void>();

function subscribeFlash(fn: (id: string) => void) {
  flashListeners.add(fn);
  return () => {
    flashListeners.delete(fn);
  };
}

function emitFlash(id: string) {
  flashListeners.forEach((fn) => fn(id));
}

function doTransition() {
  const nextKey = store.getState().nextSourceKey ?? null;
  if (nextKey) {
    goTransition(nextKey);
    store.setNextSourceKey(null);
  }
  store.transitionToLive();
}

function StatusChip() {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);
  const vmix = useVmixState();
  const obs = useObsState();
  const socketStatus = useSocketStatus();
  const isObs = state.broadcastMode === "obs";

  const serverConnected = isObs ? obs.connected : vmix.connected;
  const connected = socketStatus === "connected" && serverConnected;
  const url = isObs ? (obs.url || state.obsUrl || "ws://localhost:4455") : vmix.url || DEFAULT_VMIX_URL;

  return (
    <Badge
      variant="outline"
      title={connected ? "Connected" : "Disconnected"}
      className="border-zinc-800 bg-zinc-900 text-zinc-200 gap-1.5 px-2.5 h-6 rounded-md font-normal"
    >
      <span className={`size-2 rounded-full ${connected ? "bg-emerald-500" : socketStatus === "connected" ? "bg-red-500" : "bg-yellow-400 animate-pulse"}`} />
      <span className="text-[10px]">{isObs ? "OBS" : "vMix"}</span>
      <span className="text-[10px] text-zinc-500 font-mono">{url}</span>
    </Badge>
  );
}

type BroadItem = {
  key: string;
  label: string;
  subtitle: string;
  number?: number;
  isLive: boolean;
};

function ScenesInputsPanel() {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);
  const vmix = useVmixState();
  const obs = useObsState();
  const isObs = state.broadcastMode === "obs";
  const [configFor, setConfigFor] = useState<BroadItem | null>(null);
  const nextKey = state.nextSourceKey ?? null;

  const items: BroadItem[] = isObs
    ? obs.scenes.map((s: HubScene, idx: number) => ({
        key: s.sceneUuid,
        label: s.sceneName,
        subtitle: "Scene",
        number: idx + 1,
        isLive: s.sceneUuid === obs.programSceneUuid,
      }))
    : vmix.inputs.map((i: HubVmixInput) => ({
        key: i.key,
        label: i.title,
        subtitle: i.type,
        number: i.number,
        isLive: i.key === vmix.activeInputKey,
      }));

  const status: "connecting" | "connected" | "disconnected" = isObs
    ? obs.connected
      ? "connected"
      : "connecting"
    : vmix.connected
    ? "connected"
    : "disconnected";

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="flex items-center justify-between px-3 pt-3 shrink-0">
        <span className="text-xs text-zinc-500 font-medium">
          {isObs ? "Scenes" : "Inputs"} ({items.length})
        </span>
        <span className="text-[9px] text-zinc-600">Click a row to set as the next source</span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5">
        {items.map((item) => {
          const isPreview = item.key === nextKey;
          return (
          <div
            key={item.key}
            onClick={() => {
              store.setNextSourceKey(item.key);
              store.previewInputOverlayConfig(item.key);
              selectPreview(item.key);
            }}
            title={`Set as next source and transition to ${item.label}`}
            className={`group relative flex items-center gap-2 px-2 py-1.5 rounded text-left text-xs transition-colors cursor-pointer select-none ${
              isPreview
                ? "bg-zinc-800 ring-1 ring-sky-500/60"
                : "hover:bg-zinc-800/70"
            }`}
          >
            <span className={`size-2 rounded-full shrink-0 ${item.isLive ? "bg-emerald-500" : "bg-zinc-700"}`} />
            {item.number != null && (
              <span className="text-zinc-500 w-6 shrink-0 text-[10px]">#{item.number}</span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-zinc-200">{item.label}</div>
              <div className="text-zinc-600 text-[10px] truncate">{item.subtitle}</div>
            </div>
            {isPreview && !item.isLive && (
              <span className="text-[9px] px-1 py-0.5 rounded bg-sky-900/50 text-sky-400 shrink-0">NEXT</span>
            )}
            {!!state.inputOverlayConfigs[item.key] && !item.isLive && (
              <span className="text-[9px] px-1 py-0.5 rounded bg-amber-900/50 text-amber-400 shrink-0">CFG</span>
            )}
            {item.isLive && (
              <span className="text-[9px] px-1 py-0.5 rounded bg-emerald-900/50 text-emerald-400 shrink-0">LIVE</span>
            )}
            <button
              onClick={(e) => {
                e.stopPropagation();
                setConfigFor(item);
              }}
              title={`Configure ${item.label}`}
              className="p-1 rounded text-zinc-500 hover:text-white hover:bg-zinc-700 transition-colors shrink-0 opacity-0 group-hover:opacity-100"
            >
              <Settings className="size-3.5" />
            </button>
          </div>
          );
        })}
        {items.length === 0 && status === "connected" && (
          <div className="px-2 py-1.5 text-xs text-zinc-600">{isObs ? "No scenes found" : "No inputs found"}</div>
        )}
        {status === "disconnected" && (
          <div className="px-2 py-1.5 text-xs text-red-500">{isObs ? "OBS not connected" : "vMix not connected"}</div>
        )}
      </div>
      <SceneConfigDialog
        itemKey={configFor?.key ?? ""}
        itemLabel={configFor?.label ?? ""}
        isScene={isObs}
        open={configFor != null}
        onOpenChange={(open) => {
          if (!open) setConfigFor(null);
        }}
      />
    </div>
  );
}

function useProgramBuses() {
  const mode = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot).broadcastMode;
  const vmix = useVmixState();
  const obs = useObsState();

  if (mode === "obs") {
    const indexOf = (uuid: string | null) =>
      uuid ? obs.scenes.findIndex((s) => s.sceneUuid === uuid) + 1 : 0;
    return {
      preview: obs.previewSceneUuid ? indexOf(obs.previewSceneUuid) : null,
      live: obs.programSceneUuid ? indexOf(obs.programSceneUuid) : null,
    };
  }

  return { preview: vmix.previewInputNumber ?? null, live: vmix.activeInputNumber ?? null };
}

function StreamOutputPane({ label, src, hint }: { label: string; src: string | null; hint?: string }) {
  return (
    <div className="flex-1 flex flex-col min-w-0">
      <div className="text-[10px] tracking-widest text-zinc-500 mb-1.5 px-0.5">{label}</div>
      <div className="relative w-full aspect-video bg-zinc-900 overflow-hidden">
        {src != null ? (
          <iframe src={src} title={label} className="absolute inset-0 w-full h-full border-0" />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-zinc-600">
            No {label.toLowerCase()} source
          </div>
        )}
        {hint && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="px-2 py-1 rounded bg-zinc-950/70 text-[11px] text-zinc-500">{hint}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function OverlayThumb({
  id,
  props,
  className,
}: {
  id: string;
  props: Record<string, any>;
  className?: string;
}) {
  const [Component, setComponent] = useState<React.ComponentType | null>(null);

  useEffect(() => {
    let alive = true;
    overlayImports[id]().then((mod) => {
      if (alive) setComponent(() => mod.default ?? mod);
    });
    return () => {
      alive = false;
    };
  }, [id]);

  return (
    <div className={cn("relative overflow-hidden bg-zinc-950", className)}>
      {Component ? (
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <Component {...props} />
        </div>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="w-3 h-3 rounded-full border-2 border-zinc-700 border-t-zinc-400 animate-spin" />
        </div>
      )}
    </div>
  );
}

function KeybindInput({ action, state }: { action: string; state: AppState }) {
  const [capturing, setCapturing] = useState(false);
  const binding = Object.entries(state.keybinds).find(([, v]) => v === action)?.[0] ?? null;

  function onKeyDown(e: React.KeyboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    const short = eventToShortcut(e);
    if (short) {
      store.setKeybind(short, action);
      setCapturing(false);
      (e.target as HTMLElement).blur();
    }
  }

  return (
    <div className="flex items-center gap-1 shrink-0">
      <input
        readOnly
        value={capturing ? "press keys…" : binding ? formatShortcut(binding) : ""}
        placeholder="key"
        title="Click, then press a key or combo"
        onFocus={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
        onKeyDown={onKeyDown}
        className={cn(
          "h-6 w-20 rounded bg-zinc-800 text-[10px] text-center text-zinc-300 border focus:outline-none cursor-pointer",
          capturing ? "border-emerald-600" : "border-zinc-700",
          binding && "uppercase"
        )}
      />
      {binding && (
        <button
          onClick={() => store.clearKeybind(action)}
          className="text-zinc-600 hover:text-zinc-400 text-[10px] shrink-0"
        >
          &times;
        </button>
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
    "h-7 bg-zinc-800 rounded text-xs text-zinc-300 border border-zinc-700 focus:outline-none focus:border-zinc-500";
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
          className={`${base} w-full px-1.5 text-center`}
        />
      );
    case "boolean":
      return (
        <button
          onClick={() => onValue(!value)}
          className={`w-9 h-5 rounded-full relative transition-colors ${value ? "bg-emerald-600" : "bg-zinc-700"}`}
        >
          <span
            className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
              value ? "translate-x-[18px]" : "translate-x-0.5"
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
          className="h-7 w-12 bg-zinc-800 rounded border border-zinc-700 cursor-pointer"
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
          className="h-7 bg-zinc-800 border-zinc-700 text-zinc-300 text-xs w-full px-2"
        />
      );
  }
}

function ShortcutRow({ label, action, state }: { label: string; action: string; state: AppState }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] text-zinc-400 truncate flex-1">{label}</span>
      <KeybindInput action={action} state={state} />
    </div>
  );
}

function OverlayPropsEditor({ overlay, state }: { overlay: (typeof overlays)[number]; state: AppState }) {
  const props = state.previewOverlayProps[overlay.id] ?? {};
  const bindable = (overlay.props ?? []).filter((p) => p.type === "button" || p.type === "boolean");

  return (
    <div className="space-y-2">
      {(overlay.props ?? []).filter((p) => p.type !== "button").length > 0 && (
        <>
          <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">Props</div>
          {(overlay.props ?? [])
            .filter((p) => p.type !== "button")
            .map((p) => (
              <div key={p.key} className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-zinc-400 shrink-0 flex-1 truncate" title={p.key}>
                  {p.label}
                </label>
                <div className="w-28 shrink-0">
                  <PropField
                    overlayId={overlay.id}
                    prop={p}
                    value={props[p.key]}
                    onValue={(v) => store.setOverlayProp(overlay.id, p.key, v)}
                  />
                </div>
              </div>
            ))}
        </>
      )}

      {(overlay.props ?? []).filter((p) => p.type === "button").map((p) => (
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

      <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider pt-1">Shortcuts</div>
      <ShortcutRow label="Toggle visibility" action={`__toggle__:${overlay.id}`} state={state} />
      {bindable.map((p) => (
        <ShortcutRow
          key={p.key}
          label={p.label}
          action={p.type === "button" ? `__action__:${overlay.id}:${p.key}` : `__prop_toggle__:${overlay.id}:${p.key}`}
          state={state}
        />
      ))}
    </div>
  );
}

function OverlayPropDialog({
  overlay,
  open,
  onOpenChange,
}: {
  overlay: (typeof overlays)[number];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="sm:max-w-lg bg-zinc-900 text-zinc-100 ring-zinc-800"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-zinc-100">
            <OverlayThumb
              id={overlay.id}
              props={state.previewOverlayProps[overlay.id] ?? {}}
              className="w-10 h-6 rounded ring-1 ring-zinc-800"
            />
            {overlay.name}
          </DialogTitle>
          <DialogDescription className="text-zinc-500">
            {overlay.description} · {overlay.position} · P{overlay.priority}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] overflow-y-auto">
          <OverlayPropsEditor overlay={overlay} state={state} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TransitionShortcutDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="bg-zinc-900 text-zinc-100 ring-zinc-800"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-zinc-100">
            <ArrowRight className="size-4 text-emerald-400" />
            Transition shortcut
          </DialogTitle>
          <DialogDescription className="text-zinc-500">
            Bind a keyboard shortcut that triggers the preview → live transition.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
          <span className="text-xs text-zinc-300">Trigger transition</span>
          <KeybindInput action="__transition__" state={state} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SidebarRow({
  overlay,
  state,
  expanded,
  onToggle,
  flash,
}: {
  overlay: (typeof overlays)[number];
  state: AppState;
  expanded: boolean;
  onToggle: () => void;
  flash?: boolean;
}) {
  const props = state.previewOverlayProps[overlay.id] ?? {};
  const st = state.preview.find((s) => s.id === overlay.id);
  const enabled = !!st?.enabled;

  return (
    <div
      className={`rounded-lg border overflow-hidden transition-shadow ${
        flash
          ? "border-emerald-400 shadow-[0_0_0_1px_rgba(52,211,153,0.7),0_0_12px_rgba(52,211,153,0.35)]"
          : "border-zinc-800 bg-zinc-900"
      }`}
    >
      <div
        className="flex items-center gap-1.5 px-1.5 py-1.5 cursor-pointer select-none"
        onClick={onToggle}
      >
        <OverlayThumb id={overlay.id} props={props} className="w-12 h-8 rounded-md ring-1 ring-zinc-800 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium truncate text-zinc-200">{overlay.name}</div>
          <div className="text-[9px] text-zinc-500">
            {enabled ? "shown" : "hidden"} · {overlay.position}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            store.togglePreview(overlay.id);
          }}
          title={enabled ? "Hide" : "Show"}
          className={`p-1 rounded hover:bg-zinc-800 transition-colors ${enabled ? "text-emerald-400" : "text-zinc-500"}`}
        >
          {enabled ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            store.unstageOverlay(overlay.id);
          }}
          title="Remove"
          className="p-1 rounded text-zinc-500 hover:text-red-400 hover:bg-zinc-800 transition-colors"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
      {expanded && (
        <div className="border-t border-zinc-800 p-2 max-h-72 overflow-y-auto">
          <OverlayPropsEditor overlay={overlay} state={state} />
        </div>
      )}
    </div>
  );
}

function SidebarPanel() {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = overlays.filter((o) => {
    if ((state.addedOverlays ?? []).includes(o.id)) return true;
    const st = state.preview.find((s) => s.id === o.id);
    return !!st?.enabled;
  });

  useEffect(() => {
    const unsub = subscribeFlash((id) => {
      if (!active.some((o) => o.id === id)) return;
      setFlashId(id);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => setFlashId(null), 1000);
    });
    return () => {
      unsub();
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, [active]);

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 pt-3 pb-1.5 text-xs text-zinc-500 font-medium">Overlays ({active.length})</div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
        {active.length === 0 && (
          <div className="px-2 py-1.5 text-xs text-zinc-600">
            Click an overlay in the bottom panel to stage it.
          </div>
        )}
        {active.map((o) => (
          <SidebarRow
            key={o.id}
            overlay={o}
            state={state}
            expanded={expandedId === o.id}
            onToggle={() => setExpandedId(expandedId === o.id ? null : o.id)}
            flash={flashId === o.id}
          />
        ))}
      </div>
    </div>
  );
}

function OverlayChip({ overlay }: { overlay: (typeof overlays)[number] }) {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);
  const staged = (state.addedOverlays ?? []).includes(overlay.id);
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <div className="relative group shrink-0">
      <button
        onClick={() => store.stageOverlay(overlay.id)}
        title={overlay.description}
        className={`flex items-center gap-2 pl-1 pr-3 h-10 rounded-lg border bg-zinc-900 text-zinc-200 transition-colors hover:bg-zinc-800 ${
          staged ? "border-emerald-500/40" : "border-zinc-800"
        }`}
      >
        <OverlayThumb
          id={overlay.id}
          props={state.previewOverlayProps[overlay.id] ?? {}}
          className="w-16 h-9 rounded-md ring-1 ring-zinc-800"
        />
        <span className="text-xs font-medium">{overlay.name}</span>
        {staged && <Check className="size-3 text-emerald-400" />}
      </button>
      <button
        onClick={() => setDialogOpen(true)}
        title={`Configure ${overlay.name}`}
        className="absolute -top-1.5 -right-1.5 p-1 rounded-full bg-zinc-800 ring-1 ring-zinc-700 text-zinc-300 opacity-0 group-hover:opacity-100 transition-opacity hover:text-white"
      >
        <Settings className="size-3" />
      </button>
      <OverlayPropDialog overlay={overlay} open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}

export default function ControlsPage() {
  const state = useSyncExternalStore(ribbonSubscribe, ribbonGetSnapshot, () => ribbonServerSnapshot);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    loadStored(SIDEBAR_KEY, DEFAULT_SIDEBAR_WIDTH, 140, 480)
  );
  const [panelHeight, setPanelHeight] = useState(() =>
    loadStored(PANEL_KEY, DEFAULT_PANEL_HEIGHT, 80, 600)
  );
  const [query, setQuery] = useState("");
  const [scenesWidth, setScenesWidth] = useState(() =>
    loadStored(SCENES_KEY, DEFAULT_SCENES_WIDTH, 160, 480)
  );
  const [transitionDialogOpen, setTransitionDialogOpen] = useState(false);
  const [replayPickerOpen, setReplayPickerOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const buses = useProgramBuses();
  const stagedCount = state.addedOverlays?.length ?? 0;
  const [freeze, setFreeze] = useState(false);
  const [hubStatus, setHubStatus] = useState<{ frozen?: boolean }>({});
  let ctrlSocket: Socket | null = null;

  function ensureCtrlSocket() {
    if (ctrlSocket || typeof window === "undefined") return;
    ctrlSocket = io("http://localhost:3002", {
      transports: ["websocket", "polling"],
    });
  }

  useEffect(() => {
    ensureCtrlSocket();
    if (!ctrlSocket) return;
    ctrlSocket.on("agent:frozen", (frozen: boolean) => {
      setFreeze(!!frozen);
      setHubStatus({ frozen: !!frozen });
    });
    return () => {
      if (ctrlSocket) {
        ctrlSocket.off("agent:frozen");
      }
    };
  }, []);

  const filteredOverlays = overlays.filter((o) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      o.name.toLowerCase().includes(q) ||
      o.id.toLowerCase().includes(q) ||
      o.description.toLowerCase().includes(q)
    );
  });

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)
      ) {
        return;
      }
      const shortcut = eventToShortcut(e);
      if (!shortcut) return;
      const action = store.getState().keybinds[shortcut];
      if (!action) return;
      e.preventDefault();
      dispatchShortcut(action);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    localStorage.setItem(SIDEBAR_KEY, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem(PANEL_KEY, String(panelHeight));
  }, [panelHeight]);

  useEffect(() => {
    localStorage.setItem(SCENES_KEY, String(scenesWidth));
  }, [scenesWidth]);

  const draggingRef = useRef<"v" | "h" | "s" | null>(null);
  const offsetRef = useRef(0);
  const valueRef = useRef(0);

  const onSeparatorDown = useCallback(
    (axis: "v" | "h" | "s") => (e: React.MouseEvent) => {
      e.preventDefault();
      draggingRef.current = axis;
      offsetRef.current = axis === "h" ? e.clientY : e.clientX;
      valueRef.current =
        axis === "v" ? sidebarWidth : axis === "h" ? panelHeight : scenesWidth;

      function onMove(ev: MouseEvent) {
        if (draggingRef.current === "v") {
          setSidebarWidth(
            Math.max(140, Math.min(480, valueRef.current + (ev.clientX - offsetRef.current)))
          );
        } else if (draggingRef.current === "h") {
          setPanelHeight(
            Math.max(80, Math.min(600, valueRef.current - (ev.clientY - offsetRef.current)))
          );
        } else if (draggingRef.current === "s") {
          setScenesWidth(
            Math.max(160, Math.min(480, valueRef.current + (ev.clientX - offsetRef.current)))
          );
        }
      }

      function onUp() {
        draggingRef.current = null;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      }

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [sidebarWidth, panelHeight, scenesWidth]
  );

  return (
    <div className="h-full flex flex-col bg-zinc-950 text-zinc-100">
      <BrowserAddDialog />
      <TransitionShortcutDialog
        open={transitionDialogOpen}
        onOpenChange={setTransitionDialogOpen}
      />
      <ReplayProjectPicker
        open={replayPickerOpen}
        onOpenChange={setReplayPickerOpen}
      />
      <header className="flex items-center justify-end gap-2 px-2 h-8 shrink-0 border-b border-zinc-800">
        <button
          onClick={async () => {
            setRefreshing(true);
            try {
              await refreshOverlaySources();
            } finally {
              setRefreshing(false);
            }
          }}
          disabled={refreshing}
          title="Refresh all overlay browser sources"
          className="p-1 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} />
        </button>
        <button
          onClick={() => setReplayPickerOpen(true)}
          title="Replay Mode (open project)"
          className="p-1 rounded text-zinc-500 hover:text-blue-400 hover:bg-zinc-800 transition-colors"
        >
          <Film className="size-4" />
        </button>
        <a
          href="/settings"
          title="Settings"
          className="p-1 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 transition-colors"
        >
          <Settings className="size-4" />
        </a>
        <StatusChip />
        {hubStatus !== undefined && (
          <button
            onClick={() => {
              const next = !freeze;
              setFreeze(next);
              if (ctrlSocket) {
                ctrlSocket.emit("agent:freeze", next);
              }
            }}
            title={freeze ? "Unfreeze agent mode" : "Freeze agent mode (kill switch)"}
            className={`p-1 rounded transition-colors ${
              freeze
                ? "bg-red-600 text-white hover:bg-red-500"
                : "text-zinc-500 hover:text-red-400 hover:bg-zinc-800"
            }`}
          >
            {freeze ? <StopCircle className="size-4" /> : <Pause className="size-4" />}
          </button>
        )}
      </header>

      <div className="flex flex-1 min-h-0">
        <aside
          style={{ width: sidebarWidth }}
          className="shrink-0 bg-zinc-950 flex flex-col min-w-0"
        >
          <SidebarPanel />
        </aside>

        <div
          onMouseDown={onSeparatorDown("v")}
          className="group shrink-0 w-1.5 cursor-col-resize"
        >
          <VerticalGrip />
        </div>

        <main className="flex-1 min-w-0 bg-zinc-950 p-4 flex flex-col gap-4 min-h-0">
          <div className="flex gap-4 flex-shrink-0 min-h-0 items-stretch">
            <aside style={{ width: 300 }} className="shrink-0 flex flex-col min-w-0">
              <PreviewTabs />
            </aside>
            <StreamOutputPane
              label="PREVIEW"
              src="/previewout"
              hint={stagedCount === 0 ? "Stage overlays in a preview bus (left) to appear here" : undefined}
            />
            <div className="flex flex-col items-center gap-2 shrink-0">
              <div className="relative group/trans flex items-start">
                <Button
                  onClick={() => doTransition()}
                  size="lg"
                  variant="ghost"
                  className="bg-white text-zinc-900 hover:bg-zinc-200 font-semibold px-5 mt-4"
                >
                  <ArrowRight className="size-4" />
                  TRANSITION
                </Button>
                <button
                  onClick={() => setTransitionDialogOpen(true)}
                  title="Configure transition shortcut"
                  className="absolute -top-1.5 -right-1.5 p-1 rounded-full bg-zinc-800 ring-1 ring-zinc-700 text-zinc-300 opacity-0 group-hover/trans:opacity-100 transition-opacity hover:text-white"
                >
                  <Settings className="size-3" />
                </button>
              </div>
              <span className="text-[9px] text-zinc-600">
                {(() => {
                  const binding = Object.entries(state.keybinds).find(([, v]) => v === "__transition__")?.[0];
                  return binding ? formatShortcut(binding) : "no shortcut";
                })()}
              </span>
            </div>
            <StreamOutputPane label="LIVE" src={buses.live != null ? `/${buses.live}` : null} />
          </div>
        </main>
      </div>

      <div
        onMouseDown={onSeparatorDown("h")}
        className="group shrink-0 h-1.5 cursor-row-resize"
      >
        <HorizontalGrip />
      </div>

      <section
        style={{ height: panelHeight }}
        className="shrink-0 bg-zinc-950 flex min-h-0"
      >
        <div style={{ width: scenesWidth }} className="shrink-0 flex">
          <div className="flex-1 min-w-0">
            <ScenesInputsPanel />
          </div>
          <div
            onMouseDown={onSeparatorDown("s")}
            className="group shrink-0 w-1.5 cursor-col-resize"
          >
            <VerticalGrip />
          </div>
        </div>
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex items-center gap-2 px-3 pt-3 shrink-0">
            <div className="relative w-full max-w-sm">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-zinc-500 pointer-events-none" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search overlays…"
                className="bg-zinc-900 border-zinc-800 pl-8 text-zinc-100 placeholder:text-zinc-500"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-start gap-2 p-3 overflow-y-auto">
            {filteredOverlays.map((overlay) => (
              <OverlayChip key={overlay.id} overlay={overlay} />
            ))}
            {filteredOverlays.length === 0 && (
              <span className="text-xs text-zinc-600">
                No overlays match “{query}”
              </span>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}