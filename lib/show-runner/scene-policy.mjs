// Scene policy: the show runner picks the OBS program scene from the alert
// state, through the hub's Agent Mode obs.scene (the same path as the
// presenters' obs_scene tool, so AGENT_ALLOWED_SCENES and the operator's
// freeze still have the last word).
//
// Rules, first match wins:
//   1. Cheif starts reading a new warning           -> Warning Focus (skips the rate limit)
//   2. Cheif has warning work (reading or queued)   -> no change (his read decides)
//   3. Two or more warnings in effect               -> Split View
//   4. One warning in effect                        -> Warning Focus
//   5. Gale on an SPC outlook / discussion segment  -> Outlook
//   6. No watches or warnings in effect             -> Quiet Weather
//   7. Otherwise (watches only)                     -> Radar Wide
// Never Multi-Cam (the hub decides when feeds allow it) and never Standby (a
// real fault only, said by a person or a presenter).
//
// Never fights the presenters or the operator: when the program scene is not
// the one the policy last put up, somebody else chose it, and the policy holds
// until the alert picture changes (and at least SCENE_MIN_SECONDS). A new
// warning read by Cheif is the one exception.
//
// Rate limit: at most one switch per SCENE_MIN_SECONDS (default 20), except
// for a new warning. A refused or failed switch counts as a switch, so a hub
// that says no is not asked again every tick. Off with SCENE_POLICY=off.

export const SCENE_NAMES = {
  RADAR_WIDE: "Radar Wide",
  WARNING_FOCUS: "Warning Focus",
  SPLIT_VIEW: "Split View",
  MULTI_CAM: "Multi-Cam",
  OUTLOOK: "Outlook",
  QUIET_WEATHER: "Quiet Weather",
  STANDBY: "Standby",
};

export const SCENE_ORDER = Object.values(SCENE_NAMES);

/** Scenes the policy itself may choose. */
export const POLICY_SCENES = [SCENE_NAMES.RADAR_WIDE, SCENE_NAMES.WARNING_FOCUS, SCENE_NAMES.SPLIT_VIEW, SCENE_NAMES.OUTLOOK, SCENE_NAMES.QUIET_WEATHER];

export const SCENE_POLICY_DEFAULTS = {
  minSeconds: 20, // SCENE_MIN_SECONDS
  evalMs: 2000, // how often the runner looks (a new warning is looked at at once)
};

const isWarning = (a) => /(Warning|Emergency)$/.test(String(a?.event ?? "")) || !!a?.emergencyLabel;
const isWatch = (a) => /Watch$/.test(String(a?.event ?? ""));

/** Lower = more severe (only used to name the lead warning in the reason). */
export function severityRank(evt) {
  if (evt?.emergencyLabel) return 0;
  switch (evt?.event) {
    case "Tornado Warning":
      return 10;
    case "Severe Thunderstorm Warning":
      return 20;
    case "Flash Flood Warning":
      return 30;
    case "Flash Flood Watch":
      return 55;
    case "Severe Thunderstorm Watch":
      return 60;
    case "Tornado Watch":
      return 70;
    default:
      return 999;
  }
}

/**
 * The scene the alert picture calls for. Pure: no clock, no rate limit.
 * @param {{
 *   recap: { active?: any[] } | null,
 *   warningStarted?: boolean,   // Cheif's in-flight item is a warning the policy has not focused yet
 *   cheifWarningWork?: boolean, // Cheif is reading or has warnings waiting
 *   onAir?: "cheif" | "gale" | null,
 *   galeTopic?: string | null,  // Gale's current segment topic, while it lasts
 * }} s
 * @returns {{ scene: string | null, reason: string, situation: string }}
 */
export function decideScene({ recap, warningStarted = false, cheifWarningWork = false, onAir = null, galeTopic = null }) {
  const active = (recap?.active ?? []).filter((a) => a && a.event);
  const warnings = active.filter(isWarning);
  const watches = active.filter(isWatch);
  // The alert picture: a scene chosen on air holds until this changes (not on
  // Gale's next topic, which the look-ahead cues change every few lines).
  const situation = `w${warnings.length}:${warnings.map((a) => a.id ?? a.event).sort().join(",")}|a${watches.length}`;
  if (warningStarted) return { scene: SCENE_NAMES.WARNING_FOCUS, reason: "Cheif started reading a new warning", situation };
  if (cheifWarningWork) return { scene: null, reason: "Cheif has warning work", situation };
  if (warnings.length >= 2) return { scene: SCENE_NAMES.SPLIT_VIEW, reason: `${warnings.length} warnings in effect`, situation };
  if (warnings.length === 1) return { scene: SCENE_NAMES.WARNING_FOCUS, reason: `one warning in effect (${warnings[0].emergencyLabel ?? warnings[0].event})`, situation };
  if (onAir === "gale" && (galeTopic === "outlook" || galeTopic === "discussions")) return { scene: SCENE_NAMES.OUTLOOK, reason: `Gale on the SPC ${galeTopic}`, situation };
  if (!watches.length) return { scene: SCENE_NAMES.QUIET_WEATHER, reason: "no watches or warnings in effect", situation };
  return { scene: SCENE_NAMES.RADAR_WIDE, reason: `${watches.length} watch${watches.length > 1 ? "es" : ""} in effect, no warnings`, situation };
}

/**
 * The stateful part: rate limit, presenter/operator choices, one focus per warning.
 * @param {{ minSeconds?: number, evalMs?: number, now?: () => number }} [o]
 */
export function createScenePolicy(o = {}) {
  const minMs = Math.max(0, Number.isFinite(Number(o.minSeconds)) ? Number(o.minSeconds) * 1000 : SCENE_POLICY_DEFAULTS.minSeconds * 1000);
  const evalMs = Number.isFinite(Number(o.evalMs)) ? Number(o.evalMs) : SCENE_POLICY_DEFAULTS.evalMs;
  const now = o.now ?? (() => Date.now());
  const st = {
    lastSet: null, // the scene the policy last put on program
    lastSwitchAt: -Infinity, // last switch (or refused attempt) by the policy
    lastEvalAt: -Infinity,
    focusedWarning: null, // key of the warning Warning Focus was taken for
    heldFor: null, // situation when somebody else chose the scene; hold until it changes
    heldAt: -Infinity,
  };

  return {
    minMs,
    evalMs,
    /** Is it time to look (every evalMs, or at once for a new warning)? */
    due(warningKey) {
      return (warningKey != null && warningKey !== st.focusedWarning) || now() - st.lastEvalAt >= evalMs;
    },
    /**
     * @param {{ recap: any, warningKey?: string | null, cheifWarningWork?: boolean, onAir?: any, galeTopic?: any, program?: string | null }} s
     *   program: the scene on program now (obs.program), or null when unknown.
     * @returns {{ scene: string | null, reason: string }}
     */
    evaluate(s) {
      const t = now();
      st.lastEvalAt = t;
      const warningStarted = s.warningKey != null && s.warningKey !== st.focusedWarning;
      const d = decideScene({ recap: s.recap, warningStarted, cheifWarningWork: !!s.cheifWarningWork, onAir: s.onAir ?? null, galeTopic: s.galeTopic ?? null });
      const program = s.program ?? null;
      if (d.scene && program === d.scene) {
        // Program already shows what the alerts call for (whoever put it there).
        st.lastSet = program;
        st.heldFor = null;
        if (warningStarted) st.focusedWarning = s.warningKey;
        return { scene: null, reason: `already on ${d.scene}` };
      }
      // Somebody else (a presenter's obs_scene, the operator) chose the program scene.
      if (program && program !== st.lastSet && st.heldFor == null) {
        st.heldFor = d.situation;
        st.heldAt = t;
      }
      if (warningStarted) {
        st.focusedWarning = s.warningKey;
        st.heldFor = null;
        return { scene: d.scene, reason: d.reason };
      }
      if (!d.scene) return d;
      if (st.heldFor != null) {
        if (d.situation === st.heldFor || t - st.heldAt < minMs) return { scene: null, reason: `holding ${program ?? "the scene"} chosen on air until the alerts change` };
        st.heldFor = null;
      }
      if (program == null && st.lastSet === d.scene) return { scene: null, reason: `already on ${d.scene}` };
      if (t - st.lastSwitchAt < minMs) return { scene: null, reason: `rate limited (${Math.round(minMs / 1000)} s between switches)` };
      return { scene: d.scene, reason: d.reason };
    },
    /** The runner asked the hub for `scene`; ok says whether OBS took it. */
    switched(scene, ok) {
      st.lastSwitchAt = now();
      if (ok) {
        st.lastSet = scene;
        st.heldFor = null;
      }
    },
    state: () => ({ ...st }),
  };
}
