// FIFO for queued deliveries (routine alerts and queued briefings), with a cap
// and an expiry. A full queue refuses new items (the sender is told); it never
// drops an older item silently. Expired items are dropped and reported.

/**
 * @param {{ cap?: number, ttlMs?: number, now?: () => number, onExpire?: (item: any) => void }} [o]
 */
export function createFifo({ cap = 20, ttlMs = 10 * 60_000, now = () => Date.now(), onExpire = () => {} } = {}) {
  /** @type {any[]} */
  let items = [];
  let seq = 0;

  function expire() {
    const t = now();
    const keep = [];
    for (const it of items) {
      if (t - it.enqueuedAt >= ttlMs) onExpire(it);
      else keep.push(it);
    }
    items = keep;
  }

  return {
    /** @returns {{ ok: true, id: string, position: number } | { ok: false, error: string }} */
    push(item) {
      expire();
      if (items.length >= cap) return { ok: false, error: `queue full (${cap} waiting)` };
      const it = { ...item, qid: `q${++seq}`, enqueuedAt: now() };
      items.push(it);
      return { ok: true, id: it.qid, position: items.length };
    },
    /**
     * Take the first item (in arrival order) that can go now. Items whose target
     * cannot take them are skipped, which keeps each target's own order.
     * @param {(item: any) => boolean} canTake
     */
    takeFirst(canTake) {
      expire();
      const i = items.findIndex(canTake);
      if (i < 0) return null;
      return items.splice(i, 1)[0];
    },
    /** Put an item back at the front (delivery failed; it keeps its age). */
    unshift(it) {
      items.unshift(it);
    },
    size() {
      expire();
      return items.length;
    },
    list: () => items.map((x) => ({ ...x })),
  };
}
