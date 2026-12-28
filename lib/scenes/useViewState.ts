"use client";

// The hub's view state (lib/scenes/view-hub.mjs, event "view:update"): what
// the map scenes show beyond their defaults (the full-frame radar's view,
// Split View's layout and panels, the Outlook layer and focus), the SPC MDs and
// watches, and what the scene pages reported they drew. The hub sends it again
// to every page that connects, so a page opened after a change agrees with the
// others. One shared socket per page. The pages also report back to the hub:
// the radar's place labels (radar:places), Split View's panels
// (split:rendered) and the Outlook map's view (outlook:rendered).

import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";

const SOCKET_URL = "http://localhost:3002";

type Bounds = [number, number, number, number];
export interface ViewTarget {
  kind: string;
  key: string;
  label: string;
  bounds: Bounds;
  point?: [number, number];
  alertId?: string;
  number?: number;
  event?: string;
  preset?: string;
}
export interface SplitPanelChoice {
  type: string;
  key?: string;
  kind?: string;
  label?: string | null;
  bounds?: Bounds;
  alertId?: string;
  number?: number;
  cameraId?: string;
  sourceId?: string;
  credit?: string;
  day?: number;
}
export interface SpcMd {
  number: number;
  label: string;
  concerning: string | null;
  areasAffected: string | null;
  probabilityOfWatchPercent: number | null;
  untilText: string | null;
  validStart: string | null;
  validEnd: string | null;
  summary: string | null;
  polygon: [number, number][] | null;
  bounds: Bounds | null;
  watchRef: { event: string; number: number } | null;
}
export interface SpcWatch {
  number: number;
  event: string;
  label: string;
  areas: string[];
  untilText: string | null;
  geometry: { type: string; coordinates: unknown } | null;
  bounds: Bounds | null;
}
export interface RenderedSplitPanel {
  slot: "a" | "b";
  rect: { x: number; y: number; w: number; h: number } | null;
  type: string;
  source: string;
  bounds: Bounds | null;
  alertId: string | null;
  number: number | null;
  cameraId: string | null;
  label: string | null;
}
export interface ViewState {
  rev: number;
  radar: { target: ViewTarget; setBy: string; at: number } | null;
  /** The weather product on the full-frame radar (lib/radar/products.mjs); null: the MRMS composite. */
  product?: { id: string; kind: string; label: string; site?: string; siteName?: string; model?: string; hour?: number | null; lon?: number | null; setBy: string; at: number; expiresAt: number } | null;
  split: { layout: string; a: SplitPanelChoice; b: SplitPanelChoice; setBy: string | null; at: number };
  spc: { layer: string; focus: ViewTarget | null; setBy: string | null; at: number };
  rendered?: {
    split: { layout: string; crewHome: { cheif: { x: number; y: number }; gale: { x: number; y: number } } | null; panels: RenderedSplitPanel[]; at: number } | null;
    outlook: { viewBox: Bounds | null; layer: string; focus: string | null; at: number } | null;
    radar?: { requested: string | null; shown: string; fallback: string | null; site: string | null; model: string | null; runUtc: string | null; validUtc: string | null; label: string | null; frames: number | null; at: number } | null;
  };
  spcData: { mode: string | null; error: string | null; mds: SpcMd[]; watches: SpcWatch[] };
}

let shared: Socket | null = null;
let users = 0;
let last: ViewState | null = null;
const listeners = new Set<(v: ViewState) => void>();

function getSocket(): Socket {
  if (!shared) {
    shared = io(SOCKET_URL, { transports: ["websocket"] });
    shared.on("view:update", (v: ViewState) => {
      if (!v) return;
      last = v;
      if (typeof window !== "undefined") (window as Window & { __derechoView?: ViewState }).__derechoView = v;
      for (const l of listeners) l(v);
    });
  }
  users++;
  return shared;
}

function releaseSocket() {
  users--;
  if (users <= 0 && shared) {
    shared.disconnect();
    shared = null;
    users = 0;
  }
}

/** The hub's view state on this page (null until the hub has sent it). */
export function useViewState(): ViewState | null {
  const [v, setV] = useState<ViewState | null>(() => last);
  useEffect(() => {
    getSocket();
    const l = (x: ViewState) => setV(x);
    listeners.add(l);
    return () => {
      listeners.delete(l);
      releaseSocket();
    };
  }, []);
  return v;
}

/** Send a report to the hub on the shared socket (radar:places, split:rendered, outlook:rendered). */
export function reportToHub(event: "radar:places" | "radar:rendered" | "split:rendered" | "outlook:rendered", payload: unknown) {
  const s = getSocket();
  s.emit(event, payload);
  // Keep the socket for the page's life: it is released with the last hook user.
  users--;
  if (users < 0) users = 0;
}
