// The Derecho OBS scenes and the per-scene overlay outputs.
//
// Each OBS scene has its own overlay browser source at
// http://localhost:3001/<N> (app/[inputNumber]/page.tsx, broadcastMode "obs"):
// N is the scene's 1-based position in obs-websocket's GetSceneList, which
// lists scenes BOTTOM-first (obs-websocket reverses OBS's UI order; the
// /inputs page shows the same numbers). With Radar Wide at the top of OBS's
// scene list and Standby at the bottom, Standby is 1 and Radar Wide is 7. That page
// draws the master live overlays minus the ones this scene's
// inputOverlayConfigs entry switches off (enabled: false), and applies the
// entry's props while the scene is on program (after a stinger's video has
// ended). Reordering scenes in OBS changes the numbers: keep this order.
//
// Configs are keyed by OBS scene UUID, so they are built from OBS's live scene
// list (hub obs:state) by scripts/scene-setup.mjs.

// In OBS's UI order, top to bottom (obs/Derecho.json scene_order). `number`
// is the app's /N for that scene (bottom-first, see above).
export const DERECHO_SCENES = [
  { number: 7, name: "Radar Wide", overlayUrl: "/7", content: null, hide: [], props: {} },
  { number: 6, name: "Warning Focus", overlayUrl: "/6", content: null, hide: [], props: { radar: { focus: "most-severe" } } },
  { number: 5, name: "Split View", overlayUrl: "/5", content: "/scene/split", hide: ["radar", "camera"], props: {} },
  { number: 4, name: "Multi-Cam", overlayUrl: "/4", content: "/scene/multicam", hide: ["radar", "camera"], props: {} },
  { number: 3, name: "Outlook", overlayUrl: "/3", content: "/scene/outlook", hide: ["radar", "camera"], props: {} },
  { number: 2, name: "Quiet Weather", overlayUrl: "/2", content: "/scene/quiet", hide: ["radar"], props: {} },
  { number: 1, name: "Standby", overlayUrl: null, content: null, hide: [], props: {} },
];

/** The app's /N for a scene at 0-based UI position `uiIndex` (top first) in a list of `count` scenes. */
export function overlayNumber(uiIndex, count) {
  return count - uiIndex;
}

export const STANDBY_SCENE = "Standby";

/** Scenes whose content page draws its own map: the /streamout-style radar must not cover it. */
export const OWN_MAP_SCENES = DERECHO_SCENES.filter((s) => s.hide.includes("radar")).map((s) => s.name);

/**
 * The inputOverlayConfigs entry for one Derecho scene (lib/state-ops
 * InputOverlayConfig). autoApply is false on purpose: applying a config on a
 * scene change runs applyInputOverlayConfig, which takes the preview to live
 * for every output. Here each scene only filters its own output, and the
 * master live state (the tabs, the presenters' overlays) stays untouched.
 */
export function sceneConfig(scene) {
  const overlays = {};
  for (const id of scene.hide) overlays[id] = { enabled: false, props: {} };
  for (const [id, props] of Object.entries(scene.props ?? {})) overlays[id] = { enabled: true, props: { ...props } };
  if (Object.keys(overlays).length === 0) return null;
  return { overlays, autoApply: false, transitionDelay: 0 };
}

/**
 * Check OBS's scene list against the fixed order. Returns problems (empty when
 * the order matches): a scene missing, or at another /N than its overlay source.
 * @param {{ sceneName: string, sceneUuid: string }[]} obsScenes as GetSceneList returns them (bottom-first; the hub's obs:state keeps that order)
 */
export function sceneOrderProblems(obsScenes) {
  const problems = [];
  for (const s of DERECHO_SCENES) {
    const idx = obsScenes.findIndex((o) => o.sceneName === s.name);
    if (idx < 0) problems.push(`missing scene "${s.name}"`);
    else if (idx + 1 !== s.number) problems.push(`"${s.name}" is /${idx + 1} in OBS now, but its overlay source points at /${s.number}`);
  }
  if (obsScenes.length !== DERECHO_SCENES.length) problems.push(`OBS has ${obsScenes.length} scenes, the Derecho collection has ${DERECHO_SCENES.length}: an added scene shifts every /N`);
  return problems;
}

/**
 * Merge the Derecho per-scene configs into an existing inputOverlayConfigs map,
 * keyed by the scenes' OBS UUIDs. Entries for other scenes, and other overlays
 * inside a Derecho scene's entry, are kept as they are.
 */
export function mergeSceneConfigs(existing, obsScenes) {
  const next = { ...(existing ?? {}) };
  const applied = [];
  for (const s of DERECHO_SCENES) {
    const cfg = sceneConfig(s);
    const o = obsScenes.find((x) => x.sceneName === s.name);
    if (!cfg || !o) continue;
    const prev = next[o.sceneUuid];
    next[o.sceneUuid] = {
      ...(prev ?? {}),
      ...cfg,
      overlays: { ...(prev?.overlays ?? {}), ...cfg.overlays },
    };
    applied.push({ scene: s.name, uuid: o.sceneUuid, overlays: Object.keys(cfg.overlays) });
  }
  return { configs: next, applied };
}

/** Which overlay ids the output for `sceneName` hides (for tests and docs). */
export function hiddenOn(sceneName) {
  return DERECHO_SCENES.find((s) => s.name === sceneName)?.hide ?? [];
}
