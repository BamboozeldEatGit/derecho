// The crew overlay (Cheif and Gale on screen): positions, who is on screen,
// which face, and the voice ring. Pure functions, shared by
// user/overlays/crew/CrewOverlay.tsx and scripts/test-overlays.mjs.
//
// Source: Figma file g8XfnnEMf3jwJkGEzMCWJm. Crew component set 46:15203
// (Cheif|Gale x 11 expressions), Personality 30 "States" 46:15450, 31 "On
// screen" 46:15510, 34 "Rules" 46:15723, and the scene drafts 100:1937
// (Radar Wide 100:1940, Warning Focus 100:1969, Split View 100:2022,
// Multi-Cam 100:2077, Outlook 100:2138, Quiet Weather 100:2190).

import { DERECHO_SCENES } from "../scenes/obs-scenes.mjs";

export const CHARACTERS = ["cheif", "gale"];

/** The eleven faces, in the Figma order (page 29). */
export const CREW_EXPRESSIONS = ["neutral", "happy", "excited", "surprised", "thinking", "sleepy", "wink", "worried", "determined", "laughing", "angry"];

/** "200 px at 1080p, both characters" (page 31). */
export const CREW_SIZE = 200;
/** Home: bottom right, 96 px from the frame edges (x 1624, y 784; scene drafts). */
export const HOME = { x: 1920 - 96 - CREW_SIZE, y: 1080 - 96 - CREW_SIZE };
/** With the lower third up the crew sits above it (scene drafts with a lower third: y 736, 16 px over the bar at y 952). */
export const HOME_RAISED_Y = 736;
/** Gale "sits 24 px to his left" (page 31), same size. */
export const GALE_GAP = 24;
export const GALE_X = HOME.x - GALE_GAP - CREW_SIZE; // 1400

/** Motion (Derecho Motion guidelines). */
export const EASE_STANDARD = "cubic-bezier(0.4, 0, 0.2, 1)";
export const MOTION = {
  /** the ring scales 1.00 to 1.06 with the voice level */
  ringMax: 1.06,
  blinkMs: 100,
  blinkEveryMs: [3000, 6000],
  breathPx: 2,
  breathMs: 4000,
  /** lift above the lower third, and back down */
  liftMs: 400,
  galeInMs: 400,
  galeOutMs: 300,
  /** Gale leaves this long after Gale is neither on air nor speaking nor queued (no flicker between lines) */
  galeLingerMs: 3000,
  stepAsideMs: 250,
};

/**
 * Scenes whose content page fills the frame with panels down to y 758
 * (Split View) / y 766 (Multi-Cam). Their panel credit chips sit at the
 * panels' bottom-right corner, right where the raised home (y 736) would be,
 * so on these scenes the crew stays at y 784 and steps aside while the lower
 * third is up (page 34: "Step aside for alerts").
 */
export const PANEL_SCENES = ["Split View", "Multi-Cam"];
/** Bottom edge of the tallest panel on a panel scene (Multi-Cam: 118 + 316 + 16 + 316). */
export const PANELS_BOTTOM = 766;

/**
 * The layout for an overlay output path: "/5" (Split View) and "/4"
 * (Multi-Cam) are "panels"; every other output (/7, /6, /3, /2, /streamout,
 * /previewout) is "full". Standby has no overlay output.
 */
export function crewLayoutFor(pathname) {
  const m = /^\/(\d+)\/?$/.exec(String(pathname ?? ""));
  if (!m) return "full";
  const scene = DERECHO_SCENES.find((s) => s.number === Number(m[1]));
  return scene && PANEL_SCENES.includes(scene.name) ? "panels" : "full";
}

/** Scenes the crew is drawn on: every scene with an overlay output (1-6 in the Figma drafts), never Standby. */
export function crewScenes() {
  return DERECHO_SCENES.filter((s) => s.overlayUrl).map((s) => s.name);
}

/**
 * Where the crew sits. ltPhase: the lower third's phase on this output
 * (lib/overlays/stage). Returns the top y, whether the crew is stepped aside
 * (hidden), and Gale's and Cheif's x.
 */
export function crewSlots({ layout = "full", ltPhase = "hidden" } = {}) {
  const ltUp = ltPhase !== "hidden";
  if (layout === "panels") return { y: HOME.y, aside: ltUp, cheifX: HOME.x, galeX: GALE_X };
  return { y: ltUp ? HOME_RAISED_Y : HOME.y, aside: false, cheifX: HOME.x, galeX: GALE_X };
}

/**
 * The voice desk as the crew needs it, from the hub's voice:get-status
 * payload ({ current, queue, onAir }). Speaking is the line on air now.
 */
export function crewVoice(status) {
  const s = status ?? {};
  const cur = s.current ?? null;
  const speaking = cur && CHARACTERS.includes(cur.speaker) ? cur.speaker : null;
  const queued = Array.isArray(s.queue) ? s.queue.map((q) => q?.speaker).filter((x) => CHARACTERS.includes(x)) : [];
  const onAir = CHARACTERS.includes(s.onAir) ? s.onAir : null;
  return { speaking, onAir, queued, alertId: cur?.alertId ?? null };
}

/** Gale is wanted on screen while Gale is on air, speaking, or has a line queued. */
export function galeWanted(voice) {
  const v = voice ?? {};
  return v.onAir === "gale" || v.speaking === "gale" || (v.queued ?? []).includes("gale");
}

/**
 * Gale's presence over time: in at once when wanted, out galeLingerMs after
 * the last moment Gale was wanted. state: { in: boolean, lastWantedAt: ms }.
 */
/**
 * @typedef {{ in: boolean, lastWantedAt: number }} GalePresence
 * @param {GalePresence | null} prev
 * @param {boolean} wanted
 * @param {number} now
 * @param {number} [lingerMs]
 * @returns {GalePresence}
 */
export function galePresence(prev, wanted, now, lingerMs = MOTION.galeLingerMs) {
  const p = prev ?? { in: false, lastWantedAt: 0 };
  if (wanted) return { in: true, lastWantedAt: now };
  if (p.in && now - p.lastWantedAt < lingerMs) return p;
  return { in: false, lastWantedAt: p.lastWantedAt };
}

/** Which alerts count as "a warning being read" for the automatic face. */
const WARNING_RE = /^(Tornado|Severe Thunderstorm) (Warning|Emergency)$/;
const WATCH_RE = /^(Tornado|Severe Thunderstorm) Watch$/;

/**
 * "warning" | "watch" | null for an NWS event name (or the emergency label).
 * @param {string | null | undefined} event
 * @returns {"warning" | "watch" | null}
 */
export function readKind(event) {
  const e = String(event ?? "");
  if (WARNING_RE.test(e)) return "warning";
  if (WATCH_RE.test(e)) return "watch";
  return null;
}

/** The NWS event of alert `alertId` in the alert sync's data (warnings, ticker, box), or null. */
export function alertEvent(data, alertId) {
  if (!data || !alertId) return null;
  const lists = [data.warnings?.items, data.ticker?.items, data.box?.queue];
  for (const list of lists) {
    const hit = (list ?? []).find((a) => a && (a.id === alertId || a.key === alertId));
    if (hit) return hit.emergencyLabel || hit.event || null;
  }
  return null;
}

/** Faces that never go on air while a warning is being read (page 34: "Don't: joking during a warning"). */
export const PLAYFUL = ["happy", "excited", "wink", "laughing", "sleepy", "angry"];

/**
 * The face one character shows.
 *  set:      the presenter's choice ("auto" or one of CREW_EXPRESSIONS; anything else is auto)
 *  reading:  "warning" | "watch" | null for the line this character is reading now
 * Auto: Determined while a Tornado / Severe Thunderstorm warning is read
 * (page 29: "Determined: warnings"), Worried for those watches ("Worried:
 * watches"), Neutral otherwise. A playful face set by hand gives way to
 * Determined while a warning is being read.
 */
/**
 * @param {string | undefined} set
 * @param {"warning" | "watch" | null} [reading]
 * @returns {string}
 */
export function resolveExpression(set, reading = null) {
  const chosen = CREW_EXPRESSIONS.includes(set) ? set : null;
  if (reading === "warning") return chosen && !PLAYFUL.includes(chosen) ? chosen : "determined";
  if (chosen) return chosen;
  if (reading === "watch") return "worried";
  return "neutral";
}

/** Faces whose eyes are open (they blink); closed, slit or line eyes do not. */
export const BLINKS = ["neutral", "excited", "surprised", "thinking", "worried"];

/** Ring scale for a voice level 0-1: 1.00 silent, 1.06 at full voice. Never pulses on silence. */
export function ringScale(level) {
  const v = Math.max(0, Math.min(1, Number(level) || 0));
  return Math.round((1 + (MOTION.ringMax - 1) * v) * 10000) / 10000;
}

/**
 * Smooth approximation of a speaking level when the /voice page sends none
 * (it is not running, or the level events are lost): a gentle speech-like
 * wave, only while that character's line is on air.
 */
export function approxLevel(tMs) {
  const t = tMs / 1000;
  return Math.max(0, 0.4 + 0.25 * Math.sin(t * 8.5) * Math.sin(t * 2.1));
}

/** Next blink delay, random in 3-6 s. */
export function nextBlinkDelay(rand = Math.random) {
  const [a, b] = MOTION.blinkEveryMs;
  return Math.round(a + (b - a) * rand());
}

/** Box the crew occupies at a ring scale (for collision checks): the ring grows about its centre. */
export function crewBox(x, y, scale = 1) {
  const grow = (CREW_SIZE * (scale - 1)) / 2;
  return { x: x - grow, y: y - grow, w: CREW_SIZE + 2 * grow, h: CREW_SIZE + 2 * grow };
}
