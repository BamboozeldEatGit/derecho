"use client";

// New alert box (Figma section 65:3683, component set 65:3944). Top centre,
// y 54, min width 560 (hugs wider content): a 36 px icon tile in the alert's
// official NWS colour (emergencies: #E724AB) with a black icon (white on dark
// NWS colours), the NWS alert name in the alert colour (Medium
// 20, Figma 96:3419), the place in white (Regular 48, one line), then an "Until <time>
// <zone>" chip and one NWS tag chip (20% alert tint, alert-colour text).
// It shows the most severe queued new warning from the alert sync, one at a
// time. Motion (65:5017): enters sliding down from above the top edge with a
// fade, exits sliding up with a fade; the next alert follows the exit.
// On the dark surface (name, tag text, texture) dark NWS colours are lightened
// just enough to read at 4.5:1 (alertPalette in lib/overlays/format.mjs).
// Texture (Figma 96:3419): a dot matrix in the alert colour on the right of
// the box, fading out diagonally toward the left and top, clipped to the
// box radius, behind the content. Static.
// It never covers the counter: when the counter reaches under it, the box
// drops below the counter (still top centre). Nothing to show: nothing drawn.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import DerechoIcon from "@/user/overlays/shared/DerechoIcon";
import DotMatrix from "@/user/overlays/shared/DotMatrix";
import { COLOR, STALE_STYLE, boxContent, dataState } from "@/lib/overlays/format.mjs";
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

export const BOX_TOP = 54;
/** Below the 32 px counter with a 16 px gap, when the counter reaches under the box. */
export const BOX_TOP_BELOW_COUNTER = 54 + 32 + 16;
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
    <div data-overlay="alert-box" data-stale={stale ? "true" : "false"} style={{ position: "absolute", left: 0, width: 1920, top, display: "flex", justifyContent: "center", ...(stale ? STALE_STYLE : null) }}>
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

export default function AlertBoxOverlay({ phase }: { phase?: AnimationPhase }) {
  const { data } = useOverlayData();
  const state = dataState(data);
  const box = phase === "leaving" ? null : (boxContent(data) as BoxContent | null);
  const { place, measureRef } = usePlaceFit(box?.places ?? []);
  const [top, setTop] = useState(BOX_TOP);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // Stay clear of the alert counter (same page): drop below it on overlap.
  useEffect(() => {
    const check = () => {
      const counter = document.querySelector('[data-overlay="alert-counter"]') as HTMLElement | null;
      const card = cardRef.current?.firstElementChild as HTMLElement | null;
      if (!counter || !card || counter.childElementCount === 0) return setTop(BOX_TOP);
      const a = counter.getBoundingClientRect();
      const b = card.getBoundingClientRect();
      const scale = b.width / (card.offsetWidth || b.width || 1);
      setTop(a.right + 24 * scale > b.left ? BOX_TOP_BELOW_COUNTER : BOX_TOP);
    };
    check();
    const t = setInterval(check, 500);
    return () => clearInterval(t);
  }, [box?.id]);

  const lift = -(top + 260);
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
              ref={cardRef}
              initial={{ y: lift, opacity: 0 }}
              animate={{ y: 0, opacity: 1, top }}
              exit={{ y: lift, opacity: 0, transition: { duration: 0.4, ease: [0.4, 0, 1, 1] } }}
              transition={{ duration: 0.6, ease: [0, 0, 0.2, 1] }}
              style={{ position: "absolute", left: 0, width: 1920, top, display: "flex", justifyContent: "center" }}
            >
              <AlertBoxCard box={box} place={place} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Stage1080>
  );
}
