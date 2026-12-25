"use client";

// useCrewVoice(): who is on air, who is speaking (the line on air now and its
// alert), the queue, and each character's live voice level, from the hub's
// default namespace: the same voice:get-status the /controls "Speaking" strip
// reads, refreshed on every voice.* event (and every 2 s for safety), plus the
// voice.level readings the /voice browser source sends (~30 a second).
// When a character's line is on air but no level arrives (the /voice page is
// not running), the ring follows a smooth speech-like approximation instead.

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { approxLevel, crewVoice } from "@/lib/overlays/crew.mjs";

const SOCKET_URL = "http://localhost:3002";
const VOICE_EVENTS = ["voice.queued", "voice.started", "voice.done", "voice.cut", "voice.stopped", "voice.dropped", "voice.error", "voice.onAir"];
const LEVEL_QUIET_MS = 250;
const LEVEL_MISSING_MS = 700;
const TICK_MS = 33;
const ATTACK_MS = 60;
const RELEASE_MS = 200;

export interface CrewVoiceState {
  speaking: "cheif" | "gale" | null;
  onAir: "cheif" | "gale" | null;
  queued: ("cheif" | "gale")[];
  alertId: string | null;
  connected: boolean;
}

export function useCrewVoice(): { voice: CrewVoiceState; levels: { cheif: number; gale: number } } {
  const [voice, setVoice] = useState<CrewVoiceState>({ speaking: null, onAir: null, queued: [], alertId: null, connected: false });
  const [levels, setLevels] = useState({ cheif: 0, gale: 0 });
  const raw = useRef({ cheif: { v: 0, at: 0 }, gale: { v: 0, at: 0 } });
  const speakingRef = useRef<{ who: string | null; since: number }>({ who: null, since: 0 });
  const levelTickAt = useRef(0);

  useEffect(() => {
    const s: Socket = io(SOCKET_URL, { transports: ["websocket", "polling"] });
    const refresh = () => {
      if (!s.connected) return;
      s.timeout(4000).emit("voice:get-status", (err: Error | null, st: unknown) => {
        if (err || !st) return;
        const v = crewVoice(st) as Omit<CrewVoiceState, "connected">;
        if (v.speaking !== speakingRef.current.who) speakingRef.current = { who: v.speaking, since: Date.now() };
        setVoice((prev) =>
          prev.speaking === v.speaking && prev.onAir === v.onAir && prev.alertId === v.alertId && prev.queued.join() === v.queued.join() && prev.connected
            ? prev
            : { ...v, connected: true },
        );
      });
    };
    const onLevel = (e: { speaker?: string; level?: number }) => {
      if (e?.speaker !== "cheif" && e?.speaker !== "gale") return;
      raw.current[e.speaker] = { v: Math.max(0, Math.min(1, Number(e.level) || 0)), at: Date.now() };
    };
    const onDisconnect = () => setVoice((p) => ({ ...p, connected: false }));
    s.on("connect", refresh);
    s.on("disconnect", onDisconnect);
    s.on("voice.level", onLevel);
    for (const e of VOICE_EVENTS) s.on(e, refresh);
    const poll = setInterval(refresh, 2000);

    // Levels at ~30 fps: the real reading while it is fresh, else the approximation while that character speaks.
    const tick = setInterval(() => {
      const now = Date.now();
      const dt = levelTickAt.current ? Math.min(100, Math.max(1, now - levelTickAt.current)) : TICK_MS;
      levelTickAt.current = now;
      const sp = speakingRef.current;
      const next = { cheif: 0, gale: 0 };
      for (const who of ["cheif", "gale"] as const) {
        const r = raw.current[who];
        if (now - r.at <= LEVEL_QUIET_MS) next[who] = r.v;
        else if (sp.who === who && now - r.at > LEVEL_MISSING_MS && now - sp.since > 0) next[who] = approxLevel(now - sp.since);
      }
      // Light smoothing (the analyser reading is jittery): a steady ring, no flashing.
      setLevels((p) => {
        const ease = (current: number, target: number) => {
          const tau = target > current ? ATTACK_MS : RELEASE_MS;
          return current + (target - current) * (1 - Math.exp(-dt / tau));
        };
        const sm = { cheif: ease(p.cheif, next.cheif), gale: ease(p.gale, next.gale) };
        if (next.cheif === 0 && sm.cheif < 0.01) sm.cheif = 0;
        if (next.gale === 0 && sm.gale < 0.01) sm.gale = 0;
        return Math.abs(p.cheif - sm.cheif) < 0.003 && Math.abs(p.gale - sm.gale) < 0.003 ? p : sm;
      });
    }, TICK_MS);

    return () => {
      clearInterval(poll);
      clearInterval(tick);
      for (const e of VOICE_EVENTS) s.off(e, refresh);
      s.disconnect();
    };
  }, []);

  return { voice, levels };
}
