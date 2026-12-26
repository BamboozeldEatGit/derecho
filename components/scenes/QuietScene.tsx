"use client";

// Quiet Weather (/scene/quiet): a calm look for days without severe weather.
// The national radar loop (no warning outlines) under a "Next risk day" card:
// the first of SPC's Day 2 and Day 3 categorical outlooks with a Slight risk
// or higher, its level and day name; if neither has one, the card says so.
// If an outlook could not be read, or in a replay, the card is not drawn.
// No current-conditions block: the repo has no configured station for the
// show's area, so nothing is shown rather than a guessed place.

import { useEffect, useState } from "react";
import RadarOverlay from "@/user/overlays/radar/RadarOverlay";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import { nextRiskText } from "@/lib/scenes/outlook.mjs";
import { COLOR } from "@/lib/overlays/format.mjs";
import { SceneStage, SAFE_X, PANEL_TOP } from "./SceneKit";

const POLL_MS = 15 * 60_000;

export interface NextRisk {
  status: "risk" | "none" | "unknown";
  day?: number;
  label?: string;
  name?: string;
  level?: number;
  weekday?: string | null;
}

export function NextRiskCard({ risk }: { risk: NextRisk | null }) {
  const text = nextRiskText(risk) as { title: string; detail: string } | null;
  if (!text) return null;
  return (
    // Top right: the top left (x 96, from y 98) is the new-alert box's spot on every scene.
    <div data-next-risk={risk?.status} className="absolute" style={{ right: SAFE_X, top: PANEL_TOP, width: 520, padding: "22px 24px", borderRadius: 12, background: COLOR.surface, border: `1px solid ${COLOR.border}` }}>
      <div style={{ fontSize: 17, lineHeight: "22px", letterSpacing: 1.2, textTransform: "uppercase", color: COLOR.mint, fontWeight: 600 }}>Next risk day</div>
      <div style={{ marginTop: 8, fontSize: 34, lineHeight: "42px", fontWeight: 600, color: COLOR.textPrimary }}>{text.title}</div>
      <div style={{ marginTop: 4, fontSize: 19, lineHeight: "26px", color: COLOR.textMuted }}>{text.detail}</div>
    </div>
  );
}

export function QuietView({ risk, radar }: { risk: NextRisk | null; radar: React.ReactNode }) {
  return (
    <SceneStage testId="quiet">
      {radar}
      <NextRiskCard risk={risk} />
    </SceneStage>
  );
}

export default function QuietScene() {
  const { data } = useOverlayData();
  const replay = data?.status?.mode === "replay";
  const [risk, setRisk] = useState<NextRisk | null>(null);
  useEffect(() => {
    if (replay) {
      setRisk(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const r = await fetch("/api/scenes/next-risk", { cache: "no-store" });
        const body = await r.json();
        if (!cancelled) setRisk(r.ok && body?.status ? body : null);
      } catch {
        if (!cancelled) setRisk(null);
      }
    };
    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [replay]);
  return <QuietView risk={risk} radar={<RadarOverlay view="national" loop warnings={false} snapshots={false} fixedScale={1} />} />;
}
