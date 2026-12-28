// Derecho overlay registry. Each overlay is a React component drawn on the
// 1920x1080 broadcast frame; the hub validates props against this schema
// (GET /api/overlays/schema). Data overlays (radar, bug, alert-counter,
// alert-box) are fed by code; the lower third and camera are editorial (presenters).
// The lower third and the on-air graphics are editorial but run by the meteorologists.
import { LOWER_THIRD_ALERT_TYPES, TOPIC_ICONS } from "@/lib/overlays/format.mjs";
import { CREW_EXPRESSIONS } from "@/lib/overlays/crew.mjs";
export type OverlayPosition =
  | "top-left" | "top-center" | "top-right"
  | "center-left" | "center" | "center-right"
  | "bottom-left" | "bottom-center" | "bottom-right";

export type AnimationPhase = "entering" | "entered" | "leaving";

export interface OverlayAnimation {
  enter?: number;
  leave?: number;
}

export type PropType = "string" | "number" | "boolean" | "color" | "select" | "button";

export interface ButtonAction {
  type: "increment" | "set" | "cycle";
  targets?: string[];
  by?: number;
  value?: any;
  steps?: Record<string, any>[];
}

export interface PropDefinition {
  key: string;
  label: string;
  type: PropType;
  default: any;
  options?: { label: string; value: any }[];
  min?: number;
  max?: number;
  step?: number;
  action?: ButtonAction;
}

export interface OverlayConfig {
  id: string;
  name: string;
  description: string;
  position: OverlayPosition;
  priority: number;
  animation?: OverlayAnimation;
  props?: PropDefinition[];
  retainPropsDuringTransition?: boolean;
  /** The overlay runs its own enter/leave motion (from its Figma motion spec); the page wrapper adds none. */
  selfAnimated?: boolean;
  /** Data overlays are fed by code (the alert sync); presenters never stage them. Editorial ones are theirs. */
  kind?: "data" | "editorial";
  /** On in the master live state by default (a fresh controller, or a saved state from before the overlay existed). */
  defaultLive?: boolean;
  import: () => Promise<any>;
}

const titleCase = (s: string) => s.replace(/(^|[-/])([a-z])/g, (_m, a, b) => `${a === "/" ? " / " : a === "-" ? " " : ""}${b.toUpperCase()}`);

export const overlays: OverlayConfig[] = [
  {
    id: "radar",
    name: "Radar",
    description: "Derecho radar v1 — MRMS CONUS reflectivity overlay with loop, warnings and view presets.",
    position: "center",
    priority: 0, // lowest: bug, lower thirds and alerts sit on top
    kind: "data",
    animation: { enter: 600, leave: 400 },
    retainPropsDuringTransition: true,
    props: [
      {
        key: "view",
        label: "View",
        type: "select",
        default: "national",
        options: [
          { label: "National (CONUS)", value: "national" },
          { label: "South Plains", value: "south-plains" },
          { label: "Southeast", value: "southeast" },
          { label: "Midwest", value: "midwest" },
          { label: "Northeast", value: "northeast" },
          { label: "Northern Plains", value: "northern-plains" },
          { label: "West", value: "west" },
          { label: "Oklahoma City", value: "okc" },
          { label: "Dallas-Fort Worth", value: "dfw" },
          { label: "Austin", value: "austin" },
        ],
      },
      {
        key: "loop",
        label: "Loop",
        type: "boolean",
        default: true,
      },
      {
        key: "warnings",
        label: "Warnings",
        type: "boolean",
        default: true,
      },
      {
        key: "product",
        label: "Product",
        type: "select",
        default: "reflectivity",
        options: [{ label: "Reflectivity", value: "reflectivity" }],
      },
      // No "focus" prop here on purpose: the Warning Focus scene sets it in its
      // per-scene config (lib/scenes/obs-scenes.mjs). Every registry prop is in
      // the master live props with its default, and the per-scene output
      // ([inputNumber]) lets the master win, so a registry "focus" would always
      // be "off" there. focusAlert is master-wide: the warning to zoom on.
      {
        key: "focusAlert",
        label: "Focus warning (key, id or NWS name)",
        type: "string",
        default: "",
      },
    ],
    import: () => import("@/user/overlays/radar/RadarOverlay").then((m) => ({ default: m.default })),
  },
  // --- Derecho broadcast overlays (Figma file g8XfnnEMf3jwJkGEzMCWJm, page "Overlays") ---
  {
    id: "bug",
    name: "Stream bug",
    description:
      "Data. Derecho mark bottom left; the text slot cycles the wordmark and the local time where the most severe weather is (alert sync clock). Mark only while the lower third is up.",
    position: "bottom-left",
    priority: 40,
    animation: { enter: 400, leave: 400 },
    selfAnimated: true,
    kind: "data",
    props: [
      {
        key: "variant",
        label: "Style",
        type: "select",
        default: "default",
        options: [
          { label: "Default (mint mark)", value: "default" },
          { label: "White (busy footage)", value: "white" },
          { label: "Ink (bright skies, snow, daylight)", value: "ink" },
          { label: "Mark only", value: "mark" },
        ],
      },
    ],
    import: () => import("@/user/overlays/bug/BugOverlay").then((m) => ({ default: m.default })),
  },
  {
    id: "alert-counter",
    name: "Alert counter",
    description: "Data. Top left: the 3 most severe active alert types nationwide with their counts, in alert-colour chips. Hidden when nothing is active.",
    position: "top-left",
    priority: 50,
    animation: { enter: 400, leave: 400 },
    selfAnimated: true,
    kind: "data",
    props: [],
    import: () => import("@/user/overlays/alert-counter/AlertCounterOverlay").then((m) => ({ default: m.default })),
  },
  {
    id: "alert-box",
    name: "New alert box",
    description: "Data. Top centre: drops in when a new major warning is issued (alert sync box queue), most severe first, one at a time. alertId (a broadcast cue) shows that alert instead, while it is in effect.",
    position: "top-center",
    priority: 60,
    animation: { enter: 600, leave: 400 },
    selfAnimated: true,
    kind: "data",
    props: [{ key: "alertId", label: "Show this alert (NWS id or key; empty: the new-warning queue)", type: "string", default: "" }],
    import: () => import("@/user/overlays/alert-box/AlertBoxOverlay").then((m) => ({ default: m.default })),
  },
  {
    id: "lower-third",
    name: "Lower third",
    description:
      "Editorial. One-line story bar along the bottom, right of the bug's mark: topic tile, headline, place and local time. The tile takes the alert colour only while an alert of the chosen type is active.",
    position: "bottom-left",
    priority: 30,
    animation: { enter: 1350, leave: 1000 },
    selfAnimated: true,
    kind: "editorial",
    props: [
      { key: "headline", label: "Headline", type: "string", default: "" },
      { key: "details", label: "Details (place)", type: "string", default: "" },
      {
        key: "alertType",
        label: "Alert type",
        type: "select",
        default: "none",
        options: [{ label: "None (general story)", value: "none" }, ...LOWER_THIRD_ALERT_TYPES.map((t: string) => ({ label: t, value: t }))],
      },
      {
        key: "icon",
        label: "Topic icon",
        type: "select",
        default: "auto",
        options: [{ label: "Auto (from the alert type)", value: "auto" }, ...TOPIC_ICONS.map((k: string) => ({ label: titleCase(k), value: k }))],
      },
      {
        key: "timeZone",
        label: "Time zone",
        type: "select",
        default: "auto",
        options: [
          { label: "Auto (where the most severe weather is)", value: "auto" },
          { label: "Eastern", value: "America/New_York" },
          { label: "Central", value: "America/Chicago" },
          { label: "Mountain", value: "America/Denver" },
          { label: "Arizona", value: "America/Phoenix" },
          { label: "Pacific", value: "America/Los_Angeles" },
          { label: "Alaska", value: "America/Anchorage" },
          { label: "Hawaii", value: "Pacific/Honolulu" },
        ],
      },
      { key: "showTime", label: "Show time", type: "boolean", default: true },
    ],
    import: () => import("@/user/overlays/lower-third/LowerThirdOverlay").then((m) => ({ default: m.default })),
  },
  {
    id: "graphics",
    name: "On-air graphics (meteorologists)",
    description:
      "Editorial, run by the meteorologists (their graphic tool; docs/DESIGN.md §12). Cards, a full-screen panel or a lower band composed from the design system: stats, lists, tables, ranked bars, legends, chips, alert pills, timelines and mini maps, each with its source and local time. The hub keeps the one record (graphics:update), so every output draws the same graphics; nothing here is set by props. Presenters never stage or change it; they point at a graphic with crew_point graphic:<slot>. On by default.",
    position: "center-right",
    priority: 32,
    animation: { enter: 420, leave: 320 },
    selfAnimated: true,
    kind: "editorial",
    defaultLive: true,
    props: [],
    import: () => import("@/user/overlays/graphics/GraphicsOverlay").then((m) => ({ default: m.default })),
  },
  {
    id: "camera",
    name: "Camera",
    description:
      "Editorial. A licence-checked public camera (from camera-scout), top right: the frame, the place, LIVE or Snapshot <time>, and the credit line. Props are only sourceId and cameraId; the credit and place come from the licence check, and a blocked source shows nothing.",
    position: "top-right",
    priority: 35,
    animation: { enter: 400, leave: 400 },
    selfAnimated: true,
    kind: "editorial",
    props: [
      { key: "sourceId", label: "Camera source id", type: "string", default: "" },
      { key: "cameraId", label: "Camera id", type: "string", default: "" },
    ],
    import: () => import("@/user/overlays/camera/CameraOverlay").then((m) => ({ default: m.default })),
  },
  {
    id: "crew",
    name: "Crew (Cheif and Gale)",
    description:
      "Editorial. Cheif in the bottom-right corner (200 px, 96 px in; raised above the lower third), Gale 24 px to his left while Gale is on air or speaking. The ring pulses with their voice. cheifExpression / galeExpression set a face (auto: Neutral; Determined while a Tornado or Severe Thunderstorm warning is read, Worried for those watches). Pointing: a new pointId sends pointWho (cheif or gale) beside pointTarget (alert:<id>, place:<name> or lat,lon on the radar map of Radar Wide, Warning Focus or Split View panel A); the dark disc fades and a soft rim comes up, the tail pointer comes out and turns to aim at the target as they glide, holds while that presenter speaks (at least 2 s; or pointHoldMs, max 12 s), then they return home. On by default.",
    position: "bottom-right",
    priority: 25,
    animation: { enter: 400, leave: 400 },
    selfAnimated: true,
    kind: "editorial",
    defaultLive: true,
    retainPropsDuringTransition: true,
    props: [
      { key: "cheifExpression", label: "Cheif expression", type: "select", default: "auto", options: [{ label: "Auto", value: "auto" }, ...CREW_EXPRESSIONS.map((e: string) => ({ label: titleCase(e), value: e }))] },
      { key: "galeExpression", label: "Gale expression", type: "select", default: "auto", options: [{ label: "Auto", value: "auto" }, ...CREW_EXPRESSIONS.map((e: string) => ({ label: titleCase(e), value: e }))] },
      // Pointing (lib/overlays/crew-point.mjs): a new pointId sends pointWho to point at pointTarget.
      { key: "pointTarget", label: "Point at (alert:<id> | place:<name> | lat,lon)", type: "string", default: "" },
      { key: "pointWho", label: "Who points", type: "select", default: "cheif", options: [{ label: "Cheif", value: "cheif" }, { label: "Gale", value: "gale" }] },
      { key: "pointHoldMs", label: "Hold ms (0: until their line ends; max 12000)", type: "number", default: 0, min: 0, max: 12000 },
      { key: "pointId", label: "Point id (new id = point again)", type: "string", default: "" },
    ],
    import: () => import("@/user/overlays/crew/CrewOverlay").then((m) => ({ default: m.default })),
  },
];

export const overlayMap: Record<string, OverlayConfig> = Object.fromEntries(
  overlays.map((o) => [o.id, o]),
);

export const overlayImports: Record<string, () => Promise<any>> = Object.fromEntries(
  overlays.map((o) => [o.id, o.import]),
);

export const positionStyles: Record<OverlayPosition, string> = {
  "top-left": "",
  "top-center": "",
  "top-right": "",
  "center-left": "",
  "center": "",
  "center-right": "",
  "bottom-left": "",
  "bottom-center": "",
  "bottom-right": "",
};
