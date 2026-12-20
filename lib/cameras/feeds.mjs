// Camera list adapters. A source in the cache says how to list its cameras
// with a `feed` object; these turn that feed into one camera shape:
// { id, name, lat, lon, imageUrl, videoUrl, imageTime, status }.
//
// feed.type:
//   usgs-nims  USGS NIMS camera list (https://api.waterdata.usgs.gov/nims/v0/cameras)
//   arcgis     an ArcGIS FeatureServer/MapServer layer URL (queried by distance)
//   geojson    a URL returning a GeoJSON FeatureCollection of Points
//   json       a URL returning JSON with an array of cameras (itemsPath) and lat/lon fields
//   single     one fixed camera: { camera: { id, name, lat, lon, imageUrl } }
// fields: dot paths into each item (geojson: into properties) for
//   id, name, lat, lon, image, video, time, status. imageTemplate may build the
//   image URL from fields, e.g. "{smallDir}{camId}_newest.jpg".

import { getJson, CameraError } from "./http.mjs";

export const FEED_TYPES = ["usgs-nims", "arcgis", "geojson", "json", "single"];
export const NIMS_URL = "https://api.waterdata.usgs.gov/nims/v0/cameras";
const LIST_TTL_MS = 5 * 60_000;

/** Read a dot path ("views.0.url") from an object. */
export function pathGet(obj, path) {
  if (path == null || path === "") return undefined;
  let cur = obj;
  for (const k of String(path).split(".")) {
    if (cur == null) return undefined;
    cur = cur[k];
  }
  return cur;
}

export function fillTemplate(tpl, obj) {
  let missing = false;
  const s = String(tpl).replace(/\{([^}]+)\}/g, (_, p) => {
    const v = pathGet(obj, p.trim());
    if (v == null || v === "") missing = true;
    return v == null ? "" : String(v);
  });
  return missing ? null : s;
}

const NIMS_TIME = /(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*[A-Z]{0,5}\s*\(UTC([+-])(\d{2}):?(\d{2})\)/i;

/** Parse a camera time: epoch ms or s, ISO 8601, or a "2026-12-19 9:00 PM CST (UTC-06:00)" style string. ISO string or null. */
export function parseCameraTime(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : v * 1000;
    return new Date(ms).toISOString();
  }
  const s = String(v).trim();
  if (/^\d{10,13}$/.test(s)) return parseCameraTime(Number(s));
  const m = s.match(NIMS_TIME);
  if (m) {
    let h = Number(m[4]);
    if (m[7]) {
      const pm = m[7].toUpperCase() === "PM";
      if (h === 12) h = pm ? 12 : 0;
      else if (pm) h += 12;
    }
    const off = (m[8] === "-" ? -1 : 1) * (Number(m[9]) * 60 + Number(m[10]));
    const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[5]), Number(m[6] ?? 0)) - off * 60_000;
    return new Date(utc).toISOString();
  }
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function num(v) {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function normalize(item, f, extra = {}) {
  const lat = num(extra.lat ?? pathGet(item, f.lat));
  const lon = num(extra.lon ?? pathGet(item, f.lon));
  const imageUrl = f.imageTemplate ? fillTemplate(f.imageTemplate, item) : pathGet(item, f.image) ?? null;
  const id = pathGet(item, f.id) ?? pathGet(item, f.name) ?? null;
  return {
    id: id == null ? null : String(id),
    name: String(pathGet(item, f.name) ?? id ?? "camera"),
    lat,
    lon,
    imageUrl: imageUrl ? String(imageUrl) : null,
    videoUrl: f.video ? (pathGet(item, f.video) ?? null) : null,
    imageTime: f.time ? parseCameraTime(pathGet(item, f.time)) : null,
    status: f.status ? (pathGet(item, f.status) ?? null) : null,
  };
}

/** Check a feed config before it is saved. Returns a list of problems (empty = fine). */
export function feedProblems(feed) {
  const p = [];
  if (!feed || typeof feed !== "object") return ["feed is required"];
  if (!FEED_TYPES.includes(feed.type)) p.push(`feed.type must be one of ${FEED_TYPES.join(", ")}`);
  if (feed.type === "single") {
    const c = feed.camera ?? {};
    if (num(c.lat) == null || num(c.lon) == null) p.push("single feed needs camera.lat and camera.lon");
    if (!c.imageUrl) p.push("single feed needs camera.imageUrl");
  } else if (feed.type !== "usgs-nims") {
    if (!feed.url) p.push("feed.url is required");
    const f = feed.fields ?? {};
    if (feed.type === "json" && (!f.lat || !f.lon)) p.push("json feed needs fields.lat and fields.lon");
    if (!f.image && !f.imageTemplate && !f.video) p.push("feed needs fields.image, fields.imageTemplate or fields.video");
    if (!f.name && !f.id) p.push("feed needs fields.name or fields.id");
  }
  return p;
}

const listCache = new Map(); // key -> { expires, cameras, fetchedAt }

/**
 * List the cameras of one feed, optionally near a point (ArcGIS is queried by distance).
 * @param {object} feed
 * @param {{ near?: { lat:number, lon:number, radiusMi:number }, fetch?: typeof fetch, env?: object, now?: () => number, noCache?: boolean }} [o]
 * @returns {Promise<{ cameras: object[], listUrl: string, fetchedAt: string }>}
 */
export async function listCameras(feed, o = {}) {
  const now = o.now ?? Date.now;
  const problems = feedProblems(feed);
  if (problems.length) throw new CameraError(`Bad feed: ${problems.join("; ")}`, { kind: "input" });
  const fetchedAt = new Date(now()).toISOString();

  if (feed.type === "single") {
    const c = feed.camera;
    return {
      listUrl: c.imageUrl,
      fetchedAt,
      cameras: [{ id: String(c.id ?? c.name ?? "camera"), name: String(c.name ?? c.id ?? "camera"), lat: num(c.lat), lon: num(c.lon), imageUrl: c.imageUrl, videoUrl: c.videoUrl ?? null, imageTime: null, status: null }],
    };
  }

  let url;
  if (feed.type === "usgs-nims") url = feed.url || NIMS_URL;
  else if (feed.type === "arcgis" && o.near) {
    const q = new URLSearchParams({
      where: feed.where || "1=1",
      geometry: `${o.near.lon},${o.near.lat}`,
      geometryType: "esriGeometryPoint",
      inSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      distance: String(o.near.radiusMi),
      units: "esriSRUnit_StatuteMile",
      outFields: "*",
      returnGeometry: "true",
      outSR: "4326",
      f: "json",
    });
    url = `${String(feed.url).replace(/\/+$/, "")}/query?${q}`;
  } else if (feed.type === "arcgis") {
    url = `${String(feed.url).replace(/\/+$/, "")}/query?where=${encodeURIComponent(feed.where || "1=1")}&outFields=*&returnGeometry=true&outSR=4326&resultRecordCount=2000&f=json`;
  } else url = feed.url;

  const key = url;
  const hit = !o.noCache && listCache.get(key);
  if (hit && hit.expires > now()) return { cameras: hit.cameras, listUrl: url, fetchedAt: hit.fetchedAt };

  const { data } = await getJson(url, o);
  const f = feed.fields ?? {};
  let cameras;
  if (feed.type === "usgs-nims") {
    if (!Array.isArray(data)) throw new CameraError("USGS NIMS list was not an array", { source: url, kind: "parse" });
    cameras = data
      .filter((c) => c && c.hideCam !== true)
      .map((c) => ({
        id: String(c.camId),
        name: String(c.camDesc || c.camName || c.camId),
        lat: num(c.lat),
        lon: num(c.lng),
        imageUrl: c.smallDir && c.camId ? `${c.smallDir}${c.camId}_newest.jpg` : null,
        videoUrl: null,
        imageTime: parseCameraTime(c.newestImageDT),
        status: null,
        refreshMinutes: num(c.ingest?.intr),
      }));
  } else if (feed.type === "arcgis") {
    if (data.error) throw new CameraError(`ArcGIS error: ${data.error.message ?? JSON.stringify(data.error)}`, { source: url, kind: "http" });
    cameras = (data.features ?? []).map((ft) => normalize(ft.attributes ?? {}, f, { lat: ft.geometry?.y ?? pathGet(ft.attributes, f.lat), lon: ft.geometry?.x ?? pathGet(ft.attributes, f.lon) }));
  } else if (feed.type === "geojson") {
    cameras = (data.features ?? []).map((ft) => {
      const pt = ft.geometry?.type === "Point" ? ft.geometry.coordinates : null;
      return normalize(ft.properties ?? {}, f, pt ? { lon: pt[0], lat: pt[1] } : {});
    });
  } else {
    const items = feed.itemsPath ? pathGet(data, feed.itemsPath) : data;
    if (!Array.isArray(items)) throw new CameraError(`No camera array at itemsPath "${feed.itemsPath ?? ""}"`, { source: url, kind: "parse" });
    cameras = items.map((it) => normalize(it, f));
  }
  cameras = cameras.filter((c) => c.lat != null && c.lon != null && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 && (c.imageUrl || c.videoUrl));
  cameras.forEach((c, i) => {
    if (!c.id) c.id = `${i}`;
  });
  listCache.set(key, { expires: now() + LIST_TTL_MS, cameras, fetchedAt });
  return { cameras, listUrl: url, fetchedAt };
}

export function clearListCache() {
  listCache.clear();
}

/** Hosts a feed's pictures come from (snapshot fetches are limited to these). */
export function feedImageHosts(feed, cameras = []) {
  const hosts = new Set(feed?.imageHosts ?? []);
  for (const c of cameras) {
    for (const u of [c.imageUrl, c.videoUrl]) {
      try {
        if (u) hosts.add(new URL(u).hostname.toLowerCase());
      } catch {
        /* skip */
      }
    }
  }
  return [...hosts];
}
