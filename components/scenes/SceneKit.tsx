"use client";

// Shared pieces for the scene content pages (/scene/*): the forest 1920x1080
// stage, panels, the warning label, camera tiles and credit chips. Figma file
// g8XfnnEMf3jwJkGEzMCWJm, page "Scenes": safe area x 96-1824, panels from
// y 118, radius 12, 16 px gaps. Palette: Forest canvas, Mint the only UI
// accent, alert colours from the overlay tokens, Geist.

import { useEffect, type CSSProperties, type ReactNode } from "react";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import { COLOR, alertColor, alertPalette } from "@/lib/overlays/format.mjs";

export const SAFE_X = 96;
export const PANEL_TOP = 118;
export const PANEL_RADIUS = 12;
export const GAP = 16;
export const HALF_W = 856; // (1920 - 2*96 - 16) / 2
export const SPLIT_H = 640;
export const GRID_H = 316; // Figma: 856x316 at y 118 and y 450
export const RIGHT_X = SAFE_X + HALF_W + GAP; // 968

/** The scene page itself: forest canvas, 1920x1080 stage scaled to the window. */
export function SceneStage({ children, transparent = false, testId, grid = false }: { children: ReactNode; transparent?: boolean; testId?: string; grid?: boolean }) {
  useEffect(() => {
    document.documentElement.style.background = transparent ? "transparent" : COLOR.forest;
    document.body.style.background = transparent ? "transparent" : COLOR.forest;
  }, [transparent]);
  return (
    <div data-scene={testId} className="fixed inset-0 overflow-hidden" style={{ background: transparent ? "transparent" : COLOR.forest }}>
      <Stage1080>
        {grid && !transparent ? <DotGridBackground /> : null}
        {children}
      </Stage1080>
    </div>
  );
}

/** A panel: neutral/925 surface, 1 px neutral/800 border (drawn over the content, inside the edge), radius 12. */
export function Panel({ x, y, w, h, children, style, testId }: { x: number; y: number; w: number; h: number; children?: ReactNode; style?: CSSProperties; testId?: string }) {
  return (
    <div
      data-panel={testId}
      className="absolute overflow-hidden"
      style={{ left: x, top: y, width: w, height: h, borderRadius: PANEL_RADIUS, background: COLOR.surface, isolation: "isolate", transition: `left 600ms ${EASE_STD}, top 600ms ${EASE_STD}, width 600ms ${EASE_STD}, height 600ms ${EASE_STD}`, ...style }}
    >
      {children}
      <div data-panel-border className="absolute inset-0 pointer-events-none" style={{ borderRadius: PANEL_RADIUS, border: `1px solid ${COLOR.border}`, zIndex: 40 }} />
    </div>
  );
}

const EASE_STD = "cubic-bezier(0.4, 0, 0.2, 1)";

/**
 * The scene background: a very subtle dot-matrix grid that turns slowly (one
 * turn in 12 minutes). It sits under everything, so the panels (opaque) cover
 * it: it shows only on the empty forest around them, never over a radar map or
 * a camera. Square cells like the overlays' dot matrix; no glow, no flashing.
 */
export function DotGridBackground({ opacity = 0.07, pitch = 28, cell = 3 }: { opacity?: number; pitch?: number; cell?: number }) {
  const size = 2400; // covers the 1920x1080 frame at any angle (diagonal 2203)
  return (
    <div data-dot-grid className="absolute pointer-events-none" style={{ left: 0, top: 0, width: 1920, height: 1080, overflow: "hidden", zIndex: 0 }}>
      <svg
        width={size}
        height={size}
        className="derecho-dot-grid"
        style={{ position: "absolute", left: (1920 - size) / 2, top: (1080 - size) / 2, opacity }}
        aria-hidden
      >
        <defs>
          <pattern id="derecho-dot-grid" width={pitch} height={pitch} patternUnits="userSpaceOnUse">
            <rect x={(pitch - cell) / 2} y={(pitch - cell) / 2} width={cell} height={cell} fill={COLOR.textPrimary} />
          </pattern>
          <radialGradient id="derecho-dot-grid-fade" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="#fff" stopOpacity="1" />
            <stop offset="0.75" stopColor="#fff" stopOpacity="0.6" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <mask id="derecho-dot-grid-mask">
            <rect width={size} height={size} fill="url(#derecho-dot-grid-fade)" />
          </mask>
        </defs>
        <rect width={size} height={size} fill="url(#derecho-dot-grid)" mask="url(#derecho-dot-grid-mask)" />
      </svg>
      <style>{`@keyframes derecho-dot-grid-turn { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
.derecho-dot-grid { transform-origin: 50% 50%; animation: derecho-dot-grid-turn 720s linear infinite; }`}</style>
    </div>
  );
}

/**
 * A panel's label, bottom left inside the panel (above the radar's own
 * Updated label row): an optional colour tile (alert colours only, never mint
 * on a map), the title, and one muted detail line.
 */
export function PanelLabel({ title, detail, colour, stale, small = false, bottom = 52 }: { title: string; detail?: string | null; colour?: string | null; stale?: boolean; small?: boolean; bottom?: number }) {
  return (
    <div data-panel-label className="absolute flex items-stretch" style={{ left: 16, bottom, maxWidth: "calc(100% - 32px)", opacity: stale ? 0.55 : 1, zIndex: 20 }}>
      {colour ? <div style={{ width: small ? 6 : 8, background: colour, borderRadius: "6px 0 0 6px", flex: "none" }} /> : null}
      <div style={{ ...chip, background: COLOR.surface, border: `1px solid ${COLOR.border}`, borderLeft: colour ? "none" : `1px solid ${COLOR.border}`, borderRadius: colour ? "0 6px 6px 0" : 6, padding: small ? "4px 10px" : "8px 14px", minWidth: 0 }}>
        <div style={{ fontSize: small ? 15 : 22, lineHeight: small ? "20px" : "28px", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{title}</div>
        {detail ? (
          <div style={{ fontSize: small ? 13 : 16, lineHeight: small ? "18px" : "22px", color: COLOR.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{detail}</div>
        ) : null}
      </div>
    </div>
  );
}

const chip: CSSProperties = {
  background: "rgba(8, 14, 12, 0.85)",
  color: COLOR.textPrimary,
  borderRadius: 6,
  fontFamily: "var(--font-geist-sans), Geist, sans-serif",
};

/**
 * A warning's label on its panel: the alert colour tile, the event name
 * exactly as NWS gives it, the areas as NWS lists them, and the until time in
 * the counties' own zone (left out when the zone is not certain).
 */
export function WarningLabel({ event, tier, areas, untilText, stale }: { event: string; tier: string; areas: string[]; untilText: string | null; stale?: boolean }) {
  // The event's official NWS colour (emergencies: #E724AB), as ink so dark
  // NWS colours still read on the dark panel; no alert colour: the border.
  const fill = alertColor({ event, tier });
  const colour = fill ? alertPalette(fill).ink : COLOR.border;
  const place = areas.length > 3 ? `${areas.slice(0, 3).join("; ")} +${areas.length - 3} more` : areas.join("; ");
  return (
    <div data-warning-label className="absolute flex items-stretch" style={{ left: 16, top: 16, maxWidth: "calc(100% - 32px)", opacity: stale ? 0.55 : 1, zIndex: 20 }}>
      <div style={{ width: 8, background: colour, borderRadius: "6px 0 0 6px", flex: "none" }} />
      <div style={{ ...chip, borderRadius: "0 6px 6px 0", padding: "8px 14px", minWidth: 0 }}>
        <div style={{ fontSize: 22, lineHeight: "28px", fontWeight: 600, whiteSpace: "nowrap" }}>{event}</div>
        {(place || untilText) && (
          <div style={{ fontSize: 16, lineHeight: "22px", color: COLOR.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {[place, untilText].filter(Boolean).join(" · ")}
          </div>
        )}
      </div>
    </div>
  );
}

export interface CameraFeed {
  sourceId: string;
  cameraId: string;
  credit: string;
  place: string | null;
  source: string | null;
  label: string | null;
  live: boolean;
  frameUrl: string;
}

/**
 * One approved camera, filling its panel: the frame, its place, the credit
 * (always; no credit, no camera) and LIVE only when the server's probe found a
 * fresh frame.
 */
export function CameraTile({ feed }: { feed: CameraFeed }) {
  if (!feed?.credit || !feed.frameUrl) return null;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={feed.frameUrl} alt={feed.place ?? "camera"} className="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      {/* Top right of the tile: the top left of the frame is the new-alert box's spot (Multi-Cam's first cell sits under it). */}
      <div data-camera-chips className="absolute flex items-center gap-2" style={{ right: 16, top: 16, zIndex: 20 }}>
        {feed.live ? (
          <span style={{ ...chip, padding: "4px 10px", fontSize: 15, fontWeight: 600, letterSpacing: 0.5 }}>
            <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: COLOR.mint, marginRight: 8, verticalAlign: 1 }} />
            LIVE
          </span>
        ) : feed.label ? (
          <span style={{ ...chip, padding: "4px 10px", fontSize: 15 }}>{feed.label}</span>
        ) : null}
        {feed.place && <span style={{ ...chip, padding: "4px 10px", fontSize: 17 }}>{feed.place}</span>}
      </div>
      <CreditChip text={`Camera: ${feed.credit}`} />
    </>
  );
}

/** Credit line, bottom right inside its box (never covered by the scene). */
export function CreditChip({ text, style }: { text: string; style?: CSSProperties }) {
  return (
    <div
      data-credit
      className="absolute whitespace-nowrap"
      style={{ right: 16, bottom: 16, padding: "4px 8px", fontSize: 13, lineHeight: "18px", color: "#C5CCCA", background: "rgba(8, 14, 12, 0.85)", borderRadius: 4, zIndex: 30, ...style }}
    >
      {text}
    </div>
  );
}

/** An honest empty state: what is missing, in plain words. Never a placeholder value. */
export function EmptyState({ title, detail, x = SAFE_X, y = PANEL_TOP, w = 1920 - 2 * SAFE_X, h = SPLIT_H, testId }: { title: string; detail?: string | null; x?: number; y?: number; w?: number; h?: number; testId?: string }) {
  return (
    <div data-empty={testId} className="absolute flex flex-col items-center justify-center text-center" style={{ left: x, top: y, width: w, height: h, borderRadius: PANEL_RADIUS, border: `1px solid ${COLOR.border}`, background: COLOR.surface }}>
      <div style={{ fontSize: 34, lineHeight: "42px", fontWeight: 600, color: COLOR.textPrimary }}>{title}</div>
      {detail && <div style={{ marginTop: 10, fontSize: 20, lineHeight: "28px", color: COLOR.textMuted, maxWidth: 900 }}>{detail}</div>}
    </div>
  );
}
