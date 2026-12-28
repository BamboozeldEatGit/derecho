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

import { presenterSheet } from "../alerts/fact-sheet.mjs";
import { defaultVisual, visualHint } from "../broadcast/visual.mjs";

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
  // The county's local zone (the fact sheet), never the issuing office's headline zone.
  const local = evt.factSheet?.expires?.local;
  if (local) f.untilLabel = `Until ${local}`;
  else if (evt.untilLabel !== undefined) f.untilLabel = evt.untilLabel;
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

  /** Was this event (VTEC key) announced? */
  function wasAnnounced(key) {
    return !!key && keys.has(key);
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
    if (evt.type === "alert.end") return { announce: false, reason: "end" }; // ends are handled on their own
    if (ids.has(evt.id)) return { announce: false, reason: "duplicate-id" };
    if (evt.type === "alert.update" && evt.segmentAdded) {
      // Another office's (or zone's) part of an event already known: the sync
      // sends it so the hub holds every county; it is not news to re-read.
      ids.set(evt.id, now());
      return { announce: false, reason: "segment-added" };
    }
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

  /** Everything the log holds, for the runner's state file (lib/show-runner/state-store.mjs). */
  function snapshot() {
    prune();
    return { ids: [...ids], sigs: [...sigs], keys: [...keys] };
  }

  /** Load a snapshot (entries older than the TTL are dropped). Malformed entries are skipped. */
  function restore(snap) {
    if (!snap || typeof snap !== "object") return 0;
    const cut = now() - ttlMs;
    let n = 0;
    for (const [k, t] of Array.isArray(snap.ids) ? snap.ids : []) {
      if (typeof k !== "string" || !Number.isFinite(t) || t < cut) continue;
      ids.set(k, Math.max(t, ids.get(k) ?? 0));
      n++;
    }
    for (const [k, t] of Array.isArray(snap.sigs) ? snap.sigs : []) if (typeof k === "string" && Number.isFinite(t) && t >= cut) sigs.set(k, Math.max(t, sigs.get(k) ?? 0));
    for (const [k, v] of Array.isArray(snap.keys) ? snap.keys : []) {
      if (typeof k !== "string" || !v || !Number.isFinite(v.at) || v.at < cut) continue;
      const cur = keys.get(k);
      if (!cur || cur.at <= v.at) keys.set(k, { tier: v.tier ?? null, severity: v.severity ?? null, emergencyLabel: v.emergencyLabel ?? null, chips: Array.isArray(v.chips) ? [...v.chips] : [], at: v.at });
    }
    return n;
  }

  function clear() {
    ids.clear();
    sigs.clear();
    keys.clear();
  }

  return { consider, remember, wasAnnounced, snapshot, restore, clear, announcedKeys: () => (prune(), [...keys.keys()]), size: () => ids.size };
}

/**
 * The tools that fit a moment, each with a ready example (Part B: every cue
 * lists them). Ids come from the message itself; numbers the runner does not
 * hold are named by the tool that gives them. The runner's shot plan and
 * map-follow move the picture anyway; these let the presenter do it on purpose.
 * @param {{ kind: string, alertId?: string | null, alertIds?: string[], cameraId?: string | null, onAir?: string | null }} o
 */
export function toolHints({ kind, alertId = null, alertIds = [], cameraId = null, onAir = null }) {
  const w = alertId ?? alertIds?.[0] ?? "<id>";
  const w2 = alertIds?.[1] ?? "<second id>";
  const point = (t) => `crew_point target ${t} (tab from overlay_list) as you name it`;
  switch (kind) {
    case "warning":
      return [`obs_scene Warning Focus`, `radar_view target warning:${w}`, point(`alert:${w}`)];
    case "end":
      return [`radar_view target auto (or warning:<id> of one still in effect)`, `obs_scene Radar Wide`];
    case "recap":
      return [`split_view action set panel a target warning:${w}, then panel b target warning:${w2} (layout two-panel)`, `obs_scene Split View`, point("panel:a"), `radar_view target state:<state> on Radar Wide`];
    case "watches":
      return [`spc_view action layer layer watches`, `spc_view action focus focus watch:<number from alert_facts>`, point("watch:<number>")];
    case "outlook":
      return [`spc_view action layer layer day1 (or day2 / day3)`, point("md:<number>")];
    case "discussions":
      return [`spc_view action focus focus md:<number from spc_discussions_summary>`, `spc_view action layer layer mds`, point("md:<number>")];
    case "radar":
      return [`obs_scene Radar Wide`, `radar_view target place:<town the map labels> (or county:<name, ST>, warning:<id>)`, point("place:<town>")];
    case "camera":
      return [`split_view action set panel b target camera:${cameraId ?? "<id>"} layout radar-cam`, `obs_scene Split View`, point("panel:a")];
    case "quiet":
      return [`obs_scene Quiet Weather`, `spc_view action layer layer day2 for the next risk day`];
    case "handoff":
      return [onAir === "gale" ? "speak with lines[] and sequenceKind handoff when you toss to Cheif" : "speak with lines[] and sequenceKind handoff when you toss to Gale"];
    default:
      return [`radar_view target place:<town> or warning:<id>`, point("alert:<id> or place:<town>"), `split_view / spc_view when you talk about two warnings or an SPC product`];
  }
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
 * The alert wake message. A warning message carries one warning and its fact
 * sheet (built in code from the NWS message) and asks for one line.
 * @param {{ alerts: any[], mode?: string, warning: boolean, onAir: string | null, handoff?: { from: string, to: string } | null, factSheet?: any, reminder?: boolean }} p
 */
export function alertMessage({ alerts, mode, warning, onAir, handoff = null, factSheet = null, reminder = false }) {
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
  if (factSheet) body.factSheet = presenterSheet(factSheet);
  if (warning && alerts.length === 1) {
    const id = factSheet?.latestId ?? factSheet?.id ?? alerts[0].ids[alerts[0].ids.length - 1];
    body.alertId = id;
    body.read = `Read this one warning now in one speak call with priority "urgent" and alertId "${id}", from the factSheet only: the NWS name, the counties, until ${factSheet?.expires?.spoken ?? "the time in the fact sheet"}, the places, then one action from the NWS instruction. Times in the county's local zone as factSheet gives them. Say observed only if detection is "observed". Keep it under 60 words.`;
  }
  body.tools = toolHints({ kind: warning ? "warning" : "talk", alertId: body.alertId ?? alerts[0]?.ids?.[alerts[0].ids.length - 1] ?? null });
  body.visual = visualHint(warning && body.alertId ? defaultVisual("warning", { alertId: body.alertId }) : { same: true });
  body.details = warning
    ? "Facts as issued by NWS, in the factSheet built in code from the NWS message. alert_facts gives the current state by id."
    : "Facts as issued by NWS. Use alert_facts or nws_alert with an id for the details, and radar_status for radar.";
  const what = warning ? "NWS warning" : "NWS alert";
  const head = reminder ? `Reminder: this ${what} has not been read on air yet` : alerts.length > 1 ? `${alerts.length} new ${what}s` : alerts[0]?.kind === "update" ? `Update to an ${what}` : `New ${what}`;
  return renderMessage(`[Show runner] ${head}${mode === "replay" ? " (REPLAY rehearsal)" : ""}.`, body);
}

/** A warning (or watch) that NWS cancelled or that expired: Cheif says so. */
export function endMessage({ evt, factSheet, onAir, handoff = null, neverRead = false, reminder = false }) {
  const sheet = factSheet ?? evt.factSheet ?? null;
  const body = {
    from: "show-runner",
    type: "nws-alert-end",
    priority: "warning",
    mode: evt.mode ?? "live",
    onAir,
  };
  if (evt.mode === "replay") body.replay = "Replayed NWS messages for a rehearsal. Not live.";
  if (handoff) body.handoff = handoff;
  body.end = {
    kind: evt.kind, // cancel | expire
    event: evt.emergencyLabel ?? evt.event,
    ids: [evt.id, ...(evt.endedBy && evt.endedBy !== evt.id ? [evt.endedBy] : [])],
    areas: evt.endedAreas ?? evt.areas,
    sent: evt.sent ?? null,
    senderName: evt.senderName ?? null,
  };
  if (sheet) body.factSheet = presenterSheet(sheet);
  body.alertId = sheet?.latestId ?? sheet?.id ?? evt.id;
  if (neverRead) body.note = "This warning ended before it was read on air.";
  // One part ended (one office's counties of a watch, some counties of a warning); the rest stays in effect.
  const remaining = evt.partial && Array.isArray(evt.remainingAreas) && evt.remainingAreas.length ? evt.remainingAreas : null;
  if (remaining) body.end.remainingAreas = remaining;
  const what = `the ${body.end.event} for ${(body.end.areas ?? []).join("; ")}`;
  // Say which it is: "expired or will expire" (v2 rehearsal) told viewers neither.
  const said =
    evt.kind === "cancel"
      ? `the National Weather Service has cancelled ${what}`
      : sheet?.state === "expiring" && sheet?.expires?.spoken
        ? `the National Weather Service says ${what} will expire at ${sheet.expires.spoken}`
        : sheet?.state === "expired"
          ? `the National Weather Service says ${what} has expired`
          : `the National Weather Service says ${what} has expired or will expire`;
  const rest = remaining ? `, and that it remains in effect for ${remaining.join("; ")}` : "";
  body.read = `Say it in one speak call (priority "normal", alertId "${body.alertId}"): ${said}${rest}. Only the fact sheet; never say people are safe.`;
  body.tools = toolHints({ kind: "end" });
  body.visual = visualHint({ scene: "Radar Wide", radar: "auto" });
  return renderMessage(`[Show runner] ${reminder ? "Reminder: not said on air yet: " : ""}NWS ${evt.kind === "cancel" ? "cancellation" : "expiry"}${evt.mode === "replay" ? " (REPLAY rehearsal)" : ""}.`, body);
}

/** Gale has the air between warnings: a cue for one segment. */
export function segmentMessage({ topic, mode, recap = null, onAir = "gale", handback = false, bridge = null, wantSeconds = null }) {
  const what = {
    recap: "Recap what is in effect: use active_recap and say only its counts and names. Watches by their NWS name. Do not read a warning (no times, no actions): Cheif reads those.",
    watches: "Talk about the watch in effect: use active_recap, then alert_facts for the watch id; name only the counties and places NWS lists, with its local end time.",
    outlook: "Explain the SPC outlook in plain words: use spc_outlook_summary and say the risk level and areas as SPC wrote them.",
    discussions: "Explain what SPC forecasters are watching: use spc_discussions_summary (areas, concern, watch chance) in plain words. If there are none, give a short recap instead.",
    radar: "Walk viewers through the radar view on air: use radar_walkthrough and say only what the meteorologist's briefing and the alerts it lists say. Never say there are no alerts while it lists any.",
    ended: "Recap what has just ended: use active_recap (recentlyEnded) after Cheif's announcement, and what is still in effect.",
  }[topic] ?? "Give a short recap with active_recap.";
  const body = { from: "show-runner", type: "segment", topic, mode: mode ?? "live", onAir };
  if (mode === "replay") body.replay = "Replayed NWS messages for a rehearsal. Not live.";
  if (handback) body.handback = { from: "cheif", to: "gale", note: "Cheif handed you the air.", ...(bridge ? { bridge, bridgeNote: "The runner already said this bridge in your voice: don't repeat it; go straight to the segment." } : {}) };
  if (recap) body.recap = recap;
  if (wantSeconds) body.wantSeconds = wantSeconds;
  const ids = (recap?.active ?? []).filter((a) => /(Warning|Emergency)$/.test(a.event ?? "")).map((a) => a.id);
  body.tools = toolHints({ kind: topic === "ended" ? "recap" : topic, alertIds: ids, onAir });
  body.visual = visualHint(defaultVisual(topic === "ended" ? "recap" : topic, { warningsInEffect: ids.length > 0 }));
  body.cue = wantSeconds ? `${what} Say ${wantSeconds > 40 ? "4 or 5" : "3 or 4"} short sentences in ONE speak call (about ${wantSeconds} seconds of air).` : `${what} One speak call, under 45 words.`;
  return renderMessage(`[Show runner] ${handback ? "You have the air" : "Segment"}: ${topic}${mode === "replay" ? " (REPLAY rehearsal)" : ""}.`, body);
}

/** The short lines the runner says in a presenter's voice at a handoff (they pass the speak guard). */
export const HANDOFF_LINES = {
  warning: "Cheif has a new warning.",
  update: "Cheif has an update on a warning.",
  end: "Cheif has an update on a warning.",
  briefing: "Over to Cheif.",
  handback: "Gale, back to you.",
};

/**
 * The incoming presenter's bridge at a handoff, said by the runner the moment
 * the air moves, so the air is never dead while the presenter's model writes
 * the real line. No facts in them (nothing to get wrong): the warning itself
 * is read by Cheif from the fact sheet, or by the hub's template.
 */
export const BRIDGE_LINES = {
  warning: "Thanks, Gale. Here's the latest warning.",
  update: "Thanks, Gale. Here's an update on a warning.",
  end: "Thanks, Gale. Here's an update on a warning.",
  briefing: "Thanks, Gale.",
  handback: "Thanks, Cheif.",
};

/** The note an off-air presenter gets when the runner hands the air to Cheif. */
export function handoffNote({ from, to, alerts, mode, said = null }) {
  return renderMessage(`[Show runner] Handoff: ${cap(to)} has the air for an NWS warning. You are off air.${said ? ` Your handoff line "${said}" is on air. Don't speak.` : ""}`, {
    from: "show-runner",
    type: "handoff",
    mode: mode ?? "live",
    onAir: to,
    handoff: { from, to },
    events: [...new Set(alerts.map((a) => a.emergencyLabel ?? a.event))],
  });
}

/** A meteorologist's briefing, passed through verbatim. */
export function briefingMessage({ from, text, priority, warning, alertIds, onAir, handoff = null, visual = null }) {
  const body = { from, type: "briefing", priority, warning: !!warning, onAir };
  if (alertIds?.length) body.alertIds = alertIds;
  if (handoff) body.handoff = handoff;
  body.text = text;
  body.tools = toolHints({ kind: warning ? "warning" : "talk", alertIds: alertIds ?? [] });
  if (visual?.ref) body.visual = { fromMeteorologist: visual.shows, use: { brief: visual.ref }, how: `Put visual {"brief":"${visual.ref}"} on the line that reads this briefing (it shows what your meteorologist set up), or your own visual if the screen should show something else.` };
  else if (visual) body.visual = { fromMeteorologist: visual.shows, how: visual.note ?? 'Give your own visual; {"same":true} if the screen already fits.' };
  return renderMessage(`[Show runner] ${priority === "urgent" ? "Urgent briefing" : "Briefing"} from ${from}.`, body);
}

/** The tool hint kind for a filler / look-ahead type. */
export function fillerToolKind(type) {
  const t = String(type ?? "");
  if (/handoff|handback/.test(t)) return "handoff";
  if (/recap|ended/.test(t)) return "recap";
  if (/outlook|next-risk|risk/.test(t)) return "outlook";
  if (/discussion|md/.test(t)) return "discussions";
  if (/watch/.test(t)) return "watches";
  if (/radar|storm|motion/.test(t)) return "radar";
  if (/camera/.test(t)) return "camera";
  if (/quiet|calm/.test(t)) return "quiet";
  return "talk";
}

/** Warning ids in a cue's data (a recap's active list), most severe first as given. */
function warningIdsIn(data) {
  const list = data?.active ?? data?.recap?.active ?? data?.warnings ?? [];
  return (Array.isArray(list) ? list : []).filter((a) => a && /(Warning|Emergency)$/.test(a.event ?? "") && a.id).map((a) => a.id).slice(0, 2);
}

function cap(name) {
  return name ? String(name).charAt(0).toUpperCase() + String(name).slice(1) : name;
}

/**
 * A filler cue (lib/show-runner/fillers.mjs): the air has been silent past the
 * threshold and nothing more urgent is waiting. Facts only from `data` and the
 * presenter's own tools.
 */
export function fillerMessage({ type, onAir, mode, silenceSeconds, thresholdSeconds, data, cue }) {
  const body = { from: "show-runner", type: "filler", filler: type, mode: mode ?? "live", onAir };
  if (mode === "replay") body.replay = "Replayed NWS messages for a rehearsal. Not live.";
  body.silence = { seconds: silenceSeconds, threshold: thresholdSeconds };
  body.data = data ?? {};
  body.tools = toolHints({ kind: fillerToolKind(type), onAir, alertIds: warningIdsIn(data) });
  body.visual = visualHint(defaultVisual(type, { warningsInEffect: warningIdsIn(data).length > 0 }));
  body.cue = `${cue} One speak call, under 40 words, priority "normal". If a warning arrives, it comes first.`;
  return renderMessage(`[Show runner] Filler: ${type}${mode === "replay" ? " (REPLAY rehearsal)" : ""}. The air has been quiet for ${silenceSeconds} s.`, body);
}

/**
 * Continuous talk: the next lines for the presenter on air, cued while there
 * is still speech queued ahead (docs/SHOW-RUNNER.md, "Continuous talk"). One
 * speak call with a few short sentences, so one model turn covers about half
 * a minute of air.
 */
export function lookaheadMessage({ type, onAir, mode, aheadSeconds, data, cue, sentences = "3 or 4 short sentences", seconds = 30 }) {
  const body = { from: "show-runner", type: "filler", filler: type, lookahead: true, wantSeconds: seconds, mode: mode ?? "live", onAir };
  if (mode === "replay") body.replay = "Replayed NWS messages for a rehearsal. Not live.";
  body.buffer = { secondsQueued: aheadSeconds, note: "Speech is still playing; your line plays right after it. No need to rush or repeat what was said." };
  body.data = data ?? {};
  body.tools = toolHints({ kind: fillerToolKind(type), onAir, alertIds: warningIdsIn(data) });
  body.visual = visualHint(defaultVisual(type, { warningsInEffect: warningIdsIn(data).length > 0 }));
  body.cue = `${cue} Say ${sentences} in ONE speak call (about ${seconds} seconds of air), priority "normal". If a warning arrives, it comes first.`;
  return renderMessage(`[Show runner] Next on air: ${type}${mode === "replay" ? " (REPLAY rehearsal)" : ""}. About ${aheadSeconds} s of speech is queued ahead of you.`, body);
}

/**
 * A queued camera is on air (the camera overlay, Split View panel B or
 * Multi-Cam): the presenter reacts, from what is known only. The picture is
 * never described unless a vision tool reported it (camera-scout's
 * camera_snapshot note, with the frame time it describes).
 */
export function cameraReactMessage({ entries, via, onAir, mode }) {
  const cams = (entries ?? []).map((e) => ({
    place: e.place,
    source: e.source,
    credit: e.credit,
    warning: e.warning ? { event: e.warning.event, areas: e.warning.areas, until: e.warning.untilText ?? null, id: e.warning.id } : null,
    where: e.inside ? "inside the warning polygon" : e.distanceMi != null ? `${e.distanceMi} mi from the warning polygon${e.bearingFromCentre ? `, ${e.bearingFromCentre} of its centre` : ""}` : null,
    frameTime: e.frameTime,
    label: e.label,
    ...(e.visionNote ? { visionNote: e.visionNote } : {}),
  }));
  const anyVision = cams.some((c) => c.visionNote);
  const body = { from: "show-runner", type: "camera-cut", via, mode: mode ?? "live", onAir, cameras: cams };
  body.rules = [
    "Say where the camera is (its place name as given), whose camera it is (the credit), and how it sits relative to the warning, from this message only.",
    anyVision
      ? "Describe the picture only with the visionNote, and say it was the view at its frameTime. Nothing else about what is in the image."
      : "No vision tool has described this frame: do not say what the picture shows (no rain, clouds, wind, damage or darkness).",
    onAir === "gale" ? "Do not read the warning (no end time, no action): Cheif reads warnings. Name it by its NWS name only." : "Name the warning by its NWS name; its until time only as given here.",
  ];
  body.tools = toolHints({ kind: "camera", cameraId: (entries ?? [])[0]?.cameraId ?? null, onAir });
  body.cue = "React to the camera now in one speak call, under 35 words, priority \"normal\".";
  return renderMessage(`[Show runner] Camera on air (${via}).`, body);
}
