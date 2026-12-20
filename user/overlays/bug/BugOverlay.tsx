"use client";

// Stream bug (Figma section 56:2134, component set 56:2133, animated 60:128).
// Bottom left: the 40 px mark at x 96, y 964 (bottom 1004), then a clipped
// 40 px text slot 8 px to its right. Only the text moves: "Derecho" 4 s, roll,
// the local time where the most severe weather is 4 s, roll, loop.
// The time is the alert sync's clock (replay time in replay mode). With no
// data the bug shows the wordmark only; when the feed is stale the time is
// dimmed. While the lower third is up the bug is Mark only.

import { useEffect, useState } from "react";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import Mark, { type BugStyle } from "@/user/overlays/shared/Mark";
import { COLOR, SHADOW, STALE_STYLE, bugTimeText, dataState } from "@/lib/overlays/format.mjs";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { useLowerThirdPhase } from "@/lib/overlays/stage";
import "@/user/overlays/shared/overlays.css";

export type BugStyleProp = "default" | "white" | "ink" | "mark";

export interface BugViewProps {
  /** Default, White (busy footage), Ink (bright skies, snow, daylight) */
  variant: BugStyle;
  /** Mark only: hide the text slot (lower third up, or chosen by the operator) */
  markOnly: boolean;
  /** "4:12 PM CT", or null: wordmark only, no cycle */
  timeText: string | null;
  stale: boolean;
}

const TEXT_STYLE = {
  fontWeight: 300,
  fontSize: 32,
  lineHeight: "40px",
  letterSpacing: 0,
  whiteSpace: "nowrap" as const,
  height: 40,
};

/** The bug at rest, in 1920x1080 coordinates. Pure: no hooks, no clock. */
export function BugView({ variant, markOnly, timeText, stale }: BugViewProps) {
  const ink = variant === "ink";
  const textColor = ink ? COLOR.ink : COLOR.textPrimary;
  const cycle = timeText != null;
  return (
    <div
      data-overlay="bug"
      data-variant={variant}
      data-mark-only={markOnly ? "true" : "false"}
      data-cycle={cycle ? "true" : "false"}
      data-stale={stale ? "true" : "false"}
      style={{
        position: "absolute",
        left: 96,
        top: 964,
        height: 40,
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        filter: ink ? undefined : `drop-shadow(${SHADOW.replace("12px", "6px")})`,
      }}
    >
      <Mark variant={variant} />
      <div
        data-part="text-slot"
        style={{
          height: 40,
          minWidth: 163,
          overflow: "hidden",
          opacity: markOnly ? 0 : 1,
          transition: markOnly ? "opacity 250ms cubic-bezier(0.4, 0, 0.2, 1)" : "opacity 350ms cubic-bezier(0, 0, 0.2, 1)",
        }}
      >
        <div className={cycle ? "derecho-bug-strip--cycle" : undefined} style={{ display: "flex", flexDirection: "column", width: "max-content", color: textColor }}>
          <span style={TEXT_STYLE}>Derecho</span>
          {cycle && (
            <>
              <span data-part="time" style={{ ...TEXT_STYLE, ...(stale ? { opacity: STALE_STYLE.opacity } : null) }}>
                {timeText}
              </span>
              <span style={TEXT_STYLE} aria-hidden>
                Derecho
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function BugOverlay({ variant: style = "default", phase }: { variant?: BugStyleProp; phase?: AnimationPhase }) {
  const { data, receivedAt } = useOverlayData();
  const now = useNow(1000);
  const lt = useLowerThirdPhase();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(r);
  }, []);

  const state = dataState(data);
  const timeText = state === "unknown" ? null : bugTimeText(data, receivedAt, now);
  const markOnly = style === "mark" || lt !== "hidden";
  const variant: BugStyle = style === "white" || style === "ink" ? style : "default";
  const visible = shown && phase !== "leaving";

  return (
    <Stage1080>
      <div style={{ opacity: visible ? 1 : 0, transition: "opacity 400ms cubic-bezier(0.4, 0, 0.2, 1)" }}>
        <BugView variant={variant} markOnly={markOnly} timeText={timeText} stale={state === "stale"} />
      </div>
    </Stage1080>
  );
}
