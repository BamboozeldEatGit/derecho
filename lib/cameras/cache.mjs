// The camera-sources cache (agents/camera-scout/data/camera-sources.json).
//
// One entry per camera source with the licence verdict camera-scout recorded
// after reading the source's terms page. The hard rule lives here: a source is
// usable only when its verdict is "allowed" or "allowed_with_attribution", it
// cites a verbatim quote and the terms URL it came from, it names the
// attribution, its feed lists cameras, and the check is under 30 days old.
// "unclear" and "not_allowed" are never usable.

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve, join, basename } from "node:path";
import { fetchTermsPage, quoteFound, restrictiveHits } from "./terms.mjs";
import { listCameras, feedProblems, feedImageHosts } from "./feeds.mjs";
import { assertPublicUrl, CameraError } from "./http.mjs";
import { audit } from "./auto.mjs";

export const VERDICTS = ["allowed", "allowed_with_attribution", "not_allowed", "unclear"];
export const USABLE_VERDICTS = ["allowed", "allowed_with_attribution"];
export const DEFAULT_MAX_AGE_DAYS = 30;
export const QUOTE_MIN = 20;
export const QUOTE_MAX = 1500;
const DAY = 86_400_000;

const REL_CACHE = join("agents", "camera-scout", "data", "camera-sources.json");

/**
 * CAMERA_SOURCES_PATH, else agents/camera-scout/data/camera-sources.json found
 * from the working directory upward (eve dev may run in the repo root or in
 * agents/camera-scout), else that path under the working directory.
 */
export function defaultCachePath(env = process.env) {
  if (env.CAMERA_SOURCES_PATH) return resolve(env.CAMERA_SOURCES_PATH);
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, REL_CACHE))) return join(dir, REL_CACHE);
    if (basename(dir) === "camera-scout" && existsSync(join(dir, "data", "camera-sources.json"))) return join(dir, "data", "camera-sources.json");
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return resolve(REL_CACHE);
}

export function maxAgeDays(env = process.env) {
  const n = Number(env.CAMERA_TERMS_MAX_AGE_DAYS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_AGE_DAYS;
}

export function emptyCache() {
  return {
    version: 1,
    note: "Runtime cache written by the camera-scout agent (camera_record_source). Only sources whose verdict is allowed or allowed_with_attribution, with a verbatim quote from the terms URL and a check under 30 days old, are usable on air. Edit by hand only to add reviewedBy after a human read the terms.",
    sources: [],
  };
}

export function loadCache(path = defaultCachePath()) {
  if (!existsSync(path)) return emptyCache();
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data || !Array.isArray(data.sources)) throw new CameraError(`${path} is not a camera-sources cache`, { kind: "parse" });
  return data;
}

export function saveCache(cache, path = defaultCachePath()) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(cache, null, 2) + "\n");
  renameSync(tmp, path);
}

export function slugify(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/**
 * Is this cached source usable on air right now? { usable, expired, reasons }.
 * @param {object} s cache entry
 * @param {{ now?: number, env?: object }} [o]
 */
export function usability(s, o = {}) {
  const now = o.now ?? Date.now();
  const reasons = [];
  if (!s || typeof s !== "object") return { usable: false, expired: false, reasons: ["no entry"] };
  if (!USABLE_VERDICTS.includes(s.verdict)) reasons.push(`verdict is ${s.verdict ?? "missing"}`);
  if (typeof s.quote !== "string" || s.quote.trim().length < QUOTE_MIN) reasons.push("no verbatim licence quote");
  let urlOk = false;
  try {
    assertPublicUrl(s.termsUrl);
    urlOk = true;
  } catch {
    /* falls through */
  }
  if (!urlOk) reasons.push("no terms URL");
  if (typeof s.attribution !== "string" || !s.attribution.trim()) reasons.push("no attribution");
  if (feedProblems(s.feed).length) reasons.push("no usable camera feed");
  const checked = Date.parse(s.checkedAt ?? "");
  let expired = false;
  if (Number.isNaN(checked)) reasons.push("no check date");
  else if (now - checked > maxAgeDays(o.env) * DAY) {
    expired = true;
    reasons.push(`terms checked ${s.checkedAt}, over ${maxAgeDays(o.env)} days ago: re-check with camera_check_terms`);
  } else if (checked - now > DAY) reasons.push("check date is in the future");
  return { usable: reasons.length === 0, expired, reasons };
}

/** Usable sources only (the hard rule every camera tool goes through). */
export function usableSources(cache, o = {}) {
  return (cache?.sources ?? []).filter((s) => usability(s, o).usable);
}

/** A short view of every cached source for the model. */
export function describeSources(cache, o = {}) {
  return (cache?.sources ?? []).map((s) => {
    const u = usability(s, o);
    return {
      id: s.id,
      name: s.name,
      operator: s.operator ?? null,
      verdict: s.verdict,
      usable: u.usable,
      expired: u.expired,
      notUsableBecause: u.usable ? [] : u.reasons,
      termsUrl: s.termsUrl ?? null,
      checkedAt: s.checkedAt ?? null,
      attribution: s.attribution ?? null,
      feedType: s.feed?.type ?? null,
      reviewedBy: s.reviewedBy ?? null,
    };
  });
}

/** Find a cached source by id, or by a URL on the same host as its terms page or homepage. */
export function findSource(cache, { id, url } = {}) {
  const list = cache?.sources ?? [];
  if (id) {
    const hit = list.find((s) => s.id === id);
    if (hit) return hit;
  }
  if (url) {
    let host;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
    return (
      list.find((s) => s.termsUrl === url || s.homepage === url) ??
      list.find((s) => [s.termsUrl, s.homepage].some((u) => {
        try {
          return u && new URL(u).hostname.toLowerCase() === host;
        } catch {
          return false;
        }
      })) ??
      null
    );
  }
  return null;
}

/**
 * Record a verdict (camera_record_source). Re-reads the terms page and refuses
 * a quote that is not on it. An allowed verdict on a page with restrictive
 * language is saved as "unclear" for a human to review. An allowed verdict
 * needs a feed that lists at least one camera.
 * @param {object} input
 * @param {{ path?: string, fetch?: typeof fetch, env?: object, now?: () => number }} [o]
 */
export async function recordSource(input, o = {}) {
  const now = o.now ?? Date.now;
  const path = o.path ?? defaultCachePath(o.env);
  const id = slugify(input.id || input.name);
  if (!id) throw new CameraError("id or name is required", { kind: "input" });
  if (!VERDICTS.includes(input.verdict)) throw new CameraError(`verdict must be one of ${VERDICTS.join(", ")}`, { kind: "input" });
  assertPublicUrl(input.termsUrl);
  const quote = typeof input.quote === "string" ? input.quote.trim() : "";
  const attribution = typeof input.attribution === "string" ? input.attribution.trim() : "";
  let verdict = input.verdict;
  const usableAsked = USABLE_VERDICTS.includes(verdict);

  if (usableAsked && quote.length < QUOTE_MIN) throw new CameraError(`An ${verdict} verdict needs the licence sentence quoted word for word (at least ${QUOTE_MIN} characters).`, { kind: "input" });
  if (quote.length > QUOTE_MAX) throw new CameraError(`Quote is longer than ${QUOTE_MAX} characters: quote only the sentences that decide it.`, { kind: "input" });
  if (usableAsked && !attribution) throw new CameraError("An allowed verdict needs the attribution text to show on air (the credit line the terms ask for, or the operator's name).", { kind: "input" });

  const page = await fetchTermsPage(input.termsUrl, o);
  if (quote && !quoteFound(quote, page.fullText)) {
    throw new CameraError(`The quote is not on ${input.termsUrl} word for word. Copy the exact sentence from camera_check_terms; nothing was saved.`, { kind: "quote" });
  }

  const hits = restrictiveHits(page.fullText);
  const existing = loadCache(path).sources.find((s) => s.id === id) ?? null;
  // A human review (scripts/camera-review.mjs) stands while the terms text is unchanged.
  const review =
    existing?.reviewedBy && existing.reviewedVerdict === input.verdict && existing.reviewedTermsSha256 === page.textSha256
      ? { reviewedBy: existing.reviewedBy, reviewedAt: existing.reviewedAt, reviewedVerdict: existing.reviewedVerdict, reviewedTermsSha256: existing.reviewedTermsSha256, reviewNote: existing.reviewNote ?? null }
      : null;
  let downgrade = null;
  if (usableAsked && hits.length && !review) {
    downgrade = { from: verdict, reason: "The terms page has language that limits reuse; a human must review it before this source is usable.", restrictiveLanguage: hits.slice(0, 5) };
    verdict = "unclear";
  }

  let probe = null;
  if (input.feed) {
    const problems = feedProblems(input.feed);
    if (problems.length) throw new CameraError(`Bad feed: ${problems.join("; ")}`, { kind: "input" });
    const listed = await listCameras(input.feed, { ...o, noCache: true });
    probe = { cameraCount: listed.cameras.length, listUrl: listed.listUrl, sample: listed.cameras.slice(0, 3) };
    if (USABLE_VERDICTS.includes(verdict) && listed.cameras.length === 0) {
      throw new CameraError("The feed listed no cameras with a location and an image or video URL; fix the feed with camera_probe_feed first. Nothing was saved.", { kind: "feed" });
    }
  } else if (USABLE_VERDICTS.includes(verdict)) {
    throw new CameraError("An allowed source needs a feed that lists its cameras (see camera_probe_feed). Nothing was saved.", { kind: "input" });
  }

  const checkedAt = new Date(now()).toISOString();
  const entry = {
    id,
    name: String(input.name ?? id),
    operator: input.operator ? String(input.operator) : null,
    homepage: input.homepage ?? null,
    termsUrl: input.termsUrl,
    termsFinalUrl: page.finalUrl,
    verdict,
    quote: quote || null,
    attribution: attribution || null,
    reasoning: input.reasoning ? String(input.reasoning).slice(0, 1000) : null,
    checkedAt,
    expiresAt: new Date(now() + maxAgeDays(o.env) * DAY).toISOString(),
    termsSha256: page.textSha256,
    feed: input.feed ?? null,
    imageHosts: input.feed ? feedImageHosts(input.feed, probe?.sample ?? []) : [],
    cameraCount: probe?.cameraCount ?? null,
    ...(review ?? {}),
    ...(downgrade ? { downgradedFrom: downgrade.from, downgradeReason: downgrade.reason, restrictiveLanguage: downgrade.restrictiveLanguage } : {}),
    checkedBy: "camera-scout",
  };

  const cache = loadCache(path);
  const i = cache.sources.findIndex((s) => s.id === id);
  if (i >= 0) cache.sources[i] = entry;
  else cache.sources.push(entry);
  saveCache(cache, path);
  const usable = usability(entry, { now: now(), env: o.env });
  // Audit log: a usable verdict is an automatic approval (no human in the loop); anything else is blocked.
  audit(
    usable.usable
      ? { event: "auto-approved", sourceId: id, verdict, quote: entry.quote, termsUrl: entry.termsUrl, attribution: entry.attribution, sha256: page.textSha256, quoteVerified: true }
      : { event: "blocked", sourceId: id, verdict, asked: input.verdict, quote: entry.quote, termsUrl: entry.termsUrl, reason: downgrade ? downgrade.reason : usable.reasons.join("; ") },
    { ...o, cachePath: path },
  );
  return { ok: true, saved: entry, usable, downgraded: !!downgrade, feedProbe: probe, path };
}

/**
 * A human's review (scripts/camera-review.mjs): re-reads the terms, checks the
 * quote is still on the page, and sets the verdict the human chose. The review
 * holds for later re-checks while the terms text is unchanged.
 * @param {{ id: string, verdict: string, by: string, quote?: string, attribution?: string, note?: string }} input
 */
export async function reviewSource(input, o = {}) {
  const now = o.now ?? Date.now;
  const path = o.path ?? defaultCachePath(o.env);
  const cache = loadCache(path);
  const i = cache.sources.findIndex((s) => s.id === input.id);
  if (i < 0) throw new CameraError(`No cached source "${input.id}"`, { kind: "input" });
  if (!VERDICTS.includes(input.verdict)) throw new CameraError(`verdict must be one of ${VERDICTS.join(", ")}`, { kind: "input" });
  if (!input.by || !String(input.by).trim()) throw new CameraError("--by <name> is required", { kind: "input" });
  const s = { ...cache.sources[i] };
  const quote = (input.quote ?? s.quote ?? "").trim();
  const attribution = (input.attribution ?? s.attribution ?? "").trim();
  const page = await fetchTermsPage(s.termsUrl, o);
  if (USABLE_VERDICTS.includes(input.verdict)) {
    if (quote.length < QUOTE_MIN) throw new CameraError("A usable verdict needs a verbatim quote (--quote)", { kind: "input" });
    if (!attribution) throw new CameraError("A usable verdict needs an attribution (--attribution)", { kind: "input" });
    if (feedProblems(s.feed).length) throw new CameraError("This source has no valid feed; record it with the agent first", { kind: "input" });
  }
  if (quote && !quoteFound(quote, page.fullText)) throw new CameraError(`The quote is not on ${s.termsUrl} word for word; nothing was saved.`, { kind: "quote" });
  const t = new Date(now()).toISOString();
  Object.assign(s, {
    verdict: input.verdict,
    quote: quote || null,
    attribution: attribution || null,
    checkedAt: t,
    expiresAt: new Date(now() + maxAgeDays(o.env) * DAY).toISOString(),
    termsSha256: page.textSha256,
    reviewedBy: String(input.by).trim(),
    reviewedAt: t,
    reviewedVerdict: input.verdict,
    reviewedTermsSha256: page.textSha256,
    reviewNote: input.note ? String(input.note).slice(0, 500) : null,
  });
  cache.sources[i] = s;
  saveCache(cache, path);
  return { ok: true, saved: s, usable: usability(s, { now: now(), env: o.env }), restrictiveLanguage: restrictiveHits(page.fullText) };
}
