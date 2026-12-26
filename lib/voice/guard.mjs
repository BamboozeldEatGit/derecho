// The speak guard: checks a presenter's line against the NWS fact sheets
// before any audio is made. Pure function, no I/O; the hub runs it on every
// voice.speak (socket-server.mjs) and again when a queued line is about to air.
//
// A line is blocked when it:
//   place      names a place that is not in the alert's text or fact sheet
//              (for a watch: only the counties and places NWS lists; for a
//              line about no alert: not in any fact sheet or in the texts the
//              presenter was given, such as a briefing or an SPC summary)
//   zone       gives a time zone other than the county's local zone
//   ended      calls an active alert expired, cancelled or over
//   past-near  gives a "will be near" time that has already passed (sync clock)
//   detection  says observed / on the ground when the current update says
//              radar indicated (or the other way round)
//   other      uses text from a different alert
//   no-alerts  says there are no alerts (warnings, watches) while the alert
//              sync has some in effect, in the radar view or nationally
//   count      gives a count of an event ("three Severe Thunderstorm Warnings")
//              that is not the sync's current count (a recap read from a
//              stale tool result)
//   state      gives a county a state it does not have in the fact sheets
//              ("Hillsborough and Marion Counties, Tennessee" when Hillsborough
//              is in Florida)
//   no-state   reads a warning (a line with alertId) and names its county
//              without the state while the alerts in effect span more than
//              one state, or the county name is in several states
//
// and flagged (logged, not blocked) when it:
//   md-area       describes an SPC mesoscale discussion's area but leaves out
//                 a region the MD names ("southern Middle Tennessee" for
//                 "southern Middle into southeast TN"), when the MD's areas are
//                 known (spc_discussions_summary registers them)
//   watch-subset  lists a watch's counties as if complete but names only some
//                 of them (a strict subset)
//
// A line may name several alerts (alertIds), e.g. a wrap-up of every
// warning in effect: its places and times are checked against their
// combined fact sheets, and each sentence against the alerts it mentions.
// and flagged (logged, not blocked) when it gives a time that is in no fact
// sheet or repeats a place in one list.

import { localTime, ZONE_NAMES, ABBR_TIME_ZONES, STATE_NAMES } from "../alerts/fact-sheet.mjs";

// Words that are capitalised in speech but are not places.
const GENERIC = new Set(
  `a about above across after afternoon again ahead air airport alert alerts all along also always am an and another any anyone anything are area areas around as at avoid away
  back basement be because been before behind being below best between both bottom brief briefing broadcast but by
  call can cancelled canceled caution cell cells center central cheif check cities city closer closest cloud clouds coast coastal come comes confirmed continue continues county counties cover
  damage damaging danger dangerous day daylight debris derecho detected did discussion do does doing don't down doppler during
  each east eastern either elsewhere emergency end ended enforcement enhanced entire especially evening even ever every everyone everything expect expected expire expired expires extreme eye eyes
  far few first flash flood flooding floods floor flying folks follow following for forecast from front funnel further
  gale get gets go going good great ground gust gusts
  had hail hand has have he head heading heavy hello here here's high highway home homes hour hours how however
  i i'm if in inches including include includes indicated inside interior interstate into is it it's its
  just keep known
  large last later law least let's level like likely line lines live local location locations look lowest
  main make marginal marker may meanwhile mesoscale might mile miles mobile moderate more morning most move moving mph much must my
  national near nearby new next night no none north northeast northern northwest not now nws
  observed of off officials ok okay on once one only or other our out outlook over
  part parts particularly pds people per place places please plus pm possible prediction product protect
  quick quickly radar rain rather reach reached ready remain remains replay rehearsal remember report reported reports right risk roof roofs room rotation
  safe safety same says seek service services severe shelter should showing shows significant situation slight so some soon south southeast southern southwest special speed spc spotters standard stay still storm storms strong sturdy substantial such
  take than thank thanks that that's the their them then there there's these they this those through thunder thunderstorm thunderstorms time times to today tonight too top tornado tornadoes tornadic toward towards track tree trees
  under until up update updated updates upgrade upgraded us
  vehicle vehicles very viewers
  wall warning warnings watch watches watching way we we're weather well west western what when where which while who why wind winds window windows with within without word
  yes yet you you're your zone
  january february march april may june july august september october november december
  monday tuesday wednesday thursday friday saturday sunday
  est edt cst cdt mst mdt pst pdt eastern pacific mountain alaska hawaii atlantic`
    .split(/\s+/)
    .filter(Boolean),
);
const STATE_WORDS = new Set(Object.values(STATE_NAMES).map((s) => s.toLowerCase()));
const ABBR_OF_STATE = Object.fromEntries(Object.entries(STATE_NAMES).map(([a, n]) => [n.toLowerCase(), a.toLowerCase()]));
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Full state names, longest first ("West Virginia" before "Virginia").
const STATE_NAME_RE = new RegExp(`\\b(${Object.values(STATE_NAMES).sort((a, b) => b.length - a.length).map(escRe).join("|")})\\b`, "g");
const REGION_WORDS = new Set(["carolinas", "dakotas", "virginias", "southeast", "midwest", "plains", "gulf", "valley", "panhandle", "peninsula", "appalachians", "deep", "south", "mid-south", "tennessee valley", "ohio valley"]);

const ZONE_WORD_TO_NAME = { central: "Central", eastern: "Eastern", mountain: "Mountain", pacific: "Pacific", alaska: "Alaska", hawaii: "Hawaii", atlantic: "Atlantic" };

const norm = (s) => String(s ?? "").toLowerCase().replace(/a\/p\b/g, "airport").replace(/\bst\.\s/g, "saint ").replace(/\bmt\.\s/g, "mount ").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
const words = (s) => norm(s).split(" ").filter(Boolean);

/** The crew's machinery (briefings, cues, fact sheets, the runner, tools), never said on air. */
const BACKSTAGE_RE = /\b(?:meteorologist(?:'s)? briefing|briefing (?:received|from (?:the )?meteorologist)|fact ?sheets?|alert ?ids?|show[- ]?runner|the runner|segment bank|tool call|my (?:instructions|prompt|cue))\b/i;

export function sentencesOf(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** county name (normalised) -> Set of state names (lower case), from every sheet. */
function countyIndex(sheets) {
  const idx = new Map();
  for (const s of sheets) {
    for (const c of [...(s.counties ?? []), ...(s.end?.counties ?? [])]) {
      if (!c?.county || !c.stateName) continue;
      const k = norm(c.county);
      if (!k) continue;
      if (!idx.has(k)) idx.set(k, new Set());
      idx.get(k).add(c.stateName.toLowerCase());
    }
  }
  return idx;
}

const hasWords = (hay, needle) => !!needle && ` ${hay} `.includes(` ${needle} `);

// Where a county list before a state name starts: "for", "of", a warning/watch name, a list verb.
const LIST_START_RE = /\b(?:for|of|warnings?|watch(?:es)?|emergenc(?:y|ies)|advisor(?:y|ies)|including|includes|include|covers|covering|across|affecting|in effect|remains?|continues?|and the|is|are)\b|[:;]/gi;

/**
 * County lists that end in a state name: "Hillsborough and Marion Counties Tennessee",
 * "Coffee County, Alabama", "Giles and Lawrence Counties in Tennessee", "Coffee, Alabama".
 * @returns {{ state: string, counties: string[], said: string }[]} counties normalised, only names in `index`
 */
export function countyStateLists(sentence, index) {
  const out = [];
  const text = String(sentence);
  let prevEnd = 0;
  for (const m of text.matchAll(STATE_NAME_RE)) {
    let span = text.slice(prevEnd, m.index);
    prevEnd = m.index + m[0].length;
    // the list must end right before the state: "... County(,)", "... Counties (in)", or "Name, "
    const tail = span.match(/(?:\b(?:County|Counties|Parish|Parishes)\s*,?\s*(?:in\s+(?:the\s+state\s+of\s+)?)?|,\s*)$/);
    if (!tail) continue;
    const unit = /County|Counties|Parish|Parishes/.test(tail[0]);
    span = span.slice(0, span.length - tail[0].length);
    let start = 0;
    for (const b of span.matchAll(LIST_START_RE)) start = b.index + b[0].length;
    const list = span.slice(start);
    if (!unit && list.split(/,|\band\b/).length > 1 && !/^[\s,]*[A-Z][\w'.-]*(?:\s+[A-Z][\w'.-]*){0,2}\s*$/.test(list)) continue; // "X, Florida" only for one name
    const n = norm(list);
    const counties = [...index.keys()].filter((c) => hasWords(n, c));
    // a longer name wins over a name inside it ("Van Buren" over "Buren")
    const kept = counties.filter((c) => !counties.some((o) => o !== c && o.includes(c) && hasWords(o, c)));
    if (kept.length) out.push({ state: m[0].toLowerCase(), counties: kept, said: `${list.trim()} ${tail[0].trim()} ${m[0]}`.replace(/\s+/g, " ").trim() });
  }
  return out;
}

// ---- SPC mesoscale discussion areas

const DIR_WORDS = {
  north: "north", northern: "north", south: "south", southern: "south", east: "east", eastern: "east", west: "west", western: "west",
  central: "central", middle: "middle", upper: "upper", lower: "lower",
  northeast: "northeast", northeastern: "northeast", northwest: "northwest", northwestern: "northwest",
  southeast: "southeast", southeastern: "southeast", southwest: "southwest", southwestern: "southwest",
  panhandle: "panhandle", peninsula: "peninsula", coastal: "coastal",
  "east-central": "east-central", "west-central": "west-central", "north-central": "north-central", "south-central": "south-central",
};
const STATE_ABBRS = new Set(Object.keys(STATE_NAMES));

/** A state named in a phrase, by name or two-letter abbreviation ("TN"), as its full name in lower case. */
function statesInPhrase(phrase) {
  const out = [];
  const p = String(phrase);
  for (const m of p.matchAll(STATE_NAME_RE)) out.push({ state: m[0].toLowerCase(), index: m.index, end: m.index + m[0].length });
  for (const m of p.matchAll(/\b([A-Z]{2})\b/g)) if (STATE_ABBRS.has(m[1]) && !out.some((o) => m.index >= o.index && m.index < o.end)) out.push({ state: STATE_NAMES[m[1]].toLowerCase(), index: m.index, end: m.index + 2 });
  return out.sort((a, b) => a.index - b.index);
}

/** Direction words in a phrase, normalised ("southern" -> "south"). */
function dirWords(phrase) {
  const out = new Set();
  for (const w of String(phrase).toLowerCase().split(/[^a-z-]+/)) if (DIR_WORDS[w]) out.add(DIR_WORDS[w]);
  return out;
}

/**
 * The regions of an MD's "Areas affected" text, by state, with the direction
 * words SPC used for each: "central into northern AL...southern Middle into
 * southeast TN...far northwest GA" ->
 * [{ state: "alabama", dirs: {central, north} }, { state: "tennessee", dirs: {south, middle, southeast} }, { state: "georgia", dirs: {northwest} }]
 */
export function mdRegions(areas) {
  const regions = [];
  const text = String(areas ?? "").replace(/\s+/g, " ").trim();
  if (!text) return regions;
  // A region's words run from the last state (or "...") to its state; "Florida Panhandle" keeps the word after it.
  const pieces = text.split(/\.\.\.|;/).map((x) => x.trim()).filter(Boolean);
  for (const piece of pieces) {
    const sts = statesInPhrase(piece);
    let from = 0;
    sts.forEach((st, i) => {
      const before = piece.slice(from, st.index);
      const afterEnd = i + 1 < sts.length ? sts[i + 1].index : piece.length;
      const after = piece.slice(st.end, afterEnd).match(/^\s*(panhandle|peninsula)\b/i);
      const dirs = dirWords(before.replace(/^.*\b(?:and adjacent portions of|and portions of|and)\b/i, (x) => x.replace(/.*\b(?:and adjacent portions of|and portions of|and)\b/i, "")));
      if (after) dirs.add(after[1].toLowerCase());
      const r = regions.find((x) => x.state === st.state);
      if (r) for (const d of dirs) r.dirs.add(d);
      else regions.push({ state: st.state, dirs });
      from = st.end + (after ? after[0].length : 0);
    });
  }
  return regions;
}

/** "Areas affected..." texts in what the presenter was given (spc_discussions_summary registers them). */
export function mdAreasFromContext(context = []) {
  const out = [];
  for (const t of context ?? []) {
    for (const m of String(t).matchAll(/(?:Mesoscale Discussion\s+(\d+)[^\n]*?)?Areas affected\.\.\.([^\n]+?)(?=\s*(?:Concerning\.\.\.|\n|$))/gi)) {
      out.push({ number: m[1] ? Number(m[1]) : null, areasAffected: m[2].trim() });
    }
  }
  return out;
}

/** Everything a sheet lets a presenter name. */
function sheetCorpus(s) {
  const parts = [
    s.event, s.emergencyLabel, s.areaText, ...(s.places ?? []), ...(s.alsoIncludes ?? []), s.location, s.motion, s.hazard, s.source, s.impact,
    s.instruction, s.nwsHeadline, s.text,
    ...(s.counties ?? []).flatMap((c) => [c.label, c.county, c.stateName, c.area]),
    ...(s.end?.counties ?? []).flatMap((c) => [c.label, c.county, c.stateName]),
    s.end?.text, s.senderName,
  ];
  return ` ${norm(parts.filter(Boolean).join(" . "))} `;
}

function countyWords(s) {
  return [...(s.counties ?? []), ...(s.end?.counties ?? [])].map((c) => norm(c.county)).filter(Boolean);
}

/** Sheets a piece of text mentions, by county name (or place when no county matches). */
function mentioned(text, sheets) {
  const t = ` ${norm(text)} `;
  const byCounty = sheets.filter((s) => countyWords(s).some((c) => t.includes(` ${c} county`) || t.includes(` ${c} counties`) || t.includes(` ${c} parish`) || new RegExp(` ${c}(,| and| alabama| florida| tennessee| county|\\b)`).test(t)));
  if (byCounty.length) return byCounty;
  return sheets.filter((s) => (s.places ?? []).some((p) => { const n = norm(p); return n.length > 3 && t.includes(` ${n} `); }));
}

// Words after which a capitalised name is a place ("near Elba", "for Coffee County",
// "includes the cities of A, B and C"), and words that keep such a list going.
const LOC_WORDS = new Set(["in", "near", "across", "over", "for", "around", "toward", "towards", "from", "of", "including", "includes", "include", "between", "through", "into", "at", "outside", "past", "reach", "reaches", "reaching", "approaching", "nearing", "affecting", "covers", "covering", "impacting", "impacted"]);
const LIST_WORDS = new Set(["and", "or", "the", "cities", "city", "towns", "town", "communities", "places", "locations", "parts", "portions", "part", "portion", "areas", "area", "southern", "northern", "eastern", "western", "central", "northeastern", "northwestern", "southeastern", "southwestern", "north", "south", "east", "west", "of", "including", "also", "as", "well", "counties", "county", "parishes", "parish", "plus"]);

/**
 * Capitalised phrases in a line, generic words removed, each marked
 * `locative` when it reads as a place ("near Elba", "for Coffee County",
 * a list after "includes the cities of ...").
 * @returns {{ phrase: string, locative: boolean }[]}
 */
export function properPhraseList(text) {
  const out = [];
  for (const sentence of sentencesOf(text)) {
    const toks = sentence.split(/\s+/);
    let run = [];
    let runLoc = false;
    let loc = false; // inside a place list
    const flush = (nextTok = "") => {
      const nextIsUnit = /^(County|Counties|Parish|Parishes)\b/.test(nextTok);
      let sub = [];
      const push = () => {
        if (sub.length) out.push({ phrase: sub.join(" "), locative: runLoc || nextIsUnit });
        sub = [];
      };
      for (const w of run) {
        const bare = w.toLowerCase().replace(/[^a-z']/g, "");
        if (!bare || GENERIC.has(bare) || STATE_WORDS.has(bare) || REGION_WORDS.has(bare) || /^\d/.test(w)) push();
        else sub.push(w.replace(/^[^A-Za-z]+|[^A-Za-z.)]+$/g, "").replace(/\.$/, ""));
      }
      push();
      run = [];
    };
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      const core = tok.replace(/^[("'“]+|[)"'”,;:!?.]+$/g, "");
      const lower = core.toLowerCase();
      const ends = /[;:!?.)]$/.test(tok) || /^[(]/.test(tok);
      const comma = /,$/.test(tok);
      if (/^\([^)]*\)[,;.]?$/.test(tok)) {
        // "(guild)": part of the name before it; keeps the list going
        if (comma || /[;.]$/.test(tok)) flush(toks[i + 1] ?? "");
        continue;
      }
      if (/^[A-Z][A-Za-z'’.-]*$/.test(core) || (run.length && /^(of|de|la|le|du|del|the)$/.test(core))) {
        if (!run.length) runLoc = loc;
        run.push(core);
        if (ends || comma) flush(toks[i + 1] ?? "");
        if (ends) loc = false;
      } else {
        flush(tok);
        if (LOC_WORDS.has(lower)) loc = true;
        else if (!LIST_WORDS.has(lower)) loc = false;
        if (ends) loc = false;
      }
    }
    flush();
  }
  return out
    .map((p) => ({ ...p, phrase: p.phrase.replace(/\s+(of|de|la|le|du|del|the)$/i, "") }))
    .filter((p) => p.phrase && !/^(of|de|la|le|du|del|the)$/i.test(p.phrase));
}

/** Capitalised phrases in a line (candidate place names), generic words removed. */
export function properPhrases(text) {
  return properPhraseList(text).map((p) => p.phrase);
}

const ZONE_RE = /(\b\d{1,2}(?::\d{2})?\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)|\bnoon|\bmidnight)\s+(central|eastern|mountain|pacific|alaska|hawaii|atlantic|cst|cdt|est|edt|mst|mdt|pst|pdt|akst|akdt|hst)\b/gi;
const ZONE_TIME_RE = /\b(central|eastern|mountain|pacific|alaska|hawaii|atlantic) (?:standard |daylight )?time\b/gi;

/** Zone names given in a sentence ("Central"). */
export function zonesIn(sentence) {
  const out = [];
  for (const m of String(sentence).matchAll(ZONE_RE)) {
    const z = m[2].toLowerCase();
    const name = ZONE_WORD_TO_NAME[z] ?? ZONE_NAMES[ABBR_TIME_ZONES[z.toUpperCase()]] ?? z;
    out.push({ name, said: m[0].trim() });
  }
  for (const m of String(sentence).matchAll(ZONE_TIME_RE)) out.push({ name: ZONE_WORD_TO_NAME[m[1].toLowerCase()], said: m[0] });
  return out;
}

/** Clock times in a sentence ("7:05 PM") as { h, m } in 24 h. */
export function timesIn(sentence) {
  const out = [];
  for (const m of String(sentence).matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b\.?/gi)) {
    let h = Number(m[1]) % 12;
    if (m[3].toLowerCase() === "p") h += 12;
    out.push({ h, m: Number(m[2] ?? 0), said: m[0].trim() });
  }
  return out;
}

function hm(ms, timeZone) {
  const lt = localTime(ms, timeZone);
  if (!lt) return null;
  const m = lt.time.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3] === "PM") h += 12;
  return { h, m: Number(m[2]) };
}

const ENDED_RE = /\b(?:(?:has|have|had)\s+(?:now\s+|just\s+)?(?:been\s+)?(?:expired|cancell?ed|ended|lifted|dropped|discontinued)|(?:is|are|was|were)\s+(?:now\s+|no\s+longer\s+)?(?:expired|cancell?ed|over|lifted|in effect no more)|no longer in effect|is no longer active|no (?:live |longer an? )?(?:active )?threat|(?:warning|watch) (?:has )?ended)\b/i;

// "No active alerts", "no warnings to report", "there aren't any watches", "nothing to report", "all clear".
// Not "no new warnings" or "no longer in effect".
const NO_ALERTS_RE = /\b(?:no|zero|not any)\s+(?:active\s+|current\s+|other\s+|severe\s+(?:weather\s+)?|weather\s+)?(alerts?|warnings?|watch(?:es)?)\b|\b(?:are|is)\s*n[o']?[’']?t\s+any\s+(?:active\s+|current\s+)?(alerts?|warnings?|watch(?:es)?)\b|\bnothing (?:severe )?to report\b|\ball[- ]clear\b/gi;

const NUMBER_WORDS = { no: 0, zero: 0, one: 1, a: 1, an: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
// "three Severe Thunderstorm Warnings", "1 Tornado Watch" (a / an are not counted: "a Tornado Warning for X" is a read, not a count).
const COUNT_RE = /\b(\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+((?:[A-Z][a-z]+\s+){0,3}(?:Warnings?|Watch(?:es)?|Advisor(?:y|ies)|Statements?|Emergenc(?:y|ies)))\b/g;

const OBSERVED_RE = /\b(observed|confirmed|on the ground|spotted|reported tornado|law enforcement confirmed)\b/i;
const RADAR_RE = /\bradar[- ]indicated\b|\bradar shows rotation\b|\bradar indicates\b/i;

function shingles(ws, n = 4) {
  const out = new Set();
  for (let i = 0; i + n <= ws.length; i++) out.add(ws.slice(i, i + n).join(" "));
  return out;
}

/**
 * Check one spoken line.
 * @param {{
 *   text: string,
 *   speaker?: string,
 *   alertId?: string | null,
 *   alertIds?: string[],      // several alerts in one line (a wrap-up); checked against their combined sheets
 *   sheets: any[],            // latest sheet per key (refreshed on the sync clock), ended ones included
 *   get?: (id: string) => any, // look up an alert by any id
 *   context?: string[],       // texts the presenter was given (briefings, tool results)
 *   nowMs: number,
 *   synced?: { alerts: number, warnings: number, watches: number, inView: number, inViewWarnings: number } | null, // the alert sync's own counts (lib/alerts/in-view.mjs syncSummary)
 *   discussions?: { number?: number | null, areasAffected: string }[] | null, // SPC MDs the presenter was given; default: read from context ("Areas affected...")
 * }} p
 * @returns {{ ok: boolean, blocks: { rule: string, detail: string }[], flags: { rule: string, detail: string }[], targets: string[] }}
 */
/** NWS event names the presenters may say (plus whatever the alert sync holds). */
const NWS_EVENTS = ["Tornado Warning", "Severe Thunderstorm Warning", "Flash Flood Warning", "Flood Warning", "Special Marine Warning", "Tornado Watch", "Severe Thunderstorm Watch", "Flash Flood Watch", "Flood Watch", "Flood Advisory", "Special Weather Statement", "Severe Weather Statement", "Flash Flood Statement", "Tornado Emergency", "Flash Flood Emergency", "Winter Storm Warning", "Winter Storm Watch", "Winter Weather Advisory", "Wind Advisory", "High Wind Warning", "Dense Fog Advisory"];
const EVENT_PHRASE_RE = /\b((?:[A-Z][a-z]+\s+){0,3}[A-Z][a-z]+)\s+(Warnings?|Watch(?:es)?|Advisor(?:y|ies)|Statements?|Emergenc(?:y|ies))\b/g;

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export function guardLine({ text, speaker = null, alertId = null, alertIds = [], sheets = [], get = null, context = [], nowMs, synced = null, discussions = null }) {
  const blocks = [];
  const flags = [];
  const block = (rule, detail) => { if (!blocks.some((b) => b.detail === detail)) blocks.push({ rule, detail }); };
  const flag = (rule, detail) => { if (!flags.some((b) => b.detail === detail)) flags.push({ rule, detail }); };

  let targets = [];
  const ids = [...new Set([alertId, ...(Array.isArray(alertIds) ? alertIds : [])].filter((x) => typeof x === "string" && x))];
  const lookup = (id) => (get ? get(id) : sheets.find((s) => s.id === id || s.key === id || s.latestId === id));
  const named = [];
  for (const id of ids) {
    const s = lookup(id);
    if (!s) flag("unknown-alert", `alertId ${id} is not an alert the sync knows`);
    else if (!named.some((x) => x.key === s.key)) named.push(s);
  }
  const byId = named[0] ?? null;
  if (named.length) targets = named.map((n) => sheets.find((s) => s.key === n.key) ?? n);
  else targets = mentioned(text, sheets);
  const multi = targets.length > 1 && named.length > 1;
  // The alerts one sentence is about: with several named, the ones it mentions (all of them if it names none).
  const scopeOf = (sentence) => {
    if (!multi) return targets;
    const m = mentioned(sentence, targets);
    return m.length ? m : targets;
  };
  const aboutAlert = !!byId || /\b(warning|watch|emergency|advisory)\b/i.test(text);
  const targetKeys = new Set(targets.map((s) => s.key));
  const live = (s) => s.state === "active" || s.state === "expiring";

  // ---- places
  const corpus = targets.length
    ? targets.map(sheetCorpus).join(" ")
    : ` ${sheets.map(sheetCorpus).join(" ")} ${norm(context.join(" . "))} `;
  const otherCorpus = ` ${sheets.filter((s) => !targetKeys.has(s.key)).map(sheetCorpus).join(" ")} `;
  const fullCorpus = ` ${sheets.map(sheetCorpus).join(" ")} ${norm(context.join(" . "))} `;
  const seen = new Map();
  for (const { phrase, locative } of properPhraseList(text)) {
    if (!locative) continue;
    const n = norm(phrase);
    if (!n || n.length < 3) continue;
    seen.set(n, (seen.get(n) ?? 0) + 1);
    if (corpus.includes(` ${n} `)) continue;
    // A line about an alert may still use words from what the presenter was given, unless it is a place of a different alert.
    if (!aboutAlert && fullCorpus.includes(` ${n} `)) continue;
    if (targets.length && otherCorpus.includes(` ${n} `)) {
      block("place", `"${phrase}" is in a different alert, not in ${targets.map((s) => `the ${s.event} for ${(s.counties ?? []).map((c) => c.label).join("; ")}`).join(" or ")}`);
      continue;
    }
    if (targets.length && /Watch$/.test(targets[0].event)) block("place", `"${phrase}" is not one of the counties or places NWS lists in ${targets[0].event}${targets[0].watchNumber ? ` ${targets[0].watchNumber}` : ""}`);
    else block("place", `"${phrase}" is not in the alert text or fact sheet${targets.length ? "" : "s, or in what you were given"}`);
  }
  for (const [n, c] of seen) if (c > 1 && targets.some((s) => (s.places ?? []).some((p) => norm(p) === n))) flag("repeat", `"${n}" said ${c} times`);

  // ---- per sentence: zones, ended claims, past near times, detection
  for (const sentence of sentencesOf(text)) {
    const here = mentioned(sentence, sheets);
    const scope = byId ? scopeOf(sentence) : here.length ? here : targets.length ? targets : sheets.filter(live);
    const allowedZones = new Set(scope.flatMap((s) => [s.timeZoneName, ...(s.textZones ?? []).map((z) => ZONE_NAMES[ABBR_TIME_ZONES[z]])]).filter(Boolean));
    for (const z of zonesIn(sentence)) {
      if (scope.length && allowedZones.size && !allowedZones.has(z.name)) {
        block("zone", `"${z.said}" is not the county's local zone (${[...allowedZones].join(" or ")} for ${scope.map((s) => (s.counties ?? []).map((c) => c.label).join("; ")).join(" / ")})`);
      }
    }
    if (ENDED_RE.test(sentence) && !/\bwill (?:be allowed to )?expire\b/i.test(sentence)) {
      const ref = byId ? scopeOf(sentence) : here;
      const activeRef = ref.filter(live);
      if (activeRef.length && !ref.some((s) => !live(s))) {
        block("ended", `calls the ${activeRef[0].event} for ${(activeRef[0].counties ?? []).map((c) => c.label).join("; ")} over, but it is in effect until ${activeRef[0].expires?.local ?? "its end time"} (sync clock ${activeRef[0].asOfLocal ?? ""})`);
      }
    }
    const said = timesIn(sentence);
    for (const s of byId ? scopeOf(sentence) : here.length ? here : targets) {
      if (!s.timeZone) continue;
      for (const n of s.nearHistory ?? s.willBeNearAll ?? []) {
        if (!n.at || Date.parse(n.at) > nowMs) continue;
        const t = hm(Date.parse(n.at), s.timeZone);
        if (t && said.some((x) => x.h === t.h && x.m === t.m) && /\bnear\b|\baround\b|\bby\b|\breach/i.test(sentence)) {
          block("past-near", `"will be near ${n.places.join(", ")} around ${n.local}" has passed (sync clock ${s.asOfLocal ?? localTime(nowMs, s.timeZone)?.local})`);
        }
      }
      if (s.detection === "radar indicated" && OBSERVED_RE.test(sentence) && !/\bnot (been )?(observed|confirmed)\b/i.test(sentence) && /tornado|storm|it\b/i.test(sentence)) {
        block("detection", `says observed or confirmed, but the current NWS update for ${(s.counties ?? []).map((c) => c.label).join("; ")} says radar indicated`);
      }
      if (s.detection === "observed" && RADAR_RE.test(sentence) && s.event === "Tornado Warning") {
        flag("detection", `says radar indicated, but the current NWS update says observed`);
      }
    }
  }

  // ---- Gale never reads a warning (counts and names in a recap are fine; an until time or an action is a read)
  if (speaker === "gale") {
    const warnTarget = named.some((n) => /Warning$|Emergency$/.test(n.emergencyLabel ?? n.event));
    for (const sentence of sentencesOf(text)) {
      const namesWarning = /\b(Warning|Emergency)\b/.test(sentence);
      if ((warnTarget || namesWarning) && (timesIn(sentence).length || /\b(take cover|move to|get to|seek shelter|go to your safe place|shelter now)\b/i.test(sentence))) {
        block("gale-warning", "only Cheif reads warnings; give a count or hand off to Cheif");
      }
    }
  }

  // ---- Cheif only reads warnings: no summaries of watches or several alerts from him (handoff lines name none)
  // Rehearsal r7: a read with Coffee's alertId went on to "several Flash Flood Warnings ... a Tornado Watch":
  // other alerts named beside the read's own are a summary too.
  const othersNamed = named.length ? mentioned(text, sheets).filter((m) => !named.some((n) => n.key === m.key)) : [];
  if (speaker === "cheif" && ((!named.length && (/\bWatch(?:es)?\b/.test(text) || mentioned(text, sheets).length >= 2)) || (othersNamed.length && (othersNamed.length >= 2 || othersNamed.some((o) => /Watch$/.test(o.event ?? "")))))) {
    block("cheif-summary", "Cheif only reads warnings (one at a time, with its alertId); summaries, watches and counts are Gale's");
  }

  // ---- Backstage talk never airs (rehearsal r6: Gale said "Meteorologist briefing received. I'm handing this to Chief now")
  if (BACKSTAGE_RE.test(text)) {
    block("backstage", `"${text.match(BACKSTAGE_RE)[0]}" is the show's own machinery, not something viewers hear; say the weather or hand off in plain words`);
  }

  // ---- NWS event names exactly as NWS writes them ("Severe Thunderning Warning" is not one)
  {
    const known = [...new Set([...NWS_EVENTS, ...sheets.map((x) => x.event).filter(Boolean), ...sheets.map((x) => x.emergencyLabel).filter(Boolean)])];
    for (const m of text.matchAll(EVENT_PHRASE_RE)) {
      const kind = m[2].replace(/(?:es|s)$/i, "").replace(/ie$/i, "y");
      const kindNorm = kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
      const words = m[1].split(/\s+/);
      // The longest tail of the phrase that is (nearly) an event name: "Okaloosa Flash Flood Warning" -> "Flash Flood Warning".
      let exact = false;
      let near = null;
      for (let i = 0; i < words.length && !exact; i++) {
        const cand = `${words.slice(i).join(" ")} ${kindNorm}`;
        if (known.some((k) => k.toLowerCase() === cand.toLowerCase())) exact = true;
        else if (!near) {
          const best = known.filter((k) => k.endsWith(kindNorm)).map((k) => [k, editDistance(k.toLowerCase(), cand.toLowerCase())]).sort((a, b) => a[1] - b[1])[0];
          if (best && best[1] > 0 && best[1] <= Math.max(3, Math.floor(best[0].length / 4)) && best[0].split(" ").length === cand.split(" ").length) near = [cand, best[0]];
        }
      }
      if (!exact && near) block("event-name", `"${near[0]}" is not an NWS event name; say "${near[1]}" exactly`);
    }
  }

  // ---- an alert that has ended, read as if it were in effect
  for (const s of byId ? targets : []) {
    if (live(s)) continue;
    const about = multi ? sentencesOf(text).filter((x) => mentioned(x, [s]).length) : [];
    if (!(about.length ? about : sentencesOf(text)).some((x) => ENDED_RE.test(x) || /\b(expire|expired|cancell?ed|ended)\b/i.test(x))) {
      block("stale-active", `the ${s.event} for ${(s.counties ?? []).map((c) => c.label).join("; ")} is ${s.state}; say that it ${s.state === "cancelled" ? "was cancelled" : "has expired"}`);
    }
  }

  // ---- text from a different alert
  if (targets.length) {
    const own = shingles(words(targets.map((s) => `${s.text ?? ""} ${s.instruction ?? ""} ${s.impact ?? ""}`).join(" . ")));
    for (const sentence of sentencesOf(text)) {
      const sw = words(sentence);
      if (sw.length < 6) continue;
      const sh = shingles(sw);
      if (!sh.size) continue;
      const inOwn = [...sh].filter((x) => own.has(x)).length / sh.size;
      if (inOwn >= 0.3) continue;
      for (const o of sheets) {
        if (targetKeys.has(o.key)) continue;
        const other = shingles(words(`${o.text ?? ""} ${o.instruction ?? ""}`));
        const inOther = [...sh].filter((x) => other.has(x)).length / sh.size;
        if (inOther >= 0.6) {
          block("other", `"${sentence}" is text from the ${o.event} for ${(o.counties ?? []).map((c) => c.label).join("; ")}, not from this alert`);
          break;
        }
      }
    }
  }

  // ---- "no alerts" while the alert sync has some in effect (in the radar view or nationally)
  const liveSheets = sheets.filter(live);
  const have = {
    alerts: Math.max(synced?.alerts ?? 0, liveSheets.length),
    warnings: Math.max(synced?.warnings ?? 0, synced?.inViewWarnings ?? 0, liveSheets.filter((s) => /Warning$|Emergency$/.test(s.emergencyLabel ?? s.event ?? "")).length),
    watches: Math.max(synced?.watches ?? 0, liveSheets.filter((s) => /Watch$/.test(s.event ?? "")).length),
  };
  have.alerts = Math.max(have.alerts, have.warnings + have.watches, synced?.inView ?? 0);
  for (const sentence of sentencesOf(text)) {
    for (const m of sentence.matchAll(NO_ALERTS_RE)) {
      const what = (m[1] ?? m[2] ?? "").toLowerCase();
      const kind = /^warn/.test(what) ? "warnings" : /^watch/.test(what) ? "watches" : "alerts";
      if (have[kind] > 0) {
        block("no-alerts", `"${m[0].trim()}" is false: the alert sync has ${have.alerts} alert${have.alerts === 1 ? "" : "s"} in effect (${have.warnings} warning${have.warnings === 1 ? "" : "s"}, ${have.watches} watch${have.watches === 1 ? "" : "es"})${synced?.inView ? `, ${synced.inView} in the radar view` : ""}. Use active_recap or radar_walkthrough and say what is in effect.`);
      }
    }
  }

  // ---- counts that are not the sync's current counts ("Right now there are three Severe Thunderstorm Warnings")
  if (synced?.byEvent) {
    const known = Object.entries(synced.byEvent);
    for (const sentence of sentencesOf(text)) {
      if (ENDED_RE.test(sentence) || /\b(expire[sd]?|cancell?ed|ended|earlier|today so far|so far)\b/i.test(sentence)) continue;
      for (const m of sentence.matchAll(COUNT_RE)) {
        const n = NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
        const name = m[2].replace(/\s+/g, " ").replace(/(Warning|Watch|Advisory|Statement|Emergency)(e?s)$/i, "$1").replace(/Advisorie$/i, "Advisory").replace(/Emergencie$/i, "Emergency");
        const hit = known.find(([ev]) => ev.toLowerCase() === name.toLowerCase());
        const have = hit ? hit[1] : 0;
        if (!Number.isFinite(n) || n === have) continue;
        block("count", `"${m[0].trim()}" is not the count in effect: the alert sync has ${have} ${name}${have === 1 ? "" : /Watch$/.test(name) ? "es" : "s"} now. Say the counts from active_recap as they are now.`);
      }
    }
  }

  // ---- geography: a county given a state it does not have ("Hillsborough ... Tennessee")
  const idx = countyIndex([...sheets, ...targets]);
  const ctxNorm = ` ${norm(context.join(" . "))} `;
  for (const sentence of sentencesOf(text)) {
    for (const g of countyStateLists(sentence, idx)) {
      for (const c of g.counties) {
        const states = idx.get(c);
        if (!states || states.has(g.state)) continue;
        // Named that way in what the presenter was given (a briefing about a county no alert covers): not ours to judge.
        if (hasWords(ctxNorm, `${c} county ${g.state}`) || hasWords(ctxNorm, `${c} ${g.state}`) || hasWords(ctxNorm, `${c} ${ABBR_OF_STATE[g.state] ?? "--"}`)) continue;
        const name = c.replace(/\b\w/g, (x) => x.toUpperCase());
        const st = g.state.replace(/\b\w/g, (x) => x.toUpperCase());
        block("state", `"${name}" is in ${[...states].map((x) => x.replace(/\b\w/g, (y) => y.toUpperCase())).join(" or ")} in the alerts, not ${st} ("${g.said}")`);
      }
    }
  }

  // ---- geography: a warning read that names its county without the state when that is ambiguous
  const warnTargets = named.length ? targets.filter((s) => /Warning$|Emergency$/.test(s.emergencyLabel ?? s.event ?? "")) : [];
  if (warnTargets.length) {
    const t = ` ${norm(text)} `;
    const statesInPlay = new Set();
    for (const s of [...sheets.filter(live), ...warnTargets]) for (const c of s.counties ?? []) if (c.stateName) statesInPlay.add(c.stateName.toLowerCase());
    for (const s of warnTargets) {
      for (const c of [...(s.counties ?? []), ...(s.end?.counties ?? [])]) {
        if (!c?.county || !c.stateName) continue;
        const cn = norm(c.county);
        if (!hasWords(t, cn) || hasWords(t, c.stateName.toLowerCase())) continue;
        const sameName = idx.get(cn)?.size > 1;
        if (statesInPlay.size < 2 && !sameName) continue; // one state on the map and one county of that name: clear enough
        const others = [...statesInPlay].filter((x) => x !== c.stateName.toLowerCase()).map((x) => x.replace(/\b\w/g, (y) => y.toUpperCase()));
        block("no-state", `names ${c.county} ${c.state === "LA" ? "Parish" : "County"} without its state: say "${c.label}"${sameName ? ` (there is a ${c.county} in more than one state)` : others.length ? ` (alerts in effect are also in ${others.join(", ")})` : ""}`);
      }
    }
  }

  // ---- flag: an SPC mesoscale discussion's area with a region left out
  const mds = (discussions ?? mdAreasFromContext(context)).map((d) => ({ number: d.number ?? null, regions: mdRegions(d.areasAffected) })).filter((d) => d.regions.length);
  if (mds.length && /\b(mesoscale|discussions?|SPC|Storm Prediction Center)\b/i.test(text)) {
    for (const sentence of sentencesOf(text)) {
      const sts = statesInPhrase(sentence).filter((x) => STATE_WORDS.has(x.state));
      if (!sts.length) continue;
      // What the sentence says for each state: the direction words since the last state.
      const said = new Map();
      let from = 0;
      for (const st of sts) {
        const after = sentence.slice(st.end).match(/^\s*(panhandle|peninsula)\b/i);
        const d = dirWords(sentence.slice(from, st.index).replace(/^.*\b(?:and|probability|percent|persisting|unlikely|possible)\b/i, ""));
        if (after) d.add(after[1].toLowerCase());
        said.set(st.state, new Set([...(said.get(st.state) ?? []), ...d]));
        from = st.end + (after ? after[0].length : 0);
      }
      // The MD this sentence describes: most states and direction words in common.
      let best = null;
      for (const md of mds) {
        let score = 0;
        for (const r of md.regions) {
          if (!said.has(r.state)) continue;
          score += 2;
          for (const d of r.dirs) if (said.get(r.state).has(d)) score += 1;
        }
        if (score > (best?.score ?? 0)) best = { md, score };
      }
      if (!best || best.score < 3) continue;
      for (const r of best.md.regions) {
        const st = r.state.replace(/\b\w/g, (y) => y.toUpperCase());
        if (!said.has(r.state)) {
          if (best.md.regions.length > 1) flag("md-area", `leaves out ${[...r.dirs].join(" ")} ${st}, which SPC MD ${best.md.number ?? ""} names`.replace(/\s+/g, " "));
          continue;
        }
        // "peninsula" and "coastal" narrow nothing a viewer would miss; every other direction word is a region.
        const missing = [...r.dirs].filter((d) => d !== "peninsula" && d !== "coastal" && !said.get(r.state).has(d));
        if (missing.length) flag("md-area", `"${st}" leaves out ${missing.join(" and ")} ${st}, which SPC MD ${best.md.number ?? ""} names`.replace(/\s+/g, " "));
      }
    }
  }

  // ---- flag: a watch's county list that names only some of its counties
  const watches = sheets.filter((s) => live(s) && /Watch$/.test(s.event ?? ""));
  if (watches.length) {
    for (const sentence of sentencesOf(text)) {
      if (!/\bWatch\b/.test(sentence) || /\b(includ\w*|such as|among|parts? of|portions? of|some of|part of)\b/i.test(sentence)) continue;
      const n = norm(sentence);
      const cand = watches.length === 1 ? watches : mentioned(sentence, watches);
      for (const w of cand) {
        const land = (w.counties ?? []).filter((c) => c.state);
        const saidC = land.filter((c) => hasWords(n, norm(c.county)));
        if (saidC.length < 2 || saidC.length >= land.length) continue;
        const missing = land.filter((c) => !saidC.includes(c)).map((c) => c.county);
        flag("watch-subset", `names ${saidC.length} of the ${land.length} counties in the ${w.event}${w.watchNumber ? ` ${w.watchNumber}` : ""}; it also covers ${missing.join(", ")}`);
      }
    }
  }

  // ---- flags: times in no fact sheet
  if (aboutAlert && targets.length) {
    const known = [];
    for (const s of targets) {
      if (!s.timeZone) continue;
      for (const iso of [s.expires?.at, s.sent, s.end?.sent, ...(s.willBeNearAll ?? []).map((n) => n.at)]) if (iso) known.push(hm(Date.parse(iso), s.timeZone));
      for (const m of String(s.text ?? "").matchAll(/\b(\d{1,2})(\d{2})\s*(AM|PM)\b/g)) known.push({ h: (Number(m[1]) % 12) + (m[3] === "PM" ? 12 : 0), m: Number(m[2]) });
    }
    for (const t of timesIn(text)) if (!known.some((k) => k && k.h === t.h && k.m === t.m)) flag("time", `"${t.said}" is not a time in the fact sheet`);
  }

  return { ok: blocks.length === 0, blocks, flags, targets: targets.map((s) => s.latestId ?? s.id) };
}

/** The reason a presenter is given on a block. */
export function blockMessage(result) {
  return `Not aired: ${result.blocks.map((b) => b.detail).join("; ")}. Say it again once, using only the fact sheet (alert_facts), its places and its local times.`;
}
