// Reading a source's terms page. The tool returns the page as plain text for
// the model to judge; recording a verdict (cache.mjs) re-reads the page and
// checks that the quote the model cites is really on it, word for word.

import { createHash } from "node:crypto";
import { getText, CameraError } from "./http.mjs";

export const TERMS_TEXT_LIMIT = 24_000;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", copy: "\u00a9", reg: "\u00ae", hellip: "\u2026", sect: "\u00a7" };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML to readable plain text (block elements become line breaks). */
export function htmlToText(html) {
  let t = String(html);
  if (!/<[a-z!][\s\S]*>/i.test(t)) return t.trim(); // already text (or JSON)
  t = t.replace(/<!--[\s\S]*?-->/g, " ");
  t = t.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ");
  t = t.replace(/<br\s*\/?>/gi, "\n");
  t = t.replace(/<\/?(p|div|li|ul|ol|h[1-6]|tr|td|th|table|section|article|header|footer|nav|aside|main|blockquote|dd|dt|pre|form|option)\b[^>]*>/gi, "\n");
  t = t.replace(/<\/?(a|span|b|strong|em|i|u|small|abbr|sup|sub|code|font|label|mark|time|cite|q)\b[^>]*>/gi, "");
  t = t.replace(/<[^>]+>/g, " ");
  t = decodeEntities(t);
  return t
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

export function pageTitle(html) {
  const m = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : null;
}

const TERMS_WORDS = /\b(terms|conditions|disclaimer|copyright|licen[cs]e|legal|policies|policy|acceptable use|reuse|re-use|usage|permissions?|data use|camera use|media)\b/i;

/** Links on the page that look like terms, licence or disclaimer pages. */
export function termsLinks(html, baseUrl) {
  const out = [];
  const seen = new Set();
  for (const m of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    let href;
    try {
      href = new URL(decodeEntities(m[1]), baseUrl).toString();
    } catch {
      continue;
    }
    if (!/^https?:/.test(href)) continue;
    if (!TERMS_WORDS.test(text) && !TERMS_WORDS.test(href.replace(/[-_/]/g, " "))) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ text: text.slice(0, 120), url: href });
    if (out.length >= 25) break;
  }
  return out;
}

/** Normalise text for the verbatim-quote check: unify quotes, dashes and whitespace, ignore case. */
export function normalizeForQuote(s) {
  return decodeEntities(String(s))
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function quoteFound(quote, text) {
  const q = normalizeForQuote(quote);
  return q.length > 0 && normalizeForQuote(text).includes(q);
}

// Language that limits reuse. When a page has any of it, an "allowed"
// verdict is saved as "unclear" until a human reviews it (cache.mjs).
export const RESTRICTIVE_PATTERNS = [
  /non-?commercial/i,
  /not for commercial/i,
  /no commercial use/i,
  /commercial (use|purposes?)[^.]{0,60}\b(prohibited|not permitted|not allowed|requires?|must)/i,
  /(prohibited|not permitted)[^.]{0,60}commercial/i,
  /personal(,)? (non-commercial )?use only/i,
  /for (your )?(individual|personal) use/i,
  /individual use only/i,
  /without (the )?(express |prior )?(written )?(permission|consent)/i,
  /(license|licence|agreement) (is )?required/i,
  /may not (be )?(reproduce|redistribut|rebroadcast|republish|retransmit)/i,
  /(rebroadcast|redistribut|retransmi)\w*[^.]{0,60}\b(prohibited|not permitted|not allowed)/i,
  /advertis\w+[^.]{0,80}\bprohibited/i,
];

/** Each restrictive phrase found, with a little context. */
export function restrictiveHits(text) {
  const t = String(text).replace(/\s+/g, " ");
  const hits = [];
  for (const re of RESTRICTIVE_PATTERNS) {
    const m = t.match(re);
    if (m) {
      const i = m.index ?? 0;
      hits.push(t.slice(Math.max(0, i - 80), Math.min(t.length, i + m[0].length + 80)).trim());
    }
  }
  return [...new Set(hits)];
}

export function sha256(s) {
  return createHash("sha256").update(String(s)).digest("hex");
}

/**
 * Fetch a terms page and return it as text, with links to other likely terms pages.
 * @param {string} url
 * @param {{ fetch?: typeof fetch, env?: Record<string,string|undefined>, now?: () => number, limit?: number }} [o]
 */
export async function fetchTermsPage(url, o = {}) {
  const r = await getText(url, o);
  if (!r.ok) throw new CameraError(`HTTP ${r.status} reading ${url}`, { source: url, status: r.status, kind: "http" });
  const type = r.headers?.get?.("content-type") ?? "";
  if (/pdf/i.test(type)) {
    throw new CameraError(`${url} is a PDF; camera_check_terms reads HTML and text pages only. Look for an HTML copy of these terms.`, { source: url, kind: "type" });
  }
  const text = htmlToText(r.text);
  const limit = o.limit ?? TERMS_TEXT_LIMIT;
  const now = o.now ?? Date.now;
  return {
    ok: true,
    url,
    finalUrl: r.url,
    fetchedAt: new Date(now()).toISOString(),
    title: pageTitle(r.text),
    textLength: text.length,
    truncated: text.length > limit,
    text: text.slice(0, limit),
    fullText: text,
    textSha256: sha256(normalizeForQuote(text)),
    restrictiveLanguage: restrictiveHits(text),
    termsLinks: termsLinks(r.text, r.url),
  };
}
