// Graphics composer: the design tokens, frame zones and slots, and the
// per-scene visibility rule, with no Node or model code, so the overlay in the
// browser, the hub and the tests share them (docs/DESIGN.md §2, §4, §8, §12).
// The spec rules and layout are in lib/graphics/spec.mjs.

import { COLOR } from "../overlays/format.mjs";

// ---------------------------------------------------------------------------
// Tokens (docs/DESIGN.md §2, §4, §8)

export const TOKENS = {
  surface: COLOR.surface, // #0F1513 card fill
  surfaceRaised: COLOR.surfaceRaised, // #151C1A chips, tiles, track
  border: COLOR.border, // #1D2522 card border, dividers
  textPrimary: COLOR.textPrimary, // #F6F9F8
  textMuted: COLOR.textMuted, // #9EA7A4
  mint: COLOR.mint, // #4ADB94 the one accent
  forest: COLOR.forest, // #011B16 map land, forest backdrop
  neutral400: "#9EA7A4",
  neutral500: "#79837F", // lowest text colour; ranked bars
  neutral700: "#3C4542",
  black: COLOR.black,
  radiusCard: 12,
  radiusChip: 6,
  padding: 24,
  gap: 16,
};

/** Motion (docs/DESIGN.md §8, "cards in"): fade + 18 px rise in ~420 ms (enter ease), out ~320 ms (exit ease), one after the other. */
export const MOTION = { enterMs: 420, exitMs: 320, rise: 18, enter: "cubic-bezier(0, 0, 0.2, 1)", exit: "cubic-bezier(0.4, 0, 1, 1)", staggerMs: 420 };

/** SPC categorical outlook colours: SPC's own GeoJSON fills (TSTM..MDT from the SPC files in test/fixtures; HIGH from NOAA's SPC outlook map service, [238,153,238]). */
export const SPC_CATEGORIES = {
  "General Thunderstorms": "#C1E9C1",
  Marginal: "#66A366",
  Slight: "#FFE066",
  Enhanced: "#FFA366",
  Moderate: "#E06666",
  High: "#EE99EE",
};
/** WPC Excessive Rainfall Outlook colours (docs/DESIGN.md §2.2). */
export const WPC_CATEGORIES = { Marginal: "#38A800", Slight: "#FFFE00", Moderate: "#F50000", High: "#FF69C5" };
/** Category names as SPC / WPC write them (with or without " Risk"). */
export const CATEGORY_NAMES = [
  ...Object.keys(SPC_CATEGORIES).flatMap((n) => (n === "General Thunderstorms" ? [n] : [n, `${n} Risk`])),
];


/** IANA zones a graphic may state times in (the lower third's list). */
export const TIME_ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Puerto_Rico"];

/** Radar view presets a mini map may show (lib/radar/presets.ts). */
export const MAP_REGIONS = {
  national: [-125.0, 24.0, -66.0, 50.0],
  "south-plains": [-106.0, 30.0, -93.0, 39.0],
  southeast: [-90.0, 28.0, -78.0, 37.0],
  midwest: [-94.0, 38.0, -82.0, 48.0],
  northeast: [-80.0, 39.0, -70.0, 46.0],
  "northern-plains": [-106.0, 42.0, -96.0, 49.0],
  west: [-125.0, 32.0, -112.0, 43.0],
  okc: [-98.5, 34.8, -97.0, 35.8],
  dfw: [-97.5, 32.2, -96.2, 33.2],
  austin: [-98.0, 29.6, -97.3, 30.5],
};

// ---------------------------------------------------------------------------
// The frame: fixed zones and slots (docs/DESIGN.md §4, docs/STREAM-OUTPUT.md)

export const SAFE = { x: 96, y: 54, w: 1728, h: 972 };

/** Zones a graphic never covers, on every scene. */
export const FIXED_ZONES = [
  { id: "alert-counter", x: 96, y: 54, w: 1120, h: 32 },
  { id: "alert-box", x: 96, y: 98, w: 1120, h: 232 },
  { id: "bug", x: 96, y: 956, w: 320, h: 56 },
  { id: "lower-third", x: 136, y: 952, w: 1688, h: 64 },
  { id: "crew", x: 1400, y: 736, w: 424, h: 248 },
  { id: "radar-updated-label", x: 16, y: 1030, w: 420, h: 40 },
  { id: "map-credit", x: 1240, y: 1030, w: 664, h: 40 },
];
/** The camera (top right, frame and credit) while the camera overlay is live. */
export const CAMERA_ZONE = { id: "camera", x: 1328, y: 48, w: 544, h: 340 };
/** Each scene's own content a card must not cover (a full panel takes the scene over on purpose). */
export const SCENE_ZONES = {
  "Quiet Weather": [{ id: "next-risk-card", x: 1304, y: 118, w: 520, h: 160 }],
  Outlook: [{ id: "spc-cards", x: 1364, y: 118, w: 460, h: 620 }],
  "Split View": [{ id: "split-panels", x: 96, y: 118, w: 1728, h: 648 }],
  "Multi-Cam": [{ id: "camera-grid", x: 96, y: 118, w: 1728, h: 648 }],
};

export const SLOT_IDS = ["right", "left", "full", "band"];
/** Card width and where each slot sits. maxBottom keeps it above the crew / bug / lower third. */
export const SLOTS = {
  right: { x: 1364, w: 460, tops: [118, 302], maxBottom: 712, kind: "card" },
  left: { x: 96, w: 460, tops: [354], maxBottom: 928, kind: "card" },
  full: { x: 96, w: 1728, tops: [118], maxBottom: 712, kind: "panel" },
  band: { x: 96, w: 1280, tops: [848], maxBottom: 928, kind: "band", height: 80 },
};
/** Scenes each slot may show on. Full: Quiet Weather and Outlook, or any map scene when no warning is in effect. */
export const SLOT_SCENES = {
  right: ["Radar Wide", "Warning Focus", "Quiet Weather"],
  left: ["Radar Wide", "Quiet Weather", "Outlook"],
  full: ["Quiet Weather", "Outlook"],
  fullNoWarning: ["Radar Wide", "Warning Focus"],
  band: ["Radar Wide", "Warning Focus", "Quiet Weather", "Outlook", "Split View", "Multi-Cam"],
};

export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/** Zones on a scene (unknown scene: the fixed zones only). */
export function zonesFor(scene, { cameraLive = false, slot = null } = {}) {
  // The full panel only goes up with no new warning coming in, and yields the moment one does (lib/graphics/desk.mjs),
  // so the new-alert box never shows over it; every other zone holds.
  const z = slot === "full" ? FIXED_ZONES.filter((f) => f.id !== "alert-box") : [...FIXED_ZONES];
  if (cameraLive) z.push(CAMERA_ZONE);
  if (slot !== "full") z.push(...(SCENE_ZONES[scene] ?? []));
  return z;
}

/** May this slot show on this scene right now? */
export function slotAllowed(slot, scene, { warningsInEffect = false } = {}) {
  if (!scene) return slot !== "full" || !warningsInEffect;
  if (scene === "Standby") return false;
  if (slot === "full") return SLOT_SCENES.full.includes(scene) || (!warningsInEffect && SLOT_SCENES.fullNoWarning.includes(scene));
  return (SLOT_SCENES[slot] ?? []).includes(scene);
}

/**
 * Is a laid-out graphic visible on a scene (the same answer on every /N page
 * and /streamout)? Hidden when its slot is not allowed there, or a zone that
 * appeared later (the camera, a scene's own card) now sits under it.
 * @returns {{ visible: boolean, reason: string | null }}
 */
export function visibleOn(entry, scene, { cameraLive = false, warningsInEffect = false } = {}) {
  if (!entry?.layout?.rect) return { visible: false, reason: "no layout" };
  if (!slotAllowed(entry.slot, scene, { warningsInEffect })) return { visible: false, reason: `${entry.slot} is not shown on ${scene ?? "this output"}` };
  const hit = zonesFor(scene, { cameraLive, slot: entry.slot }).find((z) => overlaps(entry.layout.rect, z));
  if (hit) return { visible: false, reason: `would cover the ${hit.id}` };
  return { visible: true, reason: null };
}


/** The on-air type styles as CSS (lib/graphics/measure.mjs TYPE, docs/DESIGN.md §3). */
export const TYPE_CSS = {
  display: { fontWeight: 300, fontSize: 96, lineHeight: "104px", letterSpacing: "-0.02em" },
  displaySm: { fontWeight: 300, fontSize: 88, lineHeight: "96px", letterSpacing: "-0.02em" },
  h1: { fontWeight: 400, fontSize: 48, lineHeight: "56px", letterSpacing: "-0.02em" },
  h2: { fontWeight: 400, fontSize: 32, lineHeight: "40px", letterSpacing: "-0.01em" },
  h3: { fontWeight: 500, fontSize: 20, lineHeight: "28px", letterSpacing: 0 },
  body: { fontWeight: 400, fontSize: 20, lineHeight: "28px", letterSpacing: 0 },
  label: { fontWeight: 500, fontSize: 20, lineHeight: "24px", letterSpacing: "0.04em", textTransform: "uppercase" },
  chip: { fontWeight: 500, fontSize: 18, lineHeight: "24px", letterSpacing: 0 },
  data: { fontWeight: 400, fontSize: 20, lineHeight: "28px", letterSpacing: 0, fontFamily: "var(--font-geist-mono), 'Geist Mono', ui-monospace, monospace" },
  unit: { fontWeight: 400, fontSize: 32, lineHeight: "40px", letterSpacing: "-0.01em" },
};
