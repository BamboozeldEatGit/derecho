// Derecho broadcast overlays: tokens and pure formatting helpers shared by
// the overlay components (user/overlays/*) and scripts/test-overlays.mjs.
// Plain JS (ESM) so the tests run them without a bundler.
//
// Source of truth: Figma file g8XfnnEMf3jwJkGEzMCWJm, page "Overlays"
// (Stream bug 56:2134, Alert counter 65:3049, New alert box 65:3683,
// Lower third 69:5292) and the Derecho / Color variables.
//
// Nothing here invents a value: every helper returns null (or an empty list)
// when its input is missing, and the overlays then show nothing.

import ICONS from "./icons.json" with { type: "json" };
import NWS_COLOR_TABLE from "./nws-colors.json" with { type: "json" };
import { areasTimeZone } from "../alerts/overlay-data.mjs";

/** Derecho / Color semantic tokens used by the overlays. */
export const COLOR = {
  forest: "#011B16",
  mint: "#4ADB94", // the only UI accent (the bug mark)
  ink: "#080E0C", // swirl on the mark, Ink bug
  surface: "#0F1513",
  surfaceRaised: "#151C1A",
  border: "#1D2522",
  textPrimary: "#F6F9F8",
  textMuted: "#9EA7A4",
  black: "#000000",
};

/**
 * Alert tier colours (Derecho / Color alert/*). Since the NWS colour change an
 * alert is drawn in its own official NWS colour (alertColor below); these stay
 * for emergencies (Tornado / Flash Flood Emergency, PDS: not separate NWS
 * events, always #E724AB) and as the fallback for events the NWS table does
 * not colour. Tiers still decide order and severity.
 */
export const ALERT_COLOR = {
  emergency: "#E724AB",
  "severe-warning": "#F54842",
  warning: "#FA8927",
  watch: "#FAD03E",
  advisory: "#5CD0EA",
};

/** The official NWS hazard colour table (lib/overlays/nws-colors.json, from weather.gov/help-map). */
export const NWS_COLORS = NWS_COLOR_TABLE;

const NWS_HEX = new Map(
  NWS_COLOR_TABLE.events.filter((e) => e.colorName !== "Transparent").map((e) => [e.event, e.hex.toUpperCase()]),
);

/** The official NWS colour for an event name exactly as NWS gives it, or null (unknown or "Transparent"). */
export function nwsColor(event) {
  return (event && NWS_HEX.get(event)) ?? null;
}

/** Bug drop shadow (Figma: drop shadow 0 2 12, Forest at 45%). */
export const SHADOW = "0 2px 12px rgba(1, 27, 22, 0.45)";

/** Figma "Severe warning" tier: these warnings, on top of the sync's tiers. */
export const SEVERE_WARNING_EVENTS = ["Tornado Warning", "Extreme Wind Warning", "Hurricane Warning", "Storm Surge Warning"];

/**
 * The design tier (colour) for an alert-shaped item from the sync.
 * @param {{ event?: string | null, tier?: string | null, emergencyLabel?: string | null } | null | undefined} a
 * @returns {"emergency" | "severe-warning" | "warning" | "watch" | "advisory" | null}
 */
export function designTier(a) {
  if (!a) return null;
  if (a.emergencyLabel || a.tier === "emergency") return "emergency";
  if (a.event && SEVERE_WARNING_EVENTS.includes(a.event)) return "severe-warning";
  if (a.tier === "short-fused-warning" || a.tier === "life-threatening-warning" || a.tier === "warning") return "warning";
  if (a.tier === "watch") return "watch";
  if (a.tier === "advisory") return "advisory";
  return null; // statements and unknowns get no alert colour
}

/** Design tier for an NWS event name alone (lower third alert type). */
export function designTierForEvent(event) {
  if (!event) return null;
  if (/Emergency$/.test(event)) return "emergency";
  if (SEVERE_WARNING_EVENTS.includes(event)) return "severe-warning";
  if (/Warning$/.test(event)) return "warning";
  if (/Watch$/.test(event)) return "watch";
  if (/Advisory$/.test(event)) return "advisory";
  return null;
}

/** `alpha` of `hex` over the surface (Figma tag chip: 20%, solid, e.g. #3D1F1C for red). */
export function tintOver(hex, alpha, base = COLOR.surface) {
  const p = (h, k) => parseInt(h.slice(1 + k * 2, 3 + k * 2), 16);
  const mix = (k) => Math.round(alpha * p(hex, k) + (1 - alpha) * p(base, k));
  return `#${[0, 1, 2].map((k) => mix(k).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** 20% alert tint over the surface (Figma tag chip: solid, e.g. #3D1F1C for red). */
export function tint20(hex) {
  return tintOver(hex, 0.2);
}

// ---------------------------------------------------------------------------
// Alert colour: per NWS event, readable on the dark surface
// ---------------------------------------------------------------------------

/** WCAG 2 relative luminance of a #RRGGBB colour. */
export function luminance(hex) {
  const n = parseInt(hex.slice(1, 7), 16);
  const lin = (c) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** WCAG 2 contrast ratio between two #RRGGBB colours (1..21). */
export function contrastRatio(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Minimum contrast for text and icons on and around alert colours (WCAG AA). */
export const MIN_TEXT_CONTRAST = 4.5;

/**
 * Text / icon colour on a solid alert-colour fill: black (the Figma default)
 * when it reaches 4.5:1, else white (dark NWS colours such as Flash Flood
 * Warning dark red, Ice Storm Warning dark magenta, Extreme Cold Warning blue).
 */
export function textOn(fill) {
  return contrastRatio(fill, COLOR.black) >= MIN_TEXT_CONTRAST ? COLOR.black : "#FFFFFF";
}

/** `hex` mixed toward white by `t` (0..1). */
function lighten(hex, t) {
  return tintOver("#FFFFFF", t, hex);
}

/** The least lightening of `hex` that reaches `min` contrast against `bg` (unchanged when it already does). */
function readableOn(hex, bg, min = MIN_TEXT_CONTRAST) {
  for (let k = 0; k <= 100; k++) {
    const c = lighten(hex, k / 100);
    if (contrastRatio(c, bg) >= min) return c;
  }
  return "#FFFFFF";
}

/**
 * Everything an overlay draws for one alert colour.
 * - fill: the same as ink (one shade per alert), for solid areas (counter chip, icon tile, lower third tile).
 * - text: black or white on the fill (>= 4.5:1).
 * - ink: the colour as text / texture on the dark surface (alert name, dot
 *   matrix, scene label bar): the official colour, lightened toward white only
 *   as far as needed for 4.5:1 on the surface.
 * - tagBg / tagText: the tag chip: ink at 20% over the surface (Figma), with
 *   ink text lightened further only as far as 4.5:1 on that tint needs.
 * @param {string} fill #RRGGBB
 */
export function alertPalette(fill) {
  // One shade per alert everywhere (Hussain, 2026-12-22: "match the colors"):
  // the official colour, or, when it is too dark to read on the dark surface,
  // the same hue lightened just enough. Tile, name, tag and dot matrix all use it.
  const ink = readableOn(fill.toUpperCase(), COLOR.surface);
  const tagBg = tint20(ink);
  const tagText = readableOn(ink, tagBg);
  return { fill: ink, text: textOn(ink), ink, tagBg, tagText };
}

/**
 * The colour for one alert: the emergency colour for Tornado / Flash Flood
 * Emergencies (and, given `pds`, PDS alerts), else the official NWS colour
 * for its event, else the design-tier colour, else null (no alert colour).
 * @param {{ event?: string | null, tier?: string | null, emergencyLabel?: string | null } | null | undefined} a
 * @param {{ pds?: boolean }} [opts]
 */
export function alertColor(a, { pds = false } = {}) {
  if (!a) return null;
  const tier = designTier(a);
  if (tier === "emergency" || pds) return ALERT_COLOR.emergency;
  return nwsColor(a.event) ?? (tier ? ALERT_COLOR[tier] : null);
}

/** The colour for an NWS event name alone ("Tornado Emergency" / "Flash Flood Emergency" included). */
export function alertColorForEvent(event) {
  if (!event) return null;
  if (event === "Tornado Emergency" || event === "Flash Flood Emergency") return ALERT_COLOR.emergency;
  const tier = designTierForEvent(event);
  return nwsColor(event) ?? (tier ? ALERT_COLOR[tier] : null);
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/** NWS / Intl zone abbreviation -> the generic one the designs use ("CST" -> "CT"). */
export function genericZone(abbr) {
  if (!abbr) return null;
  const z = String(abbr).toUpperCase();
  const map = { EST: "ET", EDT: "ET", CST: "CT", CDT: "CT", MST: "MT", MDT: "MT", PST: "PT", PDT: "PT", AKST: "AKT", AKDT: "AKT", HST: "HT", HDT: "HT", AST: "AT", ADT: "AT" };
  return map[z] ?? z;
}

/** "Until 4:45 PM CST" -> "Until 4:45 PM CT". Null stays null; other text unchanged. */
export function untilText(label) {
  if (!label) return null;
  return String(label).replace(/(\d{1,2}:\d{2}\s?[AP]M)\s+([A-Z]{2,4})$/, (_, t, z) => `${t} ${genericZone(z)}`);
}

/**
 * The sync's clock now: its published time, run forward at its rate since we
 * received it (replay clocks run faster). Null without a valid time.
 * @param {{ time?: string | null, rate?: number | null } | null | undefined} bug
 * @param {number} receivedAtMs when this browser received that data
 * @param {number} nowMs
 */
export function syncClockMs(bug, receivedAtMs, nowMs) {
  if (!bug?.time) return null;
  const t = Date.parse(bug.time);
  if (Number.isNaN(t)) return null;
  const rate = typeof bug.rate === "number" && bug.rate > 0 ? bug.rate : 1;
  return t + Math.max(0, nowMs - receivedAtMs) * rate;
}

/** "4:12 PM CT" for an instant in an IANA zone. */
export function formatInIana(ms, timeZone) {
  if (ms == null || !timeZone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" }).formatToParts(new Date(ms));
    const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
    const zone = genericZone(get("timeZoneName"));
    return `${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()} ${zone}`.trim();
  } catch {
    return null;
  }
}

/**
 * The bug's time text: the sync clock at the most severe weather (bug.focus),
 * else in the coverage zone. Null when there is no data: the bug then shows
 * the wordmark only.
 * @param {any} data AlertOverlayData | null
 * @param {number} receivedAtMs
 * @param {number} nowMs
 */
export function bugTimeText(data, receivedAtMs, nowMs) {
  if (!data?.bug || dataState(data) === "unknown") return null;
  const ms = syncClockMs(data.bug, receivedAtMs, nowMs);
  if (ms == null) return null;
  const f = data.bug.focus;
  return formatInIana(ms, f?.timeZone || data.bug.timeZone);
}

// ---------------------------------------------------------------------------
// Data state
// ---------------------------------------------------------------------------

/**
 * "unknown": no data, or the feed has never answered (show nothing).
 * "stale": last real data, but out of date (show it, subtly dimmed).
 * "ok": fresh.
 * @param {any} data
 * @returns {"unknown" | "stale" | "ok"}
 */
export function dataState(data) {
  if (!data || !data.status) return "unknown";
  if (data.status.lastSuccessAt == null) return "unknown";
  if (data.status.stale || data.status.state === "stale" || data.status.state === "error") return "stale";
  return "ok";
}

/** Opacity / filter for the subtle stale state. */
export const STALE_STYLE = { opacity: 0.55, filter: "saturate(0.35)" };

// ---------------------------------------------------------------------------
// Counter
// ---------------------------------------------------------------------------

/**
 * The counter's chips: at most 3, most severe first, from the sync's counter
 * items. Count 1 keeps the singular NWS name. Unknown data: none.
 * @param {any} data
 */
export function counterChips(data) {
  if (dataState(data) === "unknown") return [];
  const c = data.counter;
  if (!c || !c.visible || !Array.isArray(c.items)) return [];
  return c.items
    .filter((i) => i && typeof i.count === "number" && i.count > 0 && i.label)
    .slice(0, 3)
    .map((i) => {
      const tier = designTier(i) ?? "advisory";
      const color = alertColor(i) ?? ALERT_COLOR[tier];
      return { key: i.emergencyLabel ?? i.event, count: i.count, label: i.count === 1 ? (i.emergencyLabel ?? i.event) : i.label, tier, color, textColor: textOn(color) };
    });
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

/**
 * NWS areas ("Coffee, AL", "Dale, AL") -> place lines, longest first, for the
 * box to pick the first that fits: "Coffee and Dale, AL",
 * "Coffee, AL +1 more". Names are the NWS names, only grouped by state.
 * @param {string[]} areas
 * @returns {string[]}
 */
export function placeCandidates(areas) {
  const list = (areas ?? []).map((s) => String(s).trim()).filter(Boolean);
  if (!list.length) return [];
  const out = [];
  for (let k = list.length; k >= 1; k--) {
    const shown = list.slice(0, k);
    const rest = list.length - k;
    out.push(`${groupByState(shown)}${rest > 0 ? ` +${rest} more` : ""}`);
  }
  return out;
}

function joinNames(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** ["Coffee, AL", "Dale, AL", "Pinellas, FL"] -> "Coffee and Dale, AL; Pinellas, FL" */
export function groupByState(areas) {
  /** @type {{ state: string | null, names: string[] }[]} */
  const groups = [];
  for (const a of areas) {
    const m = a.match(/^(.*),\s*([A-Z]{2})$/);
    const state = m ? m[2] : null;
    const name = m ? m[1] : a;
    const g = state ? groups.find((x) => x.state === state) : null;
    if (g) g.names.push(name);
    else groups.push({ state, names: [name] });
  }
  return groups.map((g) => (g.state ? `${joinNames(g.names)}, ${g.state}` : g.names.join(""))).join("; ");
}

// ---------------------------------------------------------------------------
// New alert box
// ---------------------------------------------------------------------------

/**
 * "Until 4:15 PM CT": the end time in the alert areas' own zone when all of
 * them sit in one known zone (NWS writes the issuing office's zone, e.g. EST
 * from Tallahassee for Coffee County, AL, which is Central); otherwise the NWS
 * label as given. No end time: null (never invented).
 * @param {{ until?: string | null, untilLabel?: string | null, areas?: string[] }} item
 */
export function boxUntil(item) {
  if (!item) return null;
  if (item.untilLabel && !/\d/.test(item.untilLabel)) return item.untilLabel; // "Until further notice"
  const tz = areasTimeZone(item.areas ?? []);
  const ms = item.until ? Date.parse(item.until) : NaN;
  if (tz && !Number.isNaN(ms)) {
    const t = formatInIana(ms, tz);
    if (t) return `Until ${t}`;
  }
  return untilText(item.untilLabel);
}

/**
 * The box's content for the most severe queued alert, or null.
 * One tag only (the first NWS chip), as in the Figma variants.
 * @param {any} data
 */
export function boxContent(data) {
  if (dataState(data) === "unknown") return null;
  const item = data.box?.queue?.[0];
  if (!item || !item.event) return null;
  const tier = designTier(item);
  if (!tier) return null;
  const name = item.emergencyLabel ?? item.event;
  const pds = Array.isArray(item.chips) && item.chips.includes("PDS");
  const pal = alertPalette(alertColor(item, { pds }) ?? ALERT_COLOR[tier]);
  return {
    id: item.id,
    name,
    event: item.event,
    tier,
    color: pal.fill, // icon tile
    iconColor: pal.text, // icon on the tile
    ink: pal.ink, // name text and dot-matrix texture
    tagBg: pal.tagBg,
    tagText: pal.tagText,
    places: placeCandidates(item.areas ?? []),
    until: boxUntil(item),
    tag: Array.isArray(item.chips) && item.chips.length ? item.chips[0] : null,
    icon: iconForEvent(item.event, item.emergencyLabel),
  };
}

/** Alert data with the box pinned to one alert (the alert-box overlay's alertId prop: a broadcast cue). */
export function pinnedData(data, alertId) {
  const id = String(alertId ?? "");
  if (!id || !data) return data;
  const hit = (data.box?.queue ?? []).find((b) => b.id === id || b.key === id) ?? (data.ticker?.items ?? []).find((t) => t.id === id || t.key === id);
  if (!hit) return data;
  return { ...data, box: { ...(data.box ?? {}), queue: [hit] } };
}

/** Is this alert id one the box can show? (in the box queue or the ticker) */
export function boxKnows(data, alertId) {
  const id = String(alertId ?? "");
  return !!data && ((data.box?.queue ?? []).some((b) => b.id === id || b.key === id) || (data.ticker?.items ?? []).some((t) => t.id === id || t.key === id));
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

export const ICON_SET = ICONS.icons;
export const TOPIC_ICONS = ICONS.topics;

/** The Derecho icon for an NWS event (icons/nws-map.json), or null. */
export function iconForEvent(event, emergencyLabel = null) {
  if (emergencyLabel === "Tornado Emergency") return "basics/tornado";
  if (emergencyLabel === "Flash Flood Emergency") return "severe/flash-flood";
  const k = event ? ICONS.nws[event] : null;
  return k && ICON_SET[k] ? k : null;
}

/** Major alerts the lower third may be coloured for (Figma New alert box variants). */
export const LOWER_THIRD_ALERT_TYPES = [
  "Tornado Emergency",
  "Flash Flood Emergency",
  "Tornado Warning",
  "Extreme Wind Warning",
  "Hurricane Warning",
  "Storm Surge Warning",
  "Severe Thunderstorm Warning",
  "Flash Flood Warning",
  "Tropical Storm Warning",
  "Blizzard Warning",
  "Ice Storm Warning",
  "Winter Storm Warning",
  "Extreme Heat Warning",
  "Tornado Watch",
  "Severe Thunderstorm Watch",
  "Hurricane Watch",
];

/**
 * Is an alert of this type active right now (per the sync)? The lower third
 * uses the alert colour only then. Unknown data: false.
 * @param {any} data
 * @param {string} alertType NWS event name or "Tornado Emergency" / "Flash Flood Emergency"
 */
export function alertTypeActive(data, alertType) {
  if (!alertType || dataState(data) === "unknown") return false;
  const rows = data.counter?.byEvent ?? [];
  if (/Emergency$/.test(alertType)) return rows.some((r) => r.emergencyLabel === alertType && r.count > 0);
  return rows.some((r) => r.event === alertType && r.count > 0) || (data.ticker?.items ?? []).some((t) => t.event === alertType);
}

/**
 * The lower third's tile: the active alert's NWS colour with a black or white
 * icon (whichever reads at 4.5:1), else
 * the default surface-raised tile with a white icon.
 * @param {any} data
 * @param {{ alertType?: string | null, icon?: string | null }} p
 */
export function lowerThirdTile(data, { alertType, icon }) {
  const type = alertType && alertType !== "none" ? alertType : null;
  const active = type ? alertTypeActive(data, type) : false;
  const tier = active ? designTierForEvent(type) : null;
  const chosen = icon && icon !== "auto" && ICON_SET[icon] ? icon : null;
  const iconKey = chosen ?? (type ? iconForEvent(type.replace(/ Emergency$/, " Warning"), /Emergency$/.test(type) ? type : null) : null) ?? "basics/cloud-lightning";
  const colour = active ? alertColorForEvent(type) : null;
  if (colour) {
    const pal = alertPalette(colour);
    return { tier: tier ?? "advisory", background: pal.fill, iconColor: pal.text, texture: pal.ink, icon: iconKey, alertActive: true };
  }
  return { tier: null, background: COLOR.surfaceRaised, iconColor: COLOR.textPrimary, texture: COLOR.surfaceRaised, icon: iconKey, alertActive: false };
}
