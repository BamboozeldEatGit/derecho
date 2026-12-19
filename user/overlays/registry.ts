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

export const overlays: OverlayConfig[] = [];

export const overlayMap: Record<string, OverlayConfig> = {};

export const overlayImports: Record<string, () => Promise<any>> = {};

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
