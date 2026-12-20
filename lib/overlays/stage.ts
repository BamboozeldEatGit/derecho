"use client";

// Cross-overlay stage state on one output page (/streamout, /previewout).
// The lower third reports its phase here so the bug can drop to Mark only
// in step with it (Figma 72:527: the bug wordmark fades out 0-0.25 s before
// the bar reveals, and fades back in 1.00-1.35 s after the bar closes).

import { useSyncExternalStore } from "react";

export type LowerThirdPhase = "hidden" | "entering" | "visible" | "exiting";

let phase: LowerThirdPhase = "hidden";
const listeners = new Set<() => void>();

export function setLowerThirdPhase(next: LowerThirdPhase) {
  if (next === phase) return;
  phase = next;
  for (const l of listeners) l();
}

export function getLowerThirdPhase(): LowerThirdPhase {
  return phase;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useLowerThirdPhase(): LowerThirdPhase {
  return useSyncExternalStore(subscribe, getLowerThirdPhase, () => "hidden" as LowerThirdPhase);
}
