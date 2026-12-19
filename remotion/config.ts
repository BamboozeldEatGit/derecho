export type ReplayPosition =
  | "top-left" | "top-center" | "top-right"
  | "center-left" | "center" | "center-right"
  | "bottom-left" | "bottom-center" | "bottom-right";

export interface ReplayOverlayConfig {
  position: ReplayPosition;
  priority: number;
  animation?: { enter?: number; leave?: number };
  /** gravity anchor used by the scene when an overlay has no intrinsic offset */
  anchor?: { x: number; y: number };
}

/**
 * Mirrors user/overlays/registry.ts (position/priority/animation) for the
 * Remotion composition. The registry itself is NOT imported here because its
 * `import: () => import("./StartingSoon")` bound next/image into the bundle.
 */
export const replayOverlayConfig: Record<string, ReplayOverlayConfig> = {
  StartingSoon: {
    position: "center",
    priority: 90,
    animation: { enter: 1400, leave: 450 },
  },
  GameTimer: {
    position: "top-left",
    priority: 60,
    animation: { enter: 1200, leave: 350 },
  },
  ScoreBoard: {
    position: "center",
    priority: 50,
    animation: { enter: 1200, leave: 350 },
  },
  PlayerNameCard: {
    position: "bottom-left",
    priority: 40,
    animation: { enter: 1200, leave: 350 },
  },
};