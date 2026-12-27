// Number / place / proper-name traceability for the forecast show
// (lib/forecast/show/check.mjs builds the data this reads from the fact
// registry). A token or place is allowed only when it came out of a fetched
// NWS / SPC / WPC source.

import { properPhraseList } from "../voice/guard.mjs";
import { STATE_NAMES } from "./show/places.mjs";

function flat(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

function normName(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Digit tokens, ignoring thousands commas. Keeps decimals intact. */
export function numberTokens(text) {
  const clean = String(text ?? "").replace(/(?<=\d),(?=\d{3}\b)/g, "");
  return [...clean.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => m[0].replace(/^-/, ""));
}

export function allowedNumberTokens(data) {
  const set = new Set();
  for (const n of data.factRegistry.numberTokens ?? []) set.add(String(n));
  for (const n of data.factRegistry.numbers ?? []) {
    for (const t of n.tokens ?? numberTokens(n.display)) set.add(String(t));
  }
  for (const c of data.candidates ?? []) for (const t of numberTokens(c.quote)) set.add(t);
  if (data.outlook) {
    for (const t of numberTokens(data.outlook.summary ?? "")) set.add(t);
    for (const t of numberTokens(data.outlook.headline ?? "")) set.add(t);
    for (const t of numberTokens(data.outlook.detailText ?? "")) set.add(t);
    for (const t of numberTokens(data.outlook.riskAreaExact ?? "")) set.add(t);
  }
  return set;
}

function structuredTemperatureValues(data) {
  return new Set(
    (data.factRegistry.numbers ?? [])
      .filter((n) => n.kind === "temperature")
      .map((n) => String(n.value)),
  );
}

export function allowedPlaceNames(data, { spoken = true } = {}) {
  const out = [];
  const seen = new Set();
  for (const p of data.factRegistry.places ?? []) {
    for (const name of p.names ?? []) {
      const n = String(name ?? "").trim();
      if (!n) continue;
      if (spoken && /^[A-Z]{2}$/.test(n)) continue;
      const key = normName(n);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(n);
    }
  }
  return out;
}

function allowedPlaceKeySet(data) {
  return new Set(allowedPlaceNames(data, { spoken: true }).map(normName));
}

function allowedProperPhrases(data) {
  const phrases = new Set();
  const add = (s) => {
    const k = normName(s);
    if (k) phrases.add(k);
  };
  for (const c of data.factRegistry.conditions ?? []) {
    add(c.value);
    for (const w of String(c.value).split(/\s+/)) add(w);
  }
  for (const c of data.factRegistry.categories ?? []) {
    add(c.display);
    add(c.label);
  }
  if (data.outlook?.category) add(data.outlook.category);
  for (const w of [
    "Gale", "Cheif", "Derecho", "SPC", "NWS", "NOAA", "MRMS", "Census", "Bureau", "Day", "Risk", "Convective", "Outlook",
    "Farther", "Further", "Meanwhile", "Elsewhere", "Overall", "Winter", "Advisory", "Watch", "Warning", "Warnings", "Advisories",
    "Flood", "Thunderstorm", "Thunderstorms", "Severe", "National", "Weather", "Service", "Forecast", "Center", "Prediction",
    "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "December", "January", "February", "March",
    "April", "May", "June", "July", "August", "September", "October", "November", "New", "Year's", "Eve", "Euro", "GEFS",
  ]) add(w);
  return phrases;
}

/**
 * @returns {{ ok: boolean, errors: string[], numbers: string[], unsourcedPlaces: string[], temperatureErrors: string[] }}
 */
export function validateTextTrace(text, data, { label = "text", requireTempUnit = false } = {}) {
  const errors = [];
  const allowedNums = allowedNumberTokens(data);
  const tokens = numberTokens(text);
  const badNums = [...new Set(tokens.filter((t) => !allowedNums.has(t)))];
  if (badNums.length) errors.push(`${label}: untraceable number(s): ${badNums.join(", ")}`);

  const tempValues = structuredTemperatureValues(data);
  const tempErrors = [];
  for (const m of String(text).matchAll(/(-?\d+(?:\.\d+)?)\s*°\s*F\b/g)) {
    // A temperature in a forecast line must be one of the NWS forecast highs/lows.
    if (!tempValues.has(m[1])) tempErrors.push(m[0]);
  }
  if (tempErrors.length) errors.push(`${label}: temperature value(s) with no forecast source: ${[...new Set(tempErrors)].join(", ")}`);

  const placeKeys = allowedPlaceKeySet(data);
  const properOk = allowedProperPhrases(data);
  const corpus = [
    ...(data.candidates ?? []).map((c) => c.quote),
    ...(data.afds ?? []).map((a) => a.productText),
    ...(data.factRegistry.conditions ?? []).map((c) => c.value),
    data.outlook?.summary,
    data.outlook?.headline,
    data.outlook?.detailText,
    data.outlook?.riskAreaExact,
    data.outlook?.timing,
    ...allowedPlaceNames(data),
  ].filter(Boolean).join(" ");
  const corpusNorm = ` ${normName(corpus)} `;
  const unsourced = [];
  const inPlaceKeys = (k) => placeKeys.has(k) || [...placeKeys].some((p) => p === k || p.endsWith(` ${k}`) || p.startsWith(`${k} `) || p.includes(` ${k} `));
  for (const { phrase, locative } of properPhraseList(text)) {
    const k = normName(phrase);
    if (!k) continue;
    if (inPlaceKeys(k)) continue;
    if (properOk.has(k) || [...properOk].some((p) => p.includes(k) || k.includes(p))) continue;
    if (corpusNorm.includes(` ${k} `)) continue;
    // Guard's phrase extractor capitalises every sentence-opening word. A
    // single non-locative word at the start of a sentence is not evidence of
    // a place; locative phrases and multi-word names still get checked.
    if (!locative && /^[A-Za-z'-]+$/.test(phrase)) continue;
    unsourced.push(phrase);
  }
  // Lowercase directional regions ("southeast Georgia", "north Texas") are
  // hidden from the capitalised-phrase extractor; check them directly.
  const dirRegex = /\b((?:[Nn]orth|[Ss]outh|[Ee]ast|[Ww]est|[Cc]entral|[Mm]iddle|[Ss]outhern|[Nn]orthern|[Cc]oastal|[Nn]ortheast|[Nn]orthwest|[Ss]outheast|[Ss]outhwest|[Uu]pper|[Ll]ower))\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?|[A-Z]{2})\b/g;
  for (const m of String(text).matchAll(dirRegex)) {
    const phrase = m[0].replace(/\s+/g, " ").trim();
    const k = normName(phrase);
    if (!inPlaceKeys(k) && ![...properOk].some((p) => k.includes(p))) unsourced.push(phrase);
  }
  const commonRegions = ["Southeast", "Southwest", "Northeast", "Northwest", "Midwest", "Plains", "Rockies", "Appalachians", "Great Lakes", "Ohio Valley", "Tennessee Valley", "Gulf Coast", "East Coast", "West Coast", "Mid-Atlantic", "New England", "Pacific Northwest", "Upper Midwest", "Desert Southwest"];
  for (const region of commonRegions) {
    if (!new RegExp(`\\b${region.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) continue;
    if (!inPlaceKeys(normName(region))) unsourced.push(region);
  }
  // properPhraseList deliberately strips state names, so check every US state
  // spelling separately for an unlisted state.
  for (const full of Object.values(STATE_NAMES)) {
    if (!new RegExp(`\\b${full.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text)) continue;
    const stateKey = normName(full);
    if (placeKeys.has(stateKey)) continue;
    // "Kansas" inside an allowed "Kansas City" is already sourced by the city.
    if ([...placeKeys].some((p) => (p.startsWith(`${stateKey} `) || p.endsWith(` ${stateKey}`)) && new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text))) continue;
    unsourced.push(full);
  }
  const unsourcedUnique = [...new Set(unsourced)];
  if (unsourcedUnique.length) errors.push(`${label}: unsourced place/proper phrase(s): ${unsourcedUnique.join(", ")}`);

  return { ok: errors.length === 0, errors, numbers: tokens, unsourcedPlaces: unsourcedUnique, temperatureErrors: tempErrors };
}
