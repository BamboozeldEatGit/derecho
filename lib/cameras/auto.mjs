// Camera auto-approval (Hussain, 2026-12-20): camera-scout may put a camera
// on air without a human approving it, when its source's cached verdict is
// allowed or allowed_with_attribution, backed by a verbatim quote that is on
// the source's terms page. unclear, not_allowed or no verdict are never
// usable, and nothing a model sends can change that: every check here reads
// the cache and the terms page, never the caller's words.
//
// - Kill switch: CAMERAS_AUTO=off (env, always wins), or the gitignored
//   settings file agents/camera-scout/data/camera-settings.json
//   ({ "auto": false }), set from the Settings page (/api/cameras/settings).
// - Terms re-check when a camera is offered or staged, at most hourly per
//   source: if the page's SHA-256 changed or the quote is gone, the source is
//   downgraded to unclear and the change is logged. Unchanged terms renew the
//   verdict once it is 30 days old.
// - Live probe: a camera is labelled live only when a frame came back with
//   its time inside the stale window; otherwise "Snapshot <time>".
// - Audit log: agents/camera-scout/data/camera-audit.jsonl (gitignored).

import { appendFileSync, readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { loadCache, saveCache, defaultCachePath, usability, maxAgeDays, USABLE_VERDICTS } from "./cache.mjs";
import { fetchTermsPage, quoteFound } from "./terms.mjs";
import { listCameras } from "./feeds.mjs";
import { getBytes, MAX_IMAGE_BYTES } from "./http.mjs";
import { sniffImage, DEFAULT_STALE_MINUTES } from "./scout.mjs";

const HOUR = 3_600_000;
const DAY = 86_400_000;
export const RECHECK_EVERY_MS = HOUR;

/** The data folder the cache lives in (settings and audit log sit beside it). */
export function dataDir(o = {}) {
  return dirname(o.cachePath ?? o.path ?? defaultCachePath(o.env ?? process.env));
}
export function settingsPath(o = {}) {
  const env = o.env ?? process.env;
  return env.CAMERA_SETTINGS_PATH || join(dataDir(o), "camera-settings.json");
}
export function auditPath(o = {}) {
  const env = o.env ?? process.env;
  return env.CAMERA_AUDIT_PATH || join(dataDir(o), "camera-audit.jsonl");
}

/** Append one line to the audit log. Never throws (an audit failure is logged to stderr). */
export function audit(entry, o = {}) {
  const now = o.now ?? Date.now;
  const line = JSON.stringify({ at: new Date(now()).toISOString(), ...entry });
  try {
    const p = auditPath(o);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, line + "\n");
  } catch (e) {
    console.error(`[cameras] audit log write failed: ${e?.message ?? e}`);
  }
  return line;
}

export function readSettingsFile(o = {}) {
  const p = settingsPath(o);
  if (!existsSync(/*turbopackIgnore: true*/ p)) return {};
  try {
    const j = JSON.parse(readFileSync(/*turbopackIgnore: true*/ p, "utf8"));
    return j && typeof j === "object" ? j : {};
  } catch {
    return { corrupt: true };
  }
}

/**
 * Is auto-approval on? { enabled, by, envOff, fileAuto }.
 * CAMERAS_AUTO=off (or false/0/no) always wins. A settings file that cannot be read counts as off.
 */
export function autoState(o = {}) {
  const env = o.env ?? process.env;
  const raw = String(env.CAMERAS_AUTO ?? "").trim().toLowerCase();
  const envOff = ["off", "false", "0", "no", "disabled"].includes(raw);
  const file = readSettingsFile(o);
  const fileAuto = file.corrupt ? false : file.auto === false ? false : true;
  if (envOff) return { enabled: false, by: "env", envOff, fileAuto, updatedAt: file.updatedAt ?? null };
  if (file.corrupt) return { enabled: false, by: "settings-file-unreadable", envOff, fileAuto, updatedAt: null };
  if (!fileAuto) return { enabled: false, by: "settings", envOff, fileAuto, updatedAt: file.updatedAt ?? null };
  return { enabled: true, by: "default", envOff, fileAuto, updatedAt: file.updatedAt ?? null };
}

/** Set the settings file's switch (the Settings page toggle). */
export function setAuto(enabled, o = {}) {
  const now = o.now ?? Date.now;
  const p = settingsPath(o);
  mkdirSync(dirname(p), { recursive: true });
  const body = { auto: !!enabled, updatedAt: new Date(now()).toISOString(), updatedBy: o.by ?? "settings" };
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n");
  renameSync(tmp, p);
  audit({ event: "settings", auto: !!enabled, by: body.updatedBy }, o);
  return autoState(o);
}

const lastCheck = new Map(); // cachePath|sourceId -> { at, result }

export function clearRecheckMemo() {
  lastCheck.clear();
}

/**
 * Re-check a cached source's terms page (at most hourly per source).
 * - Usable verdict, SHA-256 changed or the quote gone: downgrade to unclear, log it.
 * - Unchanged and the check is 30 days old (or older): renew checkedAt/expiresAt, log it.
 * - Page unreachable: the source is not usable this time (nothing is changed in the cache).
 * Returns { source, checked, changed, downgraded, renewed, error }.
 * @param {string} sourceId
 * @param {{ cachePath?: string, fetch?: typeof fetch, env?: object, now?: () => number, force?: boolean }} [o]
 */
export async function recheckTerms(sourceId, o = {}) {
  const now = o.now ?? Date.now;
  const path = o.cachePath ?? o.path ?? defaultCachePath(o.env);
  const memoKey = `${path}|${sourceId}`;
  const cache = loadCache(path);
  const s = cache.sources.find((x) => x.id === sourceId);
  if (!s) return { source: null, checked: false, error: `No cached source "${sourceId}".` };
  if (!USABLE_VERDICTS.includes(s.verdict)) return { source: s, checked: false, error: null };
  const memo = lastCheck.get(memoKey);
  const lastAt = Math.max(memo?.at ?? 0, Date.parse(s.termsRecheckedAt ?? "") || 0);
  if (!o.force && now() - lastAt < RECHECK_EVERY_MS && now() >= lastAt) {
    return { source: s, checked: false, cachedResult: true, error: memo?.error ?? null };
  }
  let page;
  try {
    page = await fetchTermsPage(s.termsUrl, o);
  } catch (e) {
    const error = `Terms page could not be re-read: ${e?.message ?? e}`;
    lastCheck.set(memoKey, { at: now(), error });
    audit({ event: "recheck-failed", sourceId, termsUrl: s.termsUrl, reason: error }, { ...o, cachePath: path });
    return { source: s, checked: true, error };
  }
  const t = new Date(now()).toISOString();
  const quoteOk = !!s.quote && quoteFound(s.quote, page.fullText);
  const shaOk = !!s.termsSha256 && s.termsSha256 === page.textSha256;
  const fresh = loadCache(path); // re-read: another process may have written meanwhile
  const i = fresh.sources.findIndex((x) => x.id === sourceId);
  const cur = { ...(i >= 0 ? fresh.sources[i] : s) };
  let downgraded = false;
  let renewed = false;
  if (!quoteOk || !shaOk) {
    const reason = !quoteOk ? "The licence quote is no longer on the terms page." : "The terms page text changed since the verdict was recorded (SHA-256 differs).";
    Object.assign(cur, {
      downgradedFrom: cur.verdict,
      downgradeReason: `${reason} Re-read the terms and record a new verdict.`,
      verdict: "unclear",
      termsRecheckedAt: t,
      termsSha256Now: page.textSha256,
    });
    downgraded = true;
    audit({ event: "downgraded", sourceId, from: s.verdict, to: "unclear", reason, quote: s.quote, termsUrl: s.termsUrl, oldSha256: s.termsSha256 ?? null, newSha256: page.textSha256 }, { ...o, cachePath: path });
  } else {
    cur.termsRecheckedAt = t;
    const checked = Date.parse(cur.checkedAt ?? "");
    if (Number.isNaN(checked) || now() - checked >= maxAgeDays(o.env) * DAY) {
      cur.checkedAt = t;
      cur.expiresAt = new Date(now() + maxAgeDays(o.env) * DAY).toISOString();
      renewed = true;
      audit({ event: "renewed", sourceId, verdict: cur.verdict, quote: cur.quote, termsUrl: cur.termsUrl, sha256: page.textSha256 }, { ...o, cachePath: path });
    }
  }
  if (i >= 0) fresh.sources[i] = cur;
  else fresh.sources.push(cur);
  saveCache(fresh, path);
  lastCheck.set(memoKey, { at: now(), error: null });
  return { source: cur, checked: true, changed: downgraded, downgraded, renewed, error: null };
}

/**
 * Is a source usable for an offer right now (terms re-checked first)?
 * { usable, reasons, source }.
 */
export async function sourceUsableNow(sourceId, o = {}) {
  const now = o.now ?? Date.now;
  const r = await recheckTerms(sourceId, o);
  if (!r.source) return { usable: false, reasons: [r.error ?? "unknown source"], source: null };
  const u = usability(r.source, { now: now(), env: o.env });
  const reasons = [...u.reasons];
  if (r.error) reasons.push(r.error);
  return { usable: reasons.length === 0, reasons, source: r.source, recheck: r };
}

/**
 * The on-air gate for one camera (the `camera` overlay, /api/cameras/view and
 * /api/cameras/frame, overlay_stage): kill switch, terms re-check, the hard
 * usability rule, the camera in its source's current list, a still image.
 * { ok, reasons, source, camera, auto }.
 * @param {{ sourceId: string, cameraId: string }} ids
 */
export async function onAirCheck({ sourceId, cameraId }, o = {}) {
  const auto = autoState(o);
  const sid = typeof sourceId === "string" ? sourceId.trim() : "";
  const cid = cameraId == null ? "" : String(cameraId).trim();
  if (!sid || !cid) return { ok: false, reasons: ["sourceId and cameraId are required"], auto };
  if (!auto.enabled) return { ok: false, reasons: [`Camera auto-approval is off (${auto.by === "env" ? "CAMERAS_AUTO=off" : "Settings"})`], auto };
  const su = await sourceUsableNow(sid, o);
  if (!su.usable) return { ok: false, reasons: su.reasons, source: su.source, auto };
  let cameras;
  try {
    ({ cameras } = await listCameras(su.source.feed, o));
  } catch (e) {
    return { ok: false, reasons: [`camera list unavailable: ${e?.message ?? e}`], source: su.source, auto };
  }
  const camera = cameras.find((c) => c.id === cid);
  if (!camera) return { ok: false, reasons: [`camera "${cid}" is not in ${sid}'s current list`], source: su.source, auto };
  if (!camera.imageUrl) return { ok: false, reasons: ["video-only camera: the camera overlay shows still-image cameras only"], source: su.source, camera, auto };
  return { ok: true, reasons: [], source: su.source, camera, auto };
}

/** "3:52 PM CST" in a zone (default America/Chicago). */
export function shortTime(iso, timeZone = "America/Chicago") {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(d);
}

/**
 * Live probe: fetch the frame now. live only when a frame came back and its
 * time is inside the stale window; otherwise the label is "Snapshot <time>".
 * Returns { ok, live, label, frameTime, ageMinutes, bytes?, mediaType?, sha256?, reason? }.
 */
export async function probeFrame(source, camera, o = {}) {
  const now = o.now ?? Date.now;
  const staleMinutes = source.feed?.staleAfterMinutes ?? Math.max(DEFAULT_STALE_MINUTES, (camera.refreshMinutes ?? 0) * 3);
  const tz = o.timeZone ?? "America/Chicago";
  let r;
  try {
    r = await getBytes(camera.imageUrl, { ...o, accept: "image/jpeg, image/png, image/webp, image/*;q=0.8", maxBytes: MAX_IMAGE_BYTES });
  } catch (e) {
    return snapshotOnly(camera.imageTime, tz, now, `frame fetch failed: ${e?.message ?? e}`);
  }
  if (!r.ok) return snapshotOnly(camera.imageTime, tz, now, `HTTP ${r.status} fetching the frame`);
  const type = (r.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const mediaType = sniffImage(r.bytes) ?? null;
  if (!mediaType) return snapshotOnly(camera.imageTime, tz, now, `the frame is not an image (${type || "unknown type"})`);
  const lastModified = r.headers?.get?.("last-modified") ?? null;
  const frameTime = camera.imageTime ?? (lastModified && !Number.isNaN(Date.parse(lastModified)) ? new Date(Date.parse(lastModified)).toISOString() : null);
  const ageMinutes = frameTime ? Math.round((now() - Date.parse(frameTime)) / 60000) : null;
  const live = ageMinutes != null && ageMinutes <= staleMinutes && ageMinutes >= -10;
  const t = frameTime ? shortTime(frameTime, tz) : null;
  return {
    ok: true,
    live,
    label: live ? "LIVE" : t ? `Snapshot ${t}` : "Snapshot, time unknown",
    frameTime,
    frameTimeFrom: camera.imageTime ? "camera list" : lastModified ? "Last-Modified header" : null,
    ageMinutes,
    staleMinutes,
    bytes: r.bytes,
    mediaType,
    sha256: createHash("sha256").update(r.bytes).digest("hex"),
  };
}

function snapshotOnly(imageTime, tz, now, reason) {
  const t = imageTime ? shortTime(imageTime, tz) : null;
  return { ok: false, live: false, label: t ? `Snapshot ${t}` : "Snapshot, time unknown", frameTime: imageTime ?? null, ageMinutes: imageTime ? Math.round((now() - Date.parse(imageTime)) / 60000) : null, reason };
}

/**
 * What the `camera` overlay draws, from the server's own check (never from
 * presenter props): { show, credit, place, source, label, live, frameUrl, reasons }.
 * show is false unless the camera passed the gate, a frame came back and
 * there is a credit line to put on screen.
 */
export function cameraViewModel(check, probe, ids) {
  const reasons = [...(check?.reasons ?? [])];
  const credit = typeof check?.source?.attribution === "string" ? check.source.attribution.trim() : "";
  if (check?.ok && !credit) reasons.push("no attribution");
  if (check?.ok && probe && !probe.ok) reasons.push(probe.reason ?? "no frame");
  const show = !!check?.ok && !!credit && !!probe?.ok;
  if (!show) return { show: false, credit: null, place: null, source: null, label: null, live: false, frameUrl: null, reasons };
  const q = `sourceId=${encodeURIComponent(ids.sourceId)}&cameraId=${encodeURIComponent(ids.cameraId)}&v=${probe.sha256.slice(0, 12)}`;
  return {
    show: true,
    credit,
    place: check.camera.name,
    source: check.source.name,
    sourceId: check.source.id,
    cameraId: check.camera.id,
    verdict: check.source.verdict,
    termsUrl: check.source.termsUrl,
    label: probe.label,
    live: probe.live,
    frameTime: probe.frameTime,
    ageMinutes: probe.ageMinutes,
    frameUrl: `/api/cameras/frame?${q}`,
    reasons: [],
  };
}

/** /api/cameras/view: the gate plus a live probe, as the overlay's model. */
export async function cameraView(ids, o = {}) {
  const check = await onAirCheck(ids, o);
  const probe = check.ok ? await probeFrame(check.source, check.camera, o) : null;
  const vm = cameraViewModel(check, probe, ids);
  return { ok: vm.show, ...vm, auto: check.auto?.enabled ?? false };
}

/** /api/cameras/frame: the frame bytes, or null for a blocked source. */
export async function cameraFrame(ids, o = {}) {
  const check = await onAirCheck(ids, o);
  if (!check.ok) return { ok: false, reasons: check.reasons };
  const probe = await probeFrame(check.source, check.camera, o);
  if (!probe.ok) return { ok: false, reasons: [probe.reason] };
  return { ok: true, bytes: probe.bytes, mediaType: probe.mediaType, frameTime: probe.frameTime };
}

