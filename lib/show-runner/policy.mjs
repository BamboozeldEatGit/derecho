// Show runner policy: who reads what, merging, de-duplication and the wake
// messages. Pure functions and small stateful helpers, no I/O.
//
// Rules (docs/SHOW-RUNNER.md):
// - Warnings and emergencies are read only by Cheif. Everything else goes to
//   whoever is on air.
// - A wake message carries the NWS facts only, copied from the alert sync's
//   event: event name, emergency label, areas, the times exactly as given,
//   the NWS tags (chips), ids and the issuing office. Nothing is added,
//   rounded or reworded; the presenter uses its tools for details.
// - Overlapping alerts that arrive together are merged into one message; an
//   alert already announced is never announced again. An update is
//   re-announced only when its severity rises or its NWS tags change.

export const PRESENTERS = ["cheif", "gale"];

/** Alert sync tiers (lib/alerts/overlay-data.mjs TIER_NAMES), most severe first. */
export const TIERS = ["emergency", "short-fused-warning", "life-threatening-warning", "warning", "watch", "advisory", "statement"];
export const WARNING_TIERS = new Set(TIERS.slice(0, 4));

/** NWS CAP severity, most severe first. */
const SEVERITY = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"];

/** Is this alert event (alert.new / alert.update) warning class: a warning or an emergency? */
export function isWarningClass(evt) {
  if (!evt) return false;
  if (evt.emergencyLabel) return true;
  if (WARNING_TIERS.has(evt.tier)) return true;
  return /\b(Warning|Emergency)$/.test(String(evt.event ?? ""));
}

function tierRank(t) {
  const i = TIERS.indexOf(t);
  return i < 0 ? TIERS.length : i;
}

function severityRank(s) {
  const i = SEVERITY.indexOf(s);
  return i < 0 ? SEVERITY.length : i;
}

/** Did severity rise from prev to next (lower rank = more severe)? */
export function severityRose(prev, next) {
  if (!prev || !next) return false;
  if (!prev.emergencyLabel && next.emergencyLabel) return true;
  if (tierRank(next.tier) < tierRank(prev.tier)) return true;
  if (severityRank(next.severity) < severityRank(prev.severity)) return true;
  return false;
}

/** The NWS tags (chips) that were added and removed. */
export function tagChanges(prevChips = [], nextChips = []) {
  const p = new Set(prevChips);
  const n = new Set(nextChips);
  return {
    added: [...n].filter((c) => !p.has(c)),
    removed: [...p].filter((c) => !n.has(c)),
  };
}

/** Stable signature of what an alert says (catches the same alert re-sent under a new id). */
export function signatureOf(evt) {
  return JSON.stringify([evt.event ?? null, evt.emergencyLabel ?? null, evt.until ?? null, [...(evt.areas ?? [])].sort(), [...(evt.chips ?? [])].sort()]);
}

/**
 * The facts of one alert event, copied field by field from the sync's event.
 * Only fields the event carries are copied; nothing is computed except the
 * list of ids when alerts are merged.
 */
export function alertFacts(evt) {
  const f = {
    kind: evt.kind ?? "new",
    ids: [evt.id],
    event: evt.event,
  };
  if (evt.emergencyLabel) f.emergencyLabel = evt.emergencyLabel;
  f.areas = Array.isArray(evt.areas) ? [...evt.areas] : [];
  if (evt.until !== undefined) f.until = evt.until;
  if (evt.untilLabel !== undefined) f.untilLabel = evt.untilLabel;
  if (evt.sent !== undefined) f.sent = evt.sent;
  f.tags = Array.isArray(evt.chips) ? [...evt.chips] : [];
  if (evt.senderName) f.senderName = evt.senderName;
  return f;
}

/**
 * Merge overlapping alerts that arrived together: same event, same emergency
 * label, same until time and same tags, with at least one area in common or
 * the same event key. Areas are unioned in order; ids are kept. Different
 * until times are never merged, so every time stays exactly as given.
 * @param {{ facts: any, key?: string }[]} items
 */
export function mergeOverlapping(items) {
  /** @type {{ facts: any, keys: Set<string> }[]} */
  const out = [];
  for (const it of items) {
    const f = it.facts;
    const match = out.find((o) => {
      const g = o.facts;
      if (g.kind !== f.kind || g.event !== f.event || (g.emergencyLabel ?? null) !== (f.emergencyLabel ?? null)) return false;
      if ((g.until ?? null) !== (f.until ?? null) || (g.untilLabel ?? null) !== (f.untilLabel ?? null)) return false;
      if (JSON.stringify([...g.tags].sort()) !== JSON.stringify([...f.tags].sort())) return false;
      const sameKey = it.key && o.keys.has(it.key);
      const overlap = f.areas.some((a) => g.areas.includes(a));
      return sameKey || overlap;
    });
    if (match) {
      for (const id of f.ids) if (!match.facts.ids.includes(id)) match.facts.ids.push(id);
      for (const a of f.areas) if (!match.facts.areas.includes(a)) match.facts.areas.push(a);
      if (it.key) match.keys.add(it.key);
      continue;
    }
    out.push({ facts: { ...f, ids: [...f.ids], areas: [...f.areas], tags: [...f.tags] }, keys: new Set(it.key ? [it.key] : []) });
  }
  return out.map((o) => o.facts);
}

/**
 * Remembers what was announced. Decides whether an alert.new or alert.update
 * is worth waking a presenter for.
 * @param {{ ttlMs?: number, now?: () => number }} [o]
 */
export function createAnnouncementLog({ ttlMs = 12 * 3600_000, now = () => Date.now() } = {}) {
  /** id -> seen at */
  const ids = new Map();
  /** signature -> seen at */
  const sigs = new Map();
  /** event key -> { tier, severity, emergencyLabel, chips, at } of the last announcement */
  const keys = new Map();

  function prune() {
    const cut = now() - ttlMs;
    for (const m of [ids, sigs]) for (const [k, t] of m) if (t < cut) m.delete(k);
    for (const [k, v] of keys) if (v.at < cut) keys.delete(k);
  }

  function remember(evt) {
    const t = now();
    ids.set(evt.id, t);
    for (const r of evt.replaces ?? []) ids.set(r, t);
    sigs.set(signatureOf(evt), t);
    if (evt.key) keys.set(evt.key, { tier: evt.tier, severity: evt.severity, emergencyLabel: evt.emergencyLabel ?? null, chips: [...(evt.chips ?? [])], at: t });
  }

  /**
   * @param {any} evt an alert.new or alert.update event
   * @returns {{ announce: boolean, reason: string, changes?: any }}
   */
  function consider(evt) {
    prune();
    if (!evt || !evt.id || !evt.event) return { announce: false, reason: "malformed" };
    if (ids.has(evt.id)) return { announce: false, reason: "duplicate-id" };
    const prev = evt.key ? keys.get(evt.key) : undefined;
    const isUpdate = evt.type === "alert.update" || (prev && evt.kind !== "upgrade");
    if (isUpdate) {
      if (!prev) {
        // An update to an alert we never announced (in effect before the runner
        // started). Remember it; the sync sends an upgrade to an emergency as
        // its own alert.new.
        ids.set(evt.id, now());
        return { announce: false, reason: "update-of-unannounced" };
      }
      const tags = tagChanges(prev.chips, evt.chips ?? []);
      const rose = severityRose(prev, evt);
      if (!rose && tags.added.length === 0 && tags.removed.length === 0) {
        ids.set(evt.id, now());
        return { announce: false, reason: "update-unchanged" };
      }
      const changes = {};
      if (tags.added.length) changes.tagsAdded = tags.added;
      if (tags.removed.length) changes.tagsRemoved = tags.removed;
      if (rose) {
        if (!prev.emergencyLabel && evt.emergencyLabel) changes.emergencyLabel = evt.emergencyLabel;
        if (prev.severity !== evt.severity && severityRank(evt.severity) < severityRank(prev.severity)) changes.severity = { from: prev.severity, to: evt.severity };
      }
      return { announce: true, reason: rose ? "severity-rose" : "tags-changed", changes };
    }
    if (sigs.has(signatureOf(evt))) {
      ids.set(evt.id, now());
      return { announce: false, reason: "duplicate-content" };
    }
    return { announce: true, reason: evt.kind === "upgrade" ? "upgrade" : "new" };
  }

  return { consider, remember, size: () => ids.size };
}

/** Header line + JSON body: the structured message a presenter receives. */
export function renderMessage(header, body) {
  return `${header}\n${JSON.stringify(body, null, 2)}`;
}

/** Parse a message rendered by renderMessage (tests and tooling). */
export function parseMessage(text) {
  const i = String(text).indexOf("\n");
  return { header: text.slice(0, i), body: JSON.parse(text.slice(i + 1)) };
}

/**
 * The alert wake message.
 * @param {{ alerts: any[], mode?: string, warning: boolean, onAir: string | null, handoff?: { from: string, to: string } | null }} p
 */
export function alertMessage({ alerts, mode, warning, onAir, handoff = null }) {
  const body = {
    from: "show-runner",
    type: "nws-alert",
    priority: warning ? "warning" : "routine",
    mode: mode ?? "live",
    onAir,
  };
  if (mode === "replay") body.replay = "Replayed NWS messages for a rehearsal. Not live.";
  if (handoff) body.handoff = handoff;
  body.alerts = alerts;
  body.details = "Facts as issued by NWS. Use nws_alert with an id for the text and instruction, and radar_status for radar.";
  const what = warning ? "NWS warning" : "NWS alert";
  return renderMessage(`[Show runner] ${alerts.length > 1 ? `${alerts.length} new ${what}s` : `New ${what}`}${mode === "replay" ? " (REPLAY rehearsal)" : ""}.`, body);
}

/** The note an off-air presenter gets when the runner hands the air to Cheif. */
export function handoffNote({ from, to, alerts, mode }) {
  return renderMessage(`[Show runner] Handoff: ${cap(to)} has the air for an NWS warning. You are off air.`, {
    from: "show-runner",
    type: "handoff",
    mode: mode ?? "live",
    onAir: to,
    handoff: { from, to },
    events: [...new Set(alerts.map((a) => a.emergencyLabel ?? a.event))],
  });
}

/** A meteorologist's briefing, passed through verbatim. */
export function briefingMessage({ from, text, priority, warning, alertIds, onAir, handoff = null }) {
  const body = { from, type: "briefing", priority, warning: !!warning, onAir };
  if (alertIds?.length) body.alertIds = alertIds;
  if (handoff) body.handoff = handoff;
  body.text = text;
  return renderMessage(`[Show runner] ${priority === "urgent" ? "Urgent briefing" : "Briefing"} from ${from}.`, body);
}

function cap(name) {
  return name ? String(name).charAt(0).toUpperCase() + String(name).slice(1) : name;
}
