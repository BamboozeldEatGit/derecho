// NWS alert mapping, dedupe and ranking (nws-alerts and alert-tiers skills).

import { parseVtecList } from "./vtec.mjs";
import { bbox } from "./geo.mjs";
import { parseTime } from "./result.mjs";

export const IMPACT_TAGS = [
  "tornadoDetection",
  "tornadoDamageThreat",
  "thunderstormDamageThreat",
  "flashFloodDamageThreat",
  "maxWindGust",
  "maxHailSize",
  "windThreat",
  "hailThreat",
];

const first = (v) => (Array.isArray(v) ? v[0] : v) ?? null;

/** The impact tags present on an alert (a missing tag stays missing). */
export function impactTags(parameters = {}) {
  const out = {};
  for (const k of IMPACT_TAGS) {
    const v = first(parameters[k]);
    if (v != null && v !== "") out[k] = v;
  }
  return out;
}

/**
 * The "until" time: `ends`, then the VTEC end, then `expires`, labelled.
 * @returns {{ until: string | null, untilSource: "ends" | "vtec_end" | "expires" | "until_further_notice" | null }}
 */
export function untilOf(props, vtec) {
  if (props.ends) return { until: props.ends, untilSource: "ends" };
  const v = vtec.find((x) => x.end);
  if (v) return { until: v.end, untilSource: "vtec_end" };
  if (vtec.some((x) => x.untilFurtherNotice)) return { until: null, untilSource: "until_further_notice" };
  if (props.expires) return { until: props.expires, untilSource: "expires" };
  return { until: null, untilSource: null };
}

/** Full mapping of one alert feature. */
export function mapAlert(feature) {
  const p = feature.properties ?? {};
  const vtec = parseVtecList(p.parameters?.VTEC);
  const { until, untilSource } = untilOf(p, vtec);
  return {
    id: p.id ?? feature.id,
    event: p.event,
    headline: p.headline ?? null,
    areaDesc: p.areaDesc ?? null,
    severity: p.severity ?? null,
    urgency: p.urgency ?? null,
    certainty: p.certainty ?? null,
    sent: p.sent ?? null,
    onset: p.onset ?? null,
    ends: p.ends ?? null,
    expires: p.expires ?? null,
    until,
    untilSource,
    messageType: p.messageType ?? null,
    status: p.status ?? null,
    senderName: p.senderName ?? null,
    vtec,
    impactTags: impactTags(p.parameters),
    instruction: p.instruction ?? null,
    bbox: bbox(feature.geometry),
    url: feature.id ?? p["@id"] ?? null,
    references: (p.references ?? []).map((r) => r.identifier ?? r["@id"]).filter(Boolean),
    _text: `${p.headline ?? ""}\n${p.description ?? ""}\n${first(p.parameters?.NWSheadline) ?? ""}`.toUpperCase(),
  };
}

const LIFE_THREATENING = ["EW", "SQ", "DS", "SS", "HU", "TS"];
const LIFE_EVENTS = /Extreme Wind|Snow Squall|Dust Storm|Storm Surge|Hurricane Warning|Tsunami/;

function significance(a) {
  const v = a.vtec.find((x) => x.action !== "CAN" && x.action !== "EXP") ?? a.vtec[0];
  if (v) return v.significance;
  const e = a.event ?? "";
  if (/Warning$/.test(e) || /Emergency/.test(e)) return "W";
  if (/Watch$/.test(e)) return "A";
  if (/Advisory$/.test(e)) return "Y";
  if (/Statement$/.test(e)) return "S";
  return "O";
}

export function isEmergency(a) {
  const t = a.impactTags;
  return (
    t.tornadoDamageThreat === "CATASTROPHIC" ||
    t.flashFloodDamageThreat === "CATASTROPHIC" ||
    /TORNADO EMERGENCY|FLASH FLOOD EMERGENCY/.test(a._text)
  );
}

function tagRank(a) {
  const t = a.impactTags;
  const vals = [t.tornadoDamageThreat, t.thunderstormDamageThreat, t.flashFloodDamageThreat];
  if (vals.includes("CATASTROPHIC") || vals.includes("DESTRUCTIVE")) return 0;
  if (vals.includes("CONSIDERABLE")) return 1;
  if ([t.tornadoDetection, t.windThreat, t.hailThreat].includes("OBSERVED")) return 2;
  if ([t.tornadoDetection, t.windThreat, t.hailThreat].includes("RADAR INDICATED")) return 3;
  return 4;
}

function eventRank(a) {
  const ph = a.vtec[0]?.phenomenon;
  const e = a.event ?? "";
  if (ph === "TO" || e === "Tornado Warning") return 0;
  if (ph === "SV" || ph === "FF" || e === "Severe Thunderstorm Warning" || e === "Flash Flood Warning") return 1;
  return 2;
}

/**
 * Sort key per the alert-tiers order: emergencies; short-fused warnings by tag
 * then Tornado over Severe Thunderstorm / Flash Flood; other life-threatening
 * warnings; other warnings; watches (PDS first); advisories; statements.
 */
export function rankKey(a) {
  const sig = significance(a);
  const endMs = parseTime(a.until) ?? Number.MAX_SAFE_INTEGER;
  if (isEmergency(a)) return [0, 0, 0, endMs];
  if (sig === "W") {
    const ph = a.vtec[0]?.phenomenon;
    const shortFused = ["TO", "SV", "FF"].includes(ph) || /^(Tornado|Severe Thunderstorm|Flash Flood) Warning$/.test(a.event ?? "");
    if (shortFused) return [1, tagRank(a), eventRank(a), endMs];
    if (LIFE_THREATENING.includes(ph) || LIFE_EVENTS.test(a.event ?? "")) return [2, 0, 0, endMs];
    return [3, 0, 0, endMs];
  }
  if (sig === "A") {
    const pds = /PARTICULARLY DANGEROUS SITUATION/.test(a._text) ? 0 : 1;
    const tor = a.vtec[0]?.phenomenon === "TO" || a.event === "Tornado Watch" ? 0 : 1;
    return [4, pds, tor, endMs];
  }
  if (sig === "Y") return [5, 0, 0, endMs];
  return [6, 0, 0, endMs];
}

function cmp(a, b) {
  const ka = rankKey(a);
  const kb = rankKey(b);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
  return 0;
}

/**
 * Drop non-Actual, cancelled, expired and superseded messages; keep the newest
 * message per VTEC event key; rank.
 * @param {any[]} features
 * @param {{ nowMs?: number | null }} [o] pass nowMs to drop alerts past their end
 */
export function dedupeAndRank(features, o = {}) {
  const nowMs = o.nowMs ?? null;
  const mapped = features.map(mapAlert).filter((a) => a.status === "Actual");
  const referenced = new Set(mapped.flatMap((a) => a.references));

  // Group by VTEC event key; keep every segment of the newest message time
  // (one event can be issued as several zone segments), one per area.
  /** @type {Map<string, any[]>} */
  const byKey = new Map();
  for (const a of mapped) {
    const keys = a.vtec.filter((v) => v.productClass === "O").map((v) => v.eventKey);
    const key = keys.length ? [...new Set(keys)].sort().join("+") : `id:${a.id}`;
    const list = byKey.get(key) ?? [];
    list.push(a);
    byKey.set(key, list);
  }
  const newest = [];
  for (const list of byKey.values()) {
    const top = Math.max(...list.map((a) => parseTime(a.sent) ?? 0));
    const seenAreas = new Set();
    for (const a of list) {
      if ((parseTime(a.sent) ?? 0) !== top) continue;
      const area = a.areaDesc ?? a.id;
      if (seenAreas.has(area)) continue;
      seenAreas.add(area);
      newest.push(a);
    }
  }

  const kept = newest.filter((a) => {
    if (a.messageType === "Cancel") return false;
    if (a.vtec.length && a.vtec.every((v) => v.action === "CAN" || v.action === "EXP")) return false;
    if (a.vtec.some((v) => v.productClass === "T")) return false;
    if (!a.vtec.length && referenced.has(a.id)) return false; // superseded non-VTEC product
    if (nowMs != null) {
      const end = parseTime(a.until);
      if (end != null && end <= nowMs) return false;
    }
    return true;
  });

  return kept.sort(cmp).map(({ _text, references, ...rest }) => rest);
}
