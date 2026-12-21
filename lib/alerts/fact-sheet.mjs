// The fact sheet a presenter reads a warning from: built in code from the NWS
// alert, never by a model. Every field is copied or parsed from the alert as
// NWS issued it (event, status, counties, the place list in order, hazard,
// source, impact, motion, the "will be near" times), and every time is given
// in the county's local zone, never the issuing office's headline zone.
//
// refreshFactSheet() re-reads a sheet against the sync clock (the replay
// clock in a replay): "will be near" times that have passed are removed, and
// the sheet says whether the alert is active, cancelled or expired.
//
// Pure functions, no I/O. Used by the alert sync (lib/alerts/sync.mjs), the
// hub's alert registry and speak guard, and the presenter tools.

import { rankKey } from "../weather/alerts.mjs";
import { parseTime } from "../weather/result.mjs";
import { STATE_TIME_ZONES, TZ_OFFSETS, areasOf, emergencyLabel, eventKeyOf, tierOf } from "./overlay-data.mjs";

/** NWS zone abbreviation -> IANA zone. */
export const ABBR_TIME_ZONES = {
  EST: "America/New_York", EDT: "America/New_York",
  CST: "America/Chicago", CDT: "America/Chicago",
  MST: "America/Denver", MDT: "America/Denver",
  PST: "America/Los_Angeles", PDT: "America/Los_Angeles",
  AKST: "America/Anchorage", AKDT: "America/Anchorage",
  HST: "Pacific/Honolulu", HDT: "Pacific/Honolulu",
  AST: "America/Puerto_Rico", ADT: "America/Puerto_Rico",
  SST: "Pacific/Pago_Pago", CHST: "Pacific/Guam",
};

/** IANA zone -> the spoken zone name ("Central"). */
export const ZONE_NAMES = {
  "America/New_York": "Eastern", "America/Detroit": "Eastern", "America/Indiana/Indianapolis": "Eastern", "America/Kentucky/Louisville": "Eastern",
  "America/Chicago": "Central", "America/Indiana/Knox": "Central", "America/Menominee": "Central",
  "America/Denver": "Mountain", "America/Phoenix": "Mountain", "America/Boise": "Mountain",
  "America/Los_Angeles": "Pacific", "America/Anchorage": "Alaska", "Pacific/Honolulu": "Hawaii",
  "America/Puerto_Rico": "Atlantic", "America/St_Thomas": "Atlantic", "Pacific/Guam": "Chamorro", "Pacific/Pago_Pago": "Samoa",
};

export const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico",
  VI: "U.S. Virgin Islands", GU: "Guam", AS: "American Samoa",
};

const ZONE_ABBR_RE = "(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT|HST|HDT|AST|ADT|SST|CHST)";

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** "Coffee, AL" -> { area, county, state, stateName, label } */
export function countyOf(area) {
  const s = clean(area);
  const m = s.match(/^(.*?),\s*([A-Z]{2})$/);
  if (!m) return { area: s, county: s, state: null, stateName: null, label: s };
  const [, name, st] = m;
  const unit = st === "LA" ? "Parish" : st === "AK" ? "Borough" : "County";
  const stateName = STATE_NAMES[st] ?? st;
  const already = /\b(County|Parish|Borough|City)$/i.test(name);
  return { area: s, county: name, state: st, stateName, label: `${name}${already ? "" : ` ${unit}`}, ${stateName}` };
}

/** Zone abbreviations NWS used for times in the description text ("415 PM CST"), in order of first use. */
export function textZones(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(new RegExp(`\\b\\d{1,4}\\s*(?:AM|PM)\\s+${ZONE_ABBR_RE}\\b`, "gi"))) {
    const z = m[1].toUpperCase();
    if (!out.includes(z)) out.push(z);
  }
  return out;
}

/**
 * The county's local IANA zone. States in one zone come from the state table;
 * otherwise from the zone NWS wrote in the warning's own text times (the text
 * uses the warned county's zone; the headline uses the office's zone and is
 * never used). Mixed or unknown: null.
 */
export function localTimeZone({ areas = [], description = "" } = {}) {
  const states = new Set();
  for (const a of areas) {
    const m = String(a).match(/,\s*([A-Z]{2})$/);
    if (m) states.add(m[1]);
  }
  const fromStates = new Set([...states].map((s) => STATE_TIME_ZONES[s] ?? null));
  if (states.size && !fromStates.has(null) && fromStates.size === 1) return [...fromStates][0];
  const zones = new Set(textZones(description).map((z) => ABBR_TIME_ZONES[z]).filter(Boolean));
  return zones.size === 1 ? [...zones][0] : null;
}

/** Format an instant in an IANA zone: { time: "4:15 PM", abbr: "CST", local: "4:15 PM CST", spoken: "4:15 PM Central", date } */
export function localTime(ms, timeZone) {
  if (ms == null || !timeZone) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short", weekday: "short", month: "short", day: "numeric" }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  const time = `${get("hour")}:${get("minute")} ${get("dayPeriod")}`.trim();
  let abbr = get("timeZoneName");
  if (!/^[A-Z]{2,5}$/.test(abbr)) abbr = abbr.replace(/^GMT.*/, "") || abbr;
  const name = ZONE_NAMES[timeZone] ?? null;
  return { time, abbr, local: `${time} ${abbr}`, spoken: name ? `${time} ${name}` : `${time} ${abbr}`, date: `${get("weekday")} ${get("month")} ${get("day")}`, timeZone };
}

/** NWS text time "705 PM CST" near an anchor instant -> ms. */
export function nwsTextTimeToMs(hhmm, ampm, abbr, anchorMs) {
  const off = TZ_OFFSETS[String(abbr).toUpperCase()];
  if (off == null || anchorMs == null) return null;
  const n = Number(hhmm);
  let h = n >= 100 ? Math.floor(n / 100) : n;
  const m = n >= 100 ? n % 100 : 0;
  if (h === 12) h = 0;
  if (String(ampm).toUpperCase() === "PM") h += 12;
  const local = new Date(anchorMs + off * 3600_000); // anchor's wall date in that zone
  let ms = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, m) - off * 3600_000;
  if (ms < anchorMs - 12 * 3600_000) ms += 86_400_000;
  if (ms > anchorMs + 18 * 3600_000) ms -= 86_400_000;
  return ms;
}

/** Split an NWS list "A, B, and C." / "A and B" into names, in order. */
export function splitPlaceList(s) {
  const t = clean(s).replace(/\.\.\.$/, "").replace(/\.$/, "");
  if (!t) return [];
  // NWS lists use commas and one final "and"; an "and" inside an item
  // ("West and East Lealman") stays.
  const parts = t.split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
  const last = parts.pop() ?? "";
  if (/^and\s+/i.test(last)) parts.push(last.replace(/^and\s+/i, ""));
  else {
    const i = last.toLowerCase().lastIndexOf(" and ");
    if (i > 0) parts.push(last.slice(0, i).trim(), last.slice(i + 5).trim());
    else parts.push(last);
  }
  return parts.filter(Boolean);
}

const titleCaseWord = (w) => (w.length <= 1 ? w : w.charAt(0) + w.slice(1).toLowerCase());
/** "WINTER SPRINGS" -> "Winter Springs" (watch text is all capitals). */
export function titleCase(s) {
  return String(s).split(/(\s+|-)/).map((w) => (/^[A-Z'.]+$/.test(w) ? titleCaseWord(w) : w)).join("");
}

function sectionAfter(text, re) {
  const m = text.match(re);
  return m ? clean(m[1]) : null;
}

/**
 * Parse the NWS description text of a warning or watch.
 * @param {string} description
 * @param {{ sentMs?: number | null }} [o]
 */
export function parseDescription(description, { sentMs = null } = {}) {
  const raw = String(description ?? "").replace(/\r/g, "");
  // Paragraphs: blank-line separated; join wrapped lines.
  const paras = raw.split(/\n\s*\n/).map((p) => p.replace(/\n/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = paras.join("\n");

  const areaText = sectionAfter(text, /\*?\s*[A-Z][A-Za-z ]+ (?:Warning|Watch|Emergency) for\.\.\.\s*(.+?)(?:\n|$)/);
  const untilText = sectionAfter(text, /\*\s*(Until [^.\n]+)\./);
  const at = text.match(/\bAt (\d{3,4}) (AM|PM) ([A-Z]{3,4}), ([^\n]*?\.)(?=\s|$)/);
  const locationSentence = at ? clean(`At ${at[1]} ${at[2]} ${at[3]}, ${at[4]}`) : null;
  const motion = locationSentence ? (locationSentence.match(/\b(moving [a-z\- ]+? at \d+ mph|nearly stationary|stationary)\b/i) ?? [])[1] ?? null : null;
  const hazard = sectionAfter(text, /HAZARD\.\.\.(.+?)(?:\n|$)/);
  const source = sectionAfter(text, /SOURCE\.\.\.(.+?)(?:\n|$)/);
  const impact = sectionAfter(text, /IMPACT\.\.\.(.+?)(?:\n|$)/);

  const places = [];
  const add = (list) => {
    for (const p of list) if (p && !places.some((x) => x.toLowerCase() === p.toLowerCase())) places.push(p);
  };
  const near = [];
  // "The tornado will be near..." / "This dangerous storm will be near..." / "Severe thunderstorms will be near..."
  const nearBlock = raw.match(/will be near\.\.\.\s*\n([\s\S]*?)(?:\n\s*\n|$)/i);
  if (nearBlock) {
    const block = nearBlock[1].replace(/\n/g, " ").replace(/\s+/g, " ");
    for (const m of block.matchAll(/\s*(.+?) around (\d{3,4}) (AM|PM) ([A-Z]{3,4})\.?(?=\s|$)/g)) {
      const names = splitPlaceList(m[1]);
      const ms = nwsTextTimeToMs(m[2], m[3], m[4], sentMs);
      near.push({ places: names, nwsTime: `${m[2]} ${m[3]} ${m[4]}`, atMs: ms, at: ms == null ? null : new Date(ms).toISOString() });
    }
  }
  const locImpacted = text.match(/Locations impacted include\.\.\.\s*([^\n]+)/i);
  if (locImpacted) add(splitPlaceList(locImpacted[1]));
  for (const n of near) add(n.places);
  const other = text.match(/Other locations (?:impacted|in the path)[^.]*? include ([^\n]+?\.)(?:\s|$)/i);
  if (other) add(splitPlaceList(other[1]));
  const watchCities = raw.match(/THIS INCLUDES THE CITIES OF\s+([\s\S]+?)\.\s*(?:\n|$)/);
  if (watchCities) add(splitPlaceList(watchCities[1].replace(/\n/g, " ")).map(titleCase));
  const alsoIncludes = [];
  for (const m of text.matchAll(/\bThis includes ([^\n]+?\.)(?=\s|$)/g)) alsoIncludes.push(clean(m[1]));
  const watchNumber = (raw.match(/\b(TORNADO|SEVERE THUNDERSTORM) WATCH (\d+)/) ?? [])[2] ?? null;

  return { text: raw, areaText, untilText, locationSentence, motion, hazard, source, impact, places, willBeNear: near, alsoIncludes, watchNumber: watchNumber ? Number(watchNumber) : null };
}

/** Observed / radar indicated, from the NWS tags (current message only). */
export function detectionOf(params = {}, parsedSource = null, event = "") {
  const first = (v) => (Array.isArray(v) ? v[0] : v) ?? null;
  const tor = first(params.tornadoDetection);
  const wind = first(params.windThreat);
  const hail = first(params.hailThreat);
  const tag = /^Tornado/.test(event) ? tor : wind ?? hail ?? null;
  if (tag) return { tag: String(tag).toUpperCase(), spoken: String(tag).toLowerCase() };
  if (parsedSource && /confirmed|observed|reported/i.test(parsedSource)) return { tag: "OBSERVED", spoken: "observed", from: "SOURCE" };
  if (parsedSource && /radar indicated/i.test(parsedSource)) return { tag: "RADAR INDICATED", spoken: "radar indicated", from: "SOURCE" };
  return null;
}

/** One number for severity order: lower is more severe (tornado emergency < tornado warning < severe thunderstorm warning < ...). */
export function severityRank(a) {
  const k = rankKey(a);
  return k[0] * 100 + k[1] * 10 + k[2];
}

/** The status of an NWS message: new, update, cancel or expire. */
export function statusOf(a) {
  const actions = (a.vtec ?? []).filter((v) => v.productClass === "O" || v.productClass == null).map((v) => v.action);
  if (actions.length && actions.every((x) => x === "EXP")) return "expire";
  if (a.messageType === "Cancel" || (actions.length && actions.every((x) => x === "CAN" || x === "EXP"))) return "cancel";
  if (a.messageType === "Update" || actions.some((x) => ["CON", "EXT", "EXA", "EXB", "UPG", "COR"].includes(x))) return "update";
  return "new";
}

/**
 * Build the fact sheet for a mapped alert (lib/weather/alerts.mjs mapAlert,
 * plus `factSource` from lib/alerts/diff.mjs: description, instruction,
 * parameters).
 * @param {any} a
 * @param {{ status?: "new" | "update" | "cancel" | "expire", nowMs?: number | null, mode?: string, endedBy?: any }} [o]
 */
export function buildFactSheet(a, { status, nowMs = null, mode = "live", endedBy = null } = {}) {
  const src = a.factSource ?? {};
  const params = src.parameters ?? {};
  const sentMs = parseTime(a.sent);
  const desc = src.description ?? "";
  const parsed = parseDescription(desc, { sentMs });
  const areas = areasOf(a.areaDesc);
  const first0 = (v) => (Array.isArray(v) ? v[0] : v) ?? "";
  const timeZone = localTimeZone({ areas, description: `${desc}\n${first0(params.NWSheadline)}` });
  const untilMs = parseTime(a.until);
  const st = status ?? statusOf(a);
  const det = detectionOf(params, parsed.source, a.event);
  const first = (v) => (Array.isArray(v) ? v[0] : v) ?? null;
  const nwsHeadline = first(params.NWSheadline);
  const sheet = {
    id: a.id,
    key: eventKeyOf(a),
    event: a.event,
    emergencyLabel: emergencyLabel(a),
    status: st,
    tier: tierOf(a),
    rank: severityRank(a),
    sent: a.sent ?? null,
    issuedLocal: localTime(sentMs, timeZone)?.local ?? null,
    senderName: a.senderName ?? null,
    counties: areas.map(countyOf),
    areaText: parsed.areaText,
    places: parsed.places,
    alsoIncludes: parsed.alsoIncludes,
    timeZone,
    timeZoneName: timeZone ? ZONE_NAMES[timeZone] ?? null : null,
    textZones: textZones(`${desc}\n${first0(params.NWSheadline)}`),
    tornadoPossible: first(params.tornadoDetection) === "POSSIBLE",
    expires: untilMs == null ? null : { at: new Date(untilMs).toISOString(), ...localTime(untilMs, timeZone) },
    untilFurtherNotice: a.untilSource === "until_further_notice",
    hazard: parsed.hazard,
    source: parsed.source,
    impact: parsed.impact,
    location: parsed.locationSentence,
    motion: parsed.motion,
    detection: det?.spoken ?? null,
    maxWindGust: first(params.maxWindGust),
    maxHailSize: first(params.maxHailSize),
    damageThreat: first(params.tornadoDamageThreat) ?? first(params.thunderstormDamageThreat) ?? first(params.flashFloodDamageThreat) ?? null,
    willBeNearAll: parsed.willBeNear.map((n) => ({ places: n.places, nwsTime: n.nwsTime, at: n.at, ...(n.atMs != null && timeZone ? { local: localTime(n.atMs, timeZone).local, spoken: localTime(n.atMs, timeZone).spoken } : {}) })),
    instruction: src.instruction ?? null,
    nwsHeadline: nwsHeadline ?? null,
    headline: a.headline ?? null,
    watchNumber: parsed.watchNumber,
    text: desc,
    mode,
  };
  if (st === "cancel" || st === "expire") {
    const by = endedBy ?? a;
    const byDesc = by.factSource?.description ?? null;
    sheet.end = {
      by: by.id ?? null,
      sent: by.sent ?? null,
      sentLocal: localTime(parseTime(by.sent), timeZone)?.local ?? null,
      counties: areasOf(by.areaDesc).map(countyOf),
      text: byDesc,
      nwsHeadline: first(by.factSource?.parameters?.NWSheadline) ?? null,
    };
  }
  return refreshFactSheet(sheet, nowMs);
}

/**
 * The sheet as of the sync clock: past "will be near" times removed, state
 * active / cancelled / expired.
 */
export function refreshFactSheet(sheet, nowMs) {
  if (!sheet) return sheet;
  const s = { ...sheet };
  const t = nowMs ?? null;
  s.asOf = t == null ? null : new Date(t).toISOString();
  s.asOfLocal = t == null || !s.timeZone ? null : localTime(t, s.timeZone).local;
  const all = s.willBeNearAll ?? [];
  s.willBeNear = t == null ? all : all.filter((n) => n.at == null || Date.parse(n.at) > t);
  s.pastNearRemoved = all.length - s.willBeNear.length;
  const endMs = s.expires ? Date.parse(s.expires.at) : null;
  if (s.status === "cancel") s.state = "cancelled";
  else if (s.status === "expire") s.state = t != null && endMs != null && endMs > t ? "expiring" : "expired";
  else if (t != null && endMs != null && endMs <= t) s.state = "expired";
  else s.state = "active";
  return s;
}

/** What a presenter is given: the sheet without the raw text. */
export function presenterSheet(sheet) {
  if (!sheet) return sheet;
  // headline is left out: NWS writes its "until" in the issuing office's zone.
  const { text, willBeNearAll, nearHistory, rank, tier, mode, headline, textZones: _z, ...rest } = sheet;
  const out = { ...rest };
  out.counties = (sheet.counties ?? []).map((c) => c.label);
  if (sheet.end) out.end = { ...sheet.end, counties: sheet.end.counties.map((c) => c.label), text: sheet.end.text };
  return out;
}

const listWords = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The counties as said: "Coffee County, Alabama" / "Giles and Lawrence Counties, Tennessee". */
export function spokenCounties(counties) {
  const byState = new Map();
  for (const c of counties ?? []) {
    const k = c.stateName ?? "";
    byState.set(k, [...(byState.get(k) ?? []), c]);
  }
  const parts = [];
  for (const [state, cs] of byState) {
    if (!state) {
      parts.push(listWords(cs.map((c) => c.label)));
      continue;
    }
    const unit = cs[0].state === "LA" ? "Parish" : cs[0].state === "AK" ? "Borough" : "County";
    const names = cs.map((c) => c.county);
    parts.push(names.length === 1 ? `${names[0]} ${unit}, ${state}` : `${listWords(names)} ${unit === "Parish" ? "Parishes" : unit === "Borough" ? "Boroughs" : "Counties"}, ${state}`);
  }
  return listWords(parts);
}

/** The first sentences of the NWS instruction, as issued ("TAKE COVER NOW!" in sentence case). */
function firstInstruction(instr) {
  const t = clean(instr).replace(/^TAKE COVER NOW!/, "Take cover now!");
  if (!t) return null;
  const sentences = t.split(/(?<=[.!])\s+/).filter((s) => !/^To repeat/i.test(s));
  return sentences.slice(0, 2).join(" ");
}

/**
 * A safe read built only from the sheet (the speak guard's fallback). Times
 * are the county's local zone; nothing is added.
 */
export function templateRead(sheet, nowMs = null) {
  const s = refreshFactSheet(sheet, nowMs ?? (sheet.asOf ? Date.parse(sheet.asOf) : null));
  const name = s.emergencyLabel ?? s.event;
  const where = spokenCounties(s.counties);
  const until = s.expires?.spoken ? ` until ${s.expires.spoken}` : "";
  if (s.status === "cancel") {
    const endWhere = s.end?.counties?.length ? spokenCounties(s.end.counties) : where;
    return `The National Weather Service has cancelled the ${name} for ${endWhere}.`;
  }
  if (s.status === "expire" || s.state === "expired") {
    if (s.state === "expiring" && s.expires?.spoken) return `The National Weather Service says the ${name} for ${where} will expire at ${s.expires.spoken}.`;
    if (s.state === "expiring") return `The National Weather Service says the ${name} for ${where} will be allowed to expire.`;
    return `The ${name} for ${where} has expired.`;
  }
  const out = [];
  if (/Watch$/.test(s.event)) {
    out.push(`A ${name}${s.watchNumber ? `, number ${s.watchNumber},` : ""} is in effect for ${where}${until}.`);
    if (s.places.length) out.push(`It includes ${listWords(s.places.slice(0, 12))}.`);
    return out.join(" ");
  }
  out.push(s.status === "update" ? `The ${name} for ${where} remains in effect${until}.` : `A ${name} is in effect for ${where}${until}.`);
  if (s.detection === "observed") out.push(s.event === "Tornado Warning" ? "The National Weather Service says this tornado is observed." : "The National Weather Service says this storm is observed.");
  else if (s.detection === "radar indicated") out.push("The National Weather Service says this is radar indicated.");
  if (s.willBeNear.length) out.push(...s.willBeNear.map((n) => `The storm will be near ${listWords(n.places)} around ${n.spoken ?? n.nwsTime}.`));
  else if (s.places.length) out.push(`Places in the warning include ${listWords(s.places.slice(0, 8))}.`);
  const instr = firstInstruction(s.instruction);
  if (instr) out.push(instr);
  return out.join(" ");
}
