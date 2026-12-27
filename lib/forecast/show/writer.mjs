// The show writer: turns gathered official data into a friendly, natural
// script plus the visual plan for each segment. Deterministic on purpose:
// every sentence is built from registered facts and lists the fact ids it
// uses, so check.mjs can prove each number, place, category and time.
//
// Crew rules (Derecho brand): Gale presents forecasts; Cheif reads only
// warnings and severe-weather parts. No gendered pronouns for either.

import { STATE_NAMES } from "./places.mjs";
import { localWhen } from "./gather.mjs";

const SECTION_TITLES = {
  cold_open: "Today's top story",
  highs: "National highs",
  outlook: "Severe weather outlook",
  big_picture: "The big picture",
  alerts: "Active flood alerts",
  rivers: "Rivers to watch",
  rainfall: "Excessive rainfall outlook",
  cities: "Your city forecast",
  five_day: "5-day forecast",
  safety: "Flood safety",
  wrap: "That's the forecast",
};

export function sectionTitle(id) {
  return SECTION_TITLES[id] ?? id;
}

function joinList(items, conj = "and") {
  const a = items.filter(Boolean);
  if (a.length <= 1) return a[0] ?? "";
  if (a.length === 2) return `${a[0]} ${conj} ${a[1]}`;
  return `${a.slice(0, -1).join(", ")}, ${conj} ${a[a.length - 1]}`;
}

const NUM_WORD = { 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine" };
const plural = (ev) => (/Watch$/.test(ev) ? `${ev}es` : /Emergency$/.test(ev) ? ev.replace(/y$/, "ies") : `${ev}s`);
const lc = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const stripEnd = (s) => String(s ?? "").replace(/[.\s]+$/, "");
const DAY_RE = /\b(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)(?: night| morning| afternoon| evening)?\b/;

/** "Strong nor'easter to impact X ..." -> "a strong nor'easter will impact X ..." (verbatim otherwise). */
export function speakableHeadline(h) {
  let t = stripEnd(h).replace(/\s+/g, " ").replace(/high- elevation/g, "high-elevation");
  t = t.replace(/^(.{3,80}?) to (impact|bring|produce|spread|move|affect|continue|develop|linger|persist|remain|deliver|expand|shift)\b/i, (_m, a, v) => `${a} will ${v}`);
  t = t.replace(/^The precursor of\b/, "The leading edge of");
  t = t.replace(/^(.{20,}?\b(?:night|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|today|tonight)) with /, "$1, bringing ");
  if (/^(?:A|An|The)\s/.test(t)) return t;
  return /^[A-Z][a-z]/.test(t) ? `a ${lc(t)}` : t;
}

/** A short on-screen title from a WPC headline: sentence case, under 64 characters, no times. */
export function titleFromHeadline(h) {
  let t = stripEnd(h).replace(/\s+/g, " ");
  const cut = t.search(new RegExp(`\\s(?:${DAY_RE.source}|tonight|today|this weekend|through|from)\\b|,|\\swith\\b`, "i"));
  if (cut > 20) t = t.slice(0, cut);
  t = t.replace(/^(.{3,60}?) to (impact|bring|produce|spread|move|affect)\b/i, (_m, a, v) => `${a} ${v === "impact" ? "hits" : `${v}s`}`);
  if (t.length > 64) t = `${t.slice(0, 61).replace(/\s+\S*$/, "")}…`;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function cityLine(c, d, i) {
  const f = d.facts;
  const facts = [f.high, f.cond, `city-place:${c.id}`].filter(Boolean);
  const raw = d.condition;
  const cond = raw.toLowerCase();
  const wet = /rain|snow|shower|drizzle|sleet|storm|thunder|ice|freezing/i.test(raw);
  const complex = /\b(then|likely|chance|slight|and)\b/i.test(raw);
  let precip = "";
  if (d.pop != null && d.pop >= 20) {
    precip = ` and a ${d.pop}% chance of precipitation`;
    facts.push(f.pop);
  }
  if (d.low != null) facts.push(f.low);
  const day = d.dayName;
  const low = d.low;
  const variants = complex
    ? [
        `In ${c.city}, the National Weather Service calls for ${cond} on ${day}, with a high of ${d.high}${precip}.${low != null ? ` The low ${day} night is ${low}.` : ""}`,
        `Over in ${c.city}, it's ${cond} for ${day}, and a high of ${d.high}${precip}.${low != null ? ` ${day} night dips to ${low}.` : ""}`,
        `${c.city} can expect ${cond}, with a high of ${d.high}${precip}${low != null ? `, then ${low} overnight` : ""}.`,
      ]
    : [
        `In ${c.city}, ${day} ${wet ? "brings" : "looks"} ${cond}, with a high of ${d.high}${precip}${low != null ? `. The low ${day} night is ${low}` : ""}.`,
        `Over in ${c.city}, ${day} brings ${wet ? cond : `${cond} skies`} and a high of ${d.high}${precip}.${low != null ? ` ${day} night dips to ${low}.` : ""}`,
        `${c.city} can expect ${wet ? cond : `${cond} skies`}, a high of ${d.high}${precip}${low != null ? `, then ${low} overnight` : ""}.`,
      ];
  let text = variants[i % 3];
  if (/^(sunny|clear)$/i.test(raw)) text = text.replace("brings sunny skies", "brings plenty of sunshine").replace("can expect sunny,", "can expect plenty of sunshine,");
  return { text: text.replace(/\s+/g, " ").replace(/skies skies/g, "skies").trim(), facts };
}

function precipWordsOk(cond) {
  return !/[0-9]/.test(cond);
}

/** Pick WPC discussion sentences that carry rain/snow amounts or risk levels (verbatim). */
function amountSentences(wpc, re = /inch|level \d\/\d|Slight Risk|Moderate Risk|High Risk|flash flood/i, max = 2) {
  if (!wpc) return [];
  return wpc.sentences.map((s, i) => ({ s, id: wpc.facts.sentences[i] })).filter((x) => re.test(x.s) && x.s.split(/\s+/).length <= 40).slice(0, max);
}

function statesOf(items) {
  const set = [];
  for (const a of items) for (const s of a.states) if (!set.includes(s)) set.push(s);
  return set;
}

function stateNames(codes, max = 5) {
  const names = codes.map((s) => (s === "DC" ? "the District of Columbia" : STATE_NAMES[s] ?? s));
  if (names.length <= max) return joinList(names);
  return `${names.slice(0, max).join(", ")} and beyond`;
}

/**
 * Build segments: [{ id, title, lines: [{ speaker, text, facts, focus? }], visual }].
 * `data` is gatherShowData()'s result (registry included).
 */
export function writeShow(data) {
  const reg = data.registry;
  const segs = [];
  const seg = (id, visual) => {
    const s = { id, title: sectionTitle(id), lines: [], visual };
    segs.push(s);
    return s;
  };
  const say = (s, speaker, text, facts = [], extra = {}) => s.lines.push({ speaker, text: text.replace(/\s+/g, " ").trim(), facts: facts.filter(Boolean), ...extra });

  // City place facts, so a line naming a city cites where the name came from.
  for (const c of [...data.cities, ...(data.highs ?? [])]) {
    reg.add({ id: `city-place:${c.id}`, kind: "place", value: c.city, display: c.city, tokens: [], label: "city name", source: { product: "NWS points", url: c.pointUrl ?? data.cities.find((x) => x.id === c.id)?.pointUrl ?? "https://api.weather.gov/points", field: "request location (city catalog lib/forecast/show/places.mjs)" } });
  }
  const dateFact = data.registry.has("show:date") ? "show:date" : null;
  const flood = data.edition === "east-coast-flooding";
  // The calendar date is only said when an NWS period traces it.
  const dayNum = Number(data.date.slice(8));
  const ordSuffix = dayNum % 10 === 1 && dayNum !== 11 ? "st" : dayNum % 10 === 2 && dayNum !== 12 ? "nd" : dayNum % 10 === 3 && dayNum !== 13 ? "rd" : "th";
  const dayDate = dateFact ? `${data.weekday}, ${data.dateLong.split(", ")[1]}${ordSuffix}` : data.weekday;

  // ---------- intro (sting, no voice)
  seg("intro", { type: "intro" });

  // ---------- cold open
  const wpcTop = data.wpc?.headlines?.[0] ?? null;
  const cold = seg("cold_open", {
    type: "headline",
    kicker: `${data.dateLong.replace(/, \d{4}$/, "")}`,
    title: flood ? "East Coast flooding" : wpcTop ? titleFromHeadline(wpcTop) : `${data.weekday}'s forecast`,
    source: flood ? `NWS active alerts${data.alerts ? ` · counts as of ${localWhen(data.alerts.fetchedAt, "America/New_York")}` : ""}` : data.wpc ? `WPC Short Range Forecast Discussion · ${data.wpc.issuedLine ?? ""}` : null,
    facts: [dateFact, data.wpc?.facts.headlines[0]].filter(Boolean),
    rundown: [],
  });
  if (flood) {
    say(cold, "gale", `Hey everyone, Gale here with a Derecho special on the flooding along the East Coast, through ${dayDate}.`, [dateFact]);
    const a = data.alerts;
    if (a?.items?.length) {
      const parts = [];
      const facts = [];
      for (const ev of ["Flash Flood Warning", "Flood Warning", "Flood Watch", "Coastal Flood Watch", "Coastal Flood Warning", "Flash Flood Watch"]) {
        const n = a.counts[ev];
        if (!n) continue;
        parts.push(`${n} ${n === 1 ? ev : plural(ev)}`);
        facts.push(a.countFacts[ev]);
      }
      const states = statesOf(a.items);
      const south = ["GA", "SC", "NC", "VA"].find((s) => states.includes(s));
      const north = ["ME", "NH", "VT", "MA"].find((s) => states.includes(s));
      say(cold, "gale", `Right now the National Weather Service has ${joinList(parts)} in effect${south && north ? ` from ${STATE_NAMES[south]} to ${STATE_NAMES[north]}` : ""}.`, [...facts, ...a.items.filter((x) => [south, north].some((st) => x.states.includes(st))).slice(0, 2).map((x) => x.facts.event)]);
    }
    const rain = amountSentences(data.wpc, /inch/i, 1)[0];
    if (rain) say(cold, "gale", `The Weather Prediction Center puts it this way: ${lc(stripEnd(rain.s))}.`, [rain.id]);
    say(cold, "gale", "Let's walk through the alerts, the rain, the rivers, and what to expect in your city.");
  } else {
    say(cold, "gale", `Hey everyone, Gale here, and this is your Derecho forecast for ${dayDate}.`, [dateFact]);
    if (wpcTop) say(cold, "gale", `The big story: ${speakableHeadline(wpcTop)}.`, [data.wpc.facts.headlines[0]]);
    const rundown = [];
    const cards = [];
    if (data.highs) { rundown.push("national highs"); cards.push("National highs"); }
    if (data.outlook) { rundown.push("the severe weather outlook"); cards.push("Severe outlook"); }
    if (data.wpc) { rundown.push("the big picture"); cards.push("The big picture"); }
    if (data.cities.length) { rundown.push("your city forecasts for the week ahead"); cards.push("City forecasts"); }
    if (rundown.length) say(cold, "gale", `We'll also cover ${joinList(rundown)}. Let's get into it.`);
    cold.visual.rundown = cards;
  }

  // ---------- national highs
  if (!flood && data.highs?.length) {
    const s = seg("highs", { type: "highs", items: data.highs.map((h) => ({ id: h.id, city: h.city, state: h.state, lat: h.lat, lon: h.lon, high: h.high, fact: h.fact })) });
    const sorted = [...data.highs].sort((a, b) => b.high - a.high);
    const warm = sorted.slice(0, 2);
    const cool = sorted.slice(-2).reverse();
    say(s, "gale", `Let's start with ${data.weekday}'s highs across the country.`);
    say(s, "gale", `The warm spots are out West and in the South: ${warm[0].city} tops the map at ${warm[0].high}, with ${warm[1].city} at ${warm[1].high}.`, [warm[0].fact, warm[1].fact, `city-place:${warm[0].id}`, `city-place:${warm[1].id}`], { focus: warm.map((h) => h.id) });
    const coolSame = cool[0].high === cool[1].high;
    say(
      s,
      "gale",
      coolSame
        ? `Up north it's a chilly one, with ${cool[0].city} and ${cool[1].city} only reaching ${cool[0].high}.`
        : `Up north it's a chilly one: ${cool[0].city} only reaches ${cool[0].high}, and ${cool[1].city} gets to ${cool[1].high}.`,
      [cool[0].fact, cool[1].fact, `city-place:${cool[0].id}`, `city-place:${cool[1].id}`],
      { focus: cool.map((h) => h.id) },
    );
    const east = data.highs.filter((h) => ["new-york-ny", "washington-dc", "boston-ma"].includes(h.id));
    if (east.length >= 2) {
      say(s, "gale", `And farther east, ${joinList(east.map((h) => `${h.city} at ${h.high}`))}.`, [...east.map((h) => h.fact), ...east.map((h) => `city-place:${h.id}`)], { focus: east.map((h) => h.id) });
    }
  }

  // ---------- severe outlook (national) - Cheif only when SPC has a severe category
  if (!flood && data.outlook) {
    const o = data.outlook;
    const s = seg("outlook", { type: "outlook", day: o.day, categories: o.categories.map((c) => ({ label: c.label, label2: c.label2, fill: c.fill, stroke: c.stroke, geometry: c.geometry })), summary: o.summary, issuedLine: o.issuedLine, facts: [o.facts.day, ...o.facts.categories, o.facts.summary].filter(Boolean) });
    if (o.severe) {
      say(s, "gale", `Now the severe weather outlook. Cheif, what does the Storm Prediction Center have?`);
      say(s, "cheif", `SPC's Day ${o.day} outlook has a ${o.top.label2} as the highest category for ${data.weekday}.`, [o.facts.day, o.facts.top]);
      if (o.headline) say(s, "cheif", `In SPC's words: ${lc(o.headline)}.`, [o.facts.headline]);
      if (o.summary) say(s, "cheif", `The summary reads: ${o.summary}`, [o.facts.summary]);
      say(s, "gale", "Thanks, Cheif.");
    } else {
      say(s, "gale", `Next, the severe weather outlook from the Storm Prediction Center, and this one's good news.`);
      const tstm = o.categories.find((c) => c.label === "TSTM");
      if (tstm) say(s, "gale", `SPC's Day ${o.day} outlook only has a ${tstm.label2} area for ${data.weekday}, the shaded zone you see here.`, [o.facts.day, `spc:day${o.day}:TSTM`]);
      else say(s, "gale", `SPC's Day ${o.day} outlook has no thunderstorm areas at all for ${data.weekday}.`, [o.facts.day, o.facts.headline]);
      if (o.summary) say(s, "gale", `Their summary is short and sweet: ${lc(stripEnd(o.summary))}.`, [o.facts.summary]);
    }
  }

  // ---------- flooding edition: alerts (Cheif reads warnings), rivers, rainfall
  if (flood && data.alerts?.items?.length) {
    const a = data.alerts;
    const s = seg("alerts", {
      type: "alerts",
      items: a.items.map((x) => ({ id: x.id, event: x.event, color: x.color, states: x.states, counties: x.counties, geometry: x.geometry, endsLocal: x.endsLocal, untilFurtherNotice: x.untilFurtherNotice })),
      counts: a.counts,
      countFacts: a.countFacts,
    });
    const watches = a.items.filter((x) => x.event === "Flood Watch" || x.event === "Flash Flood Watch");
    const legendBits = [];
    if (a.counts["Flood Watch"]) legendBits.push("the darker green areas are Flood Watches");
    if (a.counts["Flood Warning"]) legendBits.push("the bright green spots are river Flood Warnings");
    say(s, "gale", `Here's the alert map, in the official National Weather Service colors${legendBits.length ? `: ${joinList(legendBits)}` : ""}.`);
    if (watches.length) {
      // One sentence per exact NWS end time, earliest first.
      const byEnd = new Map();
      for (const w of watches) {
        const k = w.endsLocal ?? "until further notice";
        if (!byEnd.has(k)) byEnd.set(k, []);
        byEnd.get(k).push(w);
      }
      const groups = [...byEnd.entries()].sort((x, y) => Date.parse(x[1][0].ends ?? 0) - Date.parse(y[1][0].ends ?? 0));
      groups.slice(0, 3).forEach(([end, ws], gi) => {
        const st = statesOf(ws);
        const ev = ws.every((w) => w.event === "Flash Flood Watch") ? "Flash Flood Watches" : "Flood Watches";
        const lead = gi === 0 ? `${ev} cover parts of` : gi === 1 ? `Farther along, ${ev} for parts of` : `And ${ev} for parts of`;
        const tail = end === "until further notice" ? "until further notice" : `run until ${end}`;
        const text = gi === 0 ? `${lead} ${stateNames(st, 6)}, until ${end}.` : `${lead} ${stateNames(st, 6)} ${tail}.`;
        say(s, "gale", text.replace("until until", "until"), ws.flatMap((w) => [w.facts.event, w.facts.ends]), { alerts: ws.map((w) => w.id) });
      });
    }
    const cfw = a.items.filter((x) => x.event === "Coastal Flood Watch");
    if (cfw.length) {
      const st = statesOf(cfw);
      const ends = [...new Set(cfw.map((x) => x.endsLocal).filter(Boolean))];
      say(s, "gale", `Coastal Flood Watches line the shore in ${stateNames(st, 6)}${ends.length === 1 ? `, until ${ends[0]}` : ""}.`, cfw.flatMap((x) => [x.facts.event, x.facts.ends]), { alerts: cfw.map((x) => x.id) });
    }
    const fw = a.items.filter((x) => x.event === "Flood Warning");
    if (fw.length) {
      const st = statesOf(fw).filter((x) => x !== "FL");
      say(s, "gale", `Flood Warnings are out for rivers in ${stateNames(st, 6)}. Cheif has the ones to watch.`, [a.countFacts["Flood Warning"]], { alerts: fw.map((x) => x.id) });
    }
    const ffw = a.items.filter((x) => x.event === "Flash Flood Warning" || x.event === "Flash Flood Emergency");
    for (const x of ffw.slice(0, 3)) {
      const area = x.areaDesc.split(";").map((p) => p.trim()).slice(0, 3);
      say(s, "cheif", `A ${x.event} is in effect for ${joinList(area)}${x.endsLocal ? `, until ${x.endsLocal}` : ""}.`, [x.facts.event, x.facts.area, x.facts.ends], { alert: x.id });
    }

    // Rivers: the three gauges furthest above flood stage, quoted from the warnings.
    const gauges = fw
      .filter((x) => x.river?.river && x.river.stage && x.river.flood && x.facts.river && /River|Creek/.test(x.river.river))
      .map((x) => ({ x, over: parseFloat(x.river.stage) - parseFloat(x.river.flood) }))
      .filter((g) => g.over > 0)
      .sort((p, q) => q.over - p.over)
      // one gauge per state, so the segment spans the region
      .filter((g, i, arr) => arr.findIndex((o) => o.x.states[0] === g.x.states[0]) === i)
      .slice(0, 3);
    if (gauges.length) {
      const r = seg("rivers", {
        type: "rivers",
        gauges: gauges.map(({ x }) => ({ id: x.id, river: x.river.river.replace(/\s*\(.*?\)\s*/g, " ").trim(), stage: x.river.stage, flood: x.river.flood, crest: x.river.crest, state: x.states[0], untilFurtherNotice: x.untilFurtherNotice, endsLocal: x.endsLocal, facts: x.facts, color: x.color })),
      });
      gauges.forEach(({ x }, gi) => {
        const name = x.river.river.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim();
        const until = x.endsLocal ? `until ${x.endsLocal}` : "until further notice";
        const lead = gi === 0 ? "First, a" : gi === 1 ? "Next, a" : "And a";
        say(r, "cheif", `${lead} Flood Warning for the ${name}, in effect ${until}. The river was at ${x.river.stage}, and flood stage there is ${x.river.flood}.`, [x.facts.event, x.facts.river, x.facts.stage, x.facts.flood, x.facts.ends], { alert: x.id });
      });
    }
  }
  if (flood && data.ero) {
    const e = data.ero;
    const s = seg("rainfall", { type: "rainfall", day: e.day, categories: e.categories.map((c) => ({ outlook: c.outlook, rank: c.rank, geometry: c.geometry })), valid: e.valid, facts: e.facts });
    const top = e.top;
    const name = String(top).split(" (")[0];
    say(s, "gale", `Thanks, Cheif. Now the rain itself. The Weather Prediction Center's Excessive Rainfall Outlook for ${data.weekday} peaks at ${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} risk, the "${top}" category.`, [e.facts.find((f) => f.endsWith(name.toLowerCase()))]);
    for (const x of amountSentences(data.wpc, /Slight Risk|Moderate Risk|level \d\/\d|flash flood|inch/i, 2)) say(s, "gale", `${x.s}`, [x.id]);
  }

  // ---------- big picture (national): WPC headlines + flood alerts heads-up from Cheif
  if (!flood && data.wpc) {
    const w = data.wpc;
    const s = seg("big_picture", {
      type: "bigpicture",
      ero: data.ero ? { day: data.ero.day, categories: data.ero.categories.map((c) => ({ outlook: c.outlook, rank: c.rank, geometry: c.geometry })) } : null,
      alerts: data.alerts ? data.alerts.items.map((x) => ({ id: x.id, event: x.event, color: x.color, counties: x.counties, geometry: x.geometry })) : [],
      counts: data.alerts?.counts ?? {},
      issuedLine: w.issuedLine,
      quotes: [],
    });
    say(s, "gale", "Now for the big picture, from the Weather Prediction Center.");
    const used = new Set();
    const pick = (re) => {
      const i = w.sentences.findIndex((x, k) => !used.has(k) && re.test(x) && x.split(/\s+/).length <= 42);
      if (i < 0) return null;
      used.add(i);
      return { s: w.sentences[i], id: w.facts.sentences[i] };
    };
    const intens = pick(/intensif|strengthen|deepen|bomb/i);
    if (intens) say(s, "gale", `Here's what forecasters are watching: ${lc(stripEnd(intens.s)).replace(/ \(WPC\)/, "")}.`, [intens.id], { quote: intens.s });
    const cities = pick(/major cities|corridor|metro/i);
    if (cities) say(s, "gale", cities.s, [cities.id], { quote: cities.s });
    const rain = pick(/inches of rain|inch(?:es)? of rain|rainfall/i);
    if (rain) say(s, "gale", `How much rain? ${rain.s}`, [rain.id], { quote: rain.s });
    const snow = pick(/inches of snow|of snowfall|foot of snow|feet of snow/i);
    if (snow) say(s, "gale", `And on the cold side of the storm: ${lc(snow.s)}`, [snow.id], { quote: snow.s });
    // Other headlines, if they are about the show's day rather than "today".
    w.headlines.slice(1, 3).forEach((h, k) => {
      if (/\btoday\b/i.test(h) && !new RegExp(`\\b${data.weekday}\\b`).test(h)) return;
      const sp = speakableHeadline(h);
      const westy = /West|California|Pacific|Oregon|Washington|Nevada|Rockies/.test(h);
      say(s, "gale", `${westy ? "Out West," : "Elsewhere,"} ${lc(sp)}.`, [w.facts.headlines[k + 1]], { quote: h });
    });
    if (s.lines.length < 3) {
      w.headlines.slice(0, 2).forEach((h, k) => say(s, "gale", `${k ? "Meanwhile," : "First up,"} ${lc(speakableHeadline(h))}.`, [w.facts.headlines[k]], { quote: h }));
    }
    const alerts = data.alerts?.items ?? [];
    const floodish = alerts.filter((x) => ["Flood Watch", "Flood Warning", "Flash Flood Warning"].includes(x.event));
    const winter = alerts.filter((x) => x.event === "Winter Storm Warning");
    if (floodish.length || winter.length) {
      const fwStates = statesOf(floodish.filter((x) => x.event === "Flood Watch"));
      if (fwStates.length) say(s, "gale", `On the alert map, Flood Watches from the National Weather Service cover parts of ${stateNames(fwStates, 5)}.`, floodish.filter((x) => x.event === "Flood Watch").map((x) => x.facts.event));
      const wsStates = statesOf(winter);
      if (wsStates.length) say(s, "gale", `And Winter Storm Warnings are up for parts of ${stateNames(wsStates, 4)}.`, winter.map((x) => x.facts.event));
      if (fwStates.length) say(s, "gale", "We've got a separate East Coast flooding edition with every one of those alerts.");
    }
  }

  // ---------- city cards with fly-to
  if (data.cities.length) {
    const s = seg("cities", { type: "cities", cities: data.cities.map((c) => ({ id: c.id, name: c.name, city: c.city, state: c.state, lat: c.lat, lon: c.lon, zone: c.zone, timeZone: c.timeZone, office: c.office, day: c.days[0] })) });
    say(s, "gale", flood ? "Let's check the cities in the path, from south to north." : `Now let's zoom in on your cities for ${data.weekday}.`);
    data.cities.forEach((c, i) => {
      const d = c.days[0];
      const l = cityLine(c, d, i);
      say(s, "gale", l.text, l.facts, { city: c.id });
    });
  }

  // ---------- five-day (national)
  if (!flood && data.cities.length && data.cities.every((c) => c.days.length >= 3)) {
    const n = Math.min(...data.cities.map((c) => c.days.length));
    const s = seg("five_day", { type: "fiveday", days: n, cities: data.cities.map((c) => ({ id: c.id, city: c.city, state: c.state, zone: c.zone, days: c.days.slice(0, n) })) });
    reg.add({ id: "show:days", kind: "count", value: n, display: String(n), label: "days on the multi-day board", derivation: "days with a complete NWS daytime period in every city", source: { product: "NWS point forecasts", url: data.cities[0].forecastUrl, field: "periods (daytime count)" } });
    reg.add({ id: "show:cities", kind: "count", value: data.cities.length, display: String(data.cities.length), label: "city cards", derivation: "cities with an NWS point forecast", source: { product: "NWS point forecasts", url: data.cities[0].forecastUrl, field: "FORECAST_CITIES resolved with NWS forecasts" } });
    say(s, "gale", `Here's the ${NUM_WORD[n]}-day look for all ${NUM_WORD[data.cities.length] ?? data.cities.length} cities, with every day named in that city's own time zone.`, ["show:days", "show:cities"]);
    const trend = data.cities.map((c) => ({ c, d0: c.days[0], dn: c.days[n - 1], up: c.days[n - 1].high - c.days[0].high })).sort((a, b) => b.up - a.up);
    const top = trend[0];
    if (top && top.up > 0) say(s, "gale", `The biggest warm-up is in ${top.c.city}, going from ${top.d0.high} on ${top.d0.dayName} to ${top.dn.high} by ${top.dn.dayName}.`, [top.d0.facts.high, top.dn.facts.high, `city-place:${top.c.id}`], { city: top.c.id });
    const coolest = [...data.cities].sort((a, b) => Math.max(...a.days.slice(0, n).map((d) => d.high)) - Math.max(...b.days.slice(0, n).map((d) => d.high)))[0];
    if (coolest && coolest.id !== top?.c.id) {
      const hi = coolest.days.slice(0, n).reduce((m, d) => (d.high > m.high ? d : m));
      say(s, "gale", `${coolest.city} stays the coolest of the bunch, topping out at ${hi.high} on ${hi.dayName}.`, [hi.facts.high, `city-place:${coolest.id}`], { city: coolest.id });
    }
    const board = data.cities.flatMap((c) => c.days.slice(0, n).map((d) => ({ c, d }))).filter((x) => x.d.pop != null);
    if (board.length) {
      const wettest = board.reduce((m, x) => (x.d.pop > m.d.pop ? x : m));
      if (wettest.d.pop < 30) say(s, "gale", `It's a dry stretch, too: the highest chance of precipitation anywhere on this board is just ${wettest.d.pop}%, in ${wettest.c.city} on ${wettest.d.dayName}.`, [wettest.d.facts.pop, `city-place:${wettest.c.id}`], { city: wettest.c.id });
      else say(s, "gale", `The wettest day on the board is ${wettest.d.dayName} in ${wettest.c.city}, with a ${wettest.d.pop}% chance of precipitation.`, [wettest.d.facts.pop, `city-place:${wettest.c.id}`], { city: wettest.c.id });
    }
  }

  // ---------- safety (flooding edition)
  if (flood) {
    const s = seg("safety", { type: "safety" });
    say(s, "gale", "Before we go, the most important thing. If you come to a flooded road, turn around, don't drown.");
    if (reg.has("safety:nws-6in")) say(s, "gale", "The National Weather Service says just 6 inches of fast-moving flood water can knock over an adult, and 12 inches of rushing water can carry away most cars.", ["safety:nws-6in", "safety:nws-12in"]);
    say(s, "gale", "Never drive around barricades, and keep an extra eye out after dark, when flooding is harder to see.");
  }

  // ---------- wrap
  const w = seg("wrap", { type: "endcard" });
  say(w, "gale", flood ? "That's the latest on the East Coast flooding." : `That's your forecast for ${data.weekday}.`);
  say(w, "gale", "If this helped, hit subscribe for free, calm, live weather coverage on Derecho. Take care out there, and I'll see you next time.");

  return segs.filter((s) => s.id === "intro" || s.lines.length);
}

export { SECTION_TITLES, joinList, precipWordsOk };
