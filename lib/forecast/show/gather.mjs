// Gathers every official input the forecast show uses, registers each value
// as a fact with its source, and records why anything was dropped. Nothing
// here guesses: a failed source drops its section (fail-soft) and says why.
//
// Sources (all official, all public):
//   NWS  api.weather.gov /points + gridpoint forecasts (city cards, 5-day, highs map)
//   NWS  api.weather.gov /alerts/active (flood / winter alerts, official NWS colours)
//   SPC  Day N categorical outlook GeoJSON + SWODYN text (exact category names)
//   WPC  Short Range Forecast Discussion (PMDSPD) + Excessive Rainfall Outlook GeoJSON

import { createRegistry, numberTokens } from "./facts.mjs";
import { createFetcher, mapLimit } from "./fetch.mjs";
import { EAST_COAST_CITIES, EAST_COAST_STATES, FLOOD_EVENTS, HIGHS_MAP_CITIES, STATE_FIPS, STATE_NAMES } from "./places.mjs";
import { forecastCities } from "../cities.mjs";
import { addDaysIso, dateLong, dateShort, localDateInZone, outlookDayPrefers, weekdayLong } from "../dates.mjs";
import NWS_COLORS from "../../overlays/nws-colors.json" with { type: "json" };

export const NWS_API = "https://api.weather.gov";
export const SPC_GEOJSON = (day) => `https://www.spc.noaa.gov/products/outlook/day${day}otlk_cat.nolyr.geojson`;
export const SPC_PAGE = (day) => `https://www.spc.noaa.gov/products/outlook/day${day}otlk.html`;
export const ERO_GEOJSON = (day) => `https://www.wpc.ncep.noaa.gov/exper/eromap/geojson/Day${day}_Latest.geojson`;
export const ERO_PAGE = "https://www.wpc.ncep.noaa.gov/qpf/excessive_rainfall_outlook_ero.php";

export const EDITIONS = {
  national: { id: "national", title: "Daily forecast", days: 5 },
  "east-coast-flooding": { id: "east-coast-flooding", title: "East Coast flooding", days: 3 },
};

const SPC_RANK = { TSTM: 1, MRGL: 2, SLGT: 3, ENH: 4, MDT: 5, HIGH: 6 };

/** The short zone name ("CST", "EST") of an IANA zone on a date. */
export function zoneAbbr(timeZone, isoOrDate) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate) ? new Date(`${isoOrDate}T18:00:00Z`) : new Date(isoOrDate);
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? null;
  } catch {
    return null;
  }
}

/** "7 PM EST Monday" style label for an instant in a zone (null if no zone). */
export function localWhen(iso, timeZone, { weekday = true } = {}) {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms) || !timeZone) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" }).formatToParts(new Date(ms));
  const g = (t) => parts.find((p) => p.type === t)?.value ?? "";
  const mins = g("minute");
  const clock = `${g("hour")}${mins && mins !== "00" ? `:${mins}` : ""} ${g("dayPeriod").toUpperCase()} ${g("timeZoneName")}`;
  return weekday ? `${clock} ${g("weekday")}` : clock;
}

export function conditionIcon(shortForecast, isDaytime = true) {
  const s = String(shortForecast ?? "").toLowerCase();
  if (/thunder|t-storm/.test(s)) return "cloud-lightning";
  if (/snow|flurr|blizzard|sleet|freezing|wintry|ice/.test(s)) return "cloud-snow";
  if (/drizzle/.test(s)) return "cloud-drizzle";
  if (/rain|shower/.test(s)) return "cloud-rain";
  if (/fog|haze|smoke/.test(s)) return "cloud-fog";
  if (/partly|mostly sunny|mostly clear|partly sunny/.test(s)) return isDaytime ? "cloud-sun" : "cloud-moon";
  if (/sunny|clear/.test(s)) return isDaytime ? "sun" : "moon";
  if (/cloud|overcast/.test(s)) return "cloud";
  if (/wind|breezy|blustery/.test(s)) return "wind";
  return "cloud";
}

/** Official NWS hazard colour for an event (lib/overlays/nws-colors.json, weather.gov/help-map). */
export function nwsColor(event) {
  return (NWS_COLORS.events ?? []).find((e) => e.event === event)?.hex ?? null;
}

function pointUrl(lat, lon) {
  return `${NWS_API}/points/${lat.toFixed(4)},${lon.toFixed(4)}`;
}

async function fetchPointForecast(fetcher, place) {
  const pUrl = pointUrl(place.lat, place.lon);
  const point = await fetcher.getJson(pUrl);
  const fcUrl = point?.properties?.forecast;
  const timeZone = point?.properties?.timeZone;
  if (!fcUrl || !timeZone) throw new Error("NWS point has no forecast URL or time zone");
  const fc = await fetcher.getJson(fcUrl);
  const periods = fc?.properties?.periods;
  if (!Array.isArray(periods) || !periods.length) throw new Error("NWS forecast has no periods");
  return { pointUrl: pUrl, forecastUrl: fcUrl, timeZone, office: point.properties.gridId, updated: fc.properties.updateTime ?? fc.properties.generatedAt ?? null, periods };
}

function dayPeriods(periods, date, timeZone) {
  const day = periods.find((p) => p.isDaytime && localDateInZone(p.startTime, timeZone) === date);
  const night = periods.find((p) => !p.isDaytime && localDateInZone(p.startTime, timeZone) === date);
  return { day, night };
}

function registerCityDays(reg, city, fc, dates) {
  const days = [];
  for (const date of dates) {
    const { day, night } = dayPeriods(fc.periods, date, fc.timeZone);
    if (!day) break; // the rest of the week would have holes; stop at the first missing day
    const src = (field, quote) => ({ product: `NWS ${fc.office} point forecast`, url: fc.forecastUrl, field, quote, issued: fc.updated });
    const key = `city:${city.id}:${date}`;
    const high = day.temperature;
    const low = night?.temperature ?? null;
    const pop = day.probabilityOfPrecipitation?.value ?? null;
    const popNight = night?.probabilityOfPrecipitation?.value ?? null;
    const f = {};
    f.high = reg.add({ id: `${key}:high`, kind: "temperature", value: high, display: `${high}°`, unit: "°F", label: `${city.city} high ${weekdayLong(date)}`, source: src(`periods[name=${day.name}].temperature`, `${day.name}: ${day.shortForecast}, high ${high}`) });
    if (low != null) f.low = reg.add({ id: `${key}:low`, kind: "temperature", value: low, display: `${low}°`, unit: "°F", label: `${city.city} low ${night.name}`, source: src(`periods[name=${night.name}].temperature`, `${night.name}: ${night.shortForecast}, low ${low}`) });
    if (pop != null) f.pop = reg.add({ id: `${key}:pop`, kind: "percent", value: pop, display: `${pop}%`, unit: "%", label: `${city.city} chance of precipitation ${day.name}`, source: src(`periods[name=${day.name}].probabilityOfPrecipitation.value`) });
    if (popNight != null) f.popNight = reg.add({ id: `${key}:popNight`, kind: "percent", value: popNight, display: `${popNight}%`, unit: "%", label: `${city.city} chance of precipitation ${night.name}`, source: src(`periods[name=${night.name}].probabilityOfPrecipitation.value`) });
    f.cond = reg.add({ id: `${key}:cond`, kind: "condition", value: day.shortForecast, display: day.shortForecast, tokens: numberTokens(day.shortForecast), label: `${city.city} ${day.name} sky/weather`, source: src(`periods[name=${day.name}].shortForecast`) });
    if (day.windSpeed) f.wind = reg.add({ id: `${key}:wind`, kind: "wind", value: `${day.windDirection ?? ""} ${day.windSpeed}`.trim(), display: `${day.windDirection ? `${day.windDirection} ` : ""}${day.windSpeed}`, label: `${city.city} wind ${day.name}`, source: src(`periods[name=${day.name}].windSpeed`) });
    if (night?.shortForecast) f.condNight = reg.add({ id: `${key}:condNight`, kind: "condition", value: night.shortForecast, display: night.shortForecast, tokens: numberTokens(night.shortForecast), label: `${city.city} ${night.name} sky/weather`, source: src(`periods[name=${night.name}].shortForecast`) });
    days.push({
      date,
      dayName: weekdayLong(date),
      dayShort: weekdayLong(date).slice(0, 3),
      periodName: day.name,
      high,
      low,
      pop,
      popNight,
      condition: day.shortForecast,
      conditionNight: night?.shortForecast ?? null,
      detailed: day.detailedForecast,
      wind: day.windSpeed ? `${day.windDirection ? `${day.windDirection} ` : ""}${day.windSpeed}` : null,
      icon: conditionIcon(day.shortForecast, true),
      facts: f,
    });
  }
  return days;
}

function parseSpcText(text) {
  const flat = String(text ?? "").replace(/\r/g, "");
  const headline = (flat.match(/\.\.\.((?:THERE IS|NO SEVERE)[^.]*?(?:\.\.\.(?!\n\n)[^.]*?)*)\.\.\./) ?? [])[1]?.replace(/\s+/g, " ").trim() ?? null;
  const summary = (flat.match(/\.\.\.SUMMARY\.\.\.\s*\n([\s\S]*?)\n\s*\n/) ?? [])[1]?.replace(/\s+/g, " ").trim() ?? null;
  const issuedLine = (flat.match(/^\s*(\d{3,4} (?:AM|PM) [A-Z]{3} \w{3} \w{3} \d{1,2} \d{4})\s*$/m) ?? [])[1] ?? null;
  const forecaster = (flat.match(/\.\.([A-Z][a-z]+)\.\. \d{2}\/\d{2}\/\d{4}/) ?? [])[1] ?? null;
  return { headline, summary, issuedLine, forecaster };
}

/** WPC Short Range Forecast Discussion: issuance line, "...headline..." bullets and body sentences. */
export function parseWpcDiscussion(text) {
  const flat = String(text ?? "").replace(/\r/g, "");
  const issuedLine = (flat.match(/^\s*(\d{3,4} (?:AM|PM) [A-Z]{3} \w{3} \w{3} \d{1,2} \d{4})\s*$/m) ?? [])[1] ?? null;
  const validLine = (flat.match(/^Valid .*$/m) ?? [])[0] ?? null;
  const afterValid = validLine ? flat.slice(flat.indexOf(validLine) + validLine.length) : flat;
  const headlines = [...afterValid.matchAll(/\.\.\.([\s\S]*?)\.\.\.(?=\s*\n)/g)]
    .map((m) => m[1].replace(/\s+/g, " ").trim())
    .filter((h) => h.length > 20)
    .slice(0, 5);
  const bodyStart = afterValid.lastIndexOf("...\n");
  const body = (bodyStart >= 0 ? afterValid.slice(bodyStart + 4) : afterValid).split(/\n\s*\$\$|\n[A-Z][a-z]+\s*\n\s*Graphics/)[0];
  const sentences = body.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.trim()).filter((s) => s.length > 12);
  return { issuedLine, validLine, headlines, sentences };
}

async function latestProduct(fetcher, type, location) {
  const list = await fetcher.getJson(`${NWS_API}/products/types/${type}/locations/${location}`);
  const id = list?.["@graph"]?.[0]?.id;
  if (!id) throw new Error(`no ${type}${location} product listed`);
  const url = `${NWS_API}/products/${id}`;
  const p = await fetcher.getJson(url);
  if (!p?.productText) throw new Error(`${type}${location} has no productText`);
  return { url, issuanceTime: p.issuanceTime, productText: p.productText };
}

/** Days between the run date (UTC calendar of nowMs in America/Chicago) and the target date. */
function dayOffset(date, nowMs) {
  const today = localDateInZone(new Date(nowMs).toISOString(), "America/New_York");
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

async function gatherOutlook(fetcher, reg, date, nowMs, dropped) {
  const { candidates } = outlookDayPrefers(date, nowMs);
  const target = Date.parse(`${date}T18:00:00Z`);
  const errors = [];
  for (const day of candidates) {
    try {
      const gj = await fetcher.getJson(SPC_GEOJSON(day));
      const feats = (gj?.features ?? []).filter((f) => f?.properties?.LABEL);
      const anyProps = (gj?.features ?? [])[0]?.properties ?? feats[0]?.properties;
      const parseZ = (s) => (s && /^\d{12}$/.test(s) ? Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00Z`) : NaN);
      const valid = parseZ(anyProps?.VALID);
      const expire = parseZ(anyProps?.EXPIRE);
      if (Number.isFinite(valid) && Number.isFinite(expire) && !(valid <= target && target < expire)) {
        errors.push(`Day ${day} is valid ${anyProps.VALID}Z-${anyProps.EXPIRE}Z, not ${date}`);
        continue;
      }
      const prod = await latestProduct(fetcher, "SWO", `DY${day}`);
      const txt = parseSpcText(prod.productText);
      const cats = feats
        .map((f) => ({ label: f.properties.LABEL, label2: f.properties.LABEL2, fill: f.properties.fill, stroke: f.properties.stroke, geometry: f.geometry }))
        .sort((a, b) => (SPC_RANK[a.label] ?? 0) - (SPC_RANK[b.label] ?? 0));
      const top = cats[cats.length - 1] ?? null;
      const url = SPC_GEOJSON(day);
      const issuedSrc = { product: `SPC Day ${day} Convective Outlook`, url: prod.url, field: "productText", quote: txt.issuedLine ?? undefined, issued: prod.issuanceTime };
      const categoryFacts = cats.map((c) => reg.add({ id: `spc:day${day}:${c.label}`, kind: "category", value: c.label2, display: c.label2, tokens: [], label: `SPC Day ${day} category ${c.label}`, source: { product: `SPC Day ${day} categorical outlook`, url, field: `features[LABEL=${c.label}].properties.LABEL2` } }));
      const dayFact = reg.add({ id: `spc:day${day}:day`, kind: "number", value: day, display: `Day ${day}`, label: "SPC outlook day", source: { product: `SPC Day ${day} Convective Outlook`, url: prod.url, field: "productText (product name)", quote: `Day ${day} Convective Outlook` } });
      const summaryFact = txt.summary
        ? reg.add({ id: `spc:day${day}:summary`, kind: "quote", value: txt.summary, display: txt.summary, label: "SPC summary", source: { ...issuedSrc, field: "productText (...SUMMARY...)", quote: txt.summary } })
        : null;
      const headlineFact = txt.headline
        ? reg.add({ id: `spc:day${day}:headline`, kind: "quote", value: txt.headline, display: txt.headline, tokens: [], label: "SPC headline", source: { ...issuedSrc, field: "productText (headline)", quote: txt.headline } })
        : null;
      return {
        day,
        url,
        textUrl: prod.url,
        page: SPC_PAGE(day),
        issued: prod.issuanceTime,
        issuedLine: txt.issuedLine,
        valid: anyProps?.VALID ?? null,
        expire: anyProps?.EXPIRE ?? null,
        categories: cats,
        top: top ? { label: top.label, label2: top.label2, fill: top.fill } : null,
        severe: !!top && (SPC_RANK[top.label] ?? 0) >= SPC_RANK.MRGL,
        summary: txt.summary,
        headline: txt.headline,
        productText: prod.productText,
        facts: { day: dayFact, summary: summaryFact, headline: headlineFact, categories: categoryFacts, top: top ? `spc:day${day}:${top.label}` : null },
      };
    } catch (e) {
      errors.push(`Day ${day}: ${e.message}`);
    }
  }
  dropped.push({ section: "severe_outlook", reason: `SPC outlook for ${date} unavailable (${errors.join("; ")})` });
  return null;
}

async function gatherWpc(fetcher, reg, dropped) {
  try {
    const prod = await latestProduct(fetcher, "PMD", "SPD");
    const parsed = parseWpcDiscussion(prod.productText);
    if (!parsed.headlines.length) throw new Error("no headline bullets in the discussion");
    const src = (quote, field = "productText") => ({ product: "WPC Short Range Forecast Discussion", url: prod.url, field, quote, issued: prod.issuanceTime });
    const headlineFacts = parsed.headlines.map((h, i) => reg.add({ id: `wpc:headline:${i}`, kind: "quote", value: h, display: h, label: `WPC headline ${i + 1}`, source: src(h, "productText (...headline...)") }));
    const sentenceFacts = parsed.sentences.map((s, i) => reg.add({ id: `wpc:sentence:${i}`, kind: "quote", value: s, display: s, label: `WPC discussion sentence ${i + 1}`, source: src(s) }));
    return { url: prod.url, issued: prod.issuanceTime, issuedLine: parsed.issuedLine, validLine: parsed.validLine, headlines: parsed.headlines, sentences: parsed.sentences, productText: prod.productText, facts: { headlines: headlineFacts, sentences: sentenceFacts } };
  } catch (e) {
    dropped.push({ section: "big_picture", reason: `WPC Short Range Forecast Discussion unavailable: ${e.message}` });
    return null;
  }
}

async function gatherEro(fetcher, reg, date, nowMs, dropped) {
  const off = dayOffset(date, nowMs);
  const day = off + 1;
  if (day < 1 || day > 3) {
    dropped.push({ section: "excessive_rainfall", reason: `WPC Excessive Rainfall Outlook has no Day ${day} for ${date}` });
    return null;
  }
  try {
    const url = ERO_GEOJSON(day);
    const gj = await fetcher.getJson(url);
    const feats = (gj?.features ?? []).filter((f) => f?.properties?.OUTLOOK && f.geometry);
    const p0 = feats[0]?.properties;
    if (p0?.START_TIME && !String(p0.START_TIME).startsWith(date)) throw new Error(`Day ${day} starts ${p0.START_TIME}, not ${date}`);
    const order = ["Marginal", "Slight", "Moderate", "High"];
    const rank = (o) => order.findIndex((x) => String(o).startsWith(x));
    const cats = feats.map((f) => ({ outlook: f.properties.OUTLOOK, rank: rank(f.properties.OUTLOOK), geometry: f.geometry })).sort((a, b) => a.rank - b.rank);
    const top = cats[cats.length - 1] ?? null;
    const factIds = [...new Set(cats.map((c) => c.outlook))].map((o) =>
      reg.add({ id: `ero:day${day}:${o.split(" ")[0].toLowerCase()}`, kind: "category", value: o, display: o, label: `WPC Day ${day} Excessive Rainfall Outlook category`, source: { product: `WPC ${p0?.PRODUCT ?? `Day ${day} Excessive Rainfall Outlook`}`, url, field: "features[].properties.OUTLOOK", issued: p0?.ISSUE_TIME } }),
    );
    return { day, url, page: ERO_PAGE, issued: p0?.ISSUE_TIME ?? null, valid: p0?.VALID_TIME ?? null, product: p0?.PRODUCT ?? null, categories: cats, top: top?.outlook ?? null, facts: factIds };
  } catch (e) {
    dropped.push({ section: "excessive_rainfall", reason: `WPC Excessive Rainfall Outlook unavailable: ${e.message}` });
    return null;
  }
}

/** Single-zone states only: a state split across zones is never guessed. */
export const STATE_TZ = {
  GA: "America/New_York", SC: "America/New_York", NC: "America/New_York", VA: "America/New_York", WV: "America/New_York", MD: "America/New_York",
  DC: "America/New_York", DE: "America/New_York", PA: "America/New_York", NJ: "America/New_York", NY: "America/New_York", CT: "America/New_York",
  RI: "America/New_York", MA: "America/New_York", VT: "America/New_York", NH: "America/New_York", ME: "America/New_York", OH: "America/New_York",
  AL: "America/Chicago", MS: "America/Chicago", LA: "America/Chicago", AR: "America/Chicago", MO: "America/Chicago", IA: "America/Chicago",
  MN: "America/Chicago", WI: "America/Chicago", IL: "America/Chicago", OK: "America/Chicago",
  CO: "America/Denver", UT: "America/Denver", MT: "America/Denver", WY: "America/Denver", NM: "America/Denver", AZ: "America/Phoenix",
  CA: "America/Los_Angeles", WA: "America/Los_Angeles", NV: "America/Los_Angeles",
};

const FIPS_STATE = Object.fromEntries(Object.entries(STATE_FIPS).map(([k, v]) => [v, k]));

/** Normalise one NWS alert feature into what the show needs. */
export function normalizeAlert(f) {
  const p = f?.properties ?? {};
  const same = (p.geocode?.SAME ?? []).filter((s) => /^0\d{5}$/.test(s) && FIPS_STATE[s.slice(1, 3)]);
  const counties = same.map((s) => s.slice(1));
  const states = [...new Set(counties.map((c) => FIPS_STATE[c.slice(0, 2)]).filter(Boolean))];
  // "ends" is when the hazard ends; "expires" is only when this message
  // lapses. A river Flood Warning without "ends" is in effect until further
  // notice, so the show never reads "expires" as an end time.
  const ends = p.ends ?? null;
  const zones = [...new Set(states.map((s) => STATE_TZ[s] ?? null))];
  const timeZone = zones.length === 1 && zones[0] ? zones[0] : null;
  return {
    id: p.id ?? f.id,
    event: p.event,
    headline: p.headline ?? null,
    areaDesc: p.areaDesc ?? "",
    sender: p.senderName ?? null,
    sent: p.sent ?? null,
    onset: p.onset ?? null,
    ends,
    timeZone,
    endsLocal: timeZone && ends ? localWhen(ends, timeZone) : null,
    untilFurtherNotice: !ends,
    states,
    counties,
    geometry: f.geometry ?? null,
    color: nwsColor(p.event),
    description: p.description ?? "",
    url: p["@id"] ?? `${NWS_API}/alerts/${p.id}`,
  };
}

/** River-gauge readings quoted in a Flood Warning's description, verbatim. */
export function riverFacts(desc) {
  const flat = String(desc ?? "").replace(/\s+/g, " ");
  const river = (flat.match(/\* WHERE\.\.\.(.+?)(?= \* |\.\s)/) ?? [])[1]?.trim() ?? null;
  const stage = flat.match(/(?:the stage was|stage was) (\d+(?:\.\d+)? feet)/i)?.[1] ?? null;
  const flood = flat.match(/Flood stage is (\d+(?:\.\d+)? feet)/i)?.[1] ?? null;
  const crest = flat.match(/(?:crest|rise to a crest) (?:of|at|near) (\d+(?:\.\d+)? feet)/i)?.[1] ?? null;
  const stageQuote = flat.match(/[^.*]*(?:the stage was|stage was) \d+(?:\.\d+)? feet[^.]*\./i)?.[0]?.trim() ?? null;
  const floodQuote = flat.match(/[^.*]*Flood stage is \d+(?:\.\d+)? feet[^.]*\./i)?.[0]?.trim() ?? null;
  const crestQuote = flat.match(/[^.*]*crest (?:of|at|near) \d+(?:\.\d+)? feet[^.]*\./i)?.[0]?.trim() ?? null;
  return { river, stage, flood, crest, stageQuote, floodQuote, crestQuote };
}

async function gatherAlerts(fetcher, reg, { events, states, nowMs }, dropped) {
  const url = `${NWS_API}/alerts/active?status=actual&message_type=alert,update`;
  try {
    const gj = await fetcher.getJson(url);
    const items = (gj?.features ?? [])
      .map(normalizeAlert)
      .filter((a) => events.includes(a.event))
      .filter((a) => !states || a.states.some((s) => states.includes(s)))
      .filter((a) => !a.ends || Date.parse(a.ends) > nowMs)
      .filter((a) => a.event !== "Flood Warning" || !/Flood Warning has been (?:cancelled|canceled)|has expired/i.test(a.headline ?? ""))
      .sort((a, b) => events.indexOf(a.event) - events.indexOf(b.event) || (a.states[0] ?? "").localeCompare(b.states[0] ?? ""));
    for (const a of items) {
      const src = (field, quote) => ({ product: `NWS ${a.event}${a.sender ? ` (${a.sender})` : ""}`, url: a.url, field, quote, issued: a.sent });
      a.facts = {
        event: reg.add({ id: `alert:${a.id}:event`, kind: "alert", value: a.event, display: a.event, tokens: [], label: "NWS event name", source: src("properties.event") }),
        area: reg.add({ id: `alert:${a.id}:area`, kind: "area", value: a.areaDesc, display: a.areaDesc, tokens: numberTokens(a.areaDesc), label: "NWS areaDesc", source: src("properties.areaDesc") }),
      };
      if (a.endsLocal) a.facts.ends = reg.add({ id: `alert:${a.id}:ends`, kind: "time", value: a.ends, display: a.endsLocal, label: `${a.event} ends (local)`, derivation: `properties.ends/expires ${a.ends} shown in ${a.timeZone}`, source: src("properties.ends") });
      for (const s of a.states) reg.addPlace({ id: `state:${s}`, names: [STATE_NAMES[s], s], kind: "state", source: src("properties.geocode.SAME") });
      // County names, exactly as NWS lists them in areaDesc ("Lenoir, NC").
      for (const part of a.areaDesc.split(";").map((x) => x.trim()).filter(Boolean)) {
        const name = part.replace(/,\s*[A-Z]{2}$/, "").trim();
        if (name) reg.addPlace({ id: `area:${name.toLowerCase()}`, names: [name], kind: "nws-area", source: src("properties.areaDesc", part) });
      }
      if (a.event === "Flood Warning") {
        const r = riverFacts(a.description);
        a.river = r;
        if (r.river) {
          a.facts.river = reg.add({ id: `alert:${a.id}:river`, kind: "quote", value: r.river, display: r.river, label: "river and gauge", source: src("properties.description (* WHERE...)", r.river) });
          for (const n of r.river.match(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)* (?:River|Creek|Run|Brook)\b/g) ?? []) reg.addPlace({ id: `river:${n.toLowerCase()}`, names: [n], kind: "river", source: src("properties.description", r.river) });
          for (const n of r.river.match(/\b(?:at|near) ([A-Z][a-z]+(?: [A-Z][a-z]+)*)/g) ?? []) {
            const nm = n.replace(/^(?:at|near) /, "");
            reg.addPlace({ id: `gauge:${nm.toLowerCase()}`, names: [nm], kind: "gauge", source: src("properties.description", r.river) });
          }
        }
        if (r.stage) a.facts.stage = reg.add({ id: `alert:${a.id}:stage`, kind: "length", value: r.stage, display: r.stage, label: "river stage", source: src("properties.description", r.stageQuote) });
        if (r.flood) a.facts.flood = reg.add({ id: `alert:${a.id}:floodstage`, kind: "length", value: r.flood, display: r.flood, label: "flood stage", source: src("properties.description", r.floodQuote) });
        if (r.crest) a.facts.crest = reg.add({ id: `alert:${a.id}:crest`, kind: "length", value: r.crest, display: r.crest, label: "forecast crest", source: src("properties.description", r.crestQuote) });
      }
    }
    const counts = {};
    for (const a of items) counts[a.event] = (counts[a.event] ?? 0) + 1;
    const countFacts = {};
    for (const [ev, n] of Object.entries(counts)) {
      countFacts[ev] = reg.add({ id: `alerts:count:${ev}`, kind: "count", value: n, display: String(n), label: `active ${ev} count${states ? " in the covered states" : ""}`, derivation: `count of active ${ev} features${states ? ` touching ${states.join(",")}` : ""} at fetch time`, source: { product: "NWS active alerts", url, field: "features[].properties.event" } });
    }
    return { url, items, counts, countFacts, fetchedAt: new Date(nowMs).toISOString() };
  } catch (e) {
    dropped.push({ section: "alerts", reason: `NWS active alerts unavailable: ${e.message}` });
    return null;
  }
}

function registerCityPlace(reg, c, fc) {
  reg.addPlace({ id: `city:${c.id}`, names: [c.city, `${c.city}, ${c.state}`, c.stateName ? `${c.city}, ${c.stateName}` : null].filter(Boolean), kind: "city", source: { product: "NWS points", url: fc.pointUrl, field: "properties.relativeLocation" } });
  if (c.stateName) reg.addPlace({ id: `state:${c.state}`, names: [c.stateName, c.state], kind: "state", source: { product: "NWS points", url: fc.pointUrl, field: "properties.relativeLocation.properties.state" } });
}

/**
 * Gather everything for one show.
 * @param {{ date: string, edition?: string, env?: object, nowMs?: number, cacheDir?: string|null, fetchImpl?: Function, log?: Function }} opts
 */
export async function gatherShowData({ date, edition = "national", env = process.env, nowMs = Date.now(), cacheDir = null, fetchImpl, log = () => {} }) {
  const ed = EDITIONS[edition];
  if (!ed) throw new Error(`Unknown edition "${edition}" (expected ${Object.keys(EDITIONS).join(" or ")})`);
  const fetcher = createFetcher({ env, cacheDir, fetchImpl, log });
  const reg = createRegistry();
  const dropped = [];
  const dates = Array.from({ length: ed.days }, (_, i) => addDaysIso(date, i));

  // City cards.
  let cityDefs;
  if (edition === "national") {
    const fc = forecastCities(env);
    cityDefs = fc.cities;
    for (const d of fc.dropped) dropped.push({ section: "city_forecasts", scope: d.name, reason: d.reason });
  } else {
    cityDefs = EAST_COAST_CITIES;
  }
  const cityResults = await mapLimit(cityDefs, 3, async (c) => {
    try {
      const fc = await fetchPointForecast(fetcher, c);
      registerCityPlace(reg, c, fc);
      const days = registerCityDays(reg, c, fc, dates);
      if (!days.length) throw new Error(`NWS forecast has no daytime period on ${date} in ${fc.timeZone}`);
      if (days.length < dates.length) dropped.push({ section: "five_day", scope: c.name, partial: true, reason: `NWS forecast covers ${days.length} of ${dates.length} days` });
      return { ...c, timeZone: fc.timeZone, zone: zoneAbbr(fc.timeZone, date), office: fc.office, updated: fc.updated, pointUrl: fc.pointUrl, forecastUrl: fc.forecastUrl, days };
    } catch (e) {
      dropped.push({ section: "city_forecasts", scope: c.name, reason: `NWS forecast failed: ${e.message}` });
      return null;
    }
  });
  const cities = cityResults.filter(Boolean);

  // National highs map (national edition): NWS point forecasts only.
  let highs = null;
  if (edition === "national") {
    const res = await mapLimit(HIGHS_MAP_CITIES, 3, async (c) => {
      try {
        const fc = await fetchPointForecast(fetcher, c);
        const { day } = dayPeriods(fc.periods, date, fc.timeZone);
        if (!day) throw new Error(`no daytime period on ${date}`);
        registerCityPlace(reg, c, fc);
        const id = reg.add({ id: `highs:${c.id}:${date}`, kind: "temperature", value: day.temperature, display: `${day.temperature}°`, unit: "°F", label: `${c.city} high ${day.name}`, source: { product: `NWS ${fc.office} point forecast`, url: fc.forecastUrl, field: `periods[name=${day.name}].temperature`, issued: fc.updated } });
        return { id: c.id, city: c.city, state: c.state, lat: c.lat, lon: c.lon, high: day.temperature, condition: day.shortForecast, icon: conditionIcon(day.shortForecast), fact: id };
      } catch (e) {
        dropped.push({ section: "highs_map", scope: `${c.city}, ${c.state}`, partial: true, reason: e.message });
        return null;
      }
    });
    highs = res.filter(Boolean);
    if (highs.length < 12) {
      dropped.push({ section: "highs_map", reason: `only ${highs.length} NWS city highs were available; the map needs at least 12` });
      highs = null;
    }
  }

  const outlook = await gatherOutlook(fetcher, reg, date, nowMs, dropped);
  const wpc = await gatherWpc(fetcher, reg, dropped);
  const ero = await gatherEro(fetcher, reg, date, nowMs, dropped);
  const alertEvents = edition === "national" ? ["Flash Flood Warning", "Flood Warning", "Flood Watch", "Winter Storm Warning", "Winter Storm Watch", "High Wind Warning"] : FLOOD_EVENTS;
  const alerts = await gatherAlerts(fetcher, reg, { events: alertEvents, states: edition === "national" ? null : EAST_COAST_STATES, nowMs }, dropped);

  // "East Coast" names the flooding edition's coverage (EAST_COAST_STATES, NC/GA to New England).
  reg.addPlace({ id: "edition:east-coast", names: ["East Coast"], kind: "region", source: { product: "Derecho edition coverage: NWS alerts for GA, SC, NC, VA, WV, MD, DC, DE, PA, NJ, NY, CT, RI, MA, VT, NH, ME", url: `${NWS_API}/alerts/active?status=actual&message_type=alert,update`, field: "features[].properties.geocode.SAME (state)" } });

  // Places named in the WPC / SPC text may be spoken (the trace still checks them).
  const textSources = [
    wpc ? { text: [...wpc.headlines, ...wpc.sentences].join(" "), src: { product: "WPC Short Range Forecast Discussion", url: wpc.url, field: "productText" } } : null,
    outlook ? { text: `${outlook.summary ?? ""} ${outlook.productText ?? ""}`, src: { product: `SPC Day ${outlook.day} Convective Outlook`, url: outlook.textUrl, field: "productText" } } : null,
  ].filter(Boolean);
  for (const { text, src } of textSources) {
    for (const s of Object.values(STATE_NAMES)) if (new RegExp(`\\b${s}\\b`).test(text)) reg.addPlace({ id: `text-state:${s.toLowerCase()}`, names: [s], kind: "state", source: { ...src, quote: s } });
    for (const m of text.matchAll(/\b(?:[Nn]orth|[Ss]outh|[Ee]ast|[Ww]est|[Cc]entral|[Ss]outhern|[Nn]orthern|[Ee]astern|[Ww]estern|[Cc]oastal|[Nn]ortheast|[Nn]orthwest|[Ss]outheast|[Ss]outhwest|[Uu]pper|[Ll]ower|[Ii]nterior)(?:ern)?(?: to (?:[a-z]+))?\s+([A-Z][a-z]+(?:[- ][A-Z][a-z]+)?)\b/g)) {
      reg.addPlace({ id: `text-dir:${m[0].toLowerCase()}`, names: [m[0].replace(/\s+/g, " ")], kind: "region", source: { ...src, quote: m[0] } });
      const tail = m[0].replace(/\s+/g, " ").split(" ");
      reg.addPlace({ id: `text-dir:${tail.slice(-2).join(" ").toLowerCase()}`, names: [tail.slice(-2).join(" ")], kind: "region", source: { ...src, quote: m[0] } });
    }
    for (const r of ["Mid-Atlantic", "New England", "Appalachians", "Southeast", "Northeast", "Midwest", "Plains", "Great Lakes", "Ohio Valley", "Gulf Coast", "East Coast", "West Coast", "Deep South", "Mid-South", "Rockies", "Great Basin", "Pacific Northwest", "Delmarva", "Catskills", "Adirondacks", "I-95"]) {
      if (new RegExp(`\\b${r.replace(/[-]/g, "\\-")}\\b`).test(text)) reg.addPlace({ id: `region:${r.toLowerCase()}`, names: [r], kind: "region", source: { ...src, quote: r } });
    }
  }

  // The show date, traced to the NWS period that starts on it.
  const firstDay = cities[0]?.days?.[0];
  if (firstDay) {
    const c0 = cities[0];
    reg.add({ id: "show:date", kind: "date", value: date, display: dateLong(date).replace(/^\w+, /, "").replace(/, \d{4}$/, ""), label: "forecast date", source: { product: `NWS ${c0.office} point forecast`, url: c0.forecastUrl, field: `periods[name=${firstDay.periodName}].startTime (local date ${date} in ${c0.timeZone})` } });
  }
  if (edition === "east-coast-flooding") {
    const url = "https://www.weather.gov/safety/flood-turn-around-dont-drown";
    reg.add({ id: "safety:nws-6in", kind: "quote", value: "6 inches", display: "6 inches", label: "NWS Turn Around Don't Drown", source: { product: "NWS Turn Around Don't Drown", url, field: "page text", quote: "A mere 6 inches of fast-moving flood water can knock over an adult." } });
    reg.add({ id: "safety:nws-12in", kind: "quote", value: "12 inches", display: "12 inches", label: "NWS Turn Around Don't Drown", source: { product: "NWS Turn Around Don't Drown", url, field: "page text", quote: "It takes just 12 inches of rushing water to carry away most cars and just 2 feet of rushing water can carry away SUVs and trucks." } });
  }

  return {
    edition,
    editionTitle: ed.title,
    date,
    dates,
    dateLong: dateLong(date),
    dateShort: dateShort(date),
    weekday: weekdayLong(date),
    generatedAt: new Date(nowMs).toISOString(),
    cities,
    highs,
    outlook,
    wpc,
    ero,
    alerts,
    dropped,
    registry: reg,
  };
}
