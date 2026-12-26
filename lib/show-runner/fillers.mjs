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
    /** lines playing now (not counting lines still waiting for audio) */
    playingNow: () => playing,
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

// ---------------------------------------------------------------- stalls (no model in the loop)
//
// Handoff silence (Hussain, 2026-12-22 live: "tons of silence on handoffs,
// like 2 minutes plus"). A filler cue is itself a model turn (rehearsal
// median 32 s), so when the presenter on air was cued and has said nothing
// for STALL_DEFAULTS.stallMs, the runner speaks one of these lines itself in
// that presenter's voice. Each is fixed wording or the hub's own counter
// numbers and NWS safety wording: nothing here is made up, and Gale never
// gets a warning's actions.

export const STALL_DEFAULTS = {
  stallMs: 25_000, // a cue on air with no line for this long: the runner fills the air itself
  silenceLogMs: 15_000, // every silence longer than this is logged with its cause
};

/** "Tornado Warning" x 2 -> "2 Tornado Warnings" (the counter's labels are NWS names, maybe already plural). */
function countPhrase(c) {
  const n = Number(c?.count);
  const label = String(c?.label ?? c?.event ?? "").trim();
  if (!Number.isFinite(n) || n <= 0 || !label) return null;
  return `${n} ${label}`;
}

/**
 * The lines the runner may say itself for this presenter now, in the order it prefers them.
 * @param {{ speaker: "cheif" | "gale", recap: any, mode?: string }} s
 * @returns {{ kind: string, text: string }[]}
 */
export function stallLines({ speaker, recap, mode = "live" }) {
  const out = [];
  const ev = eventsInEffect(recap);
  // Safety: Cheif any hazard in effect; Gale only hazards that are not warnings (no actions for a warning).
  const evFor = speaker === "gale" ? ev.filter((e) => !isWarningName(e)) : ev;
  const safety = safetyFor(evFor)[0];
  const counts = (recap?.counts ?? []).map(countPhrase).filter(Boolean).slice(0, 4);
  const countsLine = counts.length ? { kind: "counts", text: `On the alert counter right now: ${counts.join(", ")}.` } : null;
  const safetyLine = safety ? { kind: "safety", text: safety.line } : null;
  const about = {
    kind: "about",
    text: mode === "replay" ? "This is Derecho, the 24/7 severe weather stream, in a replay rehearsal of archived storms." : "This is Derecho, the 24/7 severe weather stream, following every National Weather Service warning.",
  };
  if (speaker === "cheif") out.push(...[safetyLine, about].filter(Boolean)); // counts are Gale's
  else out.push(...[countsLine, safetyLine, about].filter(Boolean));
  return out;
}

/** Pick the next stall line: never the same kind as the last one when another exists. */
export function pickStallLine(lines, lastKind = null) {
  if (!lines.length) return null;
  return lines.find((l) => l.kind !== lastKind) ?? lines[0];
}

// ---------------------------------------------------------------- continuous talk
//
// Hussain, 2026-12-22: "continuous talk, at most 5 seconds of silence
// anywhere". A model turn takes ~30 s, so the runner works ahead: it tracks
// how many seconds of speech are queued or still playing (the look-ahead
// buffer), cues the presenter on air for the next lines while there is still
// speech ahead, and when the buffer is about to run dry with nothing ready it
// says one instant bridge line itself (TTS only, no model).

export const TALK_DEFAULTS = {
  lookaheadMs: 40_000, // cue the presenter for the next lines when less speech than this is queued (at least the model's answer time + 10 s)
  cueTimeoutMs: 60_000, // a cue unanswered this long no longer holds back the next one
  bridgeAtMs: 3_000, // say a bridge when this little speech is left and nothing else is queued
  bridgeNoRepeatMs: 5 * 60_000, // the same bridge line is never said twice within this
  msPerWord: 400, // speech-length estimate when the hub gives none (about 150 words a minute)
  silenceLogMs: 5_000, // every silence longer than this is logged with its cause
};

const wordsIn = (t) => String(t ?? "").split(/\s+/).filter(Boolean).length;

/**
 * The look-ahead buffer, fed with the hub's voice events (voice.queued with
 * estMs, voice.started, voice.sentence with the real sentence length,
 * voice.done/cut/error/dropped/stopped). aheadMs() is the speech still to
 * come: the rest of the line playing plus every queued line.
 */
export function createAudioBuffer({ now = () => Date.now(), msPerWord = TALK_DEFAULTS.msPerWord } = {}) {
  /** id -> { speaker, estMs, state: "queued" | "playing", startedAt, sentenceEndAt, restEstMs, runner } */
  const lines = new Map();
  const est = (evt) => (Number.isFinite(evt?.estMs) ? evt.estMs : Number.isFinite(evt?.words) ? Math.max(msPerWord, evt.words * msPerWord) : 5_000);
  return {
    onEvent(evt) {
      const t = evt?.type;
      const id = evt?.id;
      if (t === "voice.stopped") return void lines.clear();
      if (t === "voice.seq") {
        // A locked sequence's lines count as queued speech from the moment it is queued.
        const ids = Array.isArray(evt.lineIds) ? evt.lineIds : [];
        if (evt.state === "queued") {
          const each = Number.isFinite(evt.estMs) && ids.length ? evt.estMs / ids.length : 4_000;
          for (const [k, lid] of ids.entries()) if (!lines.has(lid)) lines.set(lid, { speaker: evt.lineSpeakers?.[k] ?? null, estMs: each, state: "queued", startedAt: null, sentenceEndAt: null, restEstMs: null, runner: String(evt.owner ?? "") === "runner", template: false, seq: evt.id });
        } else if (evt.state === "dropped" || evt.state === "cut-by-warning") {
          for (const lid of evt.state === "dropped" ? ids : evt.droppedLines ?? []) lines.delete(lid);
        }
        return;
      }
      if (!id) return;
      if (t === "voice.queued") {
        if (!lines.has(id)) lines.set(id, { speaker: evt.speaker, estMs: est(evt), state: "queued", startedAt: null, sentenceEndAt: null, restEstMs: null, runner: String(id).startsWith("runner-"), template: !!evt.template });
      } else if (t === "voice.started") {
        const l = lines.get(id) ?? { speaker: evt.speaker, estMs: 5_000, runner: String(id).startsWith("runner-") };
        lines.set(id, { ...l, speaker: evt.speaker ?? l.speaker, state: "playing", startedAt: now() });
      } else if (t === "voice.sentence") {
        const l = lines.get(id);
        if (l) lines.set(id, { ...l, state: "playing", sentenceEndAt: now() + (Number(evt.durationMs) || 0), restEstMs: Number(evt.restEstMs) || 0 });
      } else if (["voice.done", "voice.cut", "voice.error", "voice.dropped"].includes(t)) {
        lines.delete(id);
      }
      if (lines.size > 200) lines.clear();
    },
    /** ms of speech still ahead (playing remainder + queued). */
    aheadMs() {
      const t = now();
      let n = 0;
      for (const [id, l] of lines) {
        if (l.state === "queued") n += l.estMs;
        else if (l.sentenceEndAt != null) n += Math.max(0, l.sentenceEndAt - t) + l.restEstMs;
        else {
          const left = l.startedAt + l.estMs - t;
          // a line that never said it ended (a lost event): gone after its estimate plus 15 s
          if (left < -15_000) lines.delete(id);
          else n += Math.max(0, left);
        }
      }
      return n;
    },
    /** lines waiting behind the one playing */
    queuedCount: () => [...lines.values()].filter((l) => l.state === "queued").length,
    /** lines of this speaker queued or playing; presenterOnly leaves out the runner's own bridge lines */
    busy: (speaker, { presenterOnly = false } = {}) => [...lines.values()].some((l) => l.speaker === speaker && (!presenterOnly || !l.runner)),
    size: () => lines.size,
  };
}

function plainCounties(list, max = 3) {
  const c = (list ?? []).filter(Boolean);
  if (!c.length) return null;
  return c.length <= max ? c.join("; ") : `${c.slice(0, max).join("; ")} and others`;
}

/**
 * The instant bridge pool: short lines built only from templates and hub data
 * (alerts.recap counts, names, watch numbers and NWS end times; SPC's next
 * risk day from the app; camera credits; what the stream is). Never a
 * warning's text: warnings appear only as counter numbers, and Gale gets no
 * warning safety action. Each line has a stable text, which is its key for
 * the no-repeat rule.
 * @param {{ speaker: "cheif"|"gale", recap?: any, nextRisk?: any, mode?: string, cameraCredits?: string[] }} s
 * @returns {{ kind: string, text: string }[]}
 */
export function bridgePool({ speaker, recap = null, nextRisk = null, mode = "live", cameraCredits = [] }) {
  const out = [];
  const active = recap?.active ?? [];
  const counts = (recap?.counts ?? []).map(countPhrase).filter(Boolean).slice(0, 4);
  if (counts.length) out.push({ kind: "counts", text: `On the alert counter right now: ${counts.join(", ")}.` });
  for (const w of active.filter((a) => /Watch$/.test(a.event ?? "")).slice(0, 3)) {
    if (w.until) out.push({ kind: "watch", text: `The ${w.event}${w.watchNumber ? ` number ${w.watchNumber}` : ""} is in effect until ${w.until}.` });
    const c = plainCounties(w.counties);
    if (c) out.push({ kind: "watch-area", text: `The ${w.event}${w.watchNumber ? ` number ${w.watchNumber}` : ""} includes ${c}.` });
  }
  // One line per county a watch includes (NWS's own list), for variety without new facts.
  for (const w of active.filter((a) => /Watch$/.test(a.event ?? "")).slice(0, 2)) {
    for (const c of (w.counties ?? []).slice(0, 6)) out.push({ kind: "watch-county", text: `${c} is in the ${w.event}${w.watchNumber ? ` number ${w.watchNumber}` : ""}.` });
  }
  for (const c of (recap?.counts ?? []).filter((x) => !isWarningName(x.event ?? x.label))) {
    const p = countPhrase(c);
    if (p) out.push({ kind: "count-one", text: `The alert counter shows ${p} in effect.` });
  }
  const others = [...new Set(active.map((a) => a.event).filter((e) => e && !/Watch$/.test(e) && !isWarningName(e)))].slice(0, 3);
  for (const e of others) out.push({ kind: "other-alert", text: `The National Weather Service also has a ${e} in effect.` });
  const ev = eventsInEffect(recap);
  for (const sl of safetyFor(speaker === "gale" ? ev.filter((e) => !isWarningName(e)) : ev)) out.push({ kind: "safety", text: sl.line });
  if (mode !== "replay" && nextRisk && typeof nextRisk === "object") {
    if (nextRisk.status === "risk" && nextRisk.label && nextRisk.weekday) out.push({ kind: "next-risk", text: `Looking ahead, the Storm Prediction Center's next ${nextRisk.label} day is ${nextRisk.weekday}.` });
    else if (nextRisk.status === "none") out.push({ kind: "next-risk", text: "Looking ahead, the Storm Prediction Center's Day 2 and Day 3 outlooks show no Slight Risk or higher." });
  }
  for (const cr of [...new Set(cameraCredits.filter(Boolean))].slice(0, 2)) out.push({ kind: "credit", text: `The camera view is courtesy of ${cr}.` });
  if (mode === "replay") {
    out.push({ kind: "about", text: "This is Derecho, the 24/7 severe weather stream, in a replay rehearsal of archived storms." });
    out.push({ kind: "source", text: "Every alert in this rehearsal is a real National Weather Service message, replayed." });
  } else {
    out.push({ kind: "about", text: "This is Derecho, the 24/7 severe weather stream." });
    out.push({ kind: "source", text: "Every alert on this stream comes straight from the National Weather Service." });
    out.push({ kind: "stay", text: "Stay with us: every new National Weather Service warning is read here as soon as it's issued." });
  }
  out.push({ kind: "cheif-gale", text: "Cheif reads every warning as it's issued, and Gale walks you through the watches, outlooks and radar in between." });
  // Cheif only reads warnings: counts, watches and other alerts are Gale's (the speak guard blocks them from Cheif).
  return speaker === "cheif" ? out.filter((l) => !GALE_ONLY_KINDS.has(l.kind)) : out;
}

/** Bridge kinds only Gale says: summaries, counts and watches (Cheif reads warnings, one at a time). */
export const GALE_ONLY_KINDS = new Set(["counts", "watch", "watch-area", "watch-county", "count-one", "other-alert"]);

/**
 * Pick a bridge line not said within noRepeatMs (by text), preferring a kind
 * other than the last one. null when every line was said lately.
 * @param {{ kind: string, text: string }[]} pool
 * @param {Map<string, number>} saidAt text -> when it was last said
 */
export function pickBridge(pool, saidAt, { now, noRepeatMs = TALK_DEFAULTS.bridgeNoRepeatMs, lastKind = null } = {}) {
  const fresh = pool.filter((l) => !(saidAt.has(l.text) && now - saidAt.get(l.text) < noRepeatMs));
  if (!fresh.length) return null;
  return fresh.find((l) => l.kind !== lastKind) ?? fresh[0];
}

export { wordsIn };
