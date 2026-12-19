// Derecho radar v1 loop timing (brand guidelines): 12 frames x 0.4 s, the last
// frame held 1.5 s in total, linear, no interpolation or cross-fades.
// Plain JS (ESM) so the overlay and scripts/test-radar.mjs share it.

export const LOOP_MAX_FRAMES = 12;
export const FRAME_MS = 400;
export const HOLD_LAST_MS = 1500;

/**
 * Keep the newest LOOP_MAX_FRAMES frames, oldest first (the play order).
 * @template {{ validTimeUtc: string }} T
 * @param {T[]} frames
 * @returns {T[]}
 */
export function loopFrames(frames) {
  return [...(frames ?? [])]
    .filter((f) => f && f.validTimeUtc && !Number.isNaN(Date.parse(f.validTimeUtc)))
    .sort((a, b) => Date.parse(a.validTimeUtc) - Date.parse(b.validTimeUtc))
    .slice(-LOOP_MAX_FRAMES);
}

/**
 * How long to show frame `index` of `count`, and which frame comes next.
 * @param {number} index
 * @param {number} count
 * @returns {{ delayMs: number, next: number }}
 */
export function loopStep(index, count) {
  if (count <= 1) return { delayMs: HOLD_LAST_MS, next: 0 };
  const isLast = index >= count - 1;
  return isLast ? { delayMs: HOLD_LAST_MS, next: 0 } : { delayMs: FRAME_MS, next: index + 1 };
}
