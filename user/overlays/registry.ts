// Stub overlay registry for the overlay-controller core repo.
// This repo intentionally ships no real user overlays / project content.
// Real overlays live in the sibling "main overlay controller" repo (private)
// under user/overlays/. Drop your own registry here to extend this core.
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
  import: () => Promise<any>;
}

export const overlays: OverlayConfig[] = [
  {
    id: "radar",
    name: "Radar",
    description: "Derecho radar v1 — MRMS CONUS reflectivity overlay with loop, warnings and view presets.",
    position: "center",
    priority: 0, // lowest: bug, lower thirds and alerts sit on top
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
    ],
    import: () => import("@/user/overlays/radar/RadarOverlay").then((m) => ({ default: m.default })),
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
