// Small fetch helpers for camera-scout: public http(s) only, a timeout, a
// size cap, and a User-Agent. Tests pass their own fetch.

export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_TEXT_BYTES = 3 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export class CameraError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = "CameraError";
    this.source = info.source ?? null;
    this.status = info.status ?? null;
    this.kind = info.kind ?? "error";
  }
}

export function userAgent(env = process.env) {
  const ua = (env.CAMERA_SCOUT_USER_AGENT || env.NWS_USER_AGENT || "").trim();
  return ua ? `${ua} camera-scout` : "Derecho camera-scout";
}

/** Refuse anything but a public http(s) URL (no loopback, private or link-local hosts). */
export function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new CameraError(`Not a URL: ${raw}`, { kind: "input" });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new CameraError(`Only http(s) URLs: ${raw}`, { kind: "input" });
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const privateHost =
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "0.0.0.0" ||
    h === "::" ||
    h === "::1" ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^(fc|fd|fe80)[0-9a-f]*:/.test(h) ||
    /^\d+$/.test(h); // a bare integer host is an IPv4 in disguise
  if (privateHost) throw new CameraError(`Refusing a private or local address: ${u.hostname}`, { kind: "input" });
  return u;
}

/**
 * GET a public URL. Returns { status, ok, url (final), headers, bytes }.
 * @param {string} url
 * @param {{ fetch?: typeof fetch, env?: Record<string,string|undefined>, accept?: string, maxBytes?: number, timeoutMs?: number }} [o]
 */
export async function getBytes(url, o = {}) {
  assertPublicUrl(url);
  const fetchImpl = o.fetch ?? globalThis.fetch;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": userAgent(o.env), Accept: o.accept ?? "*/*" },
      signal: ac.signal,
      redirect: "follow",
    });
    const finalUrl = res.url || url;
    assertPublicUrl(finalUrl);
    const buf = new Uint8Array(await res.arrayBuffer());
    const max = o.maxBytes ?? MAX_TEXT_BYTES;
    if (buf.byteLength > max) throw new CameraError(`Response larger than ${max} bytes`, { source: url, kind: "size" });
    return { status: res.status, ok: res.ok, url: finalUrl, headers: res.headers, bytes: buf };
  } catch (e) {
    if (e instanceof CameraError) throw e;
    throw new CameraError(ac.signal.aborted ? `Timed out fetching ${url}` : `Network error fetching ${url}: ${e?.message ?? e}`, {
      source: url,
      kind: ac.signal.aborted ? "timeout" : "network",
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function getText(url, o = {}) {
  const r = await getBytes(url, { accept: "text/html, application/xhtml+xml, application/json;q=0.9, */*;q=0.8", ...o });
  return { ...r, text: new TextDecoder("utf-8", { fatal: false }).decode(r.bytes) };
}

export async function getJson(url, o = {}) {
  const r = await getText(url, { accept: "application/json, application/geo+json;q=0.9, */*;q=0.5", ...o });
  if (!r.ok) throw new CameraError(`HTTP ${r.status} from ${new URL(url).host}`, { source: url, status: r.status, kind: "http" });
  try {
    return { ...r, data: JSON.parse(r.text) };
  } catch {
    throw new CameraError(`Not JSON: ${url}`, { source: url, kind: "parse" });
  }
}

/** Wrap a body so it returns { ok:false, error } instead of throwing. */
export async function guarded(fn) {
  try {
    return await fn();
  } catch (e) {
    return { ok: false, error: e?.message ? String(e.message) : String(e), ...(e?.source ? { source: e.source } : {}) };
  }
}
