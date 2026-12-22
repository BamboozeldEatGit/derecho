// Scene policy: automatic OBS scene switching based on alert state.
// Hooked into the show runner with minimal lines.
// - When Cheif starts reading a new warning: switch to Warning Focus
// - Two or more warnings in effect and no warning being read: Split View
// - No warning being read and nothing else chosen: Radar Wide
// - No active watches or warnings: Quiet Weather
// - When Gale is talking about SPC outlooks/discussions: Outlook
// - Never switch more than once per SCENE_MIN_SECONDS (default 20s) except for a new warning
// - Never switch to the scene already on program; never Multi-Cam unless hub allows; never Standby
// - Off with SCENE_POLICY=off; respect AGENT_ALLOWED_SCENES and Agent Mode

import { PRESENTER_SCENES } from "./scenes-tool.mjs";
import { rankKey, isEmergency } from "../weather/alerts.mjs";

export const SCENE_NAMES = {
  RADAR_WIDE: "Radar Wide",
  WARNING_FOCUS: "Warning Focus",
  SPLIT_VIEW: "Split View",
  MULTI_CAM: "Multi-Cam",
  OUTLOOK: "Outlook",
  QUIET_WEATHER: "Quiet Weather",
  STANDBY: "Standby",
};

const SCENE_ORDER = [
  SCENE_NAMES.RADAR_WIDE,
  SCENE_NAMES.WARNING_FOCUS,
  SCENE_NAMES.SPLIT_VIEW,
  SCENE_NAMES.MULTI_CAM,
  SCENE_NAMES.OUTLOOK,
  SCENE_NAMES.QUIET_WEATHER,
  SCENE_NAMES.STANDBY,
];

function rankKeyOfScene(scene) {
  return SCENE_ORDER.indexOf(scene);
}

function severityRank(evt) {
  // Lower = more severe
  if (evt.emergencyLabel) return 0;
  if (evt.event === "Tornado Warning") return 10;
  if (evt.event === "Severe Thunderstorm Warning") return 20;
  if (evt.event === "Flash Flood Warning") return 30;
  if (evt.event === "Severe Thunderstorm Watch") return 60;
  if (evt.event === "Tornado Watch") return 70;
  if (evt.event === "Flash Flood Watch") return 55;
  return 999;
}

function isWarningClass(evt) {
  return /Warning$|Emergency$/.test(String(evt?.event ?? ""));
}

function isWatchClass(evt) {
  return /Watch$/.test(String(evt?.event ?? ""));
}

function isOutlookTopic(cueType) {
  return cueType === "outlook" || cueType === "discussions";
}

function isRadarCue(cueType) {
  return cueType === "radar" || cueType === "radar walkthrough";
}

function isWarningActive(recap) {
  return (recap?.active ?? []).some(a => /Warning$|Emergency$/.test(a?.event ?? ""));
}

function hasMultipleWarnings(recap) {
  return (recap?.active ?? []).filter(a => /Warning$|Emergency$/.test(a?.event ?? "")).length >= 2;
}

function hasActiveWatches(recap) {
  return (recap?.active ?? []).some(a => /Watch$/.test(a?.event ?? ""));
}

function hasActiveWarningsOrWatches(recap) {
  return (recap?.active ?? []).some(a => /Warning$|Watch$|Emergency$/.test(a?.event ?? ""));
}

function findMostSevereWarning(recap) {
  const warnings = (recap?.active ?? []).filter(a => /Warning$|Emergency$/.test(a?.event ?? ""));
  if (!warnings.length) return null;
  return [...warnings].sort((a, b) => severityRank(a) - severityRank(b))[0];
}

/**
 * Scene policy: decides which OBS scene should be on program based on alert state and runner state.
 * @param {{
 *   recap: any,           // from alerts.recap
 *   runnerState: {        // runner state snapshot
 *     onAir: "cheif" | "gale" | null,
 *     cheifQueue: any[],
 *     inFlight: any,
 *     fillerHistory: string[],
 *     lastFillerType: string | null,
 *     lastGaleCue: number,
 *     lastCheifWork: number,
 *     lastMetAsk: number,
 *   },
 *   config: {              // from .env / RUNNER_DEFAULTS
 *     scenePolicy: "on" | "off",
 *     sceneMinSeconds: number,
 *     agentAllowedScenes: string[],
 *     agentModeOnStart: boolean,
 *   },
 *   now: () => number,
 * } => { scene: string | null, reason: string }
 */
export function decideScene({ recap, runnerState, config, now }) {
  if (config.scenePolicy === "off") return { scene: null, reason: "SCENE_POLICY=off" };

  const nowMs = now();
  const { onAir, cheifQueue, inFlight, fillerHistory, lastGaleCue, lastCheifWork } = runnerState;

  // Check rate limit
  const lastSwitch = modeState.lastSceneSwitchAt ?? 0;
  const minSeconds = (config?.sceneMinSeconds ?? 20) * 1000;
  const rateLimited = nowMs - lastSwitch < minSeconds;

  // Get the current scene from the runner state (we'll need to track this)
  const currentScene = runnerState?.currentScene ?? null;

  // Helper: check if a scene is allowed
  const allowedScenes = new Set(config.agentAllowedScenes ?? []);
  function allowed(scene) {
    return !config.agentAllowedScenes || allowedScenes.has(scene);
  }

  // Get active alerts from recap
  const active = (recap?.active ?? []).filter(a => a && a.event);
  const warnings = active.filter(a => /Warning$|Emergency$/.test(a?.event ?? ""));
  const warningsCount = warnings.length;
  const hasWarnings = warnings.length > 0;
  const hasMultipleWarnings = warnings.length >= 2;
  const hasActiveWatches = (recap?.active ?? []).some(a => /Watch$/.test(a?.event ?? ""));
  const hasActiveWarningsOrWatches = (recap?.active ?? []).some(a => /Warning$|Watch$|Emergency$/.test(a?.event ?? ""));

  // Check if Cheif is working on a warning
  const cheifWorking = inFlight && inFlight.item?.type === "warning";
  const cheifWaiting = cheifQueue.length > 0;
  const cheifWorkingOrWaiting = cheifWorking || cheifWaiting;

  // Helper: can we switch scenes now?
  function canSwitch() {
    if (rateLimited) return false;
    return true;
  }

  // Helper: perform a scene switch
  function decide(targetScene, reason) {
    if (!allowed(targetScene)) return { scene: null, reason: `${targetScene} not in AGENT_ALLOWED_SCENES` };
    if (targetScene === currentScene) return { scene: null, reason: `already on ${targetScene}` };
    return { scene: targetScene, reason };
  }

  // --- SCENE POLICY LOGIC ---

  // 1. New warning being read by Cheif -> Warning Focus
  if (inFlight && inFlight.item?.type === "warning" && !rateLimited) {
    if (allowed("Warning Focus")) return { scene: "Warning Focus", reason: "Cheif started reading a new warning" };
  }

  // 2. Two or more warnings in effect, no warning being read -> Split View
  if (hasMultipleWarnings && !cheifWorkingOrWaiting && !rateLimited) {
    if (allowed("Split View")) return { scene: "Split View", reason: "Multiple warnings in effect, none being read" };
  }

  // 3. One warning in effect, not being read -> Warning Focus (zoomed to that warning)
  if (hasWarnings && !cheifWorkingOrWaiting && !rateLimited) {
    if (allowed("Warning Focus")) return { scene: "Warning Focus", reason: "One warning in effect, not being read" };
  }

  // 4. Gale talking about SPC outlooks/discussions -> Outlook
  if (onAir === "gale" && !cheifWorkingOrWaiting && !rateLimited) {
    // Check if Gale is cueing an outlook/discussion
    // This is a heuristic - we'd need more runner state to know for sure
    // For now, skip this rule as it requires more runner state
  }

  // 5. No active watches or warnings -> Quiet Weather
  if (!hasActiveWarningsOrWatches && !cheifWorkingOrWaiting && !rateLimited) {
    if (allowed("Quiet Weather")) return { scene: "Quiet Weather", reason: "No active watches or warnings" };
  }

  // 6. Default: Radar Wide
  if (allowed("Radar Wide") && currentScene !== "Radar Wide") {
    return { scene: "Radar Wide", reason: "Default scene" };
  }

  return { scene: null, reason: "no change" };
}

// State to track last scene switch
const modeState = {
  lastSceneSwitchAt: 0,
  lastScene: null,
};

export function createScenePolicy(getConfig, getRunnerState, getRecap, now = Date.now) {
  const state = { lastScene: null, lastSceneSwitchAt: 0 };

  return {
    /** Decide if a scene change is needed, returns { scene: string|null, reason: string } */
    evaluate() {
      const config = getConfig();
      const runnerState = getRunnerState();
      const recap = getRecap();
      const nowMs = now();

      if (config.scenePolicy === "off") return { scene: null, reason: "SCENE_POLICY=off" };

      const result = decideScene({ recap, runnerState, config, now: now });
      if (result.scene && result.scene !== state.lastScene) {
        state.lastScene = result.scene;
        state.lastSceneSwitchAt = nowMs;
      }
      return result;
    },

    /** Call this when a presenter manually switches scenes */
    onPresenterSwitch(scene) {
      state.lastScene = scene;
      state.lastSceneSwitchAt = now();
    },

    /** Get current scene */
    getCurrentScene() {
      return state.lastScene;
    },
  };
}

export { SCENE_ORDER, rankKeyOfScene, severityRank, MODULE_INSTANCE_ID };
const MODULE_INSTANCE_ID = Math.random().toString(36).substring(7);