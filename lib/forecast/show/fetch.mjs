// Network access for the forecast show. Every request goes to an official
// NWS / SPC / WPC endpoint with the NWS User-Agent, is retried a little on
// 5xx / network errors, and (optionally) cached to disk so a re-render with
// --reuse never refetches and never silently changes a number.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function nwsUserAgent(env = process.env) {
  const ua = String(env.NWS_USER_AGENT ?? "").trim();
  if (!ua) {
    throw new Error(
      'NWS_USER_AGENT is not set. Add it to .env, for example NWS_USER_AGENT="Derecho (contact@example.com)". api.weather.gov requires a User-Agent with contact details.',
    );
  }
  return ua;
}

/**
 * A fetcher bound to one run: getJson / getText with retries and an optional
 * on-disk cache directory. `fetchImpl` is injectable for tests.
 */
export function createFetcher({ env = process.env, cacheDir = null, fetchImpl = globalThis.fetch, retries = 2, timeoutMs = 30_000, log = () => {} } = {}) {
  const cachePath = (url) => (cacheDir ? path.join(cacheDir, `${createHash("sha1").update(url).digest("hex").slice(0, 20)}.json`) : null);

  async function raw(url, accept) {
    const file = cachePath(url);
    if (file && fs.existsSync(file)) {
      const hit = JSON.parse(await fsp.readFile(file, "utf8"));
      return hit.body;
    }
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const headers = { accept };
        if (/weather\.gov|noaa\.gov/.test(url)) headers["user-agent"] = nwsUserAgent(env);
        const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status} for ${url}`);
          err.status = res.status;
          if (res.status >= 500 || res.status === 429) throw err;
          err.final = true;
          throw err;
        }
        const body = await res.text();
        if (file) {
          await fsp.mkdir(path.dirname(file), { recursive: true });
          await fsp.writeFile(file, JSON.stringify({ url, fetchedAt: new Date().toISOString(), body }), "utf8");
        }
        return body;
      } catch (e) {
        lastErr = e;
        if (e?.final || /NWS_USER_AGENT/.test(String(e?.message))) break;
        if (attempt < retries) {
          log(`retry ${attempt + 1} ${url}: ${e.message}`);
          await sleep(800 * (attempt + 1));
        }
      }
    }
    throw lastErr ?? new Error(`fetch failed for ${url}`);
  }

  return {
    async getJson(url) {
      const body = await raw(url, "application/geo+json, application/json");
      return JSON.parse(body);
    },
    async getText(url) {
      return raw(url, "text/plain, text/html, */*");
    },
  };
}

/** Run async tasks with a small concurrency limit; results keep input order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
