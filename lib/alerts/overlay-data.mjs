// Overlay data for the code-driven data overlays: alert counter, ticker,
// new-alert box and bug time. Pure functions of the tracker's active alerts,
// the clock and the feed status. Nothing here invents a value: an empty feed
// gives zero counts and an empty ticker; a feed that never answered gives
// null counts and stale status.
//
// Alert names are the NWS `event` strings, unchanged ("Tornado Warning").
// The counter's plural label only appends the plural to the last word
// ("Tornado Warnings", "Winter Weather Advisories") and keeps the capitals.

import { rankKey, isEmergency } from "../weather/alerts.mjs";
import { parseTime } from "../weather/result.mjs";

export const DATA_VERSION = 1;

/** Events whose new issuance raises the new-alert box. */
export const BOX_EVENTS = ["Tornado Warning", "Severe Thunderstorm Warning", "Flash Flood Warning"];

/** rankKey tier -> name (alert-tiers skill order). */
export const TIER_NAMES = ["emergency", "short-fused-warning", "life-threatening-warning", "warning", "watch", "advisory", "statement"];

export function tierOf(a) {
  return TIER_NAMES[rankKey(a)[0]] ?? "statement";
}

/** "Tornado Warning" -> "Tornado Warnings"; count 1 keeps the NWS name. */
export function pluralLabel(event, count) {
  if (count === 1 || !event) return event;
  if (/Watch$/.test(event)) return event + "es";
  if (/Advisory$/.test(event)) return event.replace(/Advisory$/, "Advisories");
  if (/Emergency$/.test(event)) return event.replace(/Emergency$/, "Emergencies");
  if (/(Warning|Statement|Outlook|Message|Alert)$/.test(event)) return event + "s";
  return event; // unknown shape: leave the NWS name as given
}

// NWS headline time-zone abbreviations -> UTC offset in hours.
const TZ_OFFSETS = {
  EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7,
  AKST: -9, AKDT: -8, HST: -10, HDT: -9, AST: -4, ADT: -3, SST: -11, CHST: 10,
};

/** The zone abbreviation NWS used in the headline's "until" (e.g. "CST"), or null. */
export function headlineZone(headline) {
  if (!headline) return null;
  const m = String(headline).match(/until\s+.*?\b\d{1,2}:\d{2}\s?[AP]M\s+([A-Z]{2,4})\b/i);
  const z = m?.[1]?.toUpperCase();
  return z && z in TZ_OFFSETS ? z : null;
}

function clock12(h, m) {
  const ap = h >= 12 ? "PM" : "AM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ap}`;
}

/** Format an instant in a fixed NWS zone abbreviation: "12:45 PM CST". */
export function formatInZone(iso, zone) {
  const ms = parseTime(iso);
  if (ms == null || !(zone in TZ_OFFSETS)) return null;
  const d = new Date(ms + TZ_OFFSETS[zone] * 3600_000);
  return `${clock12(d.getUTCHours(), d.getUTCMinutes())} ${zone}`;
}

/** Format an instant in an IANA zone: { label: "7:45 PM", zone: "CST" }. */
export function formatInTimeZone(ms, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
  }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return { label: `${get("hour")}:${get("minute")} ${get("dayPeriod")}`.trim(), zone: get("timeZoneName") };
}

/** "Until 12:45 PM CST" text for an alert; the zone is the one NWS used, else the broadcast zone. */
export function untilLabel(a, fallbackTimeZone) {
  if (a.untilSource === "until_further_notice" || (!a.until && a.vtec?.some((v) => v.untilFurtherNotice))) return "Until further notice";
  if (!a.until) return null;
  const z = headlineZone(a.headline);
  if (z) return `Until ${formatInZone(a.until, z)}`;
  const ms = parseTime(a.until);
  if (ms == null) return null;
  const f = formatInTimeZone(ms, fallbackTimeZone);
  return `Until ${f.label} ${f.zone}`;
}

/** "Madison, AL; Limestone, AL" -> ["Madison, AL", "Limestone, AL"] */
export function areasOf(areaDesc) {
  return String(areaDesc ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Short place text: up to 3 areas, then "+N more". */
export function placeOf(areas, max = 3) {
  if (!areas.length) return null;
  if (areas.length <= max) return areas.join("; ");
  return `${areas.slice(0, max).join("; ")} +${areas.length - max} more`;
}

/**
 * One key per real-world event: VTEC office.phenomenon.significance.etn, except
 * watches, which share one number across offices (TO.A.0123). No VTEC: the id.
 */
export function eventKeyOf(a) {
  const v = a.vtec?.find((x) => x.productClass === "O");
  if (!v) return `id:${a.id}`;
  if (v.significance === "A" && (v.phenomenon === "TO" || v.phenomenon === "SV")) return `${v.phenomenon}.A.${v.etn}`;
  return v.eventKey;
}

const PDS_RE = /PARTICULARLY DANGEROUS SITUATION/;

/** The NWS tags worth a chip, worded from the NWS values (never added to). */
export function chipsOf(a, text = "") {
  const t = a.impactTags ?? {};
  const chips = [];
  if (t.tornadoDetection) chips.push(t.tornadoDetection === "POSSIBLE" ? "Tornado possible" : sentenceCase(t.tornadoDetection));
  if (t.tornadoDamageThreat) chips.push(`${sentenceCase(t.tornadoDamageThreat)} damage`);
  if (t.thunderstormDamageThreat) chips.push(`${sentenceCase(t.thunderstormDamageThreat)} damage`);
  if (t.flashFloodDamageThreat) chips.push(`${sentenceCase(t.flashFloodDamageThreat)} damage`);
  if (PDS_RE.test(text)) chips.push("PDS");
  const wind = String(t.maxWindGust ?? "").trim();
  if (wind && hasPositiveNumber(wind)) chips.push(`${wind.replace(/\s*MPH$/i, " mph")} wind`);
  const hail = String(t.maxHailSize ?? "").trim();
  if (hail && hasPositiveNumber(hail)) chips.push(`${hail} in hail`);
  return chips;
}

/** "0.00" means none: only show a size or speed above zero. */
function hasPositiveNumber(s) {
  const m = String(s).match(/\d*\.?\d+/);
  return !!m && Number(m[0]) > 0;
}

function sentenceCase(s) {
  const x = String(s).toLowerCase();
  return x.charAt(0).toUpperCase() + x.slice(1);
}

/** "Tornado Emergency" / "Flash Flood Emergency" when the NWS tags or text say so. */
export function emergencyLabel(a) {
  if (!isEmergency(a)) return null;
  const txt = a._text ?? "";
  if (a.impactTags?.tornadoDamageThreat === "CATASTROPHIC" || /TORNADO EMERGENCY/.test(txt)) return "Tornado Emergency";
  if (a.impactTags?.flashFloodDamageThreat === "CATASTROPHIC" || /FLASH FLOOD EMERGENCY/.test(txt)) return "Flash Flood Emergency";
  return null;
}

/** Does a new (or upgraded) alert raise the box? */
export function raisesBox(a) {
  return BOX_EVENTS.includes(a.event) || emergencyLabel(a) != null;
}

function cmpRank(a, b) {
  const ka = rankKey(a);
  const kb = rankKey(b);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
  return 0;
}

/** Merge the segments of one event (same event key) into one item. */
function groupEvents(alerts) {
  /** @type {Map<string, any[]>} */
  const groups = new Map();
  for (const a of alerts) {
    const k = eventKeyOf(a);
    const g = groups.get(k) ?? [];
    g.push(a);
    groups.set(k, g);
  }
  return [...groups.entries()].map(([key, list]) => {
    list.sort(cmpRank);
    const top = list[0];
    const areas = [...new Set(list.flatMap((x) => areasOf(x.areaDesc)))];
    const untilMs = Math.max(...list.map((x) => parseTime(x.until) ?? -Infinity));
    const latest = list.find((x) => (parseTime(x.until) ?? -Infinity) === untilMs) ?? top;
    return { key, top, latest, list, areas };
  });
}

/** The new-alert box payload for one alert. */
export function boxItem(a, { timeZone, kind = "new" } = {}) {
  const areas = areasOf(a.areaDesc);
  const emergency = emergencyLabel(a);
  return {
    id: a.id,
    kind, // "new" | "upgrade"
    event: a.event,
    emergency: emergency != null,
    emergencyLabel: emergency,
    tier: tierOf(a),
    areas,
    place: placeOf(areas),
    until: a.until,
    untilLabel: untilLabel(a, timeZone),
    chips: chipsOf(a, a._text ?? ""),
    impactTags: a.impactTags ?? {},
    senderName: a.senderName,
    headline: a.headline,
    sent: a.sent,
    url: a.url,
  };
}

/**
 * Build every data overlay's data.
 * @param {{ active: any[], nowMs: number, timeZone: string, status: any, mode: "live" | "replay",
 *           boxQueue?: any[], counterMaxTier?: number, tickerMaxTier?: number, counterMax?: number }} p
 */
export function buildOverlayData(p) {
  const { active, nowMs, timeZone, status, mode } = p;
  const counterMaxTier = p.counterMaxTier ?? 5; // through advisories
  const tickerMaxTier = p.tickerMaxTier ?? 4; // through watches
  const counterMax = p.counterMax ?? 3;
  const haveData = status.lastSuccessAt != null;

  const groups = groupEvents(active);

  // Counter: counts by NWS event name, counting each real event once.
  /** @type {Map<string, { event: string, count: number, best: any }>} */
  const byEvent = new Map();
  for (const g of groups) {
    const e = g.top.event;
    const cur = byEvent.get(e) ?? { event: e, count: 0, best: g.top };
    cur.count++;
    if (cmpRank(g.top, cur.best) < 0) cur.best = g.top;
    byEvent.set(e, cur);
  }
  const ranked = [...byEvent.values()].sort((x, y) => cmpRank(x.best, y.best) || y.count - x.count);
  const allCounts = ranked.map((x) => ({
    event: x.event,
    count: x.count,
    label: pluralLabel(x.event, x.count),
    tier: tierOf(x.best),
  }));
  const shown = allCounts.filter((x) => TIER_NAMES.indexOf(x.tier) <= counterMaxTier).slice(0, counterMax);
  const tierTotal = (names) => groups.filter((g) => names.includes(tierOf(g.top))).length;

  const counter = haveData
    ? {
        visible: shown.length > 0,
        items: shown,
        byEvent: allCounts,
        totals: {
          warnings: tierTotal(["emergency", "short-fused-warning", "life-threatening-warning", "warning"]),
          watches: tierTotal(["watch"]),
          advisories: tierTotal(["advisory"]),
          statements: tierTotal(["statement"]),
          all: groups.length,
        },
      }
    : { visible: false, items: [], byEvent: [], totals: null };

  // Ticker: one item per event, most severe first.
  const tickerItems = haveData
    ? groups
        .filter((g) => TIER_NAMES.indexOf(tierOf(g.top)) <= tickerMaxTier)
        .sort((x, y) => cmpRank(x.top, y.top))
        .map((g) => {
          const ul = untilLabel(g.latest, timeZone);
          const place = placeOf(g.areas);
          const em = emergencyLabel(g.top);
          return {
            id: g.top.id,
            key: g.key,
            event: g.top.event,
            emergencyLabel: em,
            tier: tierOf(g.top),
            areas: g.areas,
            place,
            until: g.latest.until,
            untilLabel: ul,
            senderName: g.top.senderName,
            text: [em ?? g.top.event, place, ul].filter(Boolean).join(" · "),
          };
        })
    : [];

  // Box: new warnings still in effect, most severe first (the box shows the first).
  const activeIds = new Set(active.map((a) => a.id));
  const boxQueue = (p.boxQueue ?? []).filter((b) => activeIds.has(b.id));
  boxQueue.sort((x, y) => cmpRank(active.find((a) => a.id === x.id), active.find((a) => a.id === y.id)));

  const t = formatInTimeZone(nowMs, timeZone);

  return {
    version: DATA_VERSION,
    mode,
    generatedAt: new Date(nowMs).toISOString(),
    status,
    counter,
    ticker: { items: tickerItems },
    box: { queue: boxQueue },
    bug: { time: new Date(nowMs).toISOString(), timeZone, label: t.label, zone: t.zone },
  };
}
