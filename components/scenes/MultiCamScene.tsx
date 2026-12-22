"use client";

// Multi-Cam (/scene/multicam): a 2x2 grid of approved live public camera
// feeds near the most severe active warning, the credit on every tile. It
// draws cameras only with 2 or more live approved feeds; otherwise a clear
// fallback state that names the scene to use instead (the hub's obs.scene
// refuses Multi-Cam in the same case, lib/scenes/multicam.mjs).

import { useEffect, useMemo, useState } from "react";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { sceneWarnings } from "@/lib/scenes/warnings.mjs";
import { multicamDecision, pickLiveFeeds } from "@/lib/scenes/multicam.mjs";
import { SceneStage, Panel, CameraTile, EmptyState, SAFE_X, PANEL_TOP, HALF_W, GRID_H, RIGHT_X, GAP, type CameraFeed } from "./SceneKit";
import type { SceneWarning } from "./SplitScene";

const POLL_MS = 60_000;
const CELLS = [
  [SAFE_X, PANEL_TOP],
  [RIGHT_X, PANEL_TOP],
  [SAFE_X, PANEL_TOP + GRID_H + GAP],
  [RIGHT_X, PANEL_TOP + GRID_H + GAP],
] as const;

export interface MultiCamDecision {
  ready: boolean;
  liveFeeds: number;
  reason: string | null;
  fallback: string | null;
}

export function MultiCamView({ feeds, decision }: { feeds: CameraFeed[]; decision: MultiCamDecision | null }) {
  const shown = decision?.ready ? (pickLiveFeeds(feeds) as CameraFeed[]) : [];
  return (
    <SceneStage testId={decision?.ready ? "multicam-ready" : "multicam-fallback"}>
      {shown.map((f, i) => (
        <Panel key={`${f.sourceId}/${f.cameraId}`} x={CELLS[i][0]} y={CELLS[i][1]} w={HALF_W} h={GRID_H} testId={`cam-${i + 1}`}>
          <CameraTile feed={f} />
        </Panel>
      ))}
      {decision && !decision.ready && (
        <EmptyState
          testId="multicam-fallback"
          title="Live cameras unavailable"
          detail={[decision.reason, decision.fallback ? `Use ${decision.fallback}.` : null].filter(Boolean).join(" ")}
        />
      )}
    </SceneStage>
  );
}

export default function MultiCamScene() {
  const { data, receivedAt } = useOverlayData();
  const now = useNow(5_000);
  const sw = useMemo(() => sceneWarnings(data, receivedAt, now) as { state: string; mode: string | null; warnings: SceneWarning[] }, [data, receivedAt, now]);
  const top = sw.warnings[0] ?? null;
  const ringsKey = top ? JSON.stringify(top.rings) : "";
  const [feeds, setFeeds] = useState<CameraFeed[]>([]);
  const [decision, setDecision] = useState<MultiCamDecision | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (sw.state === "unknown") {
      setFeeds([]);
      setDecision(null);
      return;
    }
    if (sw.mode !== "live" || !top) {
      setFeeds([]);
      setDecision(multicamDecision({ feeds: [], mode: sw.mode ?? "live", warningCount: sw.warnings.length }) as MultiCamDecision);
      if (sw.mode === "live" && !top) setDecision({ ready: false, liveFeeds: 0, reason: "No active warning with a polygon to find cameras near.", fallback: "Warning Focus" });
      return;
    }
    const load = async () => {
      try {
        const r = await fetch("/api/scenes/cameras", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ rings: top.rings, limit: 4, mode: sw.mode, warningCount: sw.warnings.length }),
        });
        const body = await r.json();
        if (cancelled) return;
        setFeeds(Array.isArray(body?.feeds) ? body.feeds : []);
        setDecision(body?.decision ?? { ready: false, liveFeeds: 0, reason: "Camera check failed.", fallback: "Split View" });
      } catch (e) {
        if (cancelled) return;
        setFeeds([]);
        setDecision(multicamDecision({ feeds: [], error: (e as Error).message, warningCount: sw.warnings.length }) as MultiCamDecision);
      }
    };
    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringsKey, sw.mode, sw.state, sw.warnings.length]);

  return <MultiCamView feeds={feeds} decision={decision} />;
}
