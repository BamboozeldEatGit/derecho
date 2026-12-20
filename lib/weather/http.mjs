// Derecho weather data: the one fetch client for NWS, SPC and NHC.
//
// - Every request sends User-Agent from env NWS_USER_AGENT (required).
// - 10 s timeout. One retry on 5xx, timeouts and network errors; never on 4xx.
// - Short in-memory cache keyed by URL (the caller picks the TTL).
// Plain JS (ESM) so the eve tools and scripts/test-weather.mjs share it.

export const TIMEOUT_MS = 10_000;

export const TTL = {
  alerts: 30_000,
  short: 2 * 60_000,
  medium: 5 * 60_000,
};

export class WeatherError extends Error {
  /**
   * @param {string} message
   * @param {{ source?: string, status?: number, kind?: string }} [info]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = "WeatherError";
    this.source = info.source;
    this.status = info.status;
    this.kind = info.kind ?? "error";
  }
}

/** Read NWS_USER_AGENT, or throw a clear error. */
export function userAgent(env = process.env) {
  const ua = (env.NWS_USER_AGENT || "").trim();
  if (!ua) {
    throw new WeatherError(
      'NWS_USER_AGENT is not set. Add it to .env, for example NWS_USER_AGENT="Derecho (contact@example.com)". api.weather.gov requires a User-Agent with contact details.',
      { kind: "config" },
    );
  }
  return ua;
}

/**
 * Create a client. Tests pass their own fetch, clock and env.
 * @param {{ fetch?: typeof fetch, now?: () => number, env?: Record<string, string | undefined>, timeoutMs?: number, retryDelayMs?: number }} [opts]
 */
export function createWeatherClient(opts = {}) {
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const now = opts.now ?? (() => Date.now());
  const env = opts.env ?? process.env;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  /** @type {Map<string, { expires: number, value: any }>} */
  const cache = new Map();

  async function attempt(url, accept, extraHeaders = {}) {
    const ua = userAgent(env);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        headers: { "User-Agent": ua, Accept: accept, ...extraHeaders },
        signal: ac.signal,
      });
      return res;
    } catch (e) {
      const timedOut = ac.signal.aborted;
      throw new WeatherError(timedOut ? `Timed out after ${timeoutMs / 1000} s` : `Network error: ${e?.message ?? e}`, {
        source: url,
        kind: timedOut ? "timeout" : "network",
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * GET a URL. Returns { body, source, fetchedAt, headers } with body as text.
   * @param {string} url
   * @param {{ ttlMs?: number, accept?: string }} [o]
   */
  async function getText(url, o = {}) {
    const ttlMs = o.ttlMs ?? TTL.medium;
    const accept = o.accept ?? "application/geo+json, application/json;q=0.9, */*;q=0.8";
    const hit = cache.get(url);
    if (hit && hit.expires > now()) return hit.value;

    let lastErr;
    for (let i = 0; i < 2; i++) {
      try {
        const res = await attempt(url, accept);
        if (res.status >= 500) {
          lastErr = new WeatherError(`HTTP ${res.status} from ${new URL(url).host}`, { source: url, status: res.status, kind: "http" });
        } else if (!res.ok) {
          // 4xx: never retried.
          let detail = "";
          try {
            const t = await res.text();
            const j = JSON.parse(t);
            detail = j.detail || j.title || "";
          } catch {
            /* not JSON */
          }
          throw new WeatherError(`HTTP ${res.status}${detail ? `: ${detail}` : ""}`, { source: url, status: res.status, kind: "http" });
        } else {
          const value = {
            body: await res.text(),
            source: url,
            fetchedAt: new Date(now()).toISOString(),
            lastModified: res.headers?.get?.("last-modified") ?? null,
          };
          cache.set(url, { expires: now() + ttlMs, value });
          return value;
        }
      } catch (e) {
        if (e instanceof WeatherError && (e.kind === "config" || (e.kind === "http" && e.status && e.status < 500))) throw e;
        lastErr = e;
      }
      if (i === 0 && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
    throw lastErr;
  }

  /** GET and parse JSON. */
  async function getJson(url, o = {}) {
    const r = await getText(url, o);
    try {
      return { ...r, data: JSON.parse(r.body) };
    } catch {
      throw new WeatherError("Response was not valid JSON", { source: url, kind: "parse" });
    }
  }

  /**
   * Conditional GET for pollers (the alert sync). Sends If-None-Match /
   * If-Modified-Since from the last response, never uses the TTL cache, and
   * keeps the same retry rules as getText (one retry on 5xx, timeouts and
   * network errors; never on 4xx). Returns status 304 with body null when the
   * server says nothing changed.
   * @param {string} url
   * @param {{ etag?: string | null, lastModified?: string | null, accept?: string }} [o]
   */
  async function getConditional(url, o = {}) {
    const accept = o.accept ?? "application/geo+json, application/json;q=0.9, */*;q=0.8";
    const extra = {};
    if (o.etag) extra["If-None-Match"] = o.etag;
    if (o.lastModified) extra["If-Modified-Since"] = o.lastModified;
    let lastErr;
    for (let i = 0; i < 2; i++) {
      try {
        const res = await attempt(url, accept, extra);
        const h = (k) => res.headers?.get?.(k) ?? null;
        const meta = {
          source: url,
          fetchedAt: new Date(now()).toISOString(),
          etag: h("etag"),
          lastModified: h("last-modified"),
          cacheControl: h("cache-control"),
          maxAgeSeconds: maxAgeOf(h("cache-control")),
        };
        if (res.status === 304) return { ...meta, status: 304, body: null };
        if (res.status >= 500) {
          lastErr = new WeatherError(`HTTP ${res.status} from ${new URL(url).host}`, { source: url, status: res.status, kind: "http" });
        } else if (!res.ok) {
          throw new WeatherError(`HTTP ${res.status}`, { source: url, status: res.status, kind: "http" });
        } else {
          return { ...meta, status: 200, body: await res.text() };
        }
      } catch (e) {
        if (e instanceof WeatherError && (e.kind === "config" || (e.kind === "http" && e.status && e.status < 500))) throw e;
        lastErr = e;
      }
      if (i === 0 && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
    throw lastErr;
  }

  return { getText, getJson, getConditional, now, clearCache: () => cache.clear() };
}

/** max-age (or s-maxage) in seconds from a Cache-Control header, or null. */
export function maxAgeOf(cacheControl) {
  if (!cacheControl) return null;
  const m = String(cacheControl).match(/(?:^|,)\s*max-age=(\d+)/i);
  return m ? Number(m[1]) : null;
}

let defaultClient = null;
/** The shared client the tools use. */
export function weatherClient() {
  if (!defaultClient) defaultClient = createWeatherClient();
  return defaultClient;
}
