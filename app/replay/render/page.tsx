"use client";

import { useEffect, useState, useRef } from "react";
import { overlays, overlayImports, overlayMap } from "@/user/overlays/registry";
import type { AnimationPhase } from "@/user/overlays/registry";
import {
  interpolateProps,
  isVisibleAt,
  getOverlayAnimFrame,
  overlayAnimStyle,
  activeMarkerIndex,
  type Track,
  type TimelineState,
} from "@/lib/replay";

declare global {
  interface Window {
    __replayPlay?: (timeline: TimelineState) => void;
    __replayStop?: () => void;
    __replayState?: () => {
      playing: boolean;
      time: number;
      duration: number;
      done: boolean;
    };
    // Set by the deterministic exporter (beginFrame capture): lets the overlay
    // components run their OWN entrance/transition animations (pnCardEnter,
    // number rolls, framer-motion, etc.) driven by the virtual clock, exactly
    // like the live streamout page. Without it (interactive preview), overlays
    // stay frozen so scrubbing is stable and reproducible.
    __replayAnimateAll?: boolean;
  }
}

function Renderer({
  tracks,
  time,
}: {
  tracks: Track[];
  time: number;
}) {
  const [loaded, setLoaded] = useState<Record<string, React.ComponentType<any>>>({});

  useEffect(() => {
    for (const track of tracks) {
      if (!loaded[track.overlayId]) {
        const imp = overlayImports[track.overlayId];
        if (imp) {
          imp().then((mod) => {
            setLoaded((prev) => ({ ...prev, [track.overlayId]: mod.default }));
          });
        }
      }
    }
  }, [tracks, loaded]);

  const visible = tracks
    .filter((track) => {
      if (!isVisibleAt(track, time)) return false;
      return getOverlayAnimFrame(
        time,
        track,
        overlayMap[track.overlayId]?.animation
      ).rendered;
    })
    .sort((a, b) => {
      const aP = overlayMap[a.overlayId]?.priority ?? 0;
      const bP = overlayMap[b.overlayId]?.priority ?? 0;
      return bP - aP;
    });

  return (
    <>
      {visible.map((track) => {
        const props = interpolateProps(track, time);
        if (!props) return null;
        const Component = loaded[track.overlayId];
        if (!Component) return null;
        const config = overlayMap[track.overlayId];
        const animFrame = getOverlayAnimFrame(time, track, config?.animation);
        const animateAll =
          typeof window !== "undefined" && window.__replayAnimateAll === true;
        return (
          <div
            key={track.overlayId}
            className="absolute inset-0"
            style={{
              zIndex: config?.priority ?? 0,
              ...overlayAnimStyle(animFrame),
            }}
          >
            <Component
              phase={animateAll ? (animFrame.phase ?? "entered") : "entered"}
              transitionKey={animateAll ? activeMarkerIndex(track, time) : 0}
              useApi={false}
              {...props}
            />
          </div>
        );
      })}
    </>
  );
}

export default function ReplayRenderPage() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [time, setTime] = useState(0);
  const playRef = useRef<{ raf: number; start: number } | null>(null);
  const stateRef = useRef({
    playing: false,
    time: 0,
    duration: 0,
    done: false,
  });

  useEffect(() => {
    document.body.style.background = "transparent";
    document.documentElement.style.background = "transparent";
  }, []);

  // Real-time playback API (used by the screen-recording exporter) and the
  // message-based set-time API used by the interactive preview.
  useEffect(() => {
    const tick = () => {
      const p = playRef.current;
      if (!p) return;
      const el = (performance.now() - p.start) / 1000;
      const d = stateRef.current.duration;
      if (el >= d || d <= 0) {
        stateRef.current = { playing: false, time: d, duration: d, done: true };
        setTime(d);
        if (playRef.current) cancelAnimationFrame(playRef.current.raf);
        playRef.current = null;
        return;
      }
      stateRef.current = {
        playing: true,
        time: el,
        duration: d,
        done: false,
      };
      setTime(el);
      p.raf = requestAnimationFrame(tick);
    };

    window.__replayPlay = (tl: TimelineState) => {
      setTracks(tl.tracks);
      stateRef.current = { playing: false, time: 0, duration: tl.duration, done: false };
      setTime(0);
      if (playRef.current) cancelAnimationFrame(playRef.current.raf);
      playRef.current = { raf: 0, start: performance.now() };
      playRef.current.raf = requestAnimationFrame(tick);
    };

    window.__replayStop = () => {
      if (playRef.current) cancelAnimationFrame(playRef.current.raf);
      playRef.current = null;
      stateRef.current = { ...stateRef.current, playing: false };
    };

    window.__replayState = () => ({ ...stateRef.current });

    const handler = (e: MessageEvent) => {
      if (e.data?.type === "set-time") {
        setTime(e.data.time);
        if (e.data.timeline?.tracks) {
          setTracks(e.data.timeline.tracks);
        }
      }
    };
    window.addEventListener("message", handler);
    window.parent.postMessage({ type: "render-ready" }, "*");
    return () => {
      window.removeEventListener("message", handler);
      if (playRef.current) cancelAnimationFrame(playRef.current.raf);
    };
  }, []);

  return (
    <div
      className="w-screen h-screen relative overflow-hidden"
      style={{ background: "transparent", width: 1920, height: 1080 }}
    >
      {/* 1px infinite animation — forces the compositor to emit a frame every
          vsync so screen-recording keeps up even during static content. */}
      <div
        aria-hidden
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: 1,
          height: 1,
          opacity: 0.01,
          animation: "rdr-forcer 0.5s linear infinite",
        }}
      />
      <Renderer tracks={tracks} time={time} />
    </div>
  );
}
