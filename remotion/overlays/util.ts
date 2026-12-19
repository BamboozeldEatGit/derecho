import { Easing } from "remotion";
import type { Marker } from "../../lib/replay";

export type Phase = "entering" | "entered" | "leaving";

export interface OverlayCtx {
  t: number;
  localT: number;
  duration: number;
  phase: Phase;
  tk: number;
  markers: Marker[];
  W: number;
  H: number;
  assets?: Record<string, string>;
}

export const clamp = (v: number, lo = 0, hi = 1) =>
  Math.min(Math.max(v, lo), hi);

/** Mirrors CSS clamp(px, vw, px) at a fixed composition width. */
export const vclamp = (min: number, vw: number, max: number, W: number) =>
  Math.min(Math.max(min, (vw / 100) * W), max);

/** Progress eased through a cubic-bezier, like CSS animation-timing-function. */
export const easeBezier = (p: number, curve: [number, number, number, number]) =>
  Easing.bezier(curve[0], curve[1], curve[2], curve[3])(clamp(p));

export const easeOutCSS = (p: number) => easeBezier(p, [0.16, 1, 0.3, 1]);
export const easeInCSS = (p: number) => easeBezier(p, [0.7, 0, 0.84, 0]);
/** Matches OverlayAnim's wrapper reveal timing function. */
export const easeReveal = (p: number) => easeBezier(p, [0.4, 0, 0.2, 1]);
export const easeCubicOut = (p: number) => 1 - Math.pow(1 - clamp(p), 3);

export const fontHvEx900 = { fontFamily: "'Helvetica Neue LT Pro HvEx'", fontWeight: 900 } as const;
export const fontHvEx800 = { fontFamily: "'Helvetica Neue LT Pro HvEx'", fontWeight: 800 } as const;
export const fontHvEx700 = { fontFamily: "'Helvetica Neue LT Pro HvEx'", fontWeight: 700 } as const;
export const fontBdEx700 = { fontFamily: "'Helvetica Neue LT Pro BdEx'", fontWeight: 700 } as const;
export const fontBdCn700 = { fontFamily: "'Helvetica Neue LT Pro BdCn'", fontWeight: 700 } as const;
export const fontRoman400 = { fontFamily: "'Helvetica Neue LT Pro'", fontWeight: 400 } as const;
export const fontMedium500 = { fontFamily: "'Helvetica Neue LT Pro'", fontWeight: 500 } as const;

/** Resolves a src to a data URI when the route inlined it, else passes through. */
export const assetSrc = (assets: Record<string, string> | undefined, src?: string) =>
  src ? assets?.[src] ?? src : src;