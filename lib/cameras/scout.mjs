// camera-scout's tool bodies: cameras near a storm, a camera's current frame,
// the recommendation to the show runner, and the web search for new sources.
// Every camera returned here comes from a usable source (cache.mjs).

import { createHash } from "node:crypto";
import { loadCache, usableSources, usability, findSource, defaultCachePath, USABLE_VERDICTS } from "./cache.mjs";
import { listCameras } from "./feeds.mjs";
import { distanceMi, bearingDeg, compass, polygonCentroid, polygonReachMi } from "./geo.mjs";
import { containsPoint } from "../weather/geo.mjs";
import { getBytes, getJson, CameraError, MAX_IMAGE_BYTES } from "./http.mjs";
import { recheckTerms, sourceUsableNow, autoState } from "./auto.mjs";

export const DEFAULT_STALE_MINUTES = 30;
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

/** The storm centre and polygon from lat/lon or an NWS alert id. */
export async function resolveStorm(input, o = {}) {
  if (input.alertId) {
    const raw = String(input.alertId).trim();
    const url = raw.startsWith("https://api.weather.gov/alerts/") ? raw : `https://api.weather.gov/alerts/${encodeURIComponent(raw)}`;
    const { data } = await getJson(url, o);
    const geom = data.geometry ?? null;
    if (!geom) throw new CameraError(`Alert ${raw} has no polygon (zone-based). Pass lat and lon instead.`, { source: url, kind: "input" });
    const c = polygonCentroid(geom);
    return { lat: c.lat, lon: c.lon, polygon: geom, alert: { id: data.properties?.id ?? raw, event: data.properties?.event ?? null, areaDesc: data.properties?.areaDesc ?? null, source: url }, reachMi: polygonReachMi(geom, c.lat, c.lon) };
  }
  if (input.polygon) {
    const c = polygonCentroid(input.polygon);
    if (!c) throw new CameraError("polygon has no coordinates", { kind: "input" });
    return { lat: c.lat, lon: c.lon, polygon: input.polygon, alert: null, reachMi: polygonReachMi(input.polygon, c.lat, c.lon) };
  }
  if (typeof input.lat === "number" && typeof input.lon === "number") return { lat: input.lat, lon: input.lon, polygon: null, alert: null, reachMi: 0 };
  throw new CameraError("Give lat and lon, an NWS alertId, or a polygon.", { kind: "input" });
}

function cameraHealth(cam, nowMs, staleMinutes) {
  const flags = [];
  const status = cam.status == null ? "" : String(cam.status);
  if (/offline|disabled|inactive|out of service|unavailable|false/i.test(status)) flags.push("offline");
  let ageMinutes = null;
  if (cam.imageTime) {
    ageMinutes = Math.round((nowMs - Date.parse(cam.imageTime)) / 60000);
    if (ageMinutes > staleMinutes) flags.push("stale");
    if (ageMinutes < -10) flags.push("time-in-future");
  } else flags.push("image-time-unknown");
  return { ageMinutes, flags, live: !flags.includes("offline") && !flags.includes("stale") };
}

/**
 * cameras_near: cameras from usable sources within radiusMi of the storm.
 * @param {{ lat?: number, lon?: number, alertId?: string, polygon?: object, radiusMi?: number, limit?: number, includeStale?: boolean }} input
 * @param {{ cachePath?: string, fetch?: typeof fetch, env?: object, now?: () => number }} [o]
 */
export async function camerasNear(input, o = {}) {
  const now = o.now ?? Date.now;
  const storm = await resolveStorm(input, o);
  const radiusMi = Math.min(Math.max(input.radiusMi ?? 25, 1), 150);
  const searchMi = radiusMi + (storm.reachMi ?? 0);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const cachePath = o.cachePath ?? defaultCachePath(o.env);
  // Offered cameras: re-check each usable source's terms first (at most hourly per source).
  const recheckErrors = {};
  for (const s of (loadCache(cachePath).sources ?? []).filter((x) => USABLE_VERDICTS.includes(x.verdict))) {
    const r = await recheckTerms(s.id, { ...o, cachePath });
    if (r.error) recheckErrors[s.id] = r.error;
  }
  const cache = loadCache(cachePath);
  const usable = usableSources(cache, { now: now(), env: o.env }).filter((s) => !recheckErrors[s.id]);
  const refused = (cache.sources ?? []).filter((s) => !usable.includes(s)).map((s) => ({ id: s.id, verdict: s.verdict, why: [...usability(s, { now: now(), env: o.env }).reasons, ...(recheckErrors[s.id] ? [recheckErrors[s.id]] : [])] }));

  const out = [];
  const sourceErrors = [];
  for (const s of usable) {
    try {
      const { cameras, fetchedAt, listUrl } = await listCameras(s.feed, { ...o, near: { lat: storm.lat, lon: storm.lon, radiusMi: searchMi } });
      for (const cam of cameras) {
        const d = distanceMi(storm.lat, storm.lon, cam.lat, cam.lon);
        const inside = storm.polygon ? containsPoint(storm.polygon, cam.lon, cam.lat) : null;
        if (d > searchMi && !inside) continue;
        const staleMinutes = s.feed?.staleAfterMinutes ?? Math.max(DEFAULT_STALE_MINUTES, (cam.refreshMinutes ?? 0) * 3);
        const h = cameraHealth(cam, now(), staleMinutes);
        const b = bearingDeg(storm.lat, storm.lon, cam.lat, cam.lon);
        out.push({
          sourceId: s.id,
          source: s.name,
          cameraId: cam.id,
          name: cam.name,
          lat: cam.lat,
          lon: cam.lon,
          distanceMi: round(d),
          bearingFromStormDeg: Math.round(b),
          bearingFromStorm: compass(b),
          insideAlertPolygon: inside,
          imageUrl: cam.imageUrl,
          videoUrl: cam.videoUrl,
          lastImageTime: cam.imageTime,
          ageMinutes: h.ageMinutes,
          flags: h.flags,
          live: h.live,
          attribution: s.attribution,
          verdict: s.verdict,
          termsUrl: s.termsUrl,
          termsCheckedAt: s.checkedAt,
          listFetchedAt: fetchedAt,
          listUrl,
        });
      }
    } catch (e) {
      sourceErrors.push({ sourceId: s.id, error: e?.message ?? String(e) });
    }
  }
  const filtered = input.includeStale ? out : out.filter((c) => !c.flags.includes("offline"));
  filtered.sort((a, b) => Number(b.live) - Number(a.live) || Number(!!b.insideAlertPolygon) - Number(!!a.insideAlertPolygon) || a.distanceMi - b.distanceMi);
  return {
    ok: true,
    storm: { lat: round(storm.lat, 4), lon: round(storm.lon, 4), alert: storm.alert, radiusMi, searchedMi: round(searchMi) },
    checkedAt: new Date(now()).toISOString(),
    usableSources: usable.map((s) => s.id),
    refusedSources: refused,
    sourceErrors,
    count: Math.min(filtered.length, limit),
    totalFound: filtered.length,
    cameras: filtered.slice(0, limit),
    note: usable.length ? "Only cameras from sources with a verified licence are listed. Bearing is from the storm centre to the camera." : "No usable sources in the cache yet: find cameras with camera_search, read their terms with camera_check_terms and record them with camera_record_source.",
  };
}

/** Find one camera of a usable source by id (the image URL never comes from the model). */
export async function findCamera({ sourceId, cameraId }, o = {}) {
  const cache = loadCache(o.cachePath ?? defaultCachePath(o.env));
  if (!findSource(cache, { id: sourceId })) throw new CameraError(`No cached source "${sourceId}".`, { kind: "input" });
  // Terms re-checked (at most hourly per source) before a camera is offered.
  const u = await sourceUsableNow(sourceId, { ...o, cachePath: o.cachePath ?? defaultCachePath(o.env) });
  if (!u.usable) throw new CameraError(`Source "${sourceId}" is not usable: ${u.reasons.join("; ")}.`, { kind: "refused" });
  const s = u.source;
  const { cameras } = await listCameras(s.feed, o);
  const cam = cameras.find((c) => c.id === String(cameraId));
  if (!cam) throw new CameraError(`Camera "${cameraId}" is not in ${sourceId}'s current list.`, { kind: "input" });
  return { source: s, camera: cam };
}

const lastFrames = new Map(); // imageUrl -> sha256 of the previous fetch

/**
 * camera_snapshot: the current frame of a camera from a usable source.
 * Returns metadata and the image bytes (base64) for the vision model.
 */
export async function cameraSnapshot({ sourceId, cameraId }, o = {}) {
  const now = o.now ?? Date.now;
  const { source, camera } = await findCamera({ sourceId, cameraId }, o);
  if (!camera.imageUrl) throw new CameraError("This camera publishes video only; no still image to look at.", { kind: "input" });
  const r = await getBytes(camera.imageUrl, { ...o, accept: "image/jpeg, image/png, image/webp, image/*;q=0.8", maxBytes: MAX_IMAGE_BYTES });
  if (!r.ok) throw new CameraError(`HTTP ${r.status} fetching the frame`, { source: camera.imageUrl, status: r.status, kind: "http" });
  const type = (r.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const mediaType = sniffImage(r.bytes) ?? (type.startsWith("image/") ? type : null);
  if (!mediaType) throw new CameraError(`The frame is not an image (${type || "unknown type"})`, { source: camera.imageUrl, kind: "type" });
  const sha = createHash("sha256").update(r.bytes).digest("hex");
  const prev = lastFrames.get(camera.imageUrl);
  lastFrames.set(camera.imageUrl, sha);
  const lastModified = r.headers?.get?.("last-modified") ?? null;
  const frameTime = camera.imageTime ?? (lastModified ? new Date(Date.parse(lastModified)).toISOString() : null);
  return {
    ok: true,
    sourceId: source.id,
    source: source.name,
    cameraId: camera.id,
    name: camera.name,
    imageUrl: camera.imageUrl,
    fetchedAt: new Date(now()).toISOString(),
    frameTime,
    frameTimeFrom: camera.imageTime ? "camera list" : lastModified ? "Last-Modified header" : null,
    ageMinutes: frameTime ? Math.round((now() - Date.parse(frameTime)) / 60000) : null,
    sameAsPreviousFetch: prev ? prev === sha : null,
    bytes: r.bytes.byteLength,
    mediaType,
    attribution: source.attribution,
    termsUrl: source.termsUrl,
    base64: Buffer.from(r.bytes).toString("base64"),
  };
}

export function sniffImage(b) {
  if (!b || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

/**
 * camera_recommend: re-check every camera against the cache, attach the
 * cached attribution, and post a short ranked list to the show runner for the
 * presenter on air. Never puts anything on air.
 * @param {{ cameras: Array<{ sourceId: string, cameraId: string, why: string, frameTime?: string, shows?: string }>, stormNote?: string }} input
 */
export async function cameraRecommend(input, o = {}) {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const items = [];
  const refused = [];
  for (const [i, c] of (input.cameras ?? []).slice(0, 5).entries()) {
    try {
      const { source, camera } = await findCamera(c, o);
      const staleMinutes = source.feed?.staleAfterMinutes ?? Math.max(DEFAULT_STALE_MINUTES, (camera.refreshMinutes ?? 0) * 3);
      const health = cameraHealth(camera, now(), staleMinutes);
      items.push({
        flags: health.flags,
        ageMinutes: health.ageMinutes,
        rank: i + 1,
        name: camera.name,
        sourceId: source.id,
        cameraId: camera.id,
        source: source.name,
        attribution: source.attribution,
        licence: source.verdict,
        termsUrl: source.termsUrl,
        imageUrl: camera.imageUrl,
        videoUrl: camera.videoUrl,
        frameTime: c.frameTime ?? camera.imageTime ?? null,
        shows: c.shows ? String(c.shows).slice(0, 200) : null,
        why: String(c.why ?? "").slice(0, 240),
      });
    } catch (e) {
      refused.push({ sourceId: c.sourceId, cameraId: c.cameraId, error: e?.message ?? String(e) });
    }
  }
  if (!items.length) return { ok: false, status: 400, error: "No camera passed the licence check, so nothing was sent.", refused };

  const auto = autoState({ ...o, env });
  const lines = [
    auto.enabled
      ? "Camera suggestions from camera-scout (licence-checked public cameras). You may put one on air yourself: overlay_stage the camera overlay with only its sourceId and cameraId, then overlay_take. The credit and place are added from the licence check; you never type them."
      : "Camera suggestions from camera-scout (licence-checked public cameras). Camera auto-approval is OFF: nothing is on air until the operator puts it there.",
    ...(input.stormNote ? [`Storm: ${String(input.stormNote).slice(0, 200)}`] : []),
    ...items.map(
      (it) =>
        `${it.rank}. ${it.name} (${it.source}; sourceId ${it.sourceId}, cameraId ${it.cameraId}). Credit on screen: "${it.attribution}". Frame time: ${it.frameTime ?? "unknown"}${it.flags.includes("stale") ? ` (STALE: newest frame ${it.ageMinutes} min old)` : ""}${it.flags.includes("offline") ? " (OFFLINE)" : ""}.${it.shows ? ` Shows: ${it.shows}.` : ""} Why: ${it.why} Image: ${it.imageUrl ?? it.videoUrl}`,
    ),
  ];
  const text = lines.join("\n").slice(0, 4000);

  const key = env.AGENT_API_KEY || "";
  const runnerUrl = env.SHOW_RUNNER_URL || `http://127.0.0.1:${env.SHOW_RUNNER_PORT || 3003}`;
  if (!key) return { ok: false, status: 503, error: "Recommendations are not configured (AGENT_API_KEY not set).", text, items, refused };
  const fetchImpl = o.fetch ?? globalThis.fetch;
  let presenter = "cheif";
  try {
    const st = await fetchImpl(`${runnerUrl}/status`, { headers: { authorization: `Bearer ${key}` } });
    const j = await st.json().catch(() => ({}));
    if (j?.onAir === "gale" || j?.onAir === "cheif") presenter = j.onAir;
  } catch {
    return { ok: false, status: 502, error: "Show runner unreachable (is npm run dev running?)", text, items, refused };
  }
  try {
    const res = await fetchImpl(`${runnerUrl}/brief`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      // The ids (and the vision note with the frame time it describes) go along, so the runner can ask the
      // hub to put these cameras in the camera cut queue; the hub re-checks each one itself.
      body: JSON.stringify({
        from: "camera-scout",
        presenter,
        text,
        priority: "queued",
        cameras: items.map((it) => ({ sourceId: it.sourceId, cameraId: it.cameraId, ...(it.shows ? { shows: it.shows } : {}), ...(it.frameTime ? { frameTime: String(it.frameTime) } : {}) })),
        ...(typeof input.alertId === "string" && input.alertId ? { alertId: input.alertId.slice(0, 200) } : {}),
      }),
    });
    const j = await res.json().catch(() => ({}));
    return { ...j, ok: res.ok && j.ok === true, status: res.status, presenter, sentAt: new Date(now()).toISOString(), text, items, refused };
  } catch {
    return { ok: false, status: 502, error: "Show runner unreachable (is npm run dev running?)", text, items, refused };
  }
}

/**
 * camera_search: web search for public cameras (Tavily Search API,
 * TAVILY_API_KEY). Results are leads only: nothing found here is usable
 * until its terms are read and recorded.
 */
export const TAVILY_URL = "https://api.tavily.com/search";

export function tavilyBody(query, count) {
  return { query, max_results: Math.min(Math.max(Number(count) || 10, 1), 20), topic: "general", country: "united states" };
}

export async function cameraSearch(input, o = {}) {
  const env = o.env ?? process.env;
  const key = (env.TAVILY_API_KEY || "").trim();
  const queries = (input.queries?.length ? input.queries : [input.query]).filter(Boolean).slice(0, 4);
  if (!queries.length) throw new CameraError("query or queries is required", { kind: "input" });
  if (!key) {
    return { ok: false, error: "Web search is not configured: set TAVILY_API_KEY in .env (Tavily Search API). camera_check_terms, camera_probe_feed and the cache still work with URLs you already know.", queries };
  }
  const fetchImpl = o.fetch ?? globalThis.fetch;
  const results = [];
  const cache = loadCache(o.cachePath ?? defaultCachePath(env));
  for (const q of queries) {
    let res;
    try {
      res = await fetchImpl(TAVILY_URL, {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(tavilyBody(q, input.count)),
      });
    } catch (e) {
      results.push({ query: q, error: `Tavily Search unreachable: ${e?.message ?? e}` });
      continue;
    }
    if (!res.ok) {
      results.push({ query: q, error: `HTTP ${res.status} from Tavily Search` });
      continue;
    }
    const j = await res.json().catch(() => ({}));
    for (const r of j.results ?? []) {
      if (!r?.url) continue;
      const known = findSource(cache, { url: r.url });
      results.push({
        query: q,
        title: String(r.title ?? ""),
        url: r.url,
        snippet: String(r.content ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 300),
        cachedSource: known ? { id: known.id, verdict: known.verdict, usable: usability(known, { env }).usable } : null,
      });
    }
  }
  return { ok: true, note: "Leads only. A camera is usable only after camera_check_terms and camera_record_source.", results };
}
