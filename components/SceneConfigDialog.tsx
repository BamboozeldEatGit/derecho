"use client";

import { useSyncExternalStore } from "react";
import { store, type AppState, type InputOverlayConfig } from "@/lib/store";
import { overlays } from "@/user/overlays/registry";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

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

function BoolTriToggle({
  current,
  onChange,
}: {
  current: boolean | null;
  onChange: (v: boolean | null) => void;
}) {
  const btn =
    "h-6 px-2 rounded text-[10px] font-medium border transition-colors focus:outline-none";
  const option = (active: boolean, cls: string) =>
    `${btn} ${active ? cls : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:bg-zinc-700"}`;
  return (
    <div className="flex items-center gap-1 shrink-0">
      <button
        type="button"
        onClick={() => onChange(true)}
        className={option(current === true, "bg-emerald-600 text-white border-emerald-600")}
      >
        On
      </button>
      <button
        type="button"
        onClick={() => onChange(false)}
        className={option(current === false, "bg-red-600 text-white border-red-600")}
      >
        Off
      </button>
      <button
        type="button"
        onClick={() => onChange(null)}
        title="Use the overlay's default"
        className={option(current === null, "bg-zinc-600 text-white border-zinc-500")}
      >
        Default
      </button>
    </div>
  );
}

export default function SceneConfigDialog({
  itemKey,
  itemLabel,
  isScene,
  open,
  onOpenChange,
}: {
  itemKey: string;
  itemLabel: string;
  isScene: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot);
  const config: InputOverlayConfig | undefined = state.inputOverlayConfigs[itemKey];

  function saveConfig(c: Partial<InputOverlayConfig>) {
    store.setInputOverlayConfig(itemKey, { overlays: config?.overlays ?? {}, ...c });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="bg-zinc-900 text-zinc-100 ring-zinc-700"
      >
        <DialogHeader>
          <DialogTitle className="text-zinc-100">
            {itemLabel}
          </DialogTitle>
          <DialogDescription className="text-zinc-500">
            Overlay configuration for this {isScene ? "scene" : "input"}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] overflow-y-auto pr-1 space-y-3">
          <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
            <div>
              <div className="text-xs text-zinc-300">Auto-apply</div>
              <div className="text-[10px] text-zinc-500">
                Apply these overlays automatically when this source goes live
              </div>
            </div>
            <Switch
              checked={config?.autoApply !== false}
              onCheckedChange={(v) => saveConfig({ autoApply: v })}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
            <div>
              <div className="text-xs text-zinc-300">Transition delay</div>
              <div className="text-[10px] text-zinc-500">Milliseconds to wait before applying</div>
            </div>
            <input
              type="number"
              min={0}
              max={5000}
              step={100}
              value={config?.transitionDelay ?? 0}
              onChange={(e) =>
                saveConfig({ transitionDelay: Math.max(0, parseInt(e.target.value, 10) || 0) })
              }
              className="h-7 w-16 bg-zinc-800 rounded text-xs text-zinc-300 px-2 border border-zinc-700 text-center focus:outline-none focus:border-zinc-500"
            />
          </div>

          {overlays.map((overlay) => {
            const overlayEntry = config?.overlays?.[overlay.id];
            const mode: "show" | "hide" | null = overlayEntry === undefined ? null : overlayEntry.enabled ? "show" : "hide";
            const overlayProps =
              mode === null ? (config?.overlayProps?.[overlay.id] ?? {}) : (overlayEntry?.props ?? {});

            function setMode(m: "show" | "hide" | null) {
              const next = { ...(config?.overlays ?? {}) };
              if (m === null) {
                delete next[overlay.id];
              } else {
                next[overlay.id] = { enabled: m === "show", props: m === "show" ? overlayProps : {} };
              }
              saveConfig({ overlays: next });
            }

            function setProp(key: string, value: any) {
              if (mode === null) {
                const nextProps = {
                  ...(config?.overlayProps ?? {}),
                  [overlay.id]: { ...overlayProps, [key]: value },
                };
                saveConfig({ overlays: config?.overlays ?? {}, overlayProps: nextProps });
              } else {
                const next = { ...(config?.overlays ?? {}) };
                next[overlay.id] = { enabled: mode === "show", props: { ...overlayProps, [key]: value } };
                saveConfig({ overlays: next });
              }
            }

            function removeProp(key: string) {
              const cleaned = { ...overlayProps };
              delete cleaned[key];
              if (mode === null) {
                const nextProps = { ...(config?.overlayProps ?? {}), [overlay.id]: cleaned };
                saveConfig({ overlays: config?.overlays ?? {}, overlayProps: nextProps });
              } else {
                const next = { ...(config?.overlays ?? {}) };
                next[overlay.id] = { enabled: mode === "show", props: cleaned };
                saveConfig({ overlays: next });
              }
            }

            return (
              <div key={overlay.id} className="rounded-lg border border-zinc-800 bg-zinc-900">
                <div className="flex items-center gap-3 px-3 py-2">
                  <select
                    value={mode ?? ""}
                    onChange={(e) => setMode(e.target.value === "" ? null : (e.target.value as "show" | "hide"))}
                    className={`h-7 rounded text-[10px] px-1 border focus:outline-none ${
                      mode === "show"
                        ? "bg-emerald-900/30 border-emerald-700 text-emerald-400"
                        : mode === "hide"
                        ? "bg-red-900/30 border-red-700 text-red-400"
                        : "bg-zinc-800 border-zinc-700 text-zinc-500"
                    }`}
                  >
                    <option value="">—</option>
                    <option value="show">Show</option>
                    <option value="hide">Hide</option>
                  </select>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-zinc-200">{overlay.name}</div>
                    <div className="text-[10px] text-zinc-500">
                      {overlay.position} · P{overlay.priority}
                      {mode === "hide" ? " · hidden" : ""}
                    </div>
                  </div>
                </div>

                {mode !== "hide" && overlay.props && overlay.props.length > 0 && (
                  <div className="px-3 pb-2 border-t border-zinc-800 pt-2 space-y-1.5">
                    {overlay.props.map((prop) => {
                      if (prop.type === "button") return null;
                      const propValue = overlayProps[prop.key] ?? prop.default;
                      const base =
                        "h-7 bg-zinc-800 rounded text-xs text-zinc-300 px-2 border border-zinc-700 focus:outline-none focus:border-zinc-500";
                      return (
                        <div key={prop.key} className="flex items-center gap-2">
                          <label className="text-[10px] text-zinc-500 w-20 shrink-0">{prop.label}</label>
                          {prop.type === "string" && (
                            <input type="text" value={propValue ?? ""} onChange={(e) => setProp(prop.key, e.target.value)} className={`${base} flex-1`} />
                          )}
                          {prop.type === "number" && (
                            <input type="number" value={propValue ?? 0} min={prop.min} max={prop.max} step={prop.step} onChange={(e) => setProp(prop.key, Number(e.target.value))} className={`${base} w-24`} />
                          )}
                          {prop.type === "boolean" && (
                        <div className="flex items-center gap-2">
                          <BoolTriToggle
                            current={Object.prototype.hasOwnProperty.call(overlayProps, prop.key) ? !!overlayProps[prop.key] : null}
                            onChange={(v) => {
                              if (v === null) {
                                removeProp(prop.key);
                              } else {
                                setProp(prop.key, v);
                              }
                            }}
                          />
                        </div>
                      )}
                          {prop.type === "color" && (
                            <input type="color" value={propValue ?? "#000000"} onChange={(e) => setProp(prop.key, e.target.value)} className="h-7 w-10 bg-zinc-800 rounded border border-zinc-700 cursor-pointer" />
                          )}
                          {prop.type === "select" && prop.options && (
                            <select value={propValue ?? ""} onChange={(e) => setProp(prop.key, e.target.value)} className={`${base} flex-1`}>
                              {prop.options.map((opt) => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <DialogFooter className="gap-2 border-zinc-800 bg-zinc-900/90 sm:justify-between">
          <Button
            variant="outline"
            className="border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
            onClick={() => {
              store.setInputOverlayConfig(itemKey, null);
            }}
          >
            Clear config
          </Button>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              className="bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              className="bg-white text-zinc-900 hover:bg-zinc-200 font-semibold"
              onClick={() => {
                store.applyInputOverlayConfig(itemKey);
                onOpenChange(false);
              }}
            >
              Apply & transition
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}