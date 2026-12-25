"use client";

// The operator page's live status from the hub's default namespace: Agent Mode
// and the kill switch, the voice desk (who speaks, the queue, who is on air),
// plus the operator commands the hub already takes there (agent:set-enabled,
// agent:freeze, voice:set-on-air, voice:stop-all). One socket per page.

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";

const SOCKET_URL = "http://localhost:3002";

export interface AgentStatus {
  agentMode: boolean;
  agentApiKeySet: boolean;
  obsConnected: boolean;
  frozen: boolean;
}

export interface VoiceStatus {
  mode?: string;
  modeReason?: string | null;
  engine?: string;
  current?: { id: string; speaker: string; priority: string; sentence: number; sentences: number; alertId?: string | null } | null;
  queue?: { id: string; speaker: string; priority: string }[];
  onAir?: string | null;
}
export interface RunnerBankStatus { enabled?: boolean; seconds?: number; liveSeconds?: number; replaySeconds?: number; lastWriteAt?: string | null; underMinimum?: boolean }

interface CallResult {
  ok?: boolean;
  error?: string;
  onAir?: string | null;
  [key: string]: unknown;
}

let sock: Socket | null = null;
function socket(): Socket | null {
  if (typeof window === "undefined") return null;
  if (!sock) sock = io(SOCKET_URL, { transports: ["websocket", "polling"] });
  return sock;
}

const VOICE_EVENTS = ["voice.queued", "voice.started", "voice.done", "voice.cut", "voice.stopped", "voice.dropped", "voice.error", "voice.mode", "voice.onAir"];

export function useOperator() {
  const [connected, setConnected] = useState(false);
  const [agent, setAgent] = useState<AgentStatus | null>(null);
  const [voice, setVoice] = useState<VoiceStatus | null>(null);
  const [bank, setBank] = useState<RunnerBankStatus | null>(null);
  // The result of the last operator command, shown for a few seconds.
  const [lastAction, setLastAction] = useState<{ text: string; ok: boolean; at: number } | null>(null);
  const actionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The last presenter on air, so Unmute can put them back.
  const [lastOnAir, setLastOnAir] = useState("cheif");
  const takeVoice = useCallback((st: VoiceStatus) => {
    setVoice(st);
    if (st?.onAir) setLastOnAir(st.onAir);
  }, []);

  useEffect(() => {
    const s = socket();
    if (!s) return;
    const refreshVoice = () => {
      if (s.connected) s.timeout(4000).emit("voice:get-status", (err: Error | null, st: VoiceStatus) => !err && st && takeVoice(st));
    };
    const onConnect = () => {
      setConnected(true);
      s.emit("agent:get-status");
      refreshVoice();
    };
    const onDisconnect = () => setConnected(false);
    const onStatus = (st: AgentStatus) => setAgent((prev) => ({ ...(prev ?? ({} as AgentStatus)), ...st }));
    const onFrozen = (frozen: boolean) => setAgent((prev) => (prev ? { ...prev, frozen: !!frozen } : prev));
    const onRunner = (v: { bank?: RunnerBankStatus }) => setBank(v?.bank ?? null);
    s.on("connect", onConnect);
    s.on("disconnect", onDisconnect);
    s.on("agent:status", onStatus);
    s.on("agent:frozen", onFrozen);
    s.on("runner:status", onRunner);
    for (const e of VOICE_EVENTS) s.on(e, refreshVoice);
    if (s.connected) onConnect();
    // Sentence progress has no event of its own: poll while the page is open.
    const iv = setInterval(() => {
      refreshVoice();
      if (s.connected) s.emit("agent:get-status");
    }, 2000);
    return () => {
      clearInterval(iv);
      s.off("connect", onConnect);
      s.off("disconnect", onDisconnect);
      s.off("agent:status", onStatus);
      s.off("agent:frozen", onFrozen);
      s.off("runner:status", onRunner);
      for (const e of VOICE_EVENTS) s.off(e, refreshVoice);
    };
  }, [takeVoice]);

  const report = useCallback((text: string, ok: boolean) => {
    setLastAction({ text, ok, at: Date.now() });
    if (actionTimer.current) clearTimeout(actionTimer.current);
    actionTimer.current = setTimeout(() => setLastAction(null), 6000);
  }, []);
  useEffect(() => () => {
    if (actionTimer.current) clearTimeout(actionTimer.current);
  }, []);

  const call = useCallback(
    (event: string, arg: unknown, label: string) =>
      new Promise<CallResult | null>((resolve) => {
        const s = socket();
        if (!s || !s.connected) {
          report(`${label}: hub not connected`, false);
          resolve(null);
          return;
        }
        const cb = (err: Error | null, r: CallResult | undefined) => {
          const ok = !err && r?.ok !== false;
          report(ok ? label : `${label} failed${r?.error ? `: ${r.error}` : err ? ": no answer" : ""}`, ok);
          resolve(ok ? (r ?? { ok: true }) : null);
        };
        if (arg === undefined) s.timeout(5000).emit(event, cb);
        else s.timeout(5000).emit(event, arg, cb);
      }),
    [report],
  );

  const setAgentMode = useCallback((on: boolean) => call("agent:set-enabled", on, on ? "Agent Mode on" : "Agent Mode off"), [call]);
  const setFrozen = useCallback(
    (frozen: boolean) => {
      const s = socket();
      if (!s || !s.connected) return report("Freeze: hub not connected", false);
      s.emit("agent:freeze", frozen); // the hub answers with agent:frozen to everyone
      setAgent((prev) => (prev ? { ...prev, frozen } : prev));
      report(frozen ? "Agents frozen" : "Agents unfrozen", true);
    },
    [report],
  );
  const setOnAir = useCallback(
    async (speaker: string | null) => {
      const r = await call("voice:set-on-air", speaker, speaker ? `On air: ${speaker === "cheif" ? "Cheif" : "Gale"}` : "Voice muted (nobody on air)");
      if (r) {
        const onAir = r.onAir !== undefined ? r.onAir : speaker;
        setVoice((v) => ({ ...(v ?? {}), onAir }));
        if (onAir) setLastOnAir(onAir);
      }
    },
    [call],
  );
  const stopVoice = useCallback(async () => {
    await call("voice:stop-all", undefined, "Voice stopped, queue cleared");
    setVoice((v) => (v ? { ...v, current: null, queue: [] } : v));
  }, [call]);

  return { connected, agent, voice, bank, lastAction, lastOnAir, report, setAgentMode, setFrozen, setOnAir, stopVoice };
}
