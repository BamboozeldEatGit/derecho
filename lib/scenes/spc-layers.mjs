// SPC mesoscale discussions and watches for the Outlook scene, spc_view,
// split_view (md:/watch:) and map-follow. Official sources only:
//
// - Mesoscale discussions: SPC's MD RSS feed and MD pages
//   (https://www.spc.noaa.gov/products/spcmdrss.xml, .../products/md/mdNNNN.html),
//   live; in a replay the MDs in effect at the replay clock, from the SPC MD
//   archive for that year (https://www.spc.noaa.gov/products/md/<year>/mdNNNN.html),
//   read first from a recorded copy in test/fixtures/spc when one covers the
//   replay. Never today's MDs in a replay. The polygon is SPC's own LAT...LON
//   line; the number, "Concerning", "Areas affected", the probability of watch
//   issuance and the valid times are SPC's words.
// - Watches: the NWS Tornado / Severe Thunderstorm Watch messages the alert
//   sync already holds (the replay's in a replay), grouped by watch number
//   (VTEC ETN), drawn from their counties' Census boundaries (SAME codes).

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseMdPage, parseMdFeed, SPC_BASE } from "../weather/spc.mjs";
import { STATE_TIME_ZONES, formatInTimeZone } from "../alerts/overlay-data.mjs";
import { countyByFips, countyAt, countyTimeZone, unionBounds } from "./geo-index.mjs";
import { bbox } from "../weather/geo.mjs";

/** SPC's LAT...LON block -> one closed ring of [lon, lat]. SPC writes 8 digits per point: LLLL (lat x100) OOOO (lon x100, 100 dropped below 50). */
export function parseMdLatLon(text) {
  const m = String(text ?? "").match(/LAT\.\.\.LON([\s\S]*?)(?:\n\s*\n|$)/);
  if (!m) return null;
  const pts = [];
  for (const tok of m[1].match(/\d{8}/g) ?? []) {
    const lat = Number(tok.slice(0, 4)) / 100;
    let lon = Number(tok.slice(4)) / 100;
    if (lon < 50) lon += 100;
    pts.push([-lon, lat]);
  }
  if (pts.length < 3) return null;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  if (a[0] !== b[0] || a[1] !== b[1]) pts.push([...a]);
  return pts;
}

/** "141840Z-142045Z" -> [startMs, endMs] near refMs. */
export function mdValidWindow(validUtc, refMs) {
  const m = String(validUtc ?? "").match(/(\d{2})(\d{2})(\d{2})Z-(\d{2})(\d{2})(\d{2})Z/);
  if (!m) return null;
  const r = new Date(refMs);
  const mk = (dd, hh, mm) => {
    let t = Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), Number(dd), Number(hh), Number(mm));
    if (t - refMs > 20 * 86_400_000) t = Date.UTC(r.getUTCFullYear(), r.getUTCMonth() - 1, Number(dd), Number(hh), Number(mm));
    if (refMs - t > 20 * 86_400_000) t = Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, Number(dd), Number(hh), Number(mm));
    return t;
  };
  const start = mk(m[1], m[2], m[3]);
  let end = mk(m[4], m[5], m[6]);
  if (end < start) end += 86_400_000;
  return [start, end];
}

/** The time zones a polygon's points sit in, by county (null: a point in a zone that is not certain). */
export function polygonTimeZones(ring) {
  const zones = new Set();
  for (const [lon, lat] of ring ?? []) {
    const c = countyAt(lon, lat);
    if (!c) continue; // offshore or on a border: says nothing
    const tz = countyTimeZone(c, STATE_TIME_ZONES);
    if (!tz) return null;
    zones.add(tz);
  }
  return zones.size ? [...zones] : null;
}

/** "Until 5:00 PM CST", or both zones when the area spans two ("Until 5:00 PM CST / 6:00 PM EST"); null when not certain. */
export function untilInZones(ms, zones, word = "Until") {
  if (!zones?.length || ms == null) return null;
  const order = ["America/Los_Angeles", "America/Phoenix", "America/Denver", "America/Chicago", "America/New_York"];
  const z = [...zones].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return `${word} ${z.map((tz) => { const f = formatInTimeZone(ms, tz); return `${f.label} ${f.zone}`; }).join(" / ")}`;
}

const summaryOf = (text) => ((String(text).match(/SUMMARY\.\.\.([\s\S]*?)\n\s*\n/) ?? [])[1] ?? "").replace(/\s+/g, " ").trim() || null;

/** One MD for the map and the card. */
export function mdRecord(html, url, refMs) {
  const md = parseMdPage(html, url);
  const ring = parseMdLatLon(md.text);
  const win = mdValidWindow(md.validUtc, refMs);
  const zones = ring ? polygonTimeZones(ring) : null;
  const watchRef = (md.concerning ?? "").match(/^(Tornado|Severe Thunderstorm) Watch (\d+)/);
  return {
    number: md.number,
    label: `MD ${md.number}`,
    concerning: md.concerning,
    areasAffected: md.areasAffected,
    probabilityOfWatchPercent: md.probabilityOfWatchPercent,
    validUtc: md.validUtc,
    validStart: win ? new Date(win[0]).toISOString() : null,
    validEnd: win ? new Date(win[1]).toISOString() : null,
    timeZones: zones,
    // "Valid until" in the area's own zone(s); when a zone is not certain, SPC's own UTC time.
    untilText: win ? untilInZones(win[1], zones, "Valid until") ?? `Valid until ${String(md.validUtc).slice(-5, -1)} UTC` : null,
    watchRef: watchRef ? { event: `${watchRef[1]} Watch`, number: Number(watchRef[2]) } : null,
    summary: summaryOf(md.text),
    issuedLocal: md.issuedLocal,
    polygon: ring,
    bounds: ring ? bbox({ type: "Polygon", coordinates: [ring] }) : null,
    url,
  };
}

const inEffect = (md, t) => md.validStart && md.validEnd && Date.parse(md.validStart) <= t && t <= Date.parse(md.validEnd);

/** Recorded archive pages (test/fixtures/spc/md-*.json) that cover this replay time. */
export function archivedMds(clockMs, dir = join(process.cwd(), "test", "fixtures", "spc")) {
  const out = [];
  if (!existsSync(dir)) return out;
  const day = new Date(clockMs).toISOString().slice(0, 10);
  const prev = new Date(clockMs - 86_400_000).toISOString().slice(0, 10);
  for (const d of [day, prev]) {
    const f = join(dir, `md-${d}.json`);
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, "utf8"));
    for (const v of Object.values(j.discussions ?? {})) out.push(mdRecord(v.html, v.url, clockMs));
  }
  return out;
}

/**
 * MDs in effect now (live) or at the replay clock (replay).
 * @param {{ mode: "live" | "replay", clockMs: number, getText: (url: string) => Promise<string>, fixturesDir?: string }} o
 */
export async function loadMds({ mode, clockMs, getText, fixturesDir }) {
  if (mode === "replay") {
    let mds = archivedMds(clockMs, fixturesDir);
    if (!mds.length && getText) {
      // No recorded copy: SPC's archive for that year, MDs filed within 30 h of the replay time.
      const year = new Date(clockMs).getUTCFullYear();
      const idx = await getText(`${SPC_BASE}/products/md/${year}/`);
      const nums = [];
      for (const m of idx.matchAll(/href="mcd(\d{4})\.png">[^<]*<\/a>\s*<\/td><td align="right">(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/g)) {
        const t = Date.parse(m[2].replace(" ", "T") + ":00Z");
        if (Math.abs(t - clockMs) < 30 * 3600_000) nums.push(m[1]);
      }
      for (const n of nums.slice(-40)) {
        const url = `${SPC_BASE}/products/md/${year}/md${n}.html`;
        const html = await getText(url).catch(() => null);
        if (html) mds.push(mdRecord(html, url, clockMs));
      }
    }
    return mds.filter((m) => inEffect(m, clockMs)).sort((a, b) => a.number - b.number);
  }
  const feed = parseMdFeed(await getText(`${SPC_BASE}/products/spcmdrss.xml`));
  const out = [];
  for (const it of feed.items) {
    const html = await getText(it.link).catch(() => null);
    if (html) out.push(mdRecord(html, it.link, clockMs));
  }
  return out.filter((m) => !m.validEnd || Date.parse(m.validEnd) >= clockMs).sort((a, b) => a.number - b.number);
}

/** Watches from the alert sync's data (overlay data watches.items) with their county outlines. */
export function watchRecords(watchItems) {
  return (watchItems ?? []).map((w) => {
    const polys = [];
    const boxes = [];
    for (const code of w.same ?? []) {
      const c = countyByFips(String(code).slice(-5));
      if (!c) continue;
      boxes.push(c.bounds);
      if (c.geometry?.type === "Polygon") polys.push(c.geometry.coordinates);
      else if (c.geometry?.type === "MultiPolygon") polys.push(...c.geometry.coordinates);
    }
    const zones = new Set();
    let unsure = false;
    for (const code of w.same ?? []) {
      const tz = countyTimeZone(countyByFips(String(code).slice(-5)), STATE_TIME_ZONES);
      if (tz) zones.add(tz);
      else unsure = true;
    }
    const ms = Date.parse(w.until ?? "");
    const untilText = w.untilText ?? (!unsure && zones.size ? untilInZones(Number.isFinite(ms) ? ms : null, [...zones]) : null);
    return {
      number: w.number,
      event: w.event,
      label: `${w.event} ${w.number}`,
      areas: w.areas,
      ids: w.ids,
      until: w.until,
      untilText,
      timeZones: zones.size && !unsure ? [...zones] : null,
      geometry: polys.length ? { type: "MultiPolygon", coordinates: polys } : null,
      bounds: unionBounds(boxes),
    };
  });
}
