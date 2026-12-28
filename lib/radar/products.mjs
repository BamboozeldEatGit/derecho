// Derecho weather products: the radar views beyond the MRMS composite
// (single-site NEXRAD velocity / SRV / CC / reflectivity, MRMS extras, GOES
// satellite, HRRR / GFS / ECMWF model forecasts). One catalogue
// (lib/radar/products.json) shared with the ingester (radar/ingester/products.py).
//
// Pure: ids and aliases, the nearest radar to a target, range and daylight
// checks, what the map should show for a product, the legend, the credit and
// the on-screen label (local time with its zone; a model is always labelled
// "Model forecast" with its run and valid time), staleness, and what
// on_air_state reports (requested vs shown, and any fallback to the composite).
// Nothing here invents a value: every number on screen comes from a frame.

import CATALOGUE from "./products.json" with { type: "json" };
import SITES_JSON from "./nexrad-sites.json" with { type: "json" };
import PALETTE from "./palette.json" with { type: "json" };

/** @type {Record<string, any>} */
export const PRODUCTS = CATALOGUE.products;
export const SCALES = CATALOGUE.scales;
export const SOURCES = CATALOGUE.sources;
export const ALIASES = CATALOGUE.aliases;
export const COMPOSITE = "composite";
export const PRODUCT_IDS = Object.keys(PRODUCTS);
/** How long a chosen product stays on air before the radar goes back to the composite (a product is for a moment, not the whole show). */
export const PRODUCT_HOLD_MS = 180_000;

export const SITES = SITES_JSON.sites.map(([id, name, state, lat, lon]) => ({ id, name, state, lat, lon }));
const SITE_BY_ID = new Map(SITES.map((s) => [s.id, s]));

const r4 = (v) => Math.round(v * 1e4) / 1e4;

/** "velocity", "SRV", "nexrad-cc", "hrrr-temperature" ... -> a product id, or an error naming the choices. */
export function parseProduct(raw) {
  const s = String(raw ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (!s) return { ok: false, error: "No product named." };
  const id = PRODUCTS[s] ? s : ALIASES[s] ?? null;
  if (!id || !PRODUCTS[id]) return { ok: false, error: `"${raw}" is not a radar product. Products: ${PRODUCT_IDS.join(", ")} (short names: velocity, srv, cc, rotation, hail, echo-tops, vil, lightning, rain-1h, rain-24h, rain-72h, ir, visible, water-vapor).` };
  return { ok: true, id };
}

export function productInfo(id) {
  const p = PRODUCTS[id];
  if (!p) return null;
  return { id, ...p, credit: p.credit ?? SOURCES[p.source]?.credit ?? null, licence: SOURCES[p.source]?.licence ?? null };
}

export function siteById(id) {
  return SITE_BY_ID.get(String(id ?? "").trim().toUpperCase()) ?? null;
}

/** Great-circle distance in km. */
export function kmBetween(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The WSR-88D nearest a point: { site, km }. */
export function nearestSite(lon, lat) {
  let best = null;
  let bestKm = Infinity;
  for (const s of SITES) {
    const d = kmBetween(lat, lon, s.lat, s.lon);
    if (d < bestKm) {
      best = s;
      bestKm = d;
    }
  }
  return best ? { site: best, km: Math.round(bestKm) } : null;
}

/** The point a target is about: a place's point, else the middle of its box. */
export function targetPoint(t) {
  if (!t) return null;
  if (Array.isArray(t.point) && t.point.length === 2) return t.point;
  const b = t.bounds;
  if (Array.isArray(b) && b.length === 4) return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  return null;
}

/** The map box a single-site product covers: its range around the radar. */
export function siteBounds(site, rangeKm) {
  const dlat = (rangeKm / 6371) * (180 / Math.PI);
  const dlon = dlat / Math.max(0.2, Math.cos((site.lat * Math.PI) / 180));
  return [r4(site.lon - dlon), r4(site.lat - dlat), r4(site.lon + dlon), r4(site.lat + dlat)];
}

/** Approximate solar elevation in degrees (NOAA's simple formula, about a degree). */
export function solarElevation(lat, lon, ms) {
  const d = new Date(ms);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const doy = Math.floor((ms - start) / 86_400_000) + 1;
  const g = ((2 * Math.PI) / 365) * (doy - 1 + (d.getUTCHours() - 12) / 24);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const tst = d.getUTCHours() * 60 + d.getUTCMinutes() + eqt + 4 * lon;
  const ha = ((tst / 4 - 180) * Math.PI) / 180;
  const la = (lat * Math.PI) / 180;
  const cz = Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha);
  return 90 - (Math.acos(Math.max(-1, Math.min(1, cz))) * 180) / Math.PI;
}

/**
 * Resolve a product choice against the map target it goes with.
 * @param {{ product?: string, site?: string | null, hour?: number | null }} req
 * @param {{ target?: any, fallbackTarget?: any, nowMs?: number }} ctx target: the resolved map target (null = the scene default); fallbackTarget: the most severe warning, for "auto"
 * @returns {{ ok: true, product: null | { id: string, kind: string, label: string, site?: string, siteName?: string, siteAuto?: boolean, siteKm?: number, hour?: number | null, model?: string, viewBounds?: number[] | null } } | { ok: false, error: string }}
 */
export function resolveProduct(req, ctx = {}) {
  if (req?.product == null || req.product === "") return { ok: true, product: undefined };
  const p = parseProduct(req.product);
  if (!p.ok) return p;
  if (p.id === COMPOSITE) return { ok: true, product: null };
  const info = PRODUCTS[p.id];
  const out = { id: p.id, kind: info.kind, label: info.label };
  const point = targetPoint(ctx.target) ?? targetPoint(ctx.fallbackTarget);
  if (info.kind === "nexrad") {
    let site = null;
    if (req.site) {
      site = siteById(req.site) ?? siteById(`K${String(req.site).trim().toUpperCase()}`);
      if (!site) return { ok: false, error: `${req.site} is not a WSR-88D radar (four letters, like KTLX). Leave site out to use the radar nearest what you are showing.` };
      out.siteAuto = false;
    } else {
      if (!point) return { ok: false, error: `${info.short} is one radar's view: name a warning, place, county or state with it so the nearest radar can be picked (or give site, like KTLX).` };
      site = nearestSite(point[0], point[1]).site;
      out.siteAuto = true;
    }
    const km = point ? Math.round(kmBetween(point[1], point[0], site.lat, site.lon)) : 0;
    const reach = info.rangeKm ?? 230;
    if (point && km > reach * 0.92) return { ok: false, error: `${site.id} (${site.name}, ${site.state}) is ${km} km from that; its ${info.short.toLowerCase()} reaches ${reach} km. Use the composite or another radar.` };
    Object.assign(out, { site: site.id, siteName: `${site.name}, ${site.state}`, siteKm: km });
    // A national or regional view, or none: the map goes to the radar's own coverage.
    const tb = ctx.target?.bounds;
    out.viewBounds = !tb || tb[2] - tb[0] > 9 ? siteBounds(site, Math.min(reach, 230)) : null;
  }
  if (info.kind === "goes" && info.daytimeOnly) {
    const pt = point ?? [-95, 37];
    const elev = solarElevation(pt[1], pt[0], ctx.nowMs ?? Date.now());
    if (elev < 8) return { ok: false, error: "Visible satellite needs daylight and the sun is down there; use goes-ir (infrared) instead." };
  }
  if (info.kind === "goes") out.lon = point ? r4(point[0]) : null;
  if (info.kind === "model") {
    out.model = info.model;
    if (req.hour != null && req.hour !== "") {
      const h = Number(req.hour);
      if (!info.hours.includes(h)) return { ok: false, error: `${info.model} ${info.short.toLowerCase()} has forecast hours ${info.hours.join(", ")}; leave hour out to loop them all.` };
      out.hour = h;
    } else out.hour = null;
  }
  return { ok: true, product: out };
}

/**
 * The ingester URL for a product's frames.
 * @param {string} base
 * @param {any} product
 * @param {{ at?: number | null }} [o]
 */
export function productFramesUrl(base, product, { at = null } = {}) {
  if (!product?.id || product.id === COMPOSITE) return null;
  const q = new URLSearchParams({ product: product.id });
  if (product.site) q.set("site", product.site);
  if (product.lon != null) q.set("lon", String(product.lon));
  if (at != null) q.set("at", new Date(at).toISOString());
  return `${base}/radar/product.json?${q}`;
}

/** The legend strip: colour stops with the two end words. */
export function productLegend(id) {
  const info = PRODUCTS[id];
  if (!info) return null;
  const sc = SCALES[info.scale];
  if (!sc) return null;
  let stops;
  if (info.scale === "reflectivity") stops = PALETTE.levels.map((l) => PALETTE.colours[l]);
  else if (info.scale === "isobars") stops = [];
  else stops = [...(sc.grey ? [sc.grey[0][1], sc.grey[1][1]] : []), ...(sc.steps ?? []).map((s) => s[1])];
  const words = sc.legend ?? [];
  return { units: sc.units ?? "", name: sc.name ?? info.label, ends: words.length > 2 ? [words[0], words[words.length - 1]] : words, stops, line: sc.line ?? null };
}

/**
 * The credit for the bottom-right credit line ("Radar: NOAA NWS NEXRAD Level III KTLX").
 * @param {string} id
 * @param {any} [meta]
 */
export function productCredit(id, meta = null) {
  const info = PRODUCTS[id];
  if (!info || id === COMPOSITE) return "Radar: NOAA MRMS";
  const credit = info.credit ?? SOURCES[info.source]?.credit ?? "";
  if (info.kind === "nexrad") return `Radar: ${credit}${meta?.site ? ` ${meta.site}` : ""}`;
  if (info.kind === "mrms") return `Radar: ${credit}`;
  if (info.kind === "goes") return `Satellite: ${meta?.satellite ? `NOAA ${meta.satellite}` : credit}`;
  if (info.source === "ecmwf") return "Model: ECMWF (CC BY 4.0)";
  return `Model: ${credit}`;
}

function clock(ms, timeZone, { day = false } = {}) {
  const parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short", ...(day ? { weekday: "short" } : {}), ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  const wd = day ? `${get("weekday")} ` : "";
  return `${wd}${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()} ${get("timeZoneName")}`;
}

/**
 * What the bottom-left label says for a product frame (in the view's zone).
 * @returns {{ kicker: string | null, text: string, model: boolean } | null}
 */
export function productLabel(id, frame, meta, timeZone) {
  const info = PRODUCTS[id];
  if (!info || !frame?.validTimeUtc) return null;
  const vt = Date.parse(frame.validTimeUtc);
  if (Number.isNaN(vt)) return null;
  if (info.kind === "model") {
    const run = Date.parse(frame.runUtc ?? meta?.runUtc ?? "");
    if (Number.isNaN(run)) return null;
    const fh = frame.forecastHour ?? Math.round((vt - run) / 3_600_000);
    return { kicker: "Model forecast", text: `${info.model} ${info.short.toLowerCase()} · Run ${clock(run, timeZone, { day: true })} · Valid ${clock(vt, timeZone, { day: true })} (+${fh} h)`, model: true };
  }
  if (info.kind === "nexrad") {
    const site = frame.site ?? meta?.site ?? "";
    const el = frame.elevationDeg ?? meta?.elevationDeg;
    return { kicker: null, text: `${site} ${info.short.toLowerCase()}${el != null ? ` ${el}°` : ""} · ${clock(vt, timeZone)}`, model: false };
  }
  if (info.kind === "goes") return { kicker: null, text: `${meta?.satellite ?? "GOES"} ${info.short.toLowerCase()} · ${clock(vt, timeZone)}`, model: false };
  return { kicker: null, text: `${info.short} · ${clock(vt, timeZone)}`, model: false };
}

/** Age limits by kind (seconds): delayed shows a chip, too old falls back to the composite. */
export function productStaleness(id, ageSeconds) {
  const info = PRODUCTS[id];
  if (!info || ageSeconds == null || !Number.isFinite(ageSeconds)) return "none";
  if (info.kind === "model") return "normal"; // valid times are ahead; the run's age is checked by the ingester's pick
  const qpe = /QPE/.test(info.mrms ?? "");
  const [delayed, tooOld] = info.kind === "nexrad" ? [20 * 60, 45 * 60] : info.kind === "goes" ? [30 * 60, 75 * 60] : qpe ? [150 * 60, 300 * 60] : [10 * 60, 40 * 60];
  if (ageSeconds > tooOld) return "hidden";
  if (ageSeconds > delayed) return "delayed";
  return "normal";
}

/**
 * Which picture the overlay shows for a product request and the ingester's answer:
 * the product, or the composite with the reason (never a blank map).
 * @param {any} requested the hub's product (null: composite)
 * @param {{ status?: string, frames?: any[], error?: string, meta?: any } | null} answer
 * @param {number | null} ageSeconds of the product's newest frame
 */
export function productShown(requested, answer, ageSeconds) {
  if (!requested) return { shown: COMPOSITE, fallback: null };
  if (!answer) return { shown: COMPOSITE, fallback: "loading" };
  if (answer.status === "loading") return { shown: COMPOSITE, fallback: "loading" };
  if (answer.status !== "ok") return { shown: COMPOSITE, fallback: `failed: ${answer.error ?? "no data"}` };
  if (!answer.frames?.length) return { shown: COMPOSITE, fallback: "failed: no frames" };
  if (productStaleness(requested.id, ageSeconds) === "hidden") return { shown: COMPOSITE, fallback: `failed: newest ${requested.id} frame is ${Math.round(ageSeconds / 60)} min old` };
  return { shown: requested.id, fallback: null };
}

/** Frames to play for a product: all of them (models: the forecast hours in order), or the one hour asked for. */
export function productFrames(requested, frames) {
  const list = [...(frames ?? [])].filter((f) => f && f.validTimeUtc && !Number.isNaN(Date.parse(f.validTimeUtc)));
  list.sort((a, b) => Date.parse(a.validTimeUtc) - Date.parse(b.validTimeUtc));
  if (requested?.kind === "model" && requested.hour != null) return list.filter((f) => f.forecastHour === requested.hour);
  return list.slice(-12);
}

/** Small places are shown under echoes only for products that are echoes (radar-like), not for full-cover imagery. */
export function productMasksLabels(id) {
  const info = PRODUCTS[id];
  if (!info) return true;
  return info.kind === "nexrad" || info.kind === "mrms" || info.scale === "reflectivity" || info.scale === "precip";
}

/** The on_air_state view of the product: what was asked, what is drawn, and why if they differ. */
export function onAirProduct(requested, rendered, nowMs = Date.now()) {
  const req = requested ? requested.id : COMPOSITE;
  const r = rendered ?? null;
  const out = { requested: req, shown: r?.shown ?? (requested ? "unknown (the program page has not reported)" : COMPOSITE) };
  if (requested?.site) out.site = `${requested.site} (${requested.siteName})`;
  if (requested?.model) out.model = requested.model;
  if (requested?.expiresAt) out.backToCompositeInSeconds = Math.max(0, Math.round((requested.expiresAt - nowMs) / 1000));
  if (r) {
    if (r.fallback) out.fallback = `showing the composite: ${r.fallback}`;
    if (r.label) out.label = r.label;
    if (r.validUtc) out.validUtc = r.validUtc;
    if (r.runUtc) out.runUtc = r.runUtc;
    if (r.frames != null) out.frames = r.frames;
    if (r.shown && r.shown !== COMPOSITE && PRODUCTS[r.shown]?.kind === "model") out.note = "A model forecast, labelled as one on screen: say it is a forecast, not radar.";
  }
  return out;
}
