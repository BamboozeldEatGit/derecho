// Data gathering for the pre-recorded forecast: the same NWS and SPC helpers
// the live show's meteorologists use. Every value we keep is wrapped with the
// exact product URL and field; a failed request drops its section and records
// why. Nothing is filled in from memory.

import { weatherClient, TTL } from "../weather/http.mjs";
import { nwsForecast, nwsPoint, nwsProduct } from "../weather/nws.mjs";
import { outlookUrls, parseOutlookDiscussion, spcOutlook, spcOutlookText } from "../weather/spc.mjs";
import { parseCategorical } from "../scenes/outlook.mjs";
import { forecastCities } from "./cities.mjs";
import { assertIsoDate, dateLong, dateShort, forecastDates, localClockLabel, localDateInZone } from "./dates.mjs";
import { extractBigPictureCandidates } from "./big-picture.mjs";

export const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
  OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee",
  TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  DC: "District of Columbia",
};

const PROPER_WORDS = {
  carolinas: "Carolinas",
  carolina: "Carolina",
  rockies: "Rockies",
  appalachians: "Appalachians",
  plains: "Plains",
  midwest: "Midwest",
  southeast: "Southeast",
  southwest: "Southwest",
  northeast: "Northeast",
  northwest: "Northwest",
  conus: "CONUS",
};

/** "PORTIONS OF THE COASTAL CAROLINAS" -> "portions of the coastal Carolinas" */
export function speakableArea(exact) {
  let s = String(exact ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  s = s.replace(/\bsouth carolina\b/g, "South Carolina").replace(/\bnorth carolina\b/g, "North Carolina");
  s = s.replace(/\b([a-z]+)\b/g, (w) => PROPER_WORDS[w] ?? w);
  return s;
}

const normName = (s) => String(s ?? "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();

function addPlace(places, { id, names, kind, source, notes }) {
  const clean = [...new Set(names.map((n) => String(n ?? "").trim()).filter((n) => n.length >= 2))];
  if (!clean.length) return;
  const exists = places.find((p) => p.id === id);
  if (exists) {
    for (const n of clean) {
      if (!exists.names.some((x) => x === n)) exists.names.push(n);
    }
    return;
  }
  places.push({ id, names: clean, kind, source, ...(notes ? { notes } : {}) });
}

function numberEntry({ id, kind, value, display, unit, source, notes }) {
  const tokens = String(display).match(/\d+(?:\.\d+)?/g) ?? [];
  return { id, kind, value, display, ...(unit ? { unit } : {}), tokens, source, ...(notes ? { notes } : {}) };
}

function cityDaysFromForecast(def, fc, fcUrl, targetDates) {
  const days = [];
  const missing = [];
  for (const date of targetDates) {
    const day = fc.periods.find((p) => p.isDaytime === true && localDateInZone(p.startTime, fc.timeZone) === date) ?? null;
    const night = fc.periods.find((p) => p.isDaytime === false && localDateInZone(p.startTime, fc.timeZone) === date) ?? null;
    if (!day || !night) {
      missing.push(date);
      continue;
    }
    const high = Number(day.temperature);
    const low = Number(night.temperature);
    const pop = Number(day.probabilityOfPrecipitation);
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(pop) || !day.shortForecast || !day.name) {
      missing.push(date);
      continue;
    }
    const di = Math.max(0, Number(day.number) - 1);
    const ni = Math.max(0, Number(night.number) - 1);
    const daySource = (field, extra = {}) => ({
      url: fcUrl,
      field,
      product: `NWS forecast for ${def.name}`,
      periodName: extra.periodName ?? day.name,
      startTime: extra.startTime ?? day.startTime,
      apiPeriodIndex: extra.index ?? di,
    });
    days.push({
      date,
      dateShort: dateShort(date),
      dayName: day.name,
      high,
      low,
      precip: pop,
      condition: String(day.shortForecast).trim(),
      source: {
        high: daySource(`properties.periods[${di}].temperature`, { periodName: day.name, startTime: day.startTime, index: di }),
        low: daySource(`properties.periods[${ni}].temperature`, { periodName: night.name, startTime: night.startTime, index: ni }),
        precip: daySource(`properties.periods[${di}].probabilityOfPrecipitation.value`, { periodName: day.name, startTime: day.startTime, index: di }),
        condition: daySource(`properties.periods[${di}].shortForecast`, { periodName: day.name, startTime: day.startTime, index: di }),
        dayName: daySource(`properties.periods[${di}].name`, { periodName: day.name, startTime: day.startTime, index: di }),
        nightName: daySource(`properties.periods[${ni}].name`, { periodName: night.name, startTime: night.startTime, index: ni }),
      },
    });
  }
  return { days, missing };
}

function cityNumbers(def, city) {
  const out = [];
  for (const d of city.days) {
    const datePart = String(d.date ?? "").slice(8, 10);
    if (datePart) {
      out.push(numberEntry({
        id: `${def.id}-${d.date}-date`,
        kind: "date",
        value: d.date,
        display: `Dec ${Number(datePart)}`,
        source: { ...d.source.dayName, quote: d.source.dayName.startTime ?? d.date, definition: "calendar date of the NWS forecast period in the city's local time zone" },
      }));
    }
    out.push(numberEntry({
      id: `${def.id}-${d.date}-high`,
      kind: "temperature",
      value: d.high,
      display: `${d.high}°F`,
      unit: "°F",
      source: { ...d.source.high, field: d.source.high.field, quote: `${d.high}`, definition: "daytime forecast high" },
    }));
    out.push(numberEntry({
      id: `${def.id}-${d.date}-low`,
      kind: "temperature",
      value: d.low,
      display: `${d.low}°F`,
      unit: "°F",
      source: { ...d.source.low, quote: `${d.low}`, definition: "nighttime forecast low for that calendar day" },
    }));
    out.push(numberEntry({
      id: `${def.id}-${d.date}-precip`,
      kind: "percentage",
      value: d.precip,
      display: `${d.precip}%`,
      unit: "%",
      source: { ...d.source.precip, quote: `${d.precip}`, definition: "daytime probability of precipitation" },
    }));
  }
  return out;
}

const COMMON_REGIONS = [
  "Southeast", "Southwest", "Northeast", "Northwest", "Midwest", "Plains", "Rockies", "Appalachians",
  "Great Lakes", "Ohio Valley", "Tennessee Valley", "Gulf Coast", "East Coast", "West Coast", "Mid-Atlantic",
  "New England", "Central Plains", "Southern Plains", "Northern Plains", "High Plains", "Pacific Northwest",
  "Upper Midwest", "Desert Southwest", "Mississippi Valley", "Red River Valley",
];

function addCandidatePlaces(places, candidates, products, cityCatalog) {
  const states = Object.entries(STATE_NAMES);
  const seenQuoteOffice = new Set();
  for (const c of candidates) {
    const src = (quote = c.quote) => ({ url: c.sourceUrl, field: "productText", product: `NWS ${c.office} AFD`, quote, issuanceTime: c.issuanceTime });
    for (const region of COMMON_REGIONS) {
      if (!new RegExp(`\\b${region.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(c.quote)) continue;
      const actual = c.quote.match(new RegExp(`\\b${region.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"))?.[0] ?? region;
      addPlace(places, {
        id: `region-${normName(region).replace(/\s+/g, "-")}`,
        names: [region, actual],
        kind: "region",
        source: src(quoteSentence(c.quote, actual)),
      });
    }
    // States by full name.
    for (const [abbr, full] of states) {
      if (!new RegExp(`\\b${full.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(c.quote)) continue;
      addPlace(places, {
        id: `state-${abbr}`,
        names: [full, abbr],
        kind: "state",
        source: src(quoteSentence(c.quote, full)),
        notes: `${abbr} = ${full}; NWS text uses "${full}"`,
      });
    }
    // Directional regions, including NWS state abbreviations such as "north GA" and "Middle TN".
    const dir = "(?:[Nn]ortheast|[Nn]orthwest|[Ss]outheast|[Ss]outhwest|[Nn]orth|[Ss]outh|[Ee]ast|[Ww]est|[Cc]entral|[Mm]iddle|[Ss]outhern|[Nn]orthern|[Cc]oastal|[Uu]pper|[Ll]ower)";
    const re = new RegExp(`\\b(${dir}(?:\\s+and\\s+${dir})?\\s+)([A-Z][A-Za-z]+|[A-Z]{2})\\b`, "g");
    for (const m of c.quote.matchAll(re)) {
      const raw = m[0].replace(/\s+/g, " ").trim();
      const tail = m[2];
      const names = [raw];
      const titleRaw = raw.charAt(0).toUpperCase() + raw.slice(1);
      if (titleRaw !== raw) names.push(titleRaw);
      let notes = null;
      if (STATE_NAMES[tail]) {
        const fullTail = STATE_NAMES[tail];
        const aliases = [raw, titleRaw, raw.replace(new RegExp(`${tail}$`), fullTail)];
        names.splice(0, names.length, ...aliases);
        notes = `${tail} = ${fullTail}`;
      }
      if (raw.toLowerCase() === "middle tn") {
        names.push("Middle Tennessee");
        notes = "TN = Tennessee";
      }
      if (raw.toLowerCase() === "north ga") {
        names.push("north Georgia");
        notes = "GA = Georgia";
      }
      // Skip generic directional phrases that do not name a state or plausible region.
      if (!STATE_NAMES[tail] && !/^[A-Z]/.test(tail)) continue;
      addPlace(places, {
        id: `region-${normName(raw).replace(/\s+/g, "-")}`,
        names,
        kind: "region",
        source: src(quoteSentence(c.quote, raw)),
        ...(notes ? { notes } : {}),
      });
    }
    // "the plateau" is how OHX names its local plateau.
    if (/\bplateau\b/i.test(c.quote)) {
      addPlace(places, {
        id: "region-plateau",
        names: ["plateau", "the plateau"],
        kind: "region",
        source: src(quoteSentence(c.quote, "plateau")),
      });
    }
  }
  // NWS office headers give "Chicago/Romeoville IL" for the Chicago area.
  for (const p of products) {
    const header = String(p.productText ?? "").match(/National Weather Service ([^\n]+)/);
    if (!header) continue;
    for (const city of cityCatalog) {
      if (!new RegExp(`\\b${city.city}\\b`).test(header[1])) continue;
      addPlace(places, {
        id: `region-${city.id}-area`,
        names: [`${city.city} area`],
        kind: "region",
        source: { url: p.sourceUrl, field: "productText (office header)", product: `NWS ${p.office} AFD`, quote: header[0].trim(), issuanceTime: p.issuanceTime },
      });
    }
  }
  // The current FFC discussion says "north GA" in its key messages; alias it
  // even when the exact directional token was already covered above.
  if (candidates.some((c) => /\bnorth GA\b/.test(c.quote))) {
    const c = candidates.find((x) => /\bnorth GA\b/.test(x.quote));
    addPlace(places, {
      id: "region-north-georgia",
      names: ["north Georgia", "north GA"],
      kind: "region",
      source: { url: c.sourceUrl, field: "productText", product: `NWS ${c.office} AFD`, quote: quoteSentence(c.quote, "north GA"), issuanceTime: c.issuanceTime },
      notes: "GA = Georgia",
    });
  }
  // Avoid repeated identical sentence scans doing nothing; kept for clarity.
  void seenQuoteOffice;
}

function quoteSentence(text, needle) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  const idx = flat.toLowerCase().indexOf(String(needle).toLowerCase());
  if (idx < 0) return flat.slice(0, 240);
  const start = flat.lastIndexOf(". ", idx);
  const from = start >= 0 ? start + 2 : 0;
  let end = flat.length;
  for (const stop of [". ", " ... "]) {
    const at = flat.indexOf(stop, idx + needle.length);
    if (at >= 0 && at + stop.length < end) end = at + (stop === ". " ? 1 : 0);
  }
  return flat.slice(from, Math.min(end, from + 420)).trim();
}

function addOutlookPlaces(places, disc, highest, discussionUrl) {
  if (!disc) return;
  const areaExact = disc.areaExact ?? "";
  const area = speakableArea(areaExact);
  const source = (quote) => ({ url: discussionUrl, field: "productText (headline ...THERE IS A ... RISK ...)", product: "SPC Day 2 Convective Outlook", quote });
  if (area) {
    const names = [area];
    if (/coastal carolinas/i.test(area)) names.push("coastal Carolinas", "Carolinas");
    addPlace(places, { id: "outlook-risk-area", names, kind: "outlook_area", source: source(disc.headline ?? `...THERE IS A ${highest?.label2?.toUpperCase() ?? "RISK"} FOR ${areaExact}...`) });
  }
  const summary = disc.summary ?? "";
  const summarySource = (quote) => ({ url: discussionUrl, field: "productText (...SUMMARY...) ", product: "SPC Day 2 Convective Outlook", quote });
  for (const [abbr, full] of Object.entries(STATE_NAMES)) {
    if (!new RegExp(`\\b${full.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(summary)) continue;
    addPlace(places, { id: `state-${abbr}`, names: [full, abbr], kind: "state", source: summarySource(quoteSentence(summary, full)) });
  }
  if (/\bcoastal South and North Carolina\b/.test(summary)) {
    addPlace(places, {
      id: "state-SC",
      names: ["South Carolina", "SC"],
      kind: "state",
      source: summarySource(quoteSentence(summary, "coastal South and North Carolina")),
      notes: "South Carolina is named in the phrase \"coastal South and North Carolina\" in SPC's summary",
    });
  }
  for (const phrase of ["coastal South and North Carolina", "South Carolina", "North Carolina"]) {
    if (!summary.includes(phrase) && !disc.headline?.includes(phrase.toUpperCase())) continue;
    addPlace(places, {
      id: `outlook-${normName(phrase).replace(/\s+/g, "-")}`,
      names: [phrase],
      kind: "outlook_area",
      source: summary.includes(phrase) ? summarySource(quoteSentence(summary, phrase)) : source(disc.headline),
    });
  }
  const detail = disc.detailText ?? "";
  if (detail) {
    const detailSource = (quote) => ({ url: discussionUrl, field: "productText (SPC discussion section)", product: "SPC Day 2 Convective Outlook", quote });
    for (const [abbr, full] of Object.entries(STATE_NAMES)) {
      if (!new RegExp(`\\b${full.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(detail)) continue;
      addPlace(places, { id: `state-${abbr}`, names: [full, abbr], kind: "state", source: detailSource(quoteSentence(detail, full)) });
    }
    for (const region of COMMON_REGIONS) {
      if (!new RegExp(`\\b${region.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(detail)) continue;
      addPlace(places, { id: `region-${normName(region).replace(/\s+/g, "-")}`, names: [region], kind: "region", source: detailSource(quoteSentence(detail, region)) });
    }
    for (const phrase of ["Outer Banks", "coastal Carolinas", "coastal South and North Carolina"]) {
      if (!new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(detail)) continue;
      addPlace(places, { id: `outlook-detail-${normName(phrase).replace(/\s+/g, "-")}`, names: [phrase], kind: "outlook_area", source: detailSource(quoteSentence(detail, phrase)) });
    }
    const dir = "(?:[Nn]ortheast|[Nn]orthwest|[Ss]outheast|[Ss]outhwest|[Nn]orth|[Ss]outh|[Ee]ast|[Ww]est|[Cc]entral|[Mm]iddle|[Ss]outhern|[Nn]orthern|[Cc]oastal|[Uu]pper|[Ll]ower)";
    const re = new RegExp(`\\b(${dir}(?:\\s+and\\s+${dir})?\\s+)([A-Z][A-Za-z]+|[A-Z]{2})\\b`, "g");
    for (const m of detail.matchAll(re)) {
      const raw = m[0].replace(/\s+/g, " ").trim();
      const tail = m[2];
      if (!STATE_NAMES[tail] && !/^[A-Z]/.test(tail)) continue;
      const names = [raw, raw.charAt(0).toUpperCase() + raw.slice(1)];
      if (STATE_NAMES[tail]) names.push(raw.replace(new RegExp(`${tail}$`), STATE_NAMES[tail]));
      addPlace(places, {
        id: `outlook-detail-${normName(raw).replace(/\s+/g, "-")}`,
        names: [...new Set(names)],
        kind: "outlook_region",
        source: detailSource(quoteSentence(detail, raw)),
        ...(STATE_NAMES[tail] ? { notes: `${tail} = ${STATE_NAMES[tail]}` } : {}),
      });
    }
  }
}

export function buildGuardContext(data) {
  const chunks = [];
  for (const city of data.cities) {
    chunks.push(`${city.name} (${city.city}, ${city.stateName}). NWS office ${city.office}. Forecast updated ${city.updated ?? ""}.`);
    for (const d of city.days) {
      chunks.push(`${city.name} ${d.dateShort} ${d.dayName}: high ${d.high}°F, low ${d.low}°F, precipitation chance ${d.precip}%, ${d.condition}.`);
    }
  }
  for (const p of data.factRegistry.places) {
    chunks.push(p.names.join(", "));
    if (p.source?.quote) chunks.push(p.source.quote);
  }
  if (data.outlook) {
    chunks.push(data.outlook.headline ?? "");
    chunks.push(data.outlook.summary ?? "");
    chunks.push(data.outlook.detailText ?? "");
    chunks.push(data.outlook.riskArea ?? "");
    chunks.push(data.outlook.timing ?? "");
    chunks.push("SPC Day " + data.outlook.day + " Convective Outlook");
  }
  for (const c of data.candidates ?? []) chunks.push(c.quote);
  for (const a of data.afds ?? []) chunks.push(a.productText);
  return chunks.filter(Boolean);
}

/**
 * Gather everything needed for one forecast date.
 * @param {{ date: string, env?: Record<string,string|undefined>, nowMs?: number }} opts
 */
export async function gatherForecastData({ date, env = process.env, nowMs = Date.now() }) {
  assertIsoDate(date);
  const targetDates = forecastDates(date, 3);
  const fetchedAt = new Date(nowMs).toISOString();
  const dropped = [];

  const { cities: defs, dropped: droppedCities } = forecastCities(env);
  for (const d of droppedCities) dropped.push({ section: "city_forecasts", source: "FORECAST_CITIES", reason: `${d.name}: ${d.reason}` });
  if (!defs.length) {
    return { date, dateLong: dateLong(date), dateShort: dateShort(date), generatedAt: fetchedAt, outlook: null, cities: [], afds: [], candidates: [], dropped, factRegistry: { numbers: [], places: [], conditions: [], times: [], categories: [] }, guardContext: [], renderData: null };
  }

  // Fetch city forecasts and SPC Day 1 / Day 2 in parallel.
  const cityPromise = Promise.all(defs.map(async (def) => {
    try {
      const [pt, fc] = await Promise.all([
        nwsPoint({ lat: def.lat, lon: def.lon }),
        nwsForecast({ lat: def.lat, lon: def.lon }),
      ]);
      return { def, pt, fc };
    } catch (e) {
      return { def, pt: { ok: false, error: e.message }, fc: { ok: false, error: e.message } };
    }
  }));
  const outlookPromise = Promise.all([1, 2].map(async (day) => {
    try {
      const geo = await spcOutlook({ day, kind: "categorical" });
      return { day, geo };
    } catch (e) {
      return { day, geo: { ok: false, error: e.message, source: null } };
    }
  }));
  const [cityRaw, outlookRaw] = await Promise.all([cityPromise, outlookPromise]);

  const cities = [];
  const factNumbers = [];
  const factConditions = [];
  const factTimes = [];
  const places = [];
  const stateAdded = new Set();

  for (const { def, pt, fc } of cityRaw) {
    if (!pt?.ok) {
      dropped.push({ section: "city_forecasts", scope: def.name, reason: `NWS point failed: ${pt?.error ?? "unknown error"}` });
      continue;
    }
    if (!fc?.ok) {
      dropped.push({ section: "city_forecasts", scope: def.name, reason: `NWS forecast failed: ${fc?.error ?? "unknown error"}` });
      continue;
    }
    const fcUrl = Array.isArray(fc.source) ? fc.source[1] : fc.source;
    const pointUrl = Array.isArray(pt.source) ? pt.source[0] : pt.source;
    const timeZone = fc.timeZone ?? pt.point.timeZone;
    if (!timeZone || !fcUrl) {
      dropped.push({ section: "city_forecasts", scope: def.name, reason: "NWS forecast gave no time zone or forecast URL" });
      continue;
    }
    const { days, missing } = cityDaysFromForecast(def, fc, fcUrl, targetDates);
    if (missing.length) {
      dropped.push({ section: "city_forecasts", scope: def.name, reason: `NWS forecast has no complete day/night period for ${missing.join(", ")} in ${timeZone}` });
      if (days.length !== targetDates.length) continue;
    }
    const city = {
      id: def.id,
      name: def.name,
      city: def.city,
      state: def.state,
      stateName: def.stateName,
      lat: def.lat,
      lon: def.lon,
      office: fc.office ?? pt.point.office,
      timeZone,
      updated: fc.updateTime ?? null,
      updatedLabel: fc.updateTime ? localClockLabel(fc.updateTime, timeZone) : null,
      pointUrl,
      forecastUrl: fcUrl,
      nearestPlace: pt.point.nearestPlace ?? def.name,
      days,
    };
    cities.push(city);
    factNumbers.push(...cityNumbers(def, city));
    if (city.updatedLabel) {
      factTimes.push({
        id: `${def.id}-updated`,
        value: city.updatedLabel,
        source: {
          url: fcUrl,
          field: "properties.updateTime",
          product: `NWS forecast for ${def.name}`,
          quote: String(fc.updateTime ?? ""),
        },
      });
    }

    addPlace(places, {
      id: `city-${def.id}`,
      names: [def.name, def.city, ...(def.aliases ?? [])],
      kind: "city",
      source: { url: pointUrl, field: "properties.relativeLocation.properties.city and .state", product: `NWS point ${def.lat},${def.lon}`, quote: pt.point.nearestPlace ?? def.name },
    });
    if (!stateAdded.has(def.state)) {
      stateAdded.add(def.state);
      addPlace(places, {
        id: `state-${def.state}`,
        names: [def.stateName, def.state],
        kind: "state",
        source: { url: pointUrl, field: "properties.relativeLocation.properties.state", product: `NWS point ${def.lat},${def.lon}`, quote: def.state },
        notes: `${def.state} = ${def.stateName}; NWS returns the state code`,
      });
    }
    for (const d of city.days) {
      factConditions.push({
        id: `${def.id}-${d.date}-condition`,
        city: def.name,
        date: d.date,
        value: d.condition,
        source: { url: fcUrl, field: d.source.condition.field, product: `NWS forecast for ${def.name}`, periodName: d.dayName, startTime: d.source.condition.startTime },
      });
    }
  }

  // Date provenance: the first successful city's Sunday period startTime in
  // its own local zone is the source for the date spoken on air.
  let dateFact = null;
  if (cities.length) {
    const c0 = cities[0];
    const d0 = c0.days[0];
    dateFact = {
      id: "forecast-date",
      kind: "date",
      value: date,
      display: dateLong(date),
      tokens: [...String(date).split("-"), String(Number(date.slice(5, 7))), String(Number(date.slice(8, 10)))],
      source: {
        url: c0.forecastUrl,
        field: d0.source.dayName.field.replace(/\.name$/, ".startTime"),
        product: `NWS forecast for ${c0.name}`,
        quote: d0.source.dayName.startTime,
        localDate: d0.date,
        periodName: d0.dayName,
      },
    };
  }

  // Choose the SPC outlook that covers the forecast date.
  const targetNoonMs = Date.parse(`${date}T18:00:00Z`);
  const usableOutlooks = outlookRaw.filter((o) => o.geo?.ok && !o.geo.stale);
  const covering = usableOutlooks.filter((o) => {
    const v = Date.parse(o.geo.valid ?? "");
    const e = Date.parse(o.geo.expires ?? "");
    return Number.isFinite(v) && Number.isFinite(e) && v <= targetNoonMs && targetNoonMs < e;
  });
  let chosenOutlook = covering[0] ?? null;
  if (!chosenOutlook && usableOutlooks.length) {
    const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000);
    const prefer = diff <= 0 ? 1 : 2;
    chosenOutlook = usableOutlooks.find((o) => o.day === prefer) ?? usableOutlooks[0];
  }

  let outlook = null;
  let renderOutlook = null;
  const factCategories = [];

  if (!chosenOutlook) {
    const errors = outlookRaw.map((o) => `Day ${o.day}: ${o.geo?.error ?? "unavailable"}`).join("; ");
    dropped.push({ section: "severe_outlook", reason: `SPC Day 1/Day 2 categorical outlook unavailable (${errors})` });
  } else {
    const day = chosenOutlook.day;
    const geo = chosenOutlook.geo;
    const cats = (geo.features ?? []).filter((f) => f.type === "category");
    const highest = cats.slice().sort((a, b) => Number(b.value ?? -1) - Number(a.value ?? -1))[0] ?? null;
    const severe = !!highest && Number(highest.value) > 0;
    const geojsonUrl = outlookUrls(day, "categorical").main;
    let discussion = null;
    let discussionUrl = null;
    let discRes = null;
    if (severe) {
      discRes = await spcOutlookText({ day });
      if (discRes.ok) {
        discussionUrl = discRes.source;
        discussion = parseOutlookDiscussion(discRes.text, { highestName: highest.label2?.replace(/\s*Risk$/i, "") ?? null });
      }
    }
    if (severe && (!discRes?.ok || !discussion?.summary || !discussion?.areaExact || !discussion?.timing)) {
      const why = !discRes?.ok ? `SPC Day ${day} discussion failed: ${discRes?.error ?? "unavailable"}` : "SPC discussion had no usable risk area or timing";
      dropped.push({ section: "severe_outlook", reason: why });
    } else {
      let parsedRender = null;
      try {
        const raw = await weatherClient().getJson(geojsonUrl, { ttlMs: TTL.medium });
        const parsed = parseCategorical(raw.data);
        parsedRender = {
          ok: true,
          mode: "live",
          day,
          issued: parsed.issued ?? geo.issued ?? null,
          valid: parsed.valid ?? geo.valid ?? null,
          expires: parsed.expires ?? geo.expires ?? null,
          empty: parsed.empty,
          categories: parsed.categories,
        };
        renderOutlook = parsedRender;
      } catch (e) {
        dropped.push({ section: "outlook_map_geometry", reason: `SPC GeoJSON for map failed: ${e.message}` });
      }
      const category = highest?.label2 ?? (highest ? highest.label : null);
      const categoryName = highest ? (highest.label === "TSTM" ? "General Thunderstorms" : String(highest.label2 ?? highest.label).replace(/\s*Risk$/i, "")) : null;
      outlook = {
        day,
        severe,
        cheifRequired: severe && Number(highest.value) >= 3,
        label: highest?.label ?? null,
        category: severe ? category : category,
        categoryName,
        level: highest?.value ?? null,
        riskArea: severe ? speakableArea(discussion?.areaExact) : null,
        riskAreaExact: severe ? discussion?.areaExact ?? null : null,
        timing: severe ? discussion?.timing ?? null : null,
        timingSentence: severe && discussion?.summary && discussion?.timing ? quoteSentence(discussion.summary, discussion.timing) : null,
        summary: discussion?.summary ?? null,
        headline: discussion?.headline ?? null,
        detailText: discussion?.detailText ?? null,
        sections: discussion?.sections ?? [],
        issued: geo.issued ?? null,
        valid: geo.valid ?? null,
        expires: geo.expires ?? null,
        sources: {
          geojsonUrl,
          discussionUrl,
          forecastDiscussionProduct: discRes?.text ? "SPC Day " + day + " Convective Outlook text" : null,
        },
      };
      factNumbers.push(numberEntry({
        id: `outlook-day-${day}`,
        kind: "outlook_day",
        value: day,
        display: `Day ${day}`,
        source: {
          url: discussionUrl ?? geojsonUrl,
          field: discussionUrl ? `productText header "Day ${day} Convective Outlook"` : `outlook URL day${day}otlk_cat.nolyr.geojson`,
          product: `SPC Day ${day} Convective Outlook`,
          quote: discussionUrl ? (discRes.text.match(/Day \d Convective Outlook[^\n]*/)?.[0] ?? `Day ${day}`) : geojsonUrl,
        },
      }));
      for (const c of cats) {
        factCategories.push({
          id: `category-${c.label}`,
          label: c.label,
          value: c.value,
          display: c.label === "TSTM" ? "General Thunderstorms" : String(c.label2 ?? c.label),
          source: {
            url: geojsonUrl,
            field: "features[].properties.LABEL and LABEL2",
            product: `SPC Day ${day} categorical outlook`,
            quote: `${c.label} / ${c.label2 ?? c.label}`,
          },
        });
      }
      if (severe && discussion) {
        addOutlookPlaces(places, discussion, highest, discussionUrl);
        factTimes.push({
          id: "outlook-timing",
          value: discussion.timing,
          source: { url: discussionUrl, field: "productText (...SUMMARY...)", product: `SPC Day ${day} Convective Outlook`, quote: discussion.summary },
        });
      } else if (discussionUrl && discussion?.summary) {
        factTimes.push({ id: "outlook-timing", value: discussion.timing, source: { url: discussionUrl, field: "productText (...SUMMARY...)", product: `SPC Day ${day} Convective Outlook`, quote: discussion.summary } });
      }
    }
  }

  // NWS AFDs for the forecast offices behind the cities that loaded.
  const offices = [...new Set(cities.map((c) => c.office).filter(Boolean))];
  const afdRaws = await Promise.all(offices.map(async (office) => {
    try {
      const r = await nwsProduct({ type: "AFD", office });
      return { office, r };
    } catch (e) {
      return { office, r: { ok: false, error: e.message, source: null } };
    }
  }));
  const afds = [];
  for (const { office, r } of afdRaws) {
    if (!r.ok || !r.productText) {
      dropped.push({ section: "big_picture", scope: office, partial: true, reason: `NWS ${office} AFD failed: ${r.error ?? "unavailable"}` });
      continue;
    }
    const sourceUrl = Array.isArray(r.source) ? r.source[1] : r.source;
    afds.push({
      office,
      issuanceTime: r.issuanceTime ?? null,
      productName: r.productName ?? "Area Forecast Discussion",
      sourceUrl,
      listUrl: Array.isArray(r.source) ? r.source[0] : null,
      productText: r.productText,
    });
  }
  let candidates = [];
  if (afds.length) {
    candidates = extractBigPictureCandidates(afds);
    addCandidatePlaces(places, candidates, afds, defs);
  }
  if (!candidates.length) dropped.push({ section: "big_picture", reason: "No usable NWS AFD facts were available." });

  // If the forecast date is in the past relative to the fetched NWS update,
  // periods would already be missing and the city loop reported that.
  const data = {
    date,
    dateLong: dateLong(date),
    dateShort: dateShort(date),
    generatedAt: fetchedAt,
    outlook,
    cities,
    afds,
    candidates,
    dropped,
    factRegistry: {
      numbers: [dateFact, ...(outlook ? factNumbers.filter((n) => n.kind === "outlook_day") : []), ...factNumbers.filter((n) => n.kind !== "outlook_day")].filter(Boolean),
      places,
      conditions: factConditions,
      times: factTimes,
      categories: factCategories,
    },
    renderData: {
      date,
      dateLong: dateLong(date),
      dateShort: dateShort(date),
      generatedAt: fetchedAt,
      outlook: renderOutlook,
      outlookBrief: outlook ? { day: outlook.day, severe: outlook.severe, category: outlook.category, riskArea: outlook.riskArea, timing: outlook.timing, summary: outlook.summary, issued: outlook.issued, valid: outlook.valid, expires: outlook.expires } : null,
      cities: cities.map((c) => ({
        id: c.id,
        name: c.name,
        city: c.city,
        state: c.state,
        stateName: c.stateName,
        lat: c.lat,
        lon: c.lon,
        office: c.office,
        timeZone: c.timeZone,
        updated: c.updated,
        updatedLabel: c.updatedLabel,
        nearestPlace: c.nearestPlace,
        days: c.days.map((d) => ({ date: d.date, dateShort: d.dateShort, dayName: d.dayName, high: d.high, low: d.low, precip: d.precip, condition: d.condition })),
      })),
      cheifRequired: !!outlook?.cheifRequired,
    },
  };
  data.guardContext = buildGuardContext(data);
  return data;
}
