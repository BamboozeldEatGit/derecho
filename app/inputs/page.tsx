"use client";

import { useEffect, useState, useCallback, useSyncExternalStore } from "react";
import { store, type AppState, type InputOverlayConfig } from "@/lib/store";
import { overlays } from "@/user/overlays/registry";
import { fetchVmixState, type VmixInput } from "@/lib/vmix";
import { ObsWebSocketClient, type ObsScene } from "@/lib/obs";

type BroadcastItem = {
  key: string;
  label: string;
  subtitle: string;
  number?: number;
  isLive: boolean;
  hasConfig: boolean;
  soHref: string;
  identifier: string;
};

const subscribe = (cb: () => void) => store.subscribe(cb);
const getSnapshot = () => store.getState();
const serverSnapshot: AppState = {
  preview: overlays.map((o) => ({ id: o.id, enabled: true, offsetX: 0, offsetY: 0 })),
  live: overlays.map((o) => ({ id: o.id, enabled: true, offsetX: 0, offsetY: 0 })),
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

export default function ScenesInputsPage() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [items, setItems] = useState<BroadcastItem[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const isObs = state.broadcastMode === "obs";

  const refresh = useCallback(async () => {
    const st = store.getState();
    const configs = st.inputOverlayConfigs;
    if (st.broadcastMode === "obs") {
      const { obsUrl } = st;
      const client = new ObsWebSocketClient(obsUrl, "");
      try {
        await client.connect();
        const scenes = await client.getSceneList();
        const program = await client.getCurrentProgramScene();
        const programUuid = program?.sceneUuid ?? null;
        setItems(scenes.map((s: ObsScene, idx: number) => ({
          key: s.sceneUuid,
          label: s.sceneName,
          subtitle: "Scene",
          number: idx + 1,
          isLive: s.sceneUuid === programUuid,
          hasConfig: !!configs[s.sceneUuid],
          soHref: `/${idx + 1}`,
          identifier: s.sceneName,
        })));
        setStatus("connected");
        client.disconnect();
      } catch {
        setStatus("disconnected");
      }
      return;
    }
    try {
      const vmix = await fetchVmixState();
      setItems(vmix.inputs.map((i: VmixInput) => ({
        key: i.key,
        label: i.title,
        subtitle: i.type,
        number: i.number,
        isLive: i.key === vmix.activeInputKey,
        hasConfig: !!configs[i.key],
        soHref: `/${i.number}`,
        identifier: String(i.number),
      })));
      setStatus("connected");
    } catch {
      setStatus("disconnected");
    }
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 5000);
    return () => clearInterval(interval);
  }, [refresh]);

  const selectedItem = items.find((i) => i.key === selectedKey) ?? null;
  const config: InputOverlayConfig | undefined = selectedKey
    ? state.inputOverlayConfigs[selectedKey]
    : undefined;

  function saveConfig(c: InputOverlayConfig) {
    if (selectedKey) store.setInputOverlayConfig(selectedKey, { ...config, ...c });
  }

  function clearConfig() {
    if (selectedKey) store.setInputOverlayConfig(selectedKey, null);
  }

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100">
      <header className="flex items-center justify-between px-4 h-12 border-b border-zinc-800 bg-zinc-900 shrink-0">
        <div className="flex items-center gap-4">
          <div className={`w-2.5 h-2.5 rounded-full ${status === "connected" ? "bg-green-500" : status === "connecting" ? "bg-yellow-500" : "bg-red-500"}`} />
          <a href="/" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Dashboard</a>
          <a href="/controls" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Controls</a>
          <span suppressHydrationWarning className="text-sm text-zinc-100">{isObs ? "Scenes" : "Inputs"}</span>
          <a href="/streamout" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Stream Output &rarr;</a>
          <a href="/settings" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Settings</a>
        </div>
      </header>

      <main className="flex-1 flex min-h-0">
        <div className="w-80 border-r border-zinc-800 overflow-y-auto shrink-0">
          <div className="p-3 text-xs text-zinc-500 font-medium border-b border-zinc-800">
            {isObs ? "OBS Scenes" : "vMix Inputs"} ({items.length})
          </div>
          {items.map((item) => (
            <button
              key={item.key}
              onClick={() => setSelectedKey(item.key === selectedKey ? null : item.key)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-xs transition-colors border-b border-zinc-800/50 hover:bg-zinc-800 ${
                item.key === selectedKey ? "bg-zinc-800" : ""
              }`}
            >
              <div className={`w-2 h-2 rounded-full shrink-0 ${item.isLive ? "bg-green-500" : "bg-zinc-700"}`} />
              {item.number != null && (
                <span className="text-zinc-500 w-6 shrink-0">#{item.number}</span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-zinc-200">{item.label}</div>
                <div className="text-zinc-600 truncate">{item.subtitle}</div>
              </div>
              {item.isLive && (
                <span className="text-[9px] px-1 py-0.5 rounded bg-green-900/50 text-green-400 shrink-0">LIVE</span>
              )}
              {item.hasConfig && (
                <span className="text-[9px] px-1 py-0.5 rounded bg-amber-900/50 text-amber-400 shrink-0">CFG</span>
              )}
              <a
                href={item.soHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[9px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 shrink-0 transition-colors"
                title={`Open this ${isObs ? "scene" : "input"}'s stream output in a new tab`}
              >
                SO
              </a>
            </button>
          ))}
          {items.length === 0 && status === "connected" && (
            <div className="p-3 text-xs text-zinc-600">{isObs ? "No scenes found" : "No inputs found"}</div>
          )}
          {status === "disconnected" && (
            <div className="p-3 text-xs text-red-500">{isObs ? "OBS not connected" : "vMix not connected"}</div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {!selectedItem && (
            <div className="flex items-center justify-center h-full text-zinc-600 text-sm">
              {isObs ? "Select an OBS scene to configure overlays" : "Select a vMix input to configure overlays"}
            </div>
          )}
          {selectedItem && (
            <div>
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-lg font-semibold">{selectedItem.label}</h2>
                    <p className="text-xs text-zinc-500">{selectedItem.subtitle}{selectedItem.isLive ? " &middot; LIVE" : ""}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-zinc-500">Auto-apply</span>
                      <button
                        onClick={() => saveConfig({ overlays: config?.overlays ?? {}, autoApply: config?.autoApply === false ? true : false, transitionDelay: config?.transitionDelay ?? 0 })}
                        className={`w-8 h-4 rounded-full transition-colors relative ${
                          config?.autoApply !== false ? "bg-emerald-600" : "bg-zinc-700"
                        }`}
                      >
                        <div
                          className={`w-3 h-3 rounded-full bg-white absolute top-0.5 transition-transform ${
                            config?.autoApply !== false ? "translate-x-4" : "translate-x-0.5"
                          }`}
                        />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-zinc-500">Delay (ms)</span>
                      <input
                        type="number"
                        min={0}
                        max={5000}
                        step={100}
                        value={config?.transitionDelay ?? 0}
                        onChange={(e) => saveConfig({ overlays: config?.overlays ?? {}, autoApply: config?.autoApply ?? true, transitionDelay: Math.max(0, parseInt(e.target.value) || 0) })}
                        className="h-7 bg-zinc-800 rounded text-xs text-zinc-300 px-2 border border-zinc-700 focus:outline-none focus:border-zinc-500 w-16"
                      />
                    </div>
                    <button
                      onClick={clearConfig}
                      className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-400 transition-colors"
                    >
                      Clear Config
                    </button>
                  </div>
                </div>

              <div className="space-y-2">
                {overlays.map((overlay) => {
                  const overlayEntry = config?.overlays?.[overlay.id];
                  const mode: "show" | "hide" | null = overlayEntry === undefined ? null : overlayEntry.enabled ? "show" : "hide";
                  const overlayProps = mode === null ? (config?.overlayProps?.[overlay.id] ?? {}) : (overlayEntry?.props ?? {});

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
                      const nextProps = { ...(config?.overlayProps ?? {}), [overlay.id]: { ...overlayProps, [key]: value } };
                      saveConfig({ overlays: config?.overlays ?? {}, overlayProps: nextProps });
                    } else {
                      const next = { ...(config?.overlays ?? {}) };
                      next[overlay.id] = { enabled: mode === "show", props: { ...overlayProps, [key]: value } };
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
                          <div className="text-sm font-medium">{overlay.name}</div>
                          <div className="text-[10px] text-zinc-500">{overlay.position} &middot; P{overlay.priority}{mode === "hide" ? " &middot; hidden" : ""}</div>
                        </div>
                      </div>

                      {mode !== "hide" && overlay.props && overlay.props.length > 0 && (
                        <div className="px-3 pb-2 border-t border-zinc-800 pt-2 space-y-1.5">
                          {overlay.props.map((prop) => {
                            if (prop.type === "button") return null;
                            const propValue = overlayProps[prop.key] ?? prop.default;
                            return (
                              <div key={prop.key} className="flex items-center gap-2">
                                <label className="text-[10px] text-zinc-500 w-16 shrink-0">{prop.label}</label>
                                {prop.type === "string" && (
                                  <input type="text" value={propValue ?? ""} onChange={(e) => setProp(prop.key, e.target.value)} className="h-7 bg-zinc-800 rounded text-xs text-zinc-300 px-2 border border-zinc-700 focus:outline-none focus:border-zinc-500 flex-1" />
                                )}
                                {prop.type === "number" && (
                                  <input type="number" value={propValue ?? 0} min={prop.min} max={prop.max} step={prop.step} onChange={(e) => setProp(prop.key, Number(e.target.value))} className="h-7 bg-zinc-800 rounded text-xs text-zinc-300 px-2 border border-zinc-700 focus:outline-none focus:border-zinc-500 w-20" />
                                )}
                                {prop.type === "boolean" && (
                                  <button onClick={() => setProp(prop.key, !propValue)} className={`w-8 h-4 rounded-full transition-colors relative ${propValue ? "bg-emerald-600" : "bg-zinc-700"}`}>
                                    <div className={`w-3 h-3 rounded-full bg-white absolute top-0.5 transition-transform ${propValue ? "translate-x-4" : "translate-x-0.5"}`} />
                                  </button>
                                )}
                                {prop.type === "color" && (
                                  <input type="color" value={propValue ?? "#000000"} onChange={(e) => setProp(prop.key, e.target.value)} className="h-7 w-10 bg-zinc-800 rounded border border-zinc-700 cursor-pointer" />
                                )}
                                {prop.type === "select" && prop.options && (
                                  <select value={propValue ?? ""} onChange={(e) => setProp(prop.key, e.target.value)} className="h-7 bg-zinc-800 rounded text-xs text-zinc-300 px-1 border border-zinc-700 focus:outline-none focus:border-zinc-500 flex-1">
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

              {config && Object.keys(config.overlays).length > 0 && (
                <div className="mt-4 flex justify-end">
                  <button
                    onClick={() => {
                      if (selectedKey) store.applyInputOverlayConfig(selectedKey);
                    }}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 font-semibold text-xs transition-colors"
                  >
                    ▶ Apply &amp; Transition Now
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
