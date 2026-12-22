"use client";

// Lower third (Figma section 69:5292, component set 69:5291, motion spec
// 72:527). Editorial: the presenter on air sets it through the overlay tools.
// One 64 px bar from x 152 to 1824 at y 952, right of the bug's mark:
// a 40 px topic tile, the headline (Geist Medium 30, one line), then the
// place and local time (Regular 22, muted, 20 px icons, hairline divider).
// The tile takes the alert colour with a black icon only while an alert of
// the chosen type is active (per the alert sync); otherwise the default tile.
// The time is the alert sync's clock (replay time in replay mode); with no
// data it is left out, never made up. While it is up the bug is Mark only.
// Texture (Figma 96:3557): a dot matrix in the tile's colour behind the right
// of the bar, fading out toward the left, clipped to the bar; the place and
// time sit on a dark translucent chip so they read over it. Static.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import DerechoIcon from "@/user/overlays/shared/DerechoIcon";
import DotMatrix from "@/user/overlays/shared/DotMatrix";
import { COLOR, SHADOW, bugTimeText, dataState, formatInIana, lowerThirdTile, syncClockMs } from "@/lib/overlays/format.mjs";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { setLowerThirdPhase, type LowerThirdPhase } from "@/lib/overlays/stage";
import "@/user/overlays/shared/overlays.css";

export interface LowerThirdTile {
  tier: string | null;
  background: string;
  iconColor: string;
  icon: string;
  alertActive: boolean;
}

export interface LowerThirdViewProps {
  headline: string;
  place: string | null;
  timeText: string | null;
  tile: LowerThirdTile;
  mode: Exclude<LowerThirdPhase, "hidden">;
  /** 0: all; 1: drop the time; 2: drop the place too (a headline that would not fit otherwise) */
  drop?: number;
  headlineRef?: React.Ref<HTMLSpanElement>;
}

/** Dot-matrix texture behind the right of the bar (Figma 96:3557): 10 px pitch, 8 px cells. */
export const LT_TEXTURE = { width: 560, height: 62, pitch: 10, cell: 8 } as const;

/** 8-bit alpha suffix for a #RRGGBB colour. */
const withAlpha = (hex: string, a: number) => `${hex}${Math.round(a * 255).toString(16).padStart(2, "0")}`;

const META_TEXT = { fontWeight: 400, fontSize: 22, lineHeight: "28.6px", color: COLOR.textMuted, whiteSpace: "nowrap" as const };

/** The lower third in 1920x1080 coordinates. Pure. */
export function LowerThirdView({ headline, place, timeText, tile, mode, drop = 0, headlineRef }: LowerThirdViewProps) {
  const showPlace = !!place && drop < 2;
  const showTime = !!timeText && drop < 1;
  const textClass = mode === "entering" ? "derecho-lt-text--entering" : mode === "exiting" ? "derecho-lt-text--exiting" : undefined;
  const maskClass = mode === "entering" ? "derecho-lt-mask--entering" : mode === "exiting" ? "derecho-lt-mask--exiting" : undefined;
  return (
    <div data-overlay="lower-third" data-mode={mode} data-tier={tile.tier ?? "default"} style={{ position: "absolute", left: 136, top: 952, width: 1688, height: 64 }}>
      {/* Reveal mask: opens from the mark side; the bar sits at x 16 inside it (x 152 on the frame). */}
      <div className={maskClass} style={{ position: "absolute", inset: 0 }}>
        <div
          style={{
            position: "absolute",
            left: 16,
            top: 0,
            width: 1672,
            height: 64,
            boxSizing: "border-box",
            background: COLOR.surface,
            border: `1px solid ${COLOR.border}`,
            borderRadius: 12,
            boxShadow: SHADOW,
            overflow: "hidden",
            display: "flex",
            alignItems: "center",
            gap: 16,
            paddingLeft: 12,
            paddingRight: 24,
          }}
        >
          <div aria-hidden style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: 12, pointerEvents: "none" }}>
            <div data-part="texture" style={{ position: "absolute", right: 0, top: 0 }}>
              <DotMatrix color={tile.background} fade="left" {...LT_TEXTURE} />
            </div>
            <div className="derecho-lt-shimmer" style={{ position: "absolute", top: -20, left: 0, width: 300, height: 104, background: "rgba(255,255,255,0.075)", filter: "blur(22px)" }} />
          </div>
          <div data-part="tile" style={{ position: "relative", width: 40, height: 40, borderRadius: 8, background: tile.background, display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
            <DerechoIcon name={tile.icon} size={24} color={tile.iconColor} />
          </div>
          <div className={textClass} style={{ position: "relative", flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 16 }}>
            <span
              ref={headlineRef}
              data-part="headline"
              style={{ flex: 1, minWidth: 0, fontWeight: 500, fontSize: 30, lineHeight: "39px", color: COLOR.textPrimary, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
            >
              {headline}
            </span>
            {(showPlace || showTime) && (
              <div data-part="meta" style={{ display: "flex", alignItems: "center", gap: 16, flex: "none", position: "relative", isolation: "isolate" }}>
                <div
                  aria-hidden
                  data-part="meta-chip"
                  style={{ position: "absolute", inset: "-9px -12px", zIndex: -1, borderRadius: 9999, background: "rgba(21, 28, 26, 0.92)", boxShadow: `inset 0 0 0 1px ${withAlpha(tile.background, 0.3)}` }}
                />
                {showPlace && (
                  <div data-part="place" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <DerechoIcon name="map/location" size={20} color={COLOR.textMuted} />
                    <span style={META_TEXT}>{place}</span>
                  </div>
                )}
                {showPlace && showTime && <div style={{ width: 2, height: 20, background: COLOR.border }} />}
                {showTime && (
                  <div data-part="time" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <DerechoIcon name="broadcast/hourly" size={20} color={COLOR.textMuted} />
                    <span style={META_TEXT}>{timeText}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface LowerThirdProps {
  headline?: string;
  details?: string;
  alertType?: string;
  icon?: string;
  timeZone?: string;
  showTime?: boolean;
  phase?: AnimationPhase;
}

export default function LowerThirdOverlay({ headline = "", details = "", alertType = "none", icon = "auto", timeZone = "auto", showTime = true, phase }: LowerThirdProps) {
  const { data, receivedAt } = useOverlayData();
  const now = useNow(1000);
  const [entered, setEntered] = useState(phase === "entered");
  useEffect(() => {
    if (entered) return;
    const t = setTimeout(() => setEntered(true), 1350);
    return () => clearTimeout(t);
  }, [entered]);
  const mode: Exclude<LowerThirdPhase, "hidden"> = phase === "leaving" ? "exiting" : entered ? "visible" : "entering";

  const hasHeadline = headline.trim().length > 0;
  useEffect(() => {
    setLowerThirdPhase(hasHeadline ? mode : "hidden");
  }, [mode, hasHeadline]);
  useEffect(() => () => setLowerThirdPhase("hidden"), []);

  const known = dataState(data) !== "unknown";
  let timeText: string | null = null;
  if (showTime && known) {
    timeText = timeZone && timeZone !== "auto" ? formatInIana(syncClockMs(data?.bug, receivedAt, now), timeZone) : bugTimeText(data, receivedAt, now);
  }
  const tile = lowerThirdTile(data, { alertType, icon }) as LowerThirdTile;
  const place = details.trim() || null;

  // One line, never wrapped: when the headline does not fit, drop the time,
  // then the place. Only then would it be cut (ellipsis).
  const headlineRef = useRef<HTMLSpanElement | null>(null);
  const fitKey = `${headline}|${place ?? ""}|${timeText != null}`;
  const [fit, setFit] = useState({ key: fitKey, drop: 0 });
  const drop = fit.key === fitKey ? fit.drop : 0;
  useLayoutEffect(() => {
    const el = headlineRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (el.scrollWidth > el.clientWidth + 1 && drop < 2) setFit({ key: fitKey, drop: drop + 1 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitKey, drop]);

  if (!hasHeadline) return null;
  return (
    <Stage1080>
      <LowerThirdView headline={headline.trim()} place={place} timeText={timeText} tile={tile} mode={mode} drop={drop} headlineRef={headlineRef} />
    </Stage1080>
  );
}
