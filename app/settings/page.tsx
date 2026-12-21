"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store, type AppState } from "@/lib/store";
import { overlays } from "@/user/overlays/registry";
import { io, type Socket } from "socket.io-client";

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
  hubDisconnectSeconds: 6,
  previewTabs: {},
  activePreviewTab: "green",
};
const getServerSnapshot = () => serverSnapshot;

let agentSocket: Socket | null = null;

function ensureAgentSocket() {
  if (agentSocket || typeof window === "undefined") return;
  agentSocket = io("http://localhost:3002", {
    transports: ["websocket", "polling"],
  });
}

export default function SettingsPage() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [testStatus, setTestStatus] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [testMessage, setTestMessage] = useState("");
  const [agentMode, setAgentModeLocal] = useState(false);
  const [hubStatus, setHubStatus] = useState<{
    connected?: boolean;
    agentMode?: boolean;
    agentApiKeySet?: boolean;
    obsConnected?: boolean;
  }>({});
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // True while the operator has unsaved edits in the callback URL field, so
  // periodic status updates don't overwrite what they are typing.
  const callbackDirtyRef = useRef(false);

  // Agent status comes from the hub over the local (default-namespace) socket.
  // No agent key is needed: this is a read-only status for the operator UI.
  useEffect(() => {
    ensureAgentSocket();
    const sock = agentSocket;
    if (!sock) return;
    const onStatus = (data: any) => {
      setHubStatus((prev) => ({ ...prev, ...data, connected: true }));
      setAgentModeLocal(!!data.agentMode);
      if (data.agentCallbackUrl !== undefined && !callbackDirtyRef.current) {
        setCallbackUrl(data.agentCallbackUrl);
      }
    };
    const onConnect = () => {
      setHubStatus((prev) => ({ ...prev, connected: true }));
      sock.emit("agent:get-status");
    };
    const onDisconnect = () => setHubStatus((prev) => ({ ...prev, connected: false }));
    sock.on("agent:status", onStatus);
    sock.on("connect", onConnect);
    sock.on("disconnect", onDisconnect);
    if (sock.connected) onConnect();
    const iv = setInterval(() => {
      if (sock.connected) sock.emit("agent:get-status");
    }, 5000);
    return () => {
      clearInterval(iv);
      sock.off("agent:status", onStatus);
      sock.off("connect", onConnect);
      sock.off("disconnect", onDisconnect);
    };
  }, []);

  function testConnection() {
    const { obsUrl } = store.getState();
    setTestStatus("testing");
    setTestMessage("");
    ensureAgentSocket();
    const sock = agentSocket;
    if (!sock || !sock.connected) {
      setTestStatus("error");
      setTestMessage("Hub not reachable");
      return;
    }
    // The hub tests OBS with its own env credentials (OBS_PASSWORD)
    sock
      .timeout(10000)
      .emit("obs:test", { url: obsUrl }, (err: Error | null, result: { ok: boolean; error?: string }) => {
        if (err) {
          setTestStatus("error");
          setTestMessage("Hub did not respond");
        } else if (result?.ok) {
          setTestStatus("success");
          setTestMessage("Connected successfully");
        } else {
          setTestStatus("error");
          setTestMessage(result?.error ?? "Connection failed");
        }
      });
  }

  function saveCallbackUrl() {
    ensureAgentSocket();
    const sock = agentSocket;
    if (!sock) return;
    setSaving(true);
    sock
      .timeout(5000)
      .emit("agent:set-callback-url", callbackUrl ?? "", (err: Error | null, result: any) => {
        setSaving(false);
        if (!err && result?.ok) {
          callbackDirtyRef.current = false;
          setCallbackUrl(result.agentCallbackUrl ?? null);
          setHubStatus((prev) => ({ ...prev, ...result, connected: true }));
        }
      });
  }

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100">
      <header className="flex items-center justify-between px-4 h-12 border-b border-zinc-800 bg-zinc-900 shrink-0">
        <div className="flex items-center gap-4">
          <a href="/" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Dashboard</a>
          <a href="/controls" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Controls</a>
          <a href="/inputs" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Inputs</a>
          <a href="/streamout" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Stream Output &rarr;</a>
          <span className="text-sm text-zinc-100">Settings</span>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-6 max-w-2xl">
        <h1 className="text-xl font-semibold mb-6">Settings</h1>

        <section className="mb-8">
          <h2 className="text-sm font-medium text-zinc-300 mb-3">Broadcast Software</h2>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-medium">Mode</div>
                <div className="text-xs text-zinc-500 mt-0.5">
                  {state.broadcastMode === "vmix"
                    ? "Use vMix API for input/scene detection"
                    : "Use OBS WebSocket for scene detection"}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className={`text-xs ${state.broadcastMode === "vmix" ? "text-zinc-100 font-medium" : "text-zinc-500"}`}>vMix</span>
                <button
                  onClick={() => store.setBroadcastMode(state.broadcastMode === "vmix" ? "obs" : "vmix")}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    state.broadcastMode === "obs" ? "bg-emerald-600" : "bg-zinc-700"
                  }`}
                >
                  <div
                    className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                      state.broadcastMode === "obs" ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </button>
                <span className={`text-xs ${state.broadcastMode === "obs" ? "text-zinc-100 font-medium" : "text-zinc-500"}`}>OBS</span>
              </div>
            </div>

            {state.broadcastMode === "obs" && (
              <>
                <div className="border-t border-zinc-800 pt-4 space-y-3">
                  <div>
                    <label className="text-xs text-zinc-500 block mb-1">WebSocket URL</label>
                    <input
                      type="text"
                      value={state.obsUrl}
                      onChange={(e) => store.setObsUrl(e.target.value)}
                      placeholder="ws://localhost:4455"
                      className="w-full h-8 bg-zinc-800 rounded text-xs text-zinc-300 px-3 border border-zinc-700 focus:outline-none focus:border-zinc-500"
                    />
                  </div>
                  <div className="text-[10px] text-zinc-600 mt-1">
                    OBS password is read from the OBS_PASSWORD env var on the hub. Leave blank in OBS if no password is set.
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className={`w-2 h-2 rounded-full ${testStatus === "success" ? "bg-green-500" : testStatus === "testing" ? "bg-yellow-500" : testStatus === "error" ? "bg-red-500" : "bg-zinc-600"}`} />
                      <span className="text-xs text-zinc-500">
                        {testStatus === "success" ? "Connected" : testStatus === "testing" ? "Testing..." : testStatus === "error" ? "Failed" : "Not tested"}
                      </span>
                    </div>
                    <button
                      onClick={testConnection}
                      disabled={testStatus === "testing"}
                      className="text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-300 transition-colors"
                    >
                      {testStatus === "testing" ? "Connecting..." : "Test Connection"}
                    </button>
                  </div>
                  {testMessage && (
                    <div className={`text-[10px] ${testStatus === "success" ? "text-emerald-500" : "text-red-400"}`}>
                      {testMessage}
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="border-t border-zinc-800 pt-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium">Hub timeout</div>
                  <div className="text-xs text-zinc-500 mt-0.5">
                    Return to the landing screen after N seconds without a response from the realtime hub.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={3}
                    max={30}
                    value={state.hubDisconnectSeconds ?? 6}
                    onChange={(e) => store.setHubDisconnectSeconds(parseInt(e.target.value, 10) || 6)}
                    className="w-16 h-8 bg-zinc-800 rounded text-xs text-zinc-300 px-2 border border-zinc-700 text-center focus:outline-none focus:border-zinc-500"
                  />
                  <span className="text-xs text-zinc-500">sec</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-sm font-medium text-zinc-300 mb-3">Agent Mode</h2>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-medium">Agent Mode</div>
                <div className="text-xs text-zinc-500 mt-0.5">
                  When enabled, an AI agent can send requests to the hub to do
                  everything a human can from the UI — plus every OBS
                  obs-websocket v5 capability. Commands go to POST /api/agent
                  (proxied to the hub on port 3002).
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className={`text-xs ${agentMode ? "text-zinc-100 font-medium" : "text-zinc-500"}`}>Off</span>
                <button
                  onClick={() => {
                    const next = !agentMode;
                    setAgentModeLocal(next);
                    ensureAgentSocket();
                    if (agentSocket) {
                      agentSocket.emit("agent:set-enabled", next);
                    }
                  }}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    agentMode ? "bg-emerald-600" : "bg-zinc-700"
                  }`}
                >
                  <div
                    className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                      agentMode ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </button>
                <span className={`text-xs ${agentMode ? "text-zinc-100 font-medium" : "text-zinc-500"}`}>On</span>
              </div>
            </div>

            <div className="border-t border-zinc-800 pt-4 space-y-3">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-zinc-500">Hub status</span>
                <span
                  className={`text-xs font-medium ${
                    hubStatus.connected ? "text-emerald-500" : "text-red-500"
                  }`}
                >
                  {hubStatus.connected ? "Connected" : "Disconnected"}
                </span>
              </div>
              {hubStatus.agentMode !== undefined && (
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-zinc-500">Agent mode (hub)</span>
                  <span
                    className={`text-xs font-medium ${
                      hubStatus.agentMode ? "text-emerald-500" : "text-zinc-500"
                    }`}
                  >
                    {hubStatus.agentMode ? "Enabled" : "Disabled"}
                  </span>
                </div>
              )}
              {hubStatus.agentApiKeySet !== undefined && (
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-zinc-500">API key configured</span>
                  <span
                    className={`text-xs font-medium ${
                      hubStatus.agentApiKeySet ? "text-emerald-500" : "text-zinc-500"
                    }`}
                  >
                    {hubStatus.agentApiKeySet ? "Yes" : "No"}
                  </span>
                </div>
              )}
              {hubStatus.obsConnected !== undefined && (
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-zinc-500">OBS status</span>
                  <span
                    className={`text-xs font-medium ${
                      hubStatus.obsConnected ? "text-emerald-500" : "text-red-500"
                    }`}
                  >
                    {hubStatus.obsConnected ? "Connected" : "Disconnected"}
                  </span>
                </div>
              )}
            </div>

            {agentMode && (
              <>
                <div className="border-t border-zinc-800 pt-4 space-y-3">
                  <div>
                    <label className="text-xs text-zinc-500 block mb-1">Callback URL (optional)</label>
                    <input
                      type="text"
                      value={callbackUrl ?? ""}
                      onChange={(e) => {
                        callbackDirtyRef.current = true;
                        setCallbackUrl(e.target.value || null);
                      }}
                      placeholder="https://your-agent.example.com/agent-callback"
                      className="w-full h-8 bg-zinc-800 rounded text-xs text-zinc-300 px-3 border border-zinc-700 focus:outline-none focus:border-zinc-500"
                    />
                    <div className="text-[10px] text-zinc-600 mt-1">
                      The hub POSTs agent command results here.
                    </div>
                  </div>
                  <button
                    onClick={saveCallbackUrl}
                    disabled={saving}
                    className="text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-300 transition-colors"
                  >
                    {saving ? "Saving…" : "Save Callback URL"}
                  </button>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-500">
                  <div className="font-medium mb-1">Example agent requests</div>
                  <div className="space-y-1 font-mono text-[9px]">
                    {[
                      'POST /api/agent  body: { command: "overlays.list" }',
                      'POST /api/agent  body: { command: "state.get" }',
                      'POST /api/agent  body: { command: "tab.stage", args: { tab: "green", overlayId: "Score Board", enabled: true } }',
                      'POST /api/agent  body: { command: "tab.go", args: { tab: "green" } }',
                      'POST /api/agent  body: { command: "live.patch", args: { overlayId: "Score Board", props: { homeScore: 3 } } }',
                      'POST /api/agent  body: { command: "obs.scene", args: { name: "Main" } }',
                      'POST /api/agent  body: { command: "obs.startStream" }',
                      'POST /api/agent  body: { command: "obs.request", args: { requestType: "SetCurrentSceneTransition", requestData: { transitionName: "Fade" } } }',
                    ].map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </section>

        <CameraAutoToggle />

        <section className="mb-8">
          <h2 className="text-sm font-medium text-zinc-300 mb-3">About</h2>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 text-xs text-zinc-500 space-y-2">
            <p>In vMix mode, the app polls the vMix API to detect the active input and apply per-input overlay configurations.</p>
            <p>In OBS mode, the app connects to the OBS WebSocket server to detect scene changes and apply per-scene overlay configurations. Make sure OBS WebSocket is enabled in OBS (Tools &rarr; WebSocket Server Settings).</p>
            <p>Per-scene overlay configs are set up on the Inputs/Scenes page. Each scene can have its own combination of overlays, props, and auto-apply settings.</p>
          </div>
        </section>
      </main>
    </div>
  );
}

/** Camera auto-approval switch (camera-scout; docs/CAMERA-SCOUT.md). CAMERAS_AUTO=off in .env always wins. */
function CameraAutoToggle() {
  const [st, setSt] = useState<{ enabled: boolean; envOff: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch("/api/cameras/settings", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setSt({ enabled: !!j.enabled, envOff: !!j.envOff }))
      .catch(() => setSt(null));
  }, []);
  async function toggle() {
    if (!st || st.envOff) return;
    setBusy(true);
    try {
      const r = await fetch("/api/cameras/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ auto: !st.enabled }) });
      const j = await r.json();
      if (r.ok) setSt({ enabled: !!j.enabled, envOff: !!j.envOff });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mb-8">
      <h2 className="text-sm font-medium text-zinc-300 mb-3">Cameras</h2>
      <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 flex items-center justify-between gap-4">
        <div className="text-xs text-zinc-500">
          <div className="text-zinc-300 font-medium mb-0.5">Camera auto-approval</div>
          {st?.envOff ? "Off: CAMERAS_AUTO=off is set in .env." : "Presenters may put licence-checked public cameras on air without your approval. Credit is always shown."}
        </div>
        <button
          onClick={toggle}
          disabled={!st || st.envOff || busy}
          className={`text-xs px-3 py-1.5 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${st?.enabled ? "bg-emerald-700 hover:bg-emerald-600 text-white" : "bg-zinc-800 hover:bg-zinc-700 text-zinc-300"}`}
        >
          {st == null ? "…" : st.enabled ? "On" : "Off"}
        </button>
      </div>
    </section>
  );
}
