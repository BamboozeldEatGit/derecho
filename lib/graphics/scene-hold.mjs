// The runner never hides a live graphic mid-read (docs/DESIGN.md §12): a
// scene switch from the scene policy or a shot plan that would take a
// meteorologist's graphic off screen (its slot is not shown on the new scene,
// or a scene card would sit under it) waits until the graphic clears, which
// its timer guarantees (at most 10 min). A warning cutting in (force) is the
// one exception: the warning wins.

import { visibleOn } from "./view.mjs";

/**
 * @param {{ graphics?: any[], scene?: string | null, cameraLive?: boolean, warningsInEffect?: boolean } | null} snap  hub graphics.list
 * @param {string} toScene
 * @returns {string | null} why the switch waits, or null
 */
export function graphicsHoldReason(snap, toScene) {
  if (!snap?.graphics?.length || !toScene) return null;
  const opts = { cameraLive: !!snap.cameraLive, warningsInEffect: !!snap.warningsInEffect };
  for (const g of snap.graphics) {
    const now = visibleOn(g, snap.scene ?? null, opts).visible;
    const next = visibleOn(g, toScene, opts).visible;
    if (now && !next) return `the ${g.slot} graphic${g.title ? ` ("${g.title}")` : ""} is on air for ${g.secondsLeft ?? "a few"} more s and ${toScene} would hide it`;
  }
  return null;
}

/** Ask the hub, then decide. A hub that cannot answer never blocks a switch. */
export async function graphicsSceneHold(hub, toScene) {
  try {
    const r = await hub("graphics.list", {});
    return r?.ok ? graphicsHoldReason(r.body, toScene) : null;
  } catch {
    return null;
  }
}
