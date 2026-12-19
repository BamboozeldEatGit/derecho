"use client";

import { useEffect, useRef, useState } from "react";
import { store } from "@/lib/store";
import { ObsWebSocketClient } from "@/lib/obs";

type Mode = "vmix" | "obs";
type CardState = "connecting" | "connected" | "failed";

function logoFallback(alt: string) {
  return (
    <span className="text-4xl font-bold tracking-tight text-zinc-100 select-none">
      {alt}
    </span>
  );
}

function Logo({
  src,
  alt,
  fallback,
}: {
  src: string;
  alt: string;
  fallback: React.ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <img
      src={src}
      alt={alt}
      className="max-w-[70%] max-h-[70%] object-contain"
      onError={() => setFailed(true)}
      draggable={false}
    />
  );
}

function StatusBadge({ state }: { state: CardState }) {
  const dot =
    state === "connected"
      ? "bg-emerald-500"
      : state === "failed"
      ? "bg-red-500"
      : "bg-yellow-400 animate-pulse";
  const label =
    state === "connected"
      ? "Connected"
      : state === "failed"
      ? "Unavailable"
      : "Scanning...";
  return (
    <div className="flex items-center gap-2">
      <div className={`w-2.5 h-2.5 rounded-full ${dot}`} />
      <span
        className={`text-xs ${
          state === "connected"
            ? "text-emerald-400"
            : state === "failed"
            ? "text-red-400"
            : "text-zinc-400"
        }`}
      >
        {label}
      </span>
    </div>
  );
}

export default function LandingPage() {
  const [vmix, setVmix] = useState<CardState>("connecting");
  const [obs, setObs] = useState<CardState>("connecting");
  const [selected, setSelected] = useState<Mode | null>(null);
  const autoPickedRef = useRef(false);

  async function probeVmix(): Promise<boolean> {
    try {
      const res = await fetch("/api/vmix");
      const text = await res.text();
      if (!res.ok || !text.includes("<vmix")) throw new Error("vMix not reachable");
      setVmix("connected");
      return true;
    } catch {
      setVmix("failed");
      return false;
    }
  }

  async function probeObs(): Promise<boolean> {
    const { obsUrl } = store.getState();
    const client = new ObsWebSocketClient(
      obsUrl || "ws://localhost:4455",
      ""
    );
    try {
      await client.connect();
      setObs("connected");
      return true;
    } catch {
      setObs("failed");
      return false;
    } finally {
      client.disconnect();
    }
  }

  useEffect(() => {
    let cancelled = false;
    probeVmix().then((ok) => {
      if (!cancelled && ok && !autoPickedRef.current) {
        autoPickedRef.current = true;
        setSelected("vmix");
      }
    });
    probeObs().then((ok) => {
      if (!cancelled && ok && !autoPickedRef.current) {
        autoPickedRef.current = true;
        setSelected("obs");
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(mode: Mode) {
    autoPickedRef.current = true;
    setSelected(mode);
    if (mode === "vmix") {
      setVmix("connecting");
      probeVmix();
    } else {
      setObs("connecting");
      probeObs();
    }
  }

  function continueWithMode() {
    if (!selected) return;
    store.setBroadcastMode(selected);
    window.location.assign("/controls");
  }

  return (
    <div className="h-full flex flex-col bg-zinc-950 text-zinc-100">
      <main className="flex-1 flex flex-col items-center justify-center gap-10 p-8">
        <div className="text-center space-y-1">
          <h1 className="text-xl font-semibold text-zinc-100">
            Overlay Controller
          </h1>
          <p className="text-sm text-zinc-400">
            Select your broadcast software to continue
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-8">
          <button
            onClick={() => pick("vmix")}
            className={`group w-full max-w-xs bg-zinc-900 rounded-2xl p-6 border-2 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
              selected === "vmix"
                ? "border-emerald-500"
                : "border-zinc-700 hover:border-zinc-500"
            }`}
          >
            <div className={`flex flex-col items-center gap-5 ${vmix === "failed" ? "opacity-50 grayscale" : ""}`}>
              <div className="w-40 h-40 flex items-center justify-center">
                <Logo src="/user/vmix-logo.png" alt="vMix" fallback={logoFallback("vMix")} />
              </div>
              <div className="text-lg font-semibold">vMix</div>
              <StatusBadge state={vmix} />
              <div className="text-[10px] text-zinc-500 tracking-wide uppercase">
                {selected === "vmix" ? "Selected mode" : "Click to select & refresh"}
              </div>
            </div>
          </button>

          <button
            onClick={() => pick("obs")}
            className={`group w-full max-w-xs bg-zinc-900 rounded-2xl p-6 border-2 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
              selected === "obs"
                ? "border-emerald-500"
                : "border-zinc-700 hover:border-zinc-500"
            }`}
          >
            <div className={`flex flex-col items-center gap-5 ${obs === "failed" ? "opacity-50 grayscale" : ""}`}>
              <div className="w-40 h-40 flex items-center justify-center">
                <Logo src="/user/obs-logo.png" alt="OBS Studio" fallback={logoFallback("OBS")} />
              </div>
              <div className="text-lg font-semibold">OBS Studio</div>
              <StatusBadge state={obs} />
              <div className="text-[10px] text-zinc-500 tracking-wide uppercase">
                {selected === "obs" ? "Selected mode" : "Click to select & refresh"}
              </div>
            </div>
          </button>
        </div>

        <button
          onClick={continueWithMode}
          disabled={!selected}
          className={`px-8 py-3 rounded-lg font-semibold text-sm transition-colors ${
            selected
              ? "bg-white text-zinc-900 hover:bg-zinc-300"
              : "bg-zinc-700 text-zinc-400 cursor-not-allowed"
          }`}
        >
          {selected === "vmix"
            ? "Continue with vMix mode"
            : selected === "obs"
            ? "Continue with OBS mode"
            : "Continue with ___ mode"}
        </button>
      </main>
    </div>
  );
}