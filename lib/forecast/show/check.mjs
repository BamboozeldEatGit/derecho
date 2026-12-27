// Proves the show before any audio is made:
//   1. every line cites only registered facts, and each has an official source
//   2. every digit in a line belongs to a fact the line cites (no invented values)
//   3. number words ("seven cities") match a cited count fact
//   4. places / proper names are sourced (lib/forecast/trace.mjs validateTextTrace)
//   5. the live voice guard passes (lib/voice/guard.mjs)
//   6. a clock time is always said with its zone, exactly as the cited time fact
//   7. crew rules: alert names and severe categories are read by Cheif only
//   8. every number drawn on screen is a registered fact with the same value

import { guardLine } from "../../voice/guard.mjs";
import { validateTextTrace } from "../trace.mjs";
import { numberTokens } from "./facts.mjs";

const WORD_NUM = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ALERT_NAME = /\b(?:Flash Flood|Flood|Coastal Flood|Winter Storm|High Wind|Tornado|Severe Thunderstorm|Blizzard|Ice Storm|Hurricane|Tropical Storm|Storm Surge|Extreme Wind|Dust Storm|Lakeshore Flood)\s+(?:Warnings?|Watch(?:es)?|Emergency|Emergencies)\b/;
const SEVERE_CATEGORY = /\b(?:Marginal|Slight|Enhanced|Moderate|High)\s+Risk\b/;
const SEVERE_CATEGORY_LABELS = new Set(["MRGL", "SLGT", "ENH", "MDT", "HIGH"]);
const CLOCK = /\b(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b(?:\s+([A-Z]{2,4}T))?/g;

/** The adapter validateTextTrace expects, built from the registry. */
export function traceAdapter(reg) {
  const facts = reg.facts();
  return {
    factRegistry: {
      numbers: facts.filter((f) => f.kind === "temperature").map((f) => ({ ...f, kind: "temperature", value: f.value, tokens: f.tokens })),
      numberTokens: facts.flatMap((f) => f.tokens ?? []),
      places: reg.places(),
      conditions: facts.filter((f) => f.kind === "condition").map((f) => ({ value: f.value })),
      categories: facts.filter((f) => f.kind === "category" || f.kind === "alert").map((f) => ({ display: f.display, label: f.label })),
    },
    candidates: facts.filter((f) => f.kind === "quote" || f.kind === "area").map((f) => ({ quote: f.display })),
    afds: [],
    outlook: null,
  };
}

/** Context strings for the live voice guard: every quoted product and place. */
export function guardContext(reg) {
  return [
    ...reg.facts().filter((f) => ["quote", "area", "condition", "alert", "category"].includes(f.kind)).map((f) => f.display),
    ...reg.places().map((p) => p.names.join(", ")),
  ];
}

/**
 * Check one line. Returns { ok, errors }.
 * @param {{ speaker: string, text: string, facts: string[], section?: string }} line
 */
export function checkLine(line, reg, { adapter = traceAdapter(reg), context = guardContext(reg), nowMs = Date.now(), section = line.section ?? "?" } = {}) {
  const errors = [];
  const where = `${section}: "${line.text.slice(0, 70)}${line.text.length > 70 ? "…" : ""}"`;
  const cited = [];
  for (const id of line.facts ?? []) {
    const f = reg.get(id);
    if (!f) errors.push(`${where} cites unknown fact ${id}`);
    else if (!f.source?.url) errors.push(`${where} cites ${id}, which has no source`);
    else cited.push(f);
  }
  // 2. digits
  const allowed = new Set(cited.flatMap((f) => (f.tokens ?? []).map(String)));
  const bad = [...new Set(numberTokens(line.text).filter((t) => !allowed.has(t)))];
  if (bad.length) errors.push(`${where} has number(s) no cited fact supports: ${bad.join(", ")}`);
  // 3. number words for counts
  for (const m of line.text.toLowerCase().matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=[-\s](?:day|cit|alert|warning|watch|state|river|gauge))/g)) {
    const v = WORD_NUM[m[1]];
    if (!cited.some((f) => Number(f.value) === v)) errors.push(`${where} says "${m[1]}" but no cited count fact is ${v}`);
  }
  // 4. places / proper names (global sourced vocabulary)
  const tr = validateTextTrace(line.text, adapter, { label: section });
  errors.push(...tr.errors.map((e) => `${where} ${e}`));
  // 5. live voice guard
  const g = guardLine({ text: line.text, speaker: line.speaker, context, nowMs });
  if (!g.ok) for (const b of g.blocks ?? []) errors.push(`${where} voice guard ${b.rule}: ${b.detail}`);
  // 6. clock times carry a zone and match a cited time fact verbatim
  const times = cited.filter((f) => f.kind === "time");
  for (const m of line.text.matchAll(CLOCK)) {
    if (!m[4]) errors.push(`${where} says "${m[0]}" without a time zone`);
    const said = m[0].trim();
    if (!times.some((t) => t.display.startsWith(said) || t.display.includes(said))) errors.push(`${where} says "${said}" but no cited time fact reads that`);
  }
  // 7. crew rules (same split as the live guard): Cheif reads individual
  // warnings and severe-risk parts; Gale gives forecasts, watches and counts.
  if (line.speaker === "gale" && cited.some((f) => f.kind === "time" && /Warning|Emergency/.test(f.label ?? ""))) errors.push(`${where} Gale reads a warning's end time; warnings are Cheif's`);
  if (line.speaker === "gale" && cited.some((f) => f.kind === "category" && f.id.startsWith("spc:") && SEVERE_CATEGORY_LABELS.has(f.id.split(":").pop()))) errors.push(`${where} Gale reads a severe SPC category; severe parts are Cheif's`);
  if (line.speaker === "gale" && SEVERE_CATEGORY.test(line.text) && !/excessive rainfall|Excessive Rainfall|level \d\/\d/.test(line.text)) errors.push(`${where} Gale names a severe risk category`);
  if (line.speaker === "cheif" && /\bWatch(?:es)?\b/.test(line.text)) errors.push(`${where} Cheif reads a watch; watches and summaries are Gale's`);
  if (line.speaker === "cheif" && !ALERT_NAME.test(line.text) && !SEVERE_CATEGORY.test(line.text) && !cited.some((f) => ["alert", "length", "category"].includes(f.kind)) && line.text.split(/\s+/).length > 14) errors.push(`${where} Cheif speaks outside warnings / severe parts`);
  if (!["gale", "cheif"].includes(line.speaker)) errors.push(`${where} unknown speaker ${line.speaker}`);
  if (/\b(?:he|she|him|her|his|hers)\b/i.test(line.text)) errors.push(`${where} uses a gendered pronoun`);
  return { ok: errors.length === 0, errors };
}

function visualNumbers(seg) {
  // [factId, value shown] pairs for every number a segment draws.
  const v = seg.visual ?? {};
  const out = [];
  if (v.type === "highs") for (const h of v.items) out.push([h.fact, h.high]);
  if (v.type === "cities") for (const c of v.cities) {
    out.push([c.day.facts.high, c.day.high]);
    if (c.day.low != null) out.push([c.day.facts.low, c.day.low]);
    if (c.day.pop != null) out.push([c.day.facts.pop, c.day.pop]);
  }
  if (v.type === "fiveday") for (const c of v.cities) for (const d of c.days) {
    out.push([d.facts.high, d.high]);
    if (d.low != null) out.push([d.facts.low, d.low]);
    if (d.pop != null) out.push([d.facts.pop, d.pop]);
  }
  if (v.type === "alerts" || v.type === "bigpicture") for (const [ev, n] of Object.entries(v.counts ?? {})) out.push([`alerts:count:${ev}`, n]);
  if (v.type === "rivers") for (const g of v.gauges) {
    out.push([g.facts.stage, g.stage]);
    out.push([g.facts.flood, g.flood]);
    if (g.crest) out.push([g.facts.crest, g.crest]);
  }
  return out;
}

/** Check the whole show: every line, every drawn number, section order, speakers. */
export function checkShow(segments, reg, { nowMs = Date.now() } = {}) {
  const adapter = traceAdapter(reg);
  const context = guardContext(reg);
  const errors = [];
  let lines = 0;
  for (const s of segments) {
    for (const l of s.lines) {
      lines++;
      const r = checkLine(l, reg, { adapter, context, nowMs, section: s.id });
      errors.push(...r.errors);
    }
    for (const [id, shown] of visualNumbers(s)) {
      const f = reg.get(id);
      if (!f) errors.push(`${s.id}: draws ${shown} with no registered fact (${id})`);
      else if (String(f.value) !== String(shown)) errors.push(`${s.id}: draws ${shown} but fact ${id} is ${f.value}`);
    }
  }
  return { ok: errors.length === 0, errors, lines };
}
