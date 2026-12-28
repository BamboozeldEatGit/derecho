"use client";

// New alert box (Figma section 65:3683, component set 65:3944). Top left,
// directly under the alert counter chips and left-aligned with them (Hussain,
// 2026-12-22, "alert-box-top-left": x 96, y 98 = chips at y 54, 32 px high,
// 12 px gap), min width 560 (hugs wider content): a 36 px icon tile in the alert's
// official NWS colour (emergencies: #E724AB) with a black icon (white on dark
// NWS colours), the NWS alert name in the alert colour (Medium
// 20, Figma 96:3419), the place in white (Regular 48, one line), then an "Until <time>
// <zone>" chip and one NWS tag chip (20% alert tint, alert-colour text).
// It shows the most severe queued new warning from the alert sync, one at a
// time. Motion (65:5017, adapted to the top-left spot): enters sliding in from
// the left with a fade, exits sliding back out to the left with a fade; the
// next alert follows the exit. It never crosses the counter above it.
// On the dark surface (name, tag text, texture) dark NWS colours are lightened
// just enough to read at 4.5:1 (alertPalette in lib/overlays/format.mjs).
// Texture (Figma 96:3419): a dot matrix in the alert colour on the right of
// the box, fading out diagonally toward the left and top, clipped to the
// box radius, behind the content. Static.
// It sits below the counter, so it never covers it. Nothing to show: nothing drawn.

import { useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import DerechoIcon from "@/user/overlays/shared/DerechoIcon";
import DotMatrix from "@/user/overlays/shared/DotMatrix";
import { COLOR, STALE_STYLE, boxContent, dataState, pinnedData } from "@/lib/overlays/format.mjs";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import "@/user/overlays/shared/overlays.css";

export interface BoxContent {
  id: string;
  name: string;
  event: string;
  tier: string;
  /** Official NWS colour (icon tile fill). */
  color: string;
  /** Icon colour on the tile: black, or white where black fails 4.5:1. */
  iconColor: string;
  /** The colour as text/texture on the dark surface (name, dot matrix), >= 4.5:1. */
  ink: string;
  tagBg: string;
  tagText: string;
  places: string[];
  until: string | null;
  tag: string | null;
  icon: string | null;
}

/** Under the counter chips (y 54, 32 px high) with a 12 px gap. */
export const BOX_TOP = 54 + 32 + 12;
/** Left-aligned with the counter chips (title safe). */
export const BOX_LEFT = 96;
/** How far the box travels in from the left as it enters (and back out as it exits). */
export const BOX_TRAVEL = 64;
export const BOX_MAX_WIDTH = 1120;
const PAD = 24;
/** Dot-matrix texture on the right of the box (Figma 96:3419): 10 px pitch, 8 px cells. */
export const BOX_TEXTURE = { width: 180, height: 196, pitch: 10, cell: 8 } as const;

const CHIP = {
  height: 32,
  display: "flex",
  alignItems: "center",
  padding: "0 12px",
  borderRadius: 6,
  fontWeight: 500,
  fontSize: 18,
  lineHeight: "23.4px",
  whiteSpace: "nowrap" as const,
};

/** The box card itself (no position). Pure. */
export function AlertBoxCard({ box, place }: { box: BoxContent; place: string | null }) {
  return (
    <div
      data-alert={box.name}
      data-tier={box.tier}
      style={{
        minWidth: 560,
        maxWidth: BOX_MAX_WIDTH,
        boxSizing: "border-box",
        padding: PAD,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        background: COLOR.surface,
        border: `1px solid ${COLOR.border}`,
        borderRadius: 12,
        position: "relative",
        isolation: "isolate",
      }}
    >
      <div aria-hidden data-part="texture" style={{ position: "absolute", inset: 0, borderRadius: 11, overflow: "hidden", zIndex: -1, pointerEvents: "none" }}>
        <div style={{ position: "absolute", right: 0, bottom: 0 }}>
          <DotMatrix color={box.ink} fade="diagonal" {...BOX_TEXTURE} />
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, height: 36 }}>
        <div data-part="icon-tile" style={{ width: 36, height: 36, borderRadius: 8, background: box.color, display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
          <DerechoIcon name={box.icon} size={24} color={box.iconColor} />
        </div>
        <span data-part="name" style={{ color: box.ink, fontWeight: 500, fontSize: 20, lineHeight: "26px", whiteSpace: "nowrap" }}>
          {box.name}
        </span>
      </div>
      {place && (
        <div data-part="place" style={{ color: COLOR.textPrimary, fontWeight: 400, fontSize: 48, lineHeight: "52.8px", letterSpacing: "-0.96px", whiteSpace: "nowrap", overflow: "hidden" }}>
          {place}
        </div>
      )}
      {(box.until || box.tag) && (
        <div style={{ display: "flex", gap: 8, paddingTop: 4 }}>
          {box.until && (
            <div data-part="until" style={{ ...CHIP, background: COLOR.surfaceRaised, color: COLOR.textMuted }}>
              {box.until}
            </div>
          )}
          {box.tag && (
            <div data-part="tag" style={{ ...CHIP, background: box.tagBg, color: box.tagText }}>
              {box.tag}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The positioned box. Pure. */
export function AlertBoxView({ box, place, top = BOX_TOP, stale }: { box: BoxContent | null; place: string | null; top?: number; stale: boolean }) {
  if (!box) return <div data-overlay="alert-box" data-empty="true" />;
  return (
    <div data-overlay="alert-box" data-stale={stale ? "true" : "false"} style={{ position: "absolute", left: BOX_LEFT, top, display: "flex", justifyContent: "flex-start", ...(stale ? STALE_STYLE : null) }}>
      <AlertBoxCard box={box} place={place} />
    </div>
  );
}

/** Pick the longest place line that fits on one line (measured with the real font). */
function usePlaceFit(places: string[]): { place: string | null; measureRef: React.RefObject<HTMLDivElement | null> } {
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [idx, setIdx] = useState(0);
  const key = places.join("|");
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const pick = () => {
      const spans = Array.from(el.children) as HTMLElement[];
      const max = BOX_MAX_WIDTH - PAD * 2 - 2;
      const i = spans.findIndex((s) => s.offsetWidth <= max);
      setIdx(i === -1 ? Math.max(0, spans.length - 1) : i);
    };
    pick();
    document.fonts?.ready.then(pick).catch(() => {});
  }, [key]);
  return { place: places[idx] ?? places[places.length - 1] ?? null, measureRef };
}

export default function AlertBoxOverlay({ phase, alertId = "" }: { phase?: AnimationPhase; alertId?: string }) {
  const { data } = useOverlayData();
  const state = dataState(data);
  // alertId (a broadcast cue) pins the box to one alert in effect; otherwise the new-warning queue.
  const box = phase === "leaving" ? null : (boxContent(alertId ? pinnedData(data, alertId) : data) as BoxContent | null);
  const { place, measureRef } = usePlaceFit(box?.places ?? []);
  const top = BOX_TOP;

  return (
    <Stage1080>
      <div ref={measureRef} aria-hidden style={{ position: "absolute", visibility: "hidden", left: 0, top: 0, fontSize: 48, fontWeight: 400, letterSpacing: "-0.96px", whiteSpace: "nowrap" }}>
        {(box?.places ?? []).map((p) => (
          <span key={p} style={{ display: "inline-block", position: "absolute" }}>
            {p}
          </span>
        ))}
      </div>
      <div data-overlay="alert-box" data-empty={box ? "false" : "true"} data-stale={state === "stale" ? "true" : "false"} style={{ position: "absolute", left: 0, top: 0, width: 1920, ...(state === "stale" ? STALE_STYLE : null) }}>
        <AnimatePresence mode="wait">
          {box && (
            <motion.div
              key={box.id}
              initial={{ x: -BOX_TRAVEL, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -BOX_TRAVEL, opacity: 0, transition: { duration: 0.4, ease: [0.4, 0, 1, 1] } }}
              transition={{ duration: 0.6, ease: [0, 0, 0.2, 1] }}
              style={{ position: "absolute", left: BOX_LEFT, top, display: "flex", justifyContent: "flex-start" }}
            >
              <AlertBoxCard box={box} place={place} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Stage1080>
  );
}
