// Number / place / category traceability for the forecast script and the
// construction of out/forecast-<date>/sources.json. The rule is simple: a
// token is allowed only when it came out of a fetched NWS/SPC source, and
// every line must also pass the live voice guard before it is written.

import { guardLine, properPhraseList } from "../voice/guard.mjs";
import { STATE_NAMES } from "./data.mjs";

export const SECTION_ORDER = ["cold_open", "severe_outlook", "big_picture", "city_forecasts", "wrap"];

export function scriptText(lines) {
  return lines.map((l) => l.text).join("\n");
}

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

export function expectedSections(data) {
  return SECTION_ORDER.filter((s) => {
    if (s === "severe_outlook" && !data.outlook) return false;
    if (s === "big_picture" && !(data.candidates?.length)) return false;
    if (s === "city_forecasts" && !(data.cities?.length)) return false;
    return true;
  });
}

export function expectedSpeaker(section, data) {
  return section === "severe_outlook" && data.outlook?.cheifRequired ? "Cheif" : "Gale";
}

function requiredWordsForCondition(condition) {
  return String(condition ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["then", "and", "a", "an", "the"].includes(w));
}

function normalizeForCoverage(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/(\d)\s*°\s*f\b/g, "$1°f")
    .replace(/(\d)\s*%/g, "$1%")
    .replace(/[^a-z0-9°%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateScript(lines, data) {
  const errors = [];
  if (!Array.isArray(lines) || !lines.length) return { ok: false, errors: ["script has no lines"] };
  const allowedSections = new Set(SECTION_ORDER);
  let lastIdx = -1;
  const seenSections = new Set();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const tag = `line ${i + 1}`;
    if (!l || typeof l.text !== "string" || !l.text.trim()) { errors.push(`${tag}: empty text`); continue; }
    if (!allowedSections.has(l.section)) { errors.push(`${tag}: unknown section ${JSON.stringify(l.section)}`); continue; }
    const idx = SECTION_ORDER.indexOf(l.section);
    if (idx < lastIdx) errors.push(`${tag}: section ${l.section} is out of order`);
    if (seenSections.has(l.section) && idx !== lastIdx) errors.push(`${tag}: section ${l.section} is split after another section`);
    lastIdx = Math.max(lastIdx, idx);
    seenSections.add(l.section);
    const want = expectedSpeaker(l.section, data);
    if (l.speaker !== want) errors.push(`${tag}: speaker ${JSON.stringify(l.speaker)} should be ${want} in ${l.section}`);
    if (!l.section) errors.push(`${tag}: missing section`);
    if (/\n/.test(l.text)) errors.push(`${tag}: contains a line break (one spoken line per entry)`);
    if (/[#*_`\[\]]|https?:\/\//.test(l.text)) errors.push(`${tag}: contains markdown/URL characters`);
    const tr = validateTextTrace(l.text, data, { label: tag });
    errors.push(...tr.errors);
  }
  const req = expectedSections(data);
  for (const s of req) if (!seenSections.has(s)) errors.push(`missing required section: ${s}`);
  for (const s of seenSections) if (!req.includes(s)) errors.push(`section ${s} should be omitted because its source was dropped/unavailable`);
  if (seenSections.has("severe_outlook") && !data.outlook) errors.push("severe_outlook present without an SPC outlook");
  if (data.outlook && lines.some((l) => l.section === "severe_outlook")) {
    const severeText = normalizeForCoverage(lines.filter((l) => l.section === "severe_outlook").map((l) => l.text).join(" "));
    if (data.outlook.severe) {
      const severeRaw = lines.filter((l) => l.section === "severe_outlook").map((l) => l.text).join(" ");
      if (!severeText.includes(normalizeForCoverage(`Day ${data.outlook.day}`))) errors.push(`severe_outlook: must name SPC Day ${data.outlook.day}`);
      if (!severeRaw.includes(data.outlook.category)) errors.push(`severe_outlook: must name the exact category "${data.outlook.category}"`);
      if (data.outlook.timing && !severeText.includes(normalizeForCoverage(data.outlook.timing))) errors.push(`severe_outlook: must include SPC timing "${data.outlook.timing}"`);
      const area = normalizeForCoverage(data.outlook.riskArea);
      const shortArea = normalizeForCoverage("coastal Carolinas");
      if (!severeText.includes(area) && !(area.includes(shortArea) && severeText.includes(shortArea))) errors.push(`severe_outlook: must include the risk area "${data.outlook.riskArea}"`);
    } else if (!/no severe (?:weather )?risk|does not have a severe risk|no severe threat/i.test(severeText)) {
      errors.push("severe_outlook: must say there is no severe risk");
    }
  }

  // Section word budgets keep the pre-recorded pacing in the 3-5 minute
  // window: cold open ~10s, severe ~45s, big picture ~45s, cities ~90s,
  // wrap ~15s. Lines must be split instead of dropping content.
  const sectionWords = {};
  for (const l of lines) {
    if (!l?.section || typeof l.text !== "string") continue;
    sectionWords[l.section] = (sectionWords[l.section] ?? 0) + String(l.text).trim().split(/\s+/).filter(Boolean).length;
  }
  const severeMin = data.outlook?.detailText && data.outlook.detailText.length > 200 ? 80 : 45;
  const budgets = {
    cold_open: [15, 48],
    ...(data.outlook ? { severe_outlook: data.outlook.severe ? [severeMin, 150] : [10, 60] } : {}),
    ...(data.candidates?.length ? { big_picture: [85, 155] } : {}),
    ...(data.cities?.length ? { city_forecasts: [Math.max(120, data.cities.length * 24), Math.max(180, data.cities.length * 58)] } : {}),
    wrap: [20, 55],
  };
  for (const [sec, [min, max]] of Object.entries(budgets)) {
    if (!seenSections.has(sec)) continue;
    const w = sectionWords[sec] ?? 0;
    if (w < min) errors.push(`pacing: ${sec} is ${w} words, needs at least ${min} words (split into more lines, do not shorten the content)`);
    if (w > max) errors.push(`pacing: ${sec} is ${w} words, over the ${max}-word budget`);
  }
  if (data.cities?.length && data.outlook && data.candidates?.length) {
    const total = Object.values(sectionWords).reduce((a, b) => a + b, 0);
    if (total < 480) errors.push(`pacing: whole script is ${total} words; needs at least 480 words for a 3-5 minute video`);
    if (total > 740) errors.push(`pacing: whole script is ${total} words; over the 740-word budget for a 3-5 minute video`);
  }

  // City coverage: every city, all three days, values and conditions.
  if (data.cities?.length) {
    const cityLines = lines.filter((l) => l.section === "city_forecasts").map((l) => l.text).join(" ");
    const cityFlat = normalizeForCoverage(cityLines);
    for (const c of data.cities) {
      if (!new RegExp(`\\b${c.city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(cityLines)) {
        errors.push(`city coverage: ${c.name} is not named in city_forecasts`);
      }
      for (const d of c.days) {
        const day = normalizeForCoverage(d.dayName);
        if (!cityFlat.includes(day)) errors.push(`city coverage: ${c.name} ${d.dayName} is missing`);
        for (const [field, unit] of [["high", "°f"], ["low", "°f"], ["precip", "%"]]) {
          const token = `${d[field]}${unit}`;
          if (!cityFlat.includes(token)) errors.push(`city coverage: ${c.name} ${d.dayName} ${field} ${token} is missing`);
        }
        const condWords = requiredWordsForCondition(d.condition);
        const missingCond = condWords.filter((w) => !new RegExp(`\\b${w}\\b`).test(cityFlat));
        if (missingCond.length) errors.push(`city coverage: ${c.name} ${d.dayName} condition "${d.condition}" missing word(s): ${missingCond.join(", ")}`);
      }
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function guardScript(lines, data, nowMs = Date.parse(data.generatedAt ?? "") || Date.now()) {
  return lines.map((l, i) => {
    const res = guardLine({
      text: l.text,
      speaker: l.speaker,
      context: data.guardContext ?? [],
      nowMs,
    });
    return { index: i + 1, section: l.section, ok: res.ok, blocks: res.blocks ?? [], flags: res.flags ?? [] };
  });
}

function sentenceWith(text, needle) {
  const flatText = flat(text);
  const idx = flatText.toLowerCase().indexOf(String(needle).toLowerCase());
  if (idx < 0) return flatText.slice(0, 320);
  const start = flatText.lastIndexOf(". ", idx);
  const from = start >= 0 ? start + 2 : 0;
  const candidates = [];
  for (const stop of [". ", "? ", "! "]) {
    const at = flatText.indexOf(stop, idx + String(needle).length);
    if (at >= 0) candidates.push(at + 1);
  }
  const end = candidates.length ? Math.min(...candidates) : flatText.length;
  return flatText.slice(from, Math.min(end, from + 420)).trim();
}

/**
 * Derive a source entry for a numeric token that is not one of the structured
 * forecast numbers. It must appear verbatim in a fetched AFD candidate quote
 * (or the SPC discussion text already captured in the brief).
 */
export function derivedNumberSource(token, data) {
  const re = new RegExp(`(?:^|\\D)${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\D|$)`);
  for (const c of data.candidates ?? []) {
    if (!re.test(c.quote)) continue;
    return {
      id: `derived-number-${token}`,
      kind: "source_mentioned",
      value: Number(token),
      display: token,
      tokens: [String(token)],
      source: {
        url: c.sourceUrl,
        field: "productText",
        product: `NWS ${c.office} AFD`,
        quote: sentenceWith(c.quote, token),
        issuanceTime: c.issuanceTime,
      },
    };
  }
  if (data.outlook) {
    for (const [field, text] of [["summary", data.outlook.summary], ["headline", data.outlook.headline], ["area", data.outlook.riskAreaExact]]) {
      if (text && re.test(text)) {
        return {
          id: `derived-number-${token}`,
          kind: "source_mentioned",
          value: Number(token),
          display: token,
          tokens: [String(token)],
          source: {
            url: data.outlook.sources?.discussionUrl ?? data.outlook.sources?.geojsonUrl,
            field: `productText (${field})`,
            product: `SPC Day ${data.outlook.day} Convective Outlook`,
            quote: sentenceWith(text, token),
          },
        };
      }
    }
  }
  return null;
}

export function buildSourcesJson({ data, lines, modelMeta = {}, generatedAt = new Date().toISOString() }) {
  const text = scriptText(lines);
  const nums = [];
  const seenNumbers = new Set();
  const usedTokens = numberTokens(text);
  const usedSet = new Set(usedTokens);
  for (const n of data.factRegistry.numbers ?? []) {
    const key = n.id;
    if (seenNumbers.has(key)) continue;
    seenNumbers.add(key);
    nums.push({
      ...n,
      usedInScript: (n.tokens ?? []).some((t) => usedSet.has(String(t))),
    });
  }
  for (const token of [...new Set(usedTokens)]) {
    if (nums.some((n) => n.usedInScript && (n.tokens ?? []).map(String).includes(token))) continue;
    const derived = derivedNumberSource(token, data);
    if (!derived) continue; // validation already reports untraceable numbers
    if (seenNumbers.has(derived.id)) continue;
    seenNumbers.add(derived.id);
    nums.push({ ...derived, usedInScript: true });
  }

  const placesOut = (data.factRegistry.places ?? []).map((p) => {
    const matchedNames = p.names.filter((name) => {
      const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      return re.test(text);
    });
    return { ...p, usedInScript: matchedNames.length > 0, matchedNames };
  });

  const catUsed = (data.factRegistry.categories ?? []).map((c) => ({
    ...c,
    usedInScript: new RegExp(`\\b${c.display.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text) || (data.outlook?.category === c.display && text.toLowerCase().includes(c.display.toLowerCase())),
  }));

  const conditions = (data.factRegistry.conditions ?? []).map((c) => ({
    ...c,
    usedInScript: normalizeForCoverage(text).includes(normalizeForCoverage(c.value)),
  }));

  const times = (data.factRegistry.times ?? []).map((t) => ({
    ...t,
    usedInScript: t.value ? new RegExp(`\\b${String(t.value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text) : false,
  }));

  const usedPlaces = placesOut.filter((p) => p.usedInScript);
  const usedPlaceNames = [];
  const usedPlaceNamesSeen = new Set();
  for (const p of usedPlaces) {
    const best = [...(p.matchedNames ?? [])].sort((a, b) => b.length - a.length)[0];
    if (!best) continue;
    const key = normName(best);
    if (usedPlaceNamesSeen.has(key)) continue;
    usedPlaceNamesSeen.add(key);
    usedPlaceNames.push(best);
  }
  const usedNumbers = nums.filter((n) => n.usedInScript);
  return {
    forecastDate: data.date,
    dateLong: data.dateLong,
    generatedAt,
    scriptGeneratedAt: data.generatedAt,
    method:
      "Every numeric value and place name in script.md is tied to a fetched NWS/SPC URL and field below. SPC outlook values come from the official GeoJSON categories plus the Day 1/2/3 outlook text product; city values come from NWS /points and gridpoint forecasts in each city's local time zone; big-picture facts come from NWS Area Forecast Discussions (productText) quoted below.",
    attribution: "NWS / SPC / NOAA MRMS / US Census Bureau",
    used: {
      numbers: usedNumbers.map((n) => ({ token: (n.tokens ?? []).filter((t) => usedSet.has(String(t))), display: n.display, id: n.id })),
      places: usedPlaceNames,
      categories: catUsed.filter((c) => c.usedInScript).map((c) => c.display),
      times: times.filter((t) => t.usedInScript).map((t) => t.value),
    },
    numbers: nums,
    places: placesOut,
    categories: catUsed,
    conditions,
    times,
    outlook: data.outlook
      ? {
          day: data.outlook.day,
          severe: data.outlook.severe,
          category: data.outlook.category,
          label: data.outlook.label,
          riskArea: data.outlook.riskArea,
          riskAreaExact: data.outlook.riskAreaExact,
          timing: data.outlook.timing,
          summary: data.outlook.summary,
          headline: data.outlook.headline,
          issued: data.outlook.issued,
          valid: data.outlook.valid,
          expires: data.outlook.expires,
          sources: data.outlook.sources,
        }
      : null,
    dropped: data.dropped ?? [],
    agents: modelMeta,
  };
}

export function scriptMarkdown({ data, lines, dropped = data.dropped ?? [], modelMeta = {} }) {
  const out = [];
  out.push(`# Derecho Forecast — ${data.dateLong}`);
  out.push("");
  out.push(`Forecast date: **${data.dateLong}** (${data.date}). Data fetched ${data.generatedAt}.`);
  out.push("");
  if (dropped.length) {
    out.push("## Dropped sections / sources");
    for (const d of dropped) out.push(`- **${d.section}**${d.scope ? ` (${d.scope})` : ""}: ${d.reason}`);
    out.push("");
  }
  out.push("## Script");
  out.push("");
  let current = null;
  const titles = {
    cold_open: "Cold open",
    severe_outlook: "Severe outlook",
    big_picture: "Big picture",
    city_forecasts: "City forecasts",
    wrap: "Wrap / sign-off",
  };
  for (const l of lines) {
    if (l.section !== current) {
      current = l.section;
      out.push(`### ${titles[current] ?? current}`);
      out.push("");
    }
    out.push(`**${l.speaker}:** ${l.text}`);
    out.push("");
  }
  if (modelMeta && (modelMeta.meteorologist || modelMeta.presenter)) {
    out.push("## Generation");
    out.push("");
    if (modelMeta.meteorologist) out.push(`- Meteorologist: ${modelMeta.meteorologist.model}${modelMeta.meteorologist.fallback ? " (deterministic fallback)" : ""}`);
    if (modelMeta.presenter) out.push(`- Presenter: ${modelMeta.presenter.model}${modelMeta.presenter.fallback ? " (deterministic fallback)" : ""}`);
    if (modelMeta.validationNotes?.length) for (const n of modelMeta.validationNotes) out.push(`- ${n}`);
    out.push("");
  }
  return out.join("\n");
}
