// Every tool result carries where it came from and how old it is.

/**
 * Parse an ISO time (or null).
 * @param {string | null | undefined} t
 */
export function parseTime(t) {
  if (!t) return null;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The standard envelope.
 * @param {{ source: string | string[], fetchedAt: string, dataTime: string | null, staleAfterSeconds: number | null, nowMs: number }} p
 */
export function envelope({ source, fetchedAt, dataTime, staleAfterSeconds, nowMs }) {
  const t = parseTime(dataTime);
  const ageSeconds = t === null ? null : Math.max(0, Math.round((nowMs - t) / 1000));
  return {
    ok: true,
    source,
    fetchedAt,
    dataTime: t === null ? null : new Date(t).toISOString(),
    ageSeconds,
    stale: staleAfterSeconds != null && ageSeconds != null ? ageSeconds > staleAfterSeconds : false,
  };
}

/**
 * The failure shape. Never carries guessed values.
 * @param {unknown} e
 * @param {string} [source]
 */
export function failure(e, source) {
  const err = /** @type {any} */ (e);
  return {
    ok: false,
    error: err?.message ? String(err.message) : String(e),
    source: err?.source ?? source ?? null,
    ...(err?.status ? { status: err.status } : {}),
  };
}

/** Run a tool body and turn any throw into the failure shape. */
export async function guarded(source, fn) {
  try {
    return await fn();
  } catch (e) {
    return failure(e, source);
  }
}
