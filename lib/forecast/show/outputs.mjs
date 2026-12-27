// script.md, sources.json and youtube.txt for the forecast show.

import { numberTokens } from "./facts.mjs";
import { headlineWords } from "./thumbnail.mjs";

const SPEAKER = { gale: "Gale", cheif: "Cheif" };

export function scriptMarkdown({ data, segments }) {
  const out = [];
  out.push(`# Derecho ${data.edition === "national" ? "forecast" : "East Coast flooding edition"}: ${data.dateLong}`);
  out.push("");
  out.push(`Forecast date ${data.date}; data fetched ${data.generatedAt}. Gale presents; Cheif reads warnings and severe parts only.`);
  out.push("");
  if (data.dropped.length) {
    out.push("## Dropped sections and sources");
    for (const d of data.dropped) out.push(`- **${d.section}**${d.scope ? ` (${d.scope})` : ""}${d.partial ? " (partial)" : ""}: ${d.reason}`);
    out.push("");
  }
  for (const s of segments) {
    if (!s.lines.length) continue;
    out.push(`## ${s.title}`);
    out.push("");
    for (const l of s.lines) {
      out.push(`**${SPEAKER[l.speaker] ?? l.speaker}:** ${l.text}`);
      if (l.facts.length) out.push(`<sub>facts: ${l.facts.join(", ")}</sub>`);
      out.push("");
    }
  }
  return out.join("\n");
}

/** Every fact the show says or draws, with its source, plus each line's citations. */
export function buildSourcesJson({ data, segments }) {
  const reg = data.registry;
  const used = new Set();
  const lineRefs = [];
  for (const s of segments) {
    for (const l of s.lines) {
      l.facts.forEach((f) => used.add(f));
      lineRefs.push({ section: s.id, speaker: l.speaker, text: l.text, numbers: numberTokens(l.text), facts: l.facts });
    }
    const v = s.visual ?? {};
    const add = (id) => id && used.add(id);
    if (v.type === "highs") v.items.forEach((h) => add(h.fact));
    if (v.type === "cities") v.cities.forEach((c) => Object.values(c.day.facts).forEach(add));
    if (v.type === "fiveday") v.cities.forEach((c) => c.days.forEach((d) => Object.values(d.facts).forEach(add)));
    if (v.type === "outlook") (v.facts ?? []).forEach(add);
    if (v.type === "rainfall") (v.facts ?? []).forEach(add);
    if (v.type === "alerts" || v.type === "bigpicture") Object.values(v.countFacts ?? {}).forEach(add);
    if (v.type === "alerts") for (const it of v.items ?? []) {
      const a = data.alerts.items.find((x) => x.id === it.id);
      if (a) Object.values(a.facts).forEach(add);
    }
    if (v.type === "bigpicture" && data.alerts) for (const [ev] of Object.entries(v.counts ?? {})) add(data.alerts.countFacts[ev]);
    if (v.type === "rivers") v.gauges.forEach((g) => Object.values(g.facts).forEach(add));
    if (v.type === "headline") (v.facts ?? []).forEach(add);
  }
  const facts = [...used].map((id) => reg.get(id)).filter(Boolean);
  return {
    forecastDate: data.date,
    edition: data.edition,
    dateLong: data.dateLong,
    generatedAt: data.generatedAt,
    method:
      "Every number, temperature, percentage, category, time and place spoken or drawn in the video is a fact below, tied to the official URL and field it was read from. Lines list the facts they cite; the build fails before audio if a line has a digit no cited fact supports, an unsourced place, a time without its local zone, or a crew-rule break. Days and times are in each place's own time zone.",
    attribution: data.edition === "national" ? "National Weather Service / Storm Prediction Center / Weather Prediction Center / US Census Bureau (borders)" : "National Weather Service / Weather Prediction Center / US Census Bureau (borders)",
    voice: "Kokoro-82M text to speech (local)",
    lines: lineRefs,
    facts,
    places: reg.places().filter((p) => lineRefs.some((l) => p.names.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(l.text)))),
    sources: {
      cities: data.cities.map((c) => ({ city: c.name, timeZone: c.timeZone, zone: c.zone, office: c.office, point: c.pointUrl, forecast: c.forecastUrl, updated: c.updated })),
      spc: data.outlook ? { day: data.outlook.day, geojson: data.outlook.url, text: data.outlook.textUrl, page: data.outlook.page, issued: data.outlook.issued } : null,
      wpc: data.wpc ? { discussion: data.wpc.url, issued: data.wpc.issued } : null,
      ero: data.ero ? { day: data.ero.day, geojson: data.ero.url, page: data.ero.page, issued: data.ero.issued, valid: data.ero.valid, colours: "https://mapservices.weather.noaa.gov/vector/rest/services/hazards/wpc_precip_hazards/MapServer/1?f=json" } : null,
      alerts: data.alerts ? { url: data.alerts.url, fetchedAt: data.alerts.fetchedAt, counts: data.alerts.counts, colours: "https://www.weather.gov/help-map (lib/overlays/nws-colors.json)" } : null,
      borders: "US Census Bureau cartographic boundaries (us-atlas)",
    },
    dropped: data.dropped,
  };
}

function chapterTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Short YouTube titles (approved): "Nor'easter + Monday forecast (Dec 28)" with the story word
 * from the headline (as on the thumbnail), "Monday forecast (Dec 28)" without one, and
 * "East Coast flooding: Monday, Dec 28" for the flood edition.
 */
export function youtubeTitle({ data, plan }) {
  const [, mon, day] = (data.dateLong ?? "").match(/^\w+, (\w+) (\d+)/) ?? [];
  const short = `${(mon ?? "").slice(0, 3)} ${day ?? ""}`;
  if (data.edition === "east-coast-flooding") return `East Coast flooding: ${data.weekday}, ${short}`;
  const head = plan?.segments?.find((s) => s.visual?.type === "headline");
  const words = headlineWords({ title: head?.visual?.title ?? data.wpc?.headlines?.[0] ?? "", edition: data.edition, topEvent: null });
  const story = words === "FORECAST" ? null : words.charAt(0) + words.slice(1).toLowerCase();
  return story ? `${story} + ${data.weekday} forecast (${short})` : `${data.weekday} forecast (${short})`;
}

export function buildYoutubeTxt({ data, plan, segments }) {
  const flood = data.edition === "east-coast-flooding";
  const md = data.dateLong.replace(/^\w+, /, "").replace(/, \d{4}$/, "");
  const title = youtubeTitle({ data, plan });
  const out = [];
  out.push(`Title: ${title}`);
  out.push("");
  out.push("Description:");
  const story = data.wpc?.headlines?.[0];
  const storyBit = story && /nor'easter/i.test(story) ? " (a strong nor'easter for the East)" : "";
  out.push(flood
    ? `Flood alerts from the National Weather Service along the East Coast, the Weather Prediction Center's rainfall outlook, rivers above flood stage, and what to expect in your city for ${data.weekday}, ${md}. Turn around, don't drown.`
    : `Your Derecho forecast for ${data.weekday}, ${md}: national highs, the Storm Prediction Center's severe weather outlook, the big picture from the Weather Prediction Center${storyBit}, and city forecasts with a multi-day look.`);
  out.push("");
  out.push("Chapters:");
  const chapters = [];
  for (const s of plan.segments) {
    if (s.id === "intro") continue;
    const t = chapters.length === 0 ? 0 : s.startMs;
    chapters.push(`${chapterTime(t)} ${s.title}`);
  }
  out.push(...chapters);
  out.push("");
  out.push("Sources (all values in the video are traceable in sources.json):");
  for (const c of data.cities) out.push(`- NWS point forecast, ${c.name} (${c.office}): ${c.forecastUrl}`);
  if (data.outlook) out.push(`- SPC Day ${data.outlook.day} Convective Outlook: ${data.outlook.page}`);
  if (data.wpc) out.push(`- WPC Short Range Forecast Discussion: ${data.wpc.url}`);
  if (data.ero) out.push(`- WPC Excessive Rainfall Outlook: ${data.ero.page}`);
  if (data.alerts) out.push(`- NWS active alerts: ${data.alerts.url}`);
  if (flood) out.push("- NWS Turn Around Don't Drown: https://www.weather.gov/safety/flood-turn-around-dont-drown");
  out.push("- Borders: US Census Bureau cartographic boundaries");
  out.push("");
  out.push(`Attribution: ${flood ? "NWS / WPC / US Census Bureau" : "NWS / SPC / WPC / US Census Bureau"}. Derecho is not affiliated with or endorsed by NOAA or the National Weather Service. Always follow your local NWS office and officials.`);
  out.push("Presented by Gale and Cheif, Derecho's animated crew. Voices are synthetic (Kokoro text to speech).");
  out.push("");
  out.push(flood ? "#Derecho #Flooding #Noreaster #Weather" : "#Derecho #Weather #Forecast");
  out.push("");
  return out.join("\n");
}
