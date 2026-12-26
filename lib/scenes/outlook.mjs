// SPC convective outlooks for the Outlook and Quiet Weather scenes.
//
// Source: SPC's official non-layered categorical GeoJSON
// (https://www.spc.noaa.gov/gis/ lists
//   https://www.spc.noaa.gov/products/outlook/day{1,2,3}otlk_cat.nolyr.geojson,
//  checked 2026-12-22; "nolyr" polygons do not overlap, so each area is filled
//  once with its own category). The colours are SPC's own, read from each
// feature's fill/stroke properties; nothing is restyled or invented.
//
// In a replay the Day 1 outlook is SPC's archive for the replay time
// (products/outlook/archive/<year>/day1otlk_<stamp>_cat.nolyr.geojson, the
// same issuance rule as the presenters' spc_outlook_summary), never today's.

// Client-safe (the scene pages import the text helpers): no Node imports here.
export const SPC_BASE = "https://www.spc.noaa.gov";

/** "202612191952" -> ISO (as lib/weather/spc.mjs spcTime). */
export function spcTime(s) {
  const m = String(s ?? "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString() : null;
}

export const CATEGORY_RANK = { TSTM: 0, MRGL: 1, SLGT: 2, ENH: 3, MDT: 4, HIGH: 5 };
export const CATEGORY_NAME = { TSTM: "General Thunderstorms", MRGL: "Marginal", SLGT: "Slight", ENH: "Enhanced", MDT: "Moderate", HIGH: "High" };
/** SPC's own legend text per category. */
export const CATEGORY_LEGEND = {
  TSTM: "General Thunderstorms",
  MRGL: "1: Marginal",
  SLGT: "2: Slight",
  ENH: "3: Enhanced",
  MDT: "4: Moderate",
  HIGH: "5: High",
};
/** Day 1 outlook issuances (UTC HHMM). */
export const DAY1_TIMES = ["0100", "0600", "1300", "1630", "2000"];
/** SPC names the ~06Z Day 1 issuance by its 12Z valid time: archive file "_1200", never "_0600" (404). */
export const DAY1_STAMP = { "0600": "1200" };

/** The live categorical GeoJSON URL for day 1, 2 or 3. */
export function liveOutlookUrl(day) {
  const d = Number(day);
  if (![1, 2, 3].includes(d)) throw new Error("day must be 1, 2 or 3");
  return `${SPC_BASE}/products/outlook/day${d}otlk_cat.nolyr.geojson`;
}

/** The archived Day 1 issuance current at ms: { stamp: "20261214_2000", year }, or null. */
export function day1IssuanceAt(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const cands = [];
  for (const back of [0, 1]) {
    const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back));
    const ymd = `${day.getUTCFullYear()}${String(day.getUTCMonth() + 1).padStart(2, "0")}${String(day.getUTCDate()).padStart(2, "0")}`;
    for (const t of DAY1_TIMES) {
      const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), Number(t.slice(0, 2)), Number(t.slice(2)));
      if (at <= ms) cands.push({ at, stamp: `${ymd}_${DAY1_STAMP[t] ?? t}`, year: day.getUTCFullYear() });
    }
  }
  cands.sort((a, b) => a.at - b.at);
  return cands.pop() ?? null;
}

/** Day 2 and Day 3 issuances in SPC's archive file names (UTC HHMM; CDT and CST stamps both occur). */
export const DAY2_TIMES = ["0600", "0700", "1730"];
export const DAY3_TIMES = ["0730", "0830"];

/** The archived Day 2 / Day 3 issuances current at ms, newest first: [{ stamp, year }] (try in order; SPC answers 404 for a stamp it did not use). */
export function dayNIssuancesAt(day, ms) {
  if (!Number.isFinite(ms) || (day !== 2 && day !== 3)) return [];
  const times = day === 2 ? DAY2_TIMES : DAY3_TIMES;
  const d = new Date(ms);
  const cands = [];
  for (const back of [0, 1]) {
    const dd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back));
    const ymd = `${dd.getUTCFullYear()}${String(dd.getUTCMonth() + 1).padStart(2, "0")}${String(dd.getUTCDate()).padStart(2, "0")}`;
    for (const t of times) {
      const at = Date.UTC(dd.getUTCFullYear(), dd.getUTCMonth(), dd.getUTCDate(), Number(t.slice(0, 2)), Number(t.slice(2)));
      if (at <= ms) cands.push({ at, stamp: `${ymd}_${t}`, year: dd.getUTCFullYear() });
    }
  }
  return cands.sort((a, b) => b.at - a.at).map(({ stamp, year }) => ({ stamp, year }));
}

/**
 * Which file the Outlook scene reads.
 *  live:   today's Day 1 (or Day 2 / Day 3) file
 *  replay: SPC's archived issuance current at the replay clock; with no
 *          replay clock, nothing (null): replay never falls back to live.
 * urls: the candidates in order (Day 2/3 archive stamps vary with DST).
 * @param {{ mode?: string, replayClockMs?: number, day?: number }} [o]
 */
export function outlookSource({ mode, replayClockMs, day = 1 } = {}) {
  const d = Number(day) || 1;
  if (![1, 2, 3].includes(d)) return null;
  if (mode === "replay") {
    if (d === 1) {
      const iss = day1IssuanceAt(replayClockMs);
      if (!iss) return null;
      const url = `${SPC_BASE}/products/outlook/archive/${iss.year}/day1otlk_${iss.stamp}_cat.nolyr.geojson`;
      return { mode: "replay", day: 1, url, urls: [url], issuance: iss.stamp };
    }
    const list = dayNIssuancesAt(d, replayClockMs).slice(0, 4);
    if (!list.length) return null;
    const urls = list.map((iss) => `${SPC_BASE}/products/outlook/archive/${iss.year}/day${d}otlk_${iss.stamp}_cat.nolyr.geojson`);
    return { mode: "replay", day: d, url: urls[0], urls, issuance: list[0].stamp };
  }
  const url = liveOutlookUrl(d);
  return { mode: "live", day: d, url, urls: [url], issuance: null };
}

const HEX = /^#[0-9A-Fa-f]{6}$/;

/**
 * A categorical outlook GeoJSON, as the scene draws it.
 * @returns {{ issued: string|null, valid: string|null, expires: string|null, forecaster: string|null,
 *   highest: { label: string, name: string, level: number } | null, empty: boolean,
 *   categories: { label: string, name: string, legend: string, level: number, fill: string|null, stroke: string|null, geometry: any }[] }}
 */
export function parseCategorical(geojson) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const p0 = features[0]?.properties ?? {};
  const categories = [];
  for (const f of features) {
    const p = f?.properties ?? {};
    const label = String(p.LABEL ?? "");
    if (!(label in CATEGORY_RANK)) continue;
    const g = f.geometry;
    const hasGeom = g && !(g.type === "GeometryCollection" && !(g.geometries ?? []).length) && !(Array.isArray(g.coordinates) && g.coordinates.length === 0);
    if (!hasGeom) continue;
    categories.push({
      label,
      name: CATEGORY_NAME[label],
      legend: CATEGORY_LEGEND[label],
      level: CATEGORY_RANK[label],
      fill: HEX.test(p.fill ?? "") ? p.fill : null,
      stroke: HEX.test(p.stroke ?? "") ? p.stroke : null,
      geometry: g,
    });
  }
  categories.sort((a, b) => a.level - b.level);
  const top = categories[categories.length - 1] ?? null;
  return {
    issued: spcTime(p0.ISSUE),
    valid: spcTime(p0.VALID),
    expires: spcTime(p0.EXPIRE),
    forecaster: p0.FORECASTER ?? null,
    highest: top ? { label: top.label, name: top.name, level: top.level } : null,
    empty: categories.length === 0,
    categories,
  };
}

/** "Issued 1:00 PM CST Tue Dec 22" in a zone, or null. */
export function issuedText(iso, timeZone = "America/Chicago") {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short", weekday: "short", month: "short", day: "numeric" }).formatToParts(new Date(ms));
    const g = (t) => parts.find((p) => p.type === t)?.value ?? "";
    return `Issued ${g("hour")}:${g("minute")} ${g("dayPeriod").toUpperCase()} ${g("timeZoneName")} ${g("weekday")} ${g("month")} ${g("day")}`;
  } catch {
    return null;
  }
}

/** Weekday name of an instant in a zone ("Thursday"). */
export function weekdayIn(iso, timeZone = "America/Chicago") {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(new Date(ms));
  } catch {
    return null;
  }
}

/**
 * The next day with an SPC Slight risk or higher, from the Day 2 and Day 3
 * categorical outlooks (in order). Never a made-up value:
 *  - { status: "risk", day, label, name, level, weekday, valid, issued }
 *  - { status: "none", checkedDays: [2, 3] } both outlooks read, neither has Slight or higher
 *  - { status: "unknown", missingDays } an outlook could not be read: say nothing
 * @param {{ day2: any, day3: any }} outlooks parsed with parseCategorical (null when unreadable)
 */
export function nextRiskDay({ day2, day3 }, { timeZone = "America/Chicago", minLevel = CATEGORY_RANK.SLGT } = {}) {
  const days = [
    [2, day2],
    [3, day3],
  ];
  for (const [day, o] of days) {
    if (!o) return { status: "unknown", missingDays: days.filter(([, x]) => !x).map(([d]) => d) };
    if (o.highest && o.highest.level >= minLevel) {
      return {
        status: "risk",
        day,
        label: o.highest.label,
        name: o.highest.name,
        level: o.highest.level,
        weekday: weekdayIn(o.valid, timeZone),
        valid: o.valid,
        issued: o.issued,
      };
    }
  }
  return { status: "none", checkedDays: [2, 3] };
}

/** Text for the Next risk day card; null for "unknown" (the card is not drawn). */
export function nextRiskText(r) {
  if (!r || r.status === "unknown") return null;
  if (r.status === "none") return { title: "No Slight risk or higher", detail: "in SPC's Day 2 and Day 3 outlooks" };
  return { title: `${r.name} Risk${r.weekday ? ` · ${r.weekday}` : ""}`, detail: `SPC Day ${r.day} outlook, level ${r.level} of 5` };
}
