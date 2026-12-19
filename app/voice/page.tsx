"use client";

// /voice: OBS browser source that plays Cheif's and Gale's speech (one source
// for both voices). A Web Audio analyser sends the speaking level (0-1, about
// 30 a second) and the current speaker to the hub as voice:level, which the
// hub rebroadcasts as voice.level for the crew overlay's ring.

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";

const SOCKET_URL = "http://localhost:3002";
const LEVEL_HZ = 30;

interface Clip {
  id: string;
  speaker: "cheif" | "gale";
  seq: number;
  last: boolean;
  mime: string;
  audioBase64: string;
  durationMs: number;
  dryRun: boolean;
}

function b64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

export default function VoicePage() {
  const [status, setStatus] = useState("connecting");
  const [speaking, setSpeaking] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const queueRef = useRef<Clip[]>([]);
  const playingRef = useRef(false);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const socket = io(SOCKET_URL, { transports: ["websocket"] });
    socketRef.current = socket;
    socket.on("connect", () => setStatus("connected"));
    socket.on("disconnect", () => setStatus("disconnected"));

    const ctx = new AudioContext();
    ctxRef.current = ctx;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.connect(ctx.destination);
    const samples = new Float32Array(analyser.fftSize);

    const sendLevel = (speaker: string, level: number) => socket.emit("voice:level", { speaker, level });

    const playNext = async () => {
      if (playingRef.current) return;
      const clip = queueRef.current.shift();
      if (!clip) return;
      playingRef.current = true;
      setSpeaking(clip.speaker);
      if (ctx.state === "suspended") await ctx.resume().catch(() => {});

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearInterval(meter);
        sendLevel(clip.speaker, 0);
        socket.emit("voice:played", { id: clip.id, seq: clip.seq });
        playingRef.current = false;
        sourceRef.current = null;
        stopRef.current = null;
        if (!queueRef.current.length) setSpeaking(null);
        playNext();
      };
      stopRef.current = () => {
        try { sourceRef.current?.stop(); } catch {}
        finish();
      };

      const started = performance.now();
      const meter = setInterval(() => {
        let level: number;
        if (clip.dryRun) {
          // Dry-run plays silence, so make a gentle speech-like level so the ring still moves.
          const t = (performance.now() - started) / 1000;
          level = 0.35 + 0.25 * Math.sin(t * 9) * Math.sin(t * 2.3);
        } else {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const v of samples) sum += v * v;
          level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
        }
        sendLevel(clip.speaker, Math.max(0, level));
      }, 1000 / LEVEL_HZ);

      try {
        const buffer = await ctx.decodeAudioData(b64ToArrayBuffer(clip.audioBase64));
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(analyser);
        sourceRef.current = src;
        src.onended = () => {
          // A dry-run clip is short silence; hold for the line's estimated length.
          const rest = clip.dryRun ? Math.max(0, clip.durationMs - (performance.now() - started)) : 0;
          setTimeout(finish, rest);
        };
        src.start();
      } catch {
        setTimeout(finish, clip.durationMs);
      }
    };

    socket.on("voice:audio", (clip: Clip) => {
      queueRef.current.push(clip);
      playNext();
    });
    socket.on("voice:stop", () => {
      queueRef.current = [];
      stopRef.current?.();
    });

    return () => {
      socket.disconnect();
      ctx.close().catch(() => {});
    };
  }, []);

  // Transparent page; a tiny status line only for the operator's preview.
  return (
    <div style={{ position: "fixed", inset: 0, background: "transparent", pointerEvents: "none" }}>
      <div style={{ position: "absolute", left: 8, bottom: 8, font: "11px monospace", color: "rgba(158,167,164,0.6)" }}>
        voice {status}
        {speaking ? ` · ${speaking}` : ""}
      </div>
    </div>
  );
}
