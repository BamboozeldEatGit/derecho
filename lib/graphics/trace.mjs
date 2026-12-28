// Grounding for on-air graphics: every number, place and time a graphic shows
// must be in a tool result the meteorologist read in this session (eve's
// ctx.messages: the model input for the step that called the tool), from the
// tools the graphic cites. The same number trace the lower third and the
// speak guard use (numberTokens, properPhraseList, timesIn), plus times
// checked against the instants in those results in the place's own zone.
//
// Replay isolation: in a replay rehearsal only results marked as replay data
// count ("mode": "replay", "REPLAY rehearsal"); live, those never count.

import { numberTokens } from "../show-runner/overlays.mjs";
import { properPhraseList } from "../voice/guard.mjs";
import { STATE_TIME_ZONES, areasTimeZone } from "../alerts/overlay-data.mjs";
import { STATE_NAMES } from "../alerts/fact-sheet.mjs";
import { specTexts, zoneOf, zoneAbbrAt, SPC_CATEGORIES, isNwsName } from "./spec.mjs";
import { genericZone } from "../overlays/format.mjs";

/** Tools whose results are the meteorologist's own writing, never a source. */
export const OWN_TOOLS = ["graphic", "lower_third", "brief_presenter"];

const REPLAY_RE = /"mode"\s*:\s*"replay"|REPLAY rehearsal|\bREPLAY\b/;

/** The text of one tool-result part, whatever shape the SDK gave it. */
function partText(part) {
  const out = part?.output ?? part?.result ?? null;
  if (out == null) return "";
  if (typeof out === "string") return out;
  if (typeof out === "object" && "value" in out && ("type" in out)) {
    const v = out.value;
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return v.map((x) => (typeof x?.text === "string" ? x.text : x?.type === "media" || x?.type === "file" || x?.type === "image-data" ? "" : JSON.stringify(x))).join("\n");
    return JSON.stringify(v);
  }
  return JSON.stringify(out);
}

/**
 * Tool results in a session's messages, oldest first.
 * @param {readonly any[]} messages eve ctx.messages (AI SDK ModelMessage[])
 * @returns {{ tool: string, text: string, replay: boolean, error: boolean }[]}
 */
export function toolResults(messages = []) {
  const out = [];
  for (const m of messages ?? []) {
    if (!m || m.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (p?.type !== "tool-result") continue;
      const tool = String(p.toolName ?? "").replace(/^.*__/, "");
      const text = partText(p);
      const error = /^error/.test(String(p?.output?.type ?? "")) || /"ok"\s*:\s*false/.test(text.slice(0, 40));
      out.push({ tool, text, replay: REPLAY_RE.test(text), error });
    }
  }
  return out;
}

/**
 * The evidence a graphic may use: results of the cited tools, in this mode.
 * @returns {{ ok: true, text: string, tools: string[] } | { ok: false, error: string }}
 */
export function evidenceFor(messages, { sources = [], mode = "live" } = {}) {
  const all = toolResults(messages).filter((r) => !OWN_TOOLS.includes(r.tool) && !r.error);
  const cited = [...new Set((sources ?? []).map((s) => String(s).trim()).filter(Boolean))];
  if (!cited.length) return { ok: false, error: "sources is required: the tools whose results this graphic shows (for example [\"spc_storm_reports\"])." };
  const own = cited.filter((s) => OWN_TOOLS.includes(s));
  if (own.length) return { ok: false, error: `${own.join(", ")} is your own writing, not a source. Cite the data tools you read.` };
  const texts = [];
  for (const s of cited) {
    const hits = all.filter((r) => r.tool === s);
    if (!hits.length) return { ok: false, error: `No result from ${s} in this session. Call it first, then build the graphic from what it returned.` };
    const usable = hits.filter((r) => (mode === "replay" ? r.replay : !r.replay));
    if (!usable.length) {
      return {
        ok: false,
        error: mode === "replay" ? `This is a replay rehearsal: ${s}'s results here are live data, not the replay's. Use only replay data (results marked replay).` : `${s}'s results in this session are replay data, but the show is live. Read it again live.`,
      };
    }
    texts.push(...usable.map((r) => r.text));
  }
  return { ok: true, text: texts.join("\n"), tools: cited };
}

// ---------------------------------------------------------------------------

const norm = (s) => String(s ?? "").toLowerCase().replace(/\\n/g, " ").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

/** Words a graphic uses that are design words, not places. */
const DESIGN_WORDS = new Set(
  `rainfall totals total peak gust gusts reported observed forecast what to watch tonight today tomorrow since as of source sources high low highs lows
  temperature temperatures wind winds hail rain snow ice storm storms tornado tornadoes reports report warning warnings watch watches advisory advisories summary
  counties county parish parishes until in effect top ranked rank day days hourly outlook risk category categories nws spc wpc nhc mrms noaa usgs sample
  radar cities city station stations gauge gauges river rivers stage flood flooding damaging large possible likely isolated scattered timeline next
  strongest strong severe threats threat main biggest hazards hazard place places area areas time times local live replay viewer viewers
  north south east west northern southern eastern western central northeast northwest southeast southwest`
    .split(/\s+/)
    .filter(Boolean),
);
const STATE_ABBRS = new Set(Object.keys(STATE_NAMES));
const STATE_FULL = new Map(Object.entries(STATE_NAMES).map(([a, n]) => [n.toLowerCase(), a]));
const ZONE_WORDS = new Set(["CT", "ET", "MT", "PT", "AKT", "HT", "AT", "CST", "CDT", "EST", "EDT", "MST", "MDT", "PST", "PDT", "AM", "PM"]);
/** Fields written as sentences (sentence case starts with a capital). */
const SENTENCE_FIELD = /^(kicker|title|source)$|\.items\[\d+\]\.text$|\.rows\[\d+\]\.label$|\.detail$|\.unit$/;
const MONTHS = /^(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i;

/** Clock times with what follows them: [{ said, h, m, zone|null, index }]. */
export function clockTimes(text) {
  const out = [];
  for (const m of String(text).matchAll(/\b(\d{1,2})(?::(\d{2}))?[\s\u00A0]?([AP])\.?M\.?(?:[\s\u00A0]+([A-Z]{1,4}T|[A-Z]{3}))?\b/g)) {
    let h = Number(m[1]) % 12;
    if (m[3] === "P") h += 12;
    out.push({ said: m[0], h, m: Number(m[2] ?? 0), zone: m[4] ?? null, index: m.index, hasMinutes: m[2] != null });
  }
  return out;
}

/** Local clock readings ("16:15") of every instant in the evidence, in a zone; plus clock texts already formatted ("4:45 PM CST"). */
export function evidenceClocks(text, timeZone) {
  const set = new Set();
  const s = String(text ?? "");
  for (const m of s.matchAll(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)/g)) {
    const ms = Date.parse(m[1]);
    if (!Number.isFinite(ms)) continue;
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }).formatToParts(new Date(ms));
      const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
      set.add(`${Number(get("hour")) % 24}:${get("minute")} ${genericZone(get("timeZoneName"))}`);
    } catch {
      /* bad zone: no clocks */
    }
  }
  for (const t of clockTimes(s)) {
    if (t.zone) set.add(`${t.h}:${String(t.m).padStart(2, "0")} ${genericZone(t.zone)}`);
  }
  return set;
}

/** Zones of the places a text names (", TX" or a state name), by state; null when unknown or split. */
function statesIn(text) {
  const st = new Set();
  for (const m of String(text).matchAll(/,[\s\u00A0]*([A-Z]{2})\b/g)) if (STATE_ABBRS.has(m[1])) st.add(m[1]);
  const low = String(text).toLowerCase();
  for (const [name, abbr] of STATE_FULL) if (new RegExp(`\\b${name}\\b`).test(low)) st.add(abbr);
  return [...st];
}

/**
 * The grounding check: null when every number, place and time traces to the
 * evidence, else the first problem in plain words.
 * @param {any} spec a spec that passed specProblem
 * @param {{ evidence: string, alerts?: { id: string, event: string, emergencyLabel?: string | null, areas?: string[], facts?: string }[], now?: number }} o
 */
export function groundingProblem(spec, { evidence, alerts = [], now = Date.now() }) {
  const facts = `${evidence ?? ""}\n${alerts.map((a) => a.facts ?? "").join("\n")}`;
  const ev = ` ${norm(facts)} `;
  const known = new Set(numberTokens(facts));
  const tz = spec.timeZone;
  const zone = zoneOf(spec);
  const zoneNow = zoneAbbrAt(tz, now);
  if (zone && zoneNow && zone !== zoneNow) return `asOf says ${zone}, but ${tz} is on ${zoneNow} now. Times on screen use the place's own zone.`;
  const clocks = evidenceClocks(facts, tz);

  // The place's zone: places named (", TX"), and the cited alerts' counties, must sit in timeZone.
  const zones = new Set();
  for (const { text } of specTexts(spec)) for (const st of statesIn(text)) if (STATE_TIME_ZONES[st]) zones.add(STATE_TIME_ZONES[st]);
  for (const a of alerts) {
    const z = areasTimeZone(a.areas ?? []);
    if (z) zones.add(z);
  }
  if (zones.size > 1) return `The places on this graphic are in more than one time zone (${[...zones].join(", ")}). Keep one zone per graphic (split it into two).`;
  if (zones.size === 1 && !zones.has(tz)) return `The places on this graphic are in ${[...zones][0]}, but timeZone is ${tz}. Use the place's own zone.`;

  for (const { where, text } of specTexts(spec)) {
    // Times: each with the zone, each an instant from the evidence.
    const times = clockTimes(text);
    let rest = text;
    for (const t of times) {
      if (!t.zone) return `${where}: "${t.said.trim()}" needs its zone ("${t.said.trim()} ${zone || "CT"}"). Times on screen are local with the zone.`;
      if (genericZone(t.zone) !== zone) return `${where}: "${t.said.trim()}" is in ${t.zone}; this graphic's times are ${zone} (${tz}). One zone per graphic, the place's own.`;
      const key = `${t.h}:${String(t.m).padStart(2, "0")} ${genericZone(t.zone)}`;
      if (!clocks.has(key)) return `${where}: the time "${t.said.trim()}" is not in your ${alerts.length ? "cited alerts or " : ""}cited tool results (in ${tz}). Use only times a source gave.`;
      rest = rest.replace(t.said, " ");
    }
    // Numbers: whole digit runs, each in the evidence.
    const invented = numberTokens(rest).filter((n) => !known.has(n));
    if (invented.length) return `${where}: the number${invented.length > 1 ? "s" : ""} ${invented.map((n) => `"${n}"`).join(", ")} ${invented.length > 1 ? "are" : "is"} not in your cited tool results. Copy numbers exactly as the source gives them; never round or work one out.`;
    if (where === "asOf" || /\.time$/.test(where)) continue;
    // Places: capitalised names, each in the evidence.
    const phrases = properPhraseList(rest);
    const first = rest.trim().split(/\s+/)[0]?.replace(/[^A-Za-z'.-]/g, "") ?? "";
    for (const p of phrases) {
      const words = p.phrase.split(/\s+/).filter((w) => !DESIGN_WORDS.has(w.toLowerCase()) && !STATE_ABBRS.has(w) && !ZONE_WORDS.has(w) && !MONTHS.test(w));
      if (!words.length) continue;
      const phrase = words.join(" ");
      if (isNwsName(p.phrase) || SPC_CATEGORIES[phrase] || SPC_CATEGORIES[phrase.replace(/ Risk$/, "")]) continue;
      // In a sentence ("Rainfall totals since ..."), a capitalised first word is not a name unless it reads as a place;
      // in a data field (a bar or legend label, a table cell, a stat label) every name is checked.
      if (SENTENCE_FIELD.test(where) && !p.locative && words.length === 1 && phrase === first) continue;
      if (!ev.includes(` ${norm(phrase)} `)) return `${where}: "${phrase}" is not in your cited tool results. Use only places a source named, spelled as it spells them.`;
    }
  }
  return null;
}
