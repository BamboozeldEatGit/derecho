// One scene gate for everything in the show runner that switches the OBS
// program scene: the scene policy (scene-policy.mjs) and the director's shot
// plans (director.mjs). Each used to keep its own clock, so one could switch a
// second after the other (Outlook -> Warning Focus -> Outlook). Now any runner
// switch, from either, starts one SCENE_MIN_SECONDS hold; only a warning
// cutting in (force) skips it.

/**
 * @param {{ minMs?: number, now?: () => number }} [o]
 */
export function createSceneGate(o = {}) {
  const minMs = Number.isFinite(Number(o.minMs)) ? Number(o.minMs) : 20_000;
  const now = o.now ?? (() => Date.now());
  let lastAt = -Infinity;
  let last = null;
  return {
    minMs,
    /** null when a runner switch may go now, else why not. */
    check({ force = false } = {}) {
      if (force) return null;
      const left = minMs - (now() - lastAt);
      return left > 0 ? `scene held ${Math.ceil(left / 1000)} s` : null;
    },
    /** A runner switch was asked for (a refused one counts too, so a hub that says no is not asked every tick). */
    switched(name, ok) {
      lastAt = now();
      if (ok) last = name;
    },
    /** The scene the runner last put on program (null before the first). */
    last: () => last,
    lastAt: () => lastAt,
  };
}
