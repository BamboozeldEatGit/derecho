// The standard thumbnail (approved design, 1280x720): full-bleed background in the official
// NWS colour of the story's top alert (by NWS priority), forest text, a date tag, a 1-2 word
// headline taken from the real headline, "+ your <weekday> forecast", the story's alert map
// in a forest card with a legend of only the alert types visible in it, and the crew orb of
// whoever presents the story. With no alerts: forest background, white text, mint tag.

import NWS_COLORS from "../../overlays/nws-colors.json" with { type: "json" };
import { STATE_NAMES } from "./places.mjs";
import { basemap } from "./geo.mjs";

export const FOREST = "#011B16";
export const MINT = "#4ADB94";
export const WHITE = "#FFFFFF";

const EVENTS = new Map((NWS_COLORS.events ?? []).map((e) => [e.event, e]));

/** NWS hazard priority (1 = most important); unknown events sort last. */
export const nwsPriority = (event) => EVENTS.get(event)?.priority ?? 999;
/** Official NWS colour for an event (weather.gov/help-map via lib/overlays/nws-colors.json). */
export const nwsHex = (event) => EVENTS.get(event)?.hex ?? null;

/** The top alert among events, by NWS priority. */
export function topAlert(events) {
  const list = [...new Set(events)].filter((e) => EVENTS.has(e));
  list.sort((a, b) => nwsPriority(a) - nwsPriority(b));
  return list[0] ?? null;
}

function luminance(hex) {
  const n = parseInt(hex.replace("#", ""), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
/** WCAG contrast ratio between two hex colours. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Storm nouns a headline is reduced to, most specific first.
const STORY_WORDS = [
  [/nor['’]?easter/i, "NOR'EASTER"],
  [/blizzard/i, "BLIZZARD"],
  [/hurricane/i, "HURRICANE"],
  [/tropical storm/i, "TROPICAL STORM"],
  [/derecho/i, "DERECHO"],
  [/tornado/i, "TORNADOES"],
  [/ice storm/i, "ICE STORM"],
  [/atmospheric river/i, "ATMOSPHERIC RIVER"],
  [/heat wave|extreme heat/i, "HEAT WAVE"],
  [/snowstorm|heavy snow/i, "SNOWSTORM"],
  [/winter storm/i, "WINTER STORM"],
  [/flood/i, "FLOODING"],
  [/severe (thunder)?storms?/i, "SEVERE STORMS"],
  [/heavy rain/i, "HEAVY RAIN"],
  [/arctic|cold snap|bitter cold/i, "ARCTIC COLD"],
  [/wildfire|fire weather/i, "FIRE WEATHER"],
];

/** 1-2 words from the real headline; the flood edition is EAST COAST FLOODING (approved thumbnail). */
export function headlineWords({ title, edition, topEvent }) {
  if (edition === "east-coast-flooding") return "EAST COAST FLOODING";
  for (const [re, w] of STORY_WORDS) if (re.test(title ?? "")) return w;
  if (topEvent) return topEvent.replace(/\s+(Warning|Watch|Advisory|Statement)$/i, "").toUpperCase().split(/\s+/).slice(0, 2).join(" ");
  return "FORECAST";
}

/** Break a headline for the big type: at a space, or after an apostrophe in a long word. */
export function headlineLines(words) {
  if (words === "EAST COAST FLOODING") return ["EAST COAST", "FLOODING"];
  if (words.includes(" ")) return words.split(" ").slice(0, 2);
  const i = words.indexOf("'");
  if (words.length > 8 && i > 0 && i < words.length - 2) return [words.slice(0, i + 1), words.slice(i + 1)];
  return [words];
}

const plural = (event) => event.replace(/Warning$/, "Warnings").replace(/Watch$/, "Watches").replace(/Advisory$/, "Advisories");

/**
 * The flood edition's subline (approved thumbnail): "36 Flood Warnings" / "Georgia to Maine",
 * the count as the video shows it and the southernmost to northernmost state the alerts cover.
 */
export function floodSubline({ plan, data, event }) {
  const legend = plan.segments.find((s) => s.visual.type === "alerts")?.visual.alertLegend ?? [];
  const n = legend.find((l) => l.event === event)?.n ?? (data?.alerts?.items ?? []).filter((a) => a.event === event).length;
  if (!n) return null;
  const names = [...new Set((data?.alerts?.items ?? []).filter((a) => a.event === event).flatMap((a) => a.states ?? []))].map((s) => STATE_NAMES[s]).filter(Boolean);
  const ys = new Map(basemap().labels.map((l) => [l.name, l.y]));
  const placed = names.filter((nm) => ys.has(nm)).sort((a, b) => ys.get(b) - ys.get(a)); // south (larger y) first
  const first = `${n} ${n === 1 ? event : plural(event)}`;
  if (placed.length >= 2) return [first, `${placed[0]} to ${placed[placed.length - 1]}`];
  if (placed.length === 1) return [first, `in ${placed[0]}`];
  return [first];
}

/**
 * The thumbnail spec the page draws (lib/forecast/show/web/thumb.html).
 * @param {{ plan: object, visible: {event: string, color: string}[], topEvent: string|null }} o
 *   visible: alert types the map crop actually shows (from the page), topEvent: the story's top alert.
 */
export function thumbnailSpec({ plan, data = null, visible = [], topEvent = null }) {
  const head = plan.segments.find((s) => s.visual.type === "headline");
  const title = head?.visual.title ?? "";
  const bg = topEvent ? nwsHex(topEvent) : null;
  const alerts = !!bg;
  // Dark text on alert colours. Every word on the background is large type (44 px and up), so
  // WCAG AA asks 3:1; the rare alert colour too dark for that (e.g. Storm Warning, dark violet)
  // takes white text instead of an unreadable thumbnail.
  const darkOk = alerts && contrast(bg, FOREST) >= 3;
  const text = !alerts || !darkOk ? WHITE : FOREST;
  const ratio = contrast(alerts ? bg : FOREST, text);
  const [, mon, day] = (plan.dateLong ?? "").match(/^\w+, (\w+) (\d+)/) ?? [];
  const words = headlineWords({ title, edition: plan.edition, topEvent });
  const legend = visible
    .filter((v) => EVENTS.has(v.event))
    .sort((a, b) => nwsPriority(a.event) - nwsPriority(b.event))
    .map((v) => ({ event: v.event, color: nwsHex(v.event) }));
  const speakers = new Set(plan.lines.filter((l) => l.seg === head?.id).map((l) => l.speaker));
  return {
    width: 1280,
    height: 720,
    bg: alerts ? bg : FOREST,
    topEvent,
    text,
    contrast: Math.round(ratio * 100) / 100,
    tag: { text: `${(plan.weekday ?? "").toUpperCase()} · ${(mon ?? "").slice(0, 3).toUpperCase()} ${day ?? ""}`, bg: alerts ? FOREST : MINT, color: alerts ? WHITE : FOREST },
    dots: text === FOREST ? "rgba(1,27,22,.16)" : "rgba(255,255,255,.08)",
    headline: headlineLines(words),
    // Approved sizes: national 164 px headline, subline at 575 (44 px); the flood edition
    // 100 px, its two-line count + extent subline at 490 (40 px). Tag at 140, headline at 222.
    ...(plan.edition === "east-coast-flooding"
      ? { headlineSize: 100, sub: floodSubline({ plan, data, event: topEvent }) ?? [`+ your ${plan.weekday} forecast`], subTop: 490, subSize: 40 }
      : { headlineSize: 164, sub: [`+ your ${plan.weekday} forecast`], subTop: 575, subSize: 44 }),
    legend,
    crew: ["gale", ...(speakers.has("cheif") ? ["cheif"] : [])],
    map: "thumb-map.png",
  };
}
