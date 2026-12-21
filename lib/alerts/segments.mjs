// One event, several messages: a watch is issued in parts by every office
// whose counties it covers (Tornado Watch 728: NWS Melbourne and NWS Tampa
// Bay), and a warning can come in zone segments. They share one event key
// (lib/alerts/overlay-data.mjs eventKeyOf), but each office updates and
// cancels only its own part.
//
// The event as a whole is the union of every part that is still active.
// mergeSegmentSheets() builds that union from the fact sheet of the message
// that changed (the primary: its id, status, times and text lead) and the
// fact sheets of the other parts still in effect. One office's update or
// cancel therefore changes only that office's counties.
//
// Pure functions, no I/O. Used by the alert sync (lib/alerts/sync.mjs).

import { areasOf } from "./overlay-data.mjs";

const hasState = (c) => !!c?.state;

/**
 * @param {any} primary the fact sheet of the message that changed (lib/alerts/fact-sheet.mjs buildFactSheet)
 * @param {any[]} others fact sheets of the event's other parts still in effect
 * @returns {any} the primary sheet with counties, places and segments of every part
 */
export function mergeSegmentSheets(primary, others = []) {
  if (!primary) return primary;
  const rest = (others ?? []).filter((o) => o && o.id !== primary.id);
  const segments = [primary, ...rest].map((s) => ({
    id: s.id,
    senderName: s.senderName ?? null,
    sent: s.sent ?? null,
    status: s.status ?? null,
    counties: (s.counties ?? []).map((c) => c.label),
  }));
  if (!rest.length) return { ...primary, segments };
  const counties = [...(primary.counties ?? [])];
  const seen = new Set(counties.map((c) => c.area ?? c.label));
  // Other parts add their counties (a marine zone of another part is not a county: left out).
  for (const o of rest) {
    for (const c of o.counties ?? []) {
      const k = c.area ?? c.label;
      if (!hasState(c) || seen.has(k)) continue;
      seen.add(k);
      counties.push(c);
    }
  }
  const union = (field) => {
    const out = [...(primary[field] ?? [])];
    for (const o of rest) for (const p of o[field] ?? []) if (!out.some((x) => String(x).toLowerCase() === String(p).toLowerCase())) out.push(p);
    return out;
  };
  const texts = [primary.text, ...rest.map((o) => o.text)].filter(Boolean);
  return {
    ...primary,
    counties,
    places: union("places"),
    alsoIncludes: union("alsoIncludes"),
    text: [...new Set(texts)].join("\n\n"),
    segments,
  };
}

/** The areas of every part ("Hardee, FL"), in order, without repeats. */
export function unionAreas(alerts) {
  return [...new Set((alerts ?? []).flatMap((a) => areasOf(a.areaDesc)))];
}
