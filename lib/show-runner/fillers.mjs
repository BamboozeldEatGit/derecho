// No dead air (Hussain, 2026-12-22: "presenters too quiet when quiet, never
// big silence gap, use appropriate fillers").
//
// The show runner tracks the time since the last spoken line from the hub's
// voice events (voice.queued / voice.started / voice.done on /agent). When
// the silence passes a threshold (shorter while warnings are in effect) and
// nothing more urgent is waiting, it cues the presenter on air with one
// filler: a short task grounded in data the system already has. Fillers
// never queue ahead of warnings (they go out only when Cheif's queue, the
// in-flight warning, the merge batch and the presenter's FIFO are empty, with
// turnPolicy "queue"), never go out while the voice is off or was stopped by
// the operator, and in a replay use only the replay's data.
//
// Every fact a filler hands the presenter comes from a tool or the hub
// (alerts.recap counts and lists, fact sheets, SPC summaries through the
// presenter's own tools, SPC's Day 2/3 outlook through the app's next-risk
// route). The cue says to use only those. Nothing here makes up a number.

/** Filler kinds, in the rotation order. */
export const FILLER_TYPES = ["recap", "radar", "safety", "next-hour", "watches", "outlook", "next-risk", "discussions", "handoff", "about"];

/** Who may take which filler. Cheif reads warnings; Gale never reads one (no times, no actions for a warning). */
export const FILLERS_FOR = {
  cheif: ["recap", "safety", "next-hour", "handoff"],
  gale: ["recap", "radar", "safety", "next-hour", "watches", "outlook", "next-risk", "discussions", "about"],
};

export const FILLER_DEFAULTS = {
  severeSilenceMs: 20_000, // silence threshold while a warning is in effect
  quietSilenceMs: 45_000, // silence threshold when no warning is in effect
  stopHoldMs: 5 * 60_000, // after the operator's voice.stop, no filler for this long (or until a line is spoken again)
  recentWindow: 4, // a kind used in the last N fillers is skipped when another fits
};

/**
 * NWS national safety wording, short (the presenters' safety-actions skill,
 * NWS weather.gov/safety). Matched to the hazards in effect by NWS event name.
 * Only these lines are handed to the presenter; the alert's own instruction
 * wins when it has one (the cue says so).
 */
export const SAFETY_LINES = [
  { match: /^Tornado (Warning|Emergency)$/, hazard: "tornado", line: "Get to your safe place now: the lowest floor, an interior room away from windows. Mobile homes are not safe." },
  { match: /^Tornado Watch$/, hazard: "tornado", line: "Know where your safe place is now, and have more than one way to get warnings." },
  { match: /^Severe Thunderstorm (Warning|Watch)$/, hazard: "severe thunderstorm", line: "Get inside a sturdy building, away from windows. When thunder roars, go indoors." },
  { match: /^Flash Flood (Warning|Emergency|Watch)$|^Flood (Warning|Advisory|Watch)$/, hazard: "flooding", line: "Turn around, don't drown: never drive or walk into flood water." },
  { match: /^(Hurricane|Tropical Storm|Storm Surge) (Warning|Watch)$/, hazard: "tropical", line: "Listen to your local officials, and evacuate if you are told to." },
  { match: /^(Winter Storm|Blizzard|Ice Storm|Snow Squall) (Warning|Watch)$|^Winter Weather Advisory$/, hazard: "winter", line: "If you can stay off the roads, do. If you must drive, slow down." },
  { match: /^Special Weather Statement$/, hazard: "thunderstorm", line: "When thunder roars, go indoors." },
];

const isWarningName = (e) => /Warning$|Emergency$/.test(String(e ?? ""));

/** Safety lines matched to the events in effect (each hazard once, most severe first as listed). */
export function safetyFor(events = []) {
  const out = [];
  const seen = new Set();
  for (const s of SAFETY_LINES) {
    const ev = events.find((e) => s.match.test(String(e ?? "")));
    if (!ev || seen.has(s.hazard)) continue;
    seen.add(s.hazard);
    out.push({ hazard: s.hazard, event: ev, line: s.line, source: "NWS safety guidance (weather.gov/safety)" });
  }
  return out;
}

/**
 * Silence tracker, fed with the hub's voice events. silenceMs() is the time
 * since the last line ended (or started, while one plays), or since the
 * runner started when nothing was said yet.
 */
export function createSilenceTracker({ now = () => Date.now() } = {}) {
  let lastSoundAt = now();
  let playing = 0; // lines started and not done
  let pending = 0; // lines queued and not started
  let stoppedAt = null; // the operator's voice.stop
  let mode = null; // voice.mode (off / dry-run / live), when the hub said
  const ids = new Map(); // voice id -> "queued" | "playing"
  return {
    onEvent(evt) {
      const t = evt?.type;
      if (!t || !t.startsWith("voice.")) return;
      const id = evt.id ?? null;
      if (t === "voice.queued") {
        if (id && !ids.has(id)) {
          ids.set(id, "queued");
          pending++;
        }
      } else if (t === "voice.started") {
        if (id && ids.get(id) === "queued") pending = Math.max(0, pending - 1);
        if (!id || ids.get(id) !== "playing") playing++;
        if (id) ids.set(id, "playing");
        lastSoundAt = now();
        stoppedAt = null; // speech resumed: the operator's stop is over
      } else if (t === "voice.done" || t === "voice.cut" || t === "voice.error" || t === "voice.dropped" || t === "voice.replaced") {
        const st = id ? ids.get(id) : null;
        if (st === "playing") playing = Math.max(0, playing - 1);
        else if (st === "queued") pending = Math.max(0, pending - 1);
        else if (!id && t === "voice.done") playing = Math.max(0, playing - 1);
        if (id) ids.delete(id);
        if (t === "voice.done" || t === "voice.cut") lastSoundAt = now();
      } else if (t === "voice.stopped") {
        ids.clear();
        playing = 0;
        pending = 0;
        stoppedAt = now();
        lastSoundAt = now();
      } else if (t === "voice.mode") {
        mode = evt.mode ?? mode;
      }
      if (ids.size > 500) ids.clear();
    },
    /** ms since the last sound; 0 while a line plays or waits in the voice queue. */
    silenceMs() {
      if (playing > 0 || pending > 0) return 0;
      return Math.max(0, now() - lastSoundAt);
    },
    lastSoundAt: () => lastSoundAt,
    stoppedAt: () => stoppedAt,
    mode: () => mode,
    setMode(m) {
      mode = m ?? mode;
    },
    busy: () => playing > 0 || pending > 0,
  };
}

/** Silence threshold for the moment: severe while any warning (or emergency) is in effect. */
export function silenceThreshold(recap, cfg = FILLER_DEFAULTS) {
  return severeNow(recap) ? cfg.severeSilenceMs : cfg.quietSilenceMs;
}

export function severeNow(recap) {
  return (recap?.active ?? []).some((a) => isWarningName(a.event)) || (recap?.inEffect ?? []).some((a) => isWarningName(a.event));
}

/** The events in effect, from alerts.recap (fact sheets, then the sync's own in-effect list). */
function eventsInEffect(recap) {
  return [...new Set([...(recap?.active ?? []).map((a) => a.event), ...(recap?.inEffect ?? []).map((a) => a.event)].filter(Boolean))];
}

/**
 * Alerts in effect whose end time falls within the next hour on the sync
 * clock (fact sheet `expiresAt` from alerts.recap), and those ending later.
 * Only times the hub gave; nothing is computed into a new time.
 */
export function nextHour(recap) {
  const clock = Date.parse(recap?.syncClock ?? "");
  const out = { endingWithinHour: [], willBeNear: [] };
  if (!Number.isFinite(clock)) return out;
  for (const a of recap?.active ?? []) {
    const end = Date.parse(a.expiresAt ?? "");
    if (Number.isFinite(end) && end > clock && end - clock <= 3600_000) out.endingWithinHour.push({ id: a.id, event: a.event, counties: a.counties, until: a.until });
    for (const n of a.willBeNear ?? []) {
      const t = Date.parse(n.at ?? "");
      if (Number.isFinite(t) && t > clock && t - clock <= 3600_000) out.willBeNear.push({ id: a.id, event: a.event, places: n.places ?? [], time: n.spoken ?? n.nwsTime ?? null });
    }
  }
  return out;
}

/**
 * Which filler kinds can be grounded right now for this presenter.
 * @param {{ onAir: "cheif"|"gale", recap: any, nextRisk?: any, mode?: string, galeAvailable?: boolean }} s
 */
export function eligibleFillers({ onAir, recap, nextRisk = null, mode = "live", galeAvailable = true }) {
  const allowed = new Set(FILLERS_FOR[onAir] ?? []);
  const ev = eventsInEffect(recap);
  const hasWatch = ev.some((e) => /Watch$/.test(e));
  const severe = severeNow(recap);
  const nh = nextHour(recap);
  const ok = {
    recap: !!recap,
    radar: !!recap,
    safety: safetyFor(ev).length > 0,
    "next-hour": nh.endingWithinHour.length + nh.willBeNear.length > 0,
    watches: hasWatch,
    outlook: true, // spc_outlook_summary is replay-aware (SPC's archive for the replay time)
    "next-risk": mode !== "replay" && !!nextRisk && typeof nextRisk === "object" && (nextRisk.status === "risk" || nextRisk.status === "none"),
    discussions: true,
    handoff: onAir === "cheif" && galeAvailable,
    about: true,
  };
  // While warnings are in effect, keep Gale on what matters now (no about/next-risk/outlook small talk).
  if (severe && onAir === "gale") {
    ok.about = false;
    ok["next-risk"] = false;
  }
  return FILLER_TYPES.filter((t) => allowed.has(t) && ok[t]);
}

/**
 * Pick the next filler: the first eligible kind after the last one in the
 * rotation that was not used in the last `recentWindow` fillers; if every
 * eligible kind was used lately, the least recently used.
 * @param {string[]} eligible
 * @param {string[]} history kinds used, oldest first
 */
export function pickFiller(eligible, history = [], recentWindow = FILLER_DEFAULTS.recentWindow) {
  if (!eligible.length) return null;
  const recent = new Set(history.slice(-recentWindow));
  const last = history.at(-1);
  const start = last ? (FILLER_TYPES.indexOf(last) + 1) % FILLER_TYPES.length : 0;
  const order = [...FILLER_TYPES.slice(start), ...FILLER_TYPES.slice(0, start)].filter((t) => eligible.includes(t));
  const fresh = order.find((t) => !recent.has(t));
  if (fresh) return fresh;
  // all used lately: the least recently used, never the same as the last one when another exists
  const lastUse = (t) => history.lastIndexOf(t);
  const sorted = [...order].sort((a, b) => lastUse(a) - lastUse(b));
  return sorted.find((t) => t !== last) ?? sorted[0];
}

/**
 * The filler cue's data: only what the hub or the app gave.
 * @returns {{ data: object, cue: string }}
 */
export function fillerContent(type, { onAir, recap, nextRisk = null, mode = "live" }) {
  const counts = recap?.counts ?? [];
  const active = (recap?.active ?? []).map((a) => ({ id: a.id, event: a.event, counties: a.counties, until: a.until }));
  const watchOnly = active.filter((a) => /Watch$/.test(a.event));
  const ev = eventsInEffect(recap);
  const noWarn = onAir === "gale" ? " Do not read a warning (no end times, no actions for a warning): Cheif reads those." : "";
  const rules = "Say only facts in this message or from your tools; no numbers, places or times that are not there.";
  switch (type) {
    case "recap":
      return { data: { counts, totals: recap?.totals ?? null, active, inEffect: (recap?.inEffect ?? []).map((a) => ({ event: a.event, areas: a.areas ?? a.place ?? null })) }, cue: `Quick recap of what is in effect, from these counts and names only (active_recap for more). ${rules}${noWarn}` };
    case "radar":
      return { data: { counts }, cue: `Walk viewers through where the echoes are on the radar view on air: use radar_walkthrough (Gale) or radar_status (Cheif) and say only what it reports. Never say there are no alerts while any are listed. ${rules}${noWarn}` };
    case "safety":
      return { data: { safety: safetyFor(ev), events: ev }, cue: `One safety reminder matched to what is in effect: use the line for the most serious hazard here, or the alert's own NWS instruction (alert_facts) when it has one. Name the hazard, not a county list. ${rules}${noWarn}` };
    case "next-hour": {
      const nh = nextHour(recap);
      return { data: { syncClock: recap?.syncClock ?? null, ...nh }, cue: `What to watch in the next hour, from this list only: alerts set to end within the hour (their NWS until time) and places NWS says storms will be near. ${rules}${noWarn}` };
    }
    case "watches":
      return { data: { watches: watchOnly }, cue: `Talk about the watch in effect: alert_facts for the watch id; name only the counties and places NWS lists, with its local end time. Say "includes" when you name only some counties. ${rules}` };
    case "outlook":
      return { data: {}, cue: `Explain today's SPC outlook in plain words: use spc_outlook_summary and say the risk level and areas as SPC wrote them. ${rules}` };
    case "next-risk":
      return { data: { nextRisk }, cue: `Look ahead: say the next day with an SPC Slight risk or higher exactly as given here (level and weekday), or that SPC's Day 2 and Day 3 outlooks show none. ${rules}` };
    case "discussions":
      return { data: {}, cue: `Explain what SPC forecasters are watching: use spc_discussions_summary (areas, concern, watch chance). If there are none, give a short recap with active_recap instead. ${rules}` };
    case "handoff":
      return { data: { counts }, cue: "Cheif's warning work is done for now: the runner hands the air back to Gale with Cheif's line." };
    case "about":
      return {
        data: { counts },
        cue: `A short reminder of what this stream is: Derecho, a 24/7 severe weather stream, with Cheif reading every National Weather Service warning as it is issued and Gale walking through the watches, outlooks and radar in between.${mode === "replay" ? " Say this is a REPLAY rehearsal of archived storms, not live." : ""} ${rules}`,
      };
    default:
      return { data: {}, cue: `Give a short recap with active_recap. ${rules}${noWarn}` };
  }
}
