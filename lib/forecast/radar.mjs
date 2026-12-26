// Latest observed MRMS base reflectivity for the pre-recorded forecast.
//
// The radar picture is always a real, time-stamped MRMS frame fetched at render
// time from NOAA/NWS's public ArcGIS ImageServer (not a forecast product). The
// service exposes the exact valid time of each CONUS frame, so the frame is
// exported at that timestamp and labelled with that same time. There is no
// synthetic or fallback radar: if the service is unavailable the video plan
// drops the radar visual and records why.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const MRMS_IMAGE_SERVER =
  "https://mapservices.weather.noaa.gov/eventdriven/rest/services/radar/radar_base_reflectivity_time/ImageServer";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function mercatorToLonLat(x, y) {
  const R = 6378137;
  const lon = (Number(x) / R) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(Number(y) / R)) - Math.PI / 2) * (180 / Math.PI);
  return [lon, lat];
}

/** "MRMS Reflectivity · 23:12 UTC · Dec 26" from the frame's valid time. */
export function mrmsLabel(validMs) {
  const ms = Number(validMs);
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    month: "short",
    day: "numeric",
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  const time = `${get("hour")}:${get("minute")}`;
  const day = `${get("month")} ${get("day")}`;
  return `MRMS Reflectivity \u00b7 ${time} UTC \u00b7 ${day}`;
}

function collectRings(geometry) {
  const points = [];
  const stack = [geometry?.rings ?? geometry];
  while (stack.length) {
    const node = stack.pop();
    if (!Array.isArray(node)) continue;
    if (node.length >= 2 && typeof node[0] === "number" && typeof node[1] === "number") {
      points.push(node);
      continue;
    }
    for (const child of node) stack.push(child);
  }
  return points;
}

function buildQueryUrl() {
  const q = new URLSearchParams({
    f: "json",
    where: "idp_subset='CONUS'",
    orderByFields: "idp_validtime DESC",
    resultRecordCount: "1",
    outFields: "idp_subset,idp_validtime,idp_filedate,idp_ingestdate",
    returnGeometry: "true",
    outSR: "3857",
    geometryPrecision: "1",
  });
  return `${MRMS_IMAGE_SERVER}/query?${q.toString()}`;
}

function buildExportUrl(bbox, size, validMs) {
  const q = new URLSearchParams({
    f: "image",
    bbox: bbox.join(","),
    bboxSR: "3857",
    imageSR: "3857",
    size: `${size[0]},${size[1]}`,
    format: "png32",
    transparent: "true",
    time: String(validMs),
  });
  return `${MRMS_IMAGE_SERVER}/exportImage?${q.toString()}`;
}

async function writeRadarMeta(outDir, meta) {
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "radar.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

/**
 * Fetch the latest real CONUS MRMS frame at render time and save it under
 * <outDir>/radar/latest.png. Never throws: returns { ok: false, error } and
 * writes radar.json so the caller can record the dropped visual.
 */
export async function fetchLatestMrms({
  outDir = null,
  date = null,
  fetchImpl = fetch,
  nowMs = Date.now(),
  log = () => {},
  timeoutMs = 60_000,
} = {}) {
  const fetchedAt = new Date(nowMs).toISOString();
  let validMs = null;
  try {
    const queryUrl = buildQueryUrl();
    const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
    const qres = await fetchImpl(queryUrl, { signal, headers: { accept: "application/json" } });
    if (!qres?.ok) throw new Error(`MRMS query HTTP ${qres?.status ?? "error"}`);
    const body = await qres.json();
    const feature = body?.features?.[0];
    if (!feature?.attributes) throw new Error("MRMS query returned no CONUS frame");
    validMs = Number(feature.attributes.idp_validtime);
    if (!Number.isFinite(validMs)) throw new Error("MRMS frame has no idp_validtime");
    const points = collectRings(feature.geometry);
    if (points.length < 2) throw new Error("MRMS frame has no geometry");
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of points) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    const bbox = [minX, minY, maxX, maxY];
    const w = 2200;
    const h = Math.max(1, Math.round((w * (maxY - minY)) / (maxX - minX)));
    const size = [w, h];
    const exportUrl = buildExportUrl(bbox, size, validMs);

    const ires = await fetchImpl(exportUrl, {
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
      headers: { accept: "image/png" },
    });
    if (!ires?.ok) throw new Error(`MRMS export HTTP ${ires?.status ?? "error"}`);
    const bytes = Buffer.from(await ires.arrayBuffer());
    if (bytes.length < 1000 || !bytes.subarray(0, 8).equals(PNG_SIG)) {
      throw new Error("MRMS export did not return a PNG frame");
    }

    const [west, north] = mercatorToLonLat(minX, maxY);
    const [east, south] = mercatorToLonLat(maxX, minY);
    const coords = [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ];
    const label = mrmsLabel(validMs);
    const meta = {
      ok: true,
      observed: true,
      forecast: false,
      provider: "NOAA/NWS MRMS",
      product: "MRMS Base Reflectivity",
      field: "idp_validtime",
      sourceUrl: MRMS_IMAGE_SERVER,
      queryUrl,
      validTime: new Date(validMs).toISOString(),
      validMs,
      filedate: Number(feature.attributes.idp_filedate) || null,
      ingestdate: Number(feature.attributes.idp_ingestdate) || null,
      fetchedAt,
      label,
      image: date ? `/forecast/${encodeURIComponent(date)}/radar/latest.png` : null,
      file: "radar/latest.png",
      bytes: bytes.length,
      size,
      bbox3857: bbox,
      bounds: [west, south, east, north],
      coords,
    };
    if (outDir) {
      await mkdir(path.join(outDir, "radar"), { recursive: true });
      await writeFile(path.join(outDir, "radar", "latest.png"), bytes);
      await writeRadarMeta(outDir, meta);
    }
    log(`latest MRMS ${meta.label} (valid ${meta.validTime})`);
    return meta;
  } catch (e) {
    const error = String(e?.message ?? e);
    const meta = {
      ok: false,
      observed: true,
      forecast: false,
      provider: "NOAA/NWS MRMS",
      product: "MRMS Base Reflectivity",
      field: "idp_validtime",
      sourceUrl: MRMS_IMAGE_SERVER,
      validTime: Number.isFinite(validMs) ? new Date(validMs).toISOString() : null,
      fetchedAt,
      error,
    };
    try {
      await writeRadarMeta(outDir, meta);
    } catch {
      /* fail-soft: the metadata write must not hide the fetch failure */
    }
    log(`MRMS unavailable at render time: ${error}`);
    return meta;
  }
}
