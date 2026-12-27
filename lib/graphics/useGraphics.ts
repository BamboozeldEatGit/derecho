"use client";

// useGraphics(): the hub's record of the meteorologists' graphics (socket
// event graphics:update, sent on connect and on every change), so every /N
// page and /streamout draw the same graphics from the same layout.

import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";

const SOCKET_URL = "http://localhost:3002";

export interface GraphicEntry {
  id: string;
  slot: "right" | "left" | "full" | "band";
  by: string;
  title: string | null;
  // The spec and the hub's layout plan (lib/graphics/spec.mjs), plain JSON.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  spec: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  layout: any;
  alertIds: string[];
  sources: string[];
  mode: "live" | "replay";
  setAt: string;
  updatedAt: string;
  expiresAt: string;
  secondsLeft: number;
  visible: boolean;
  hiddenReason: string | null;
  pointTarget: string;
}

export interface GraphicsSnapshot {
  ok: boolean;
  mode: "live" | "replay";
  scene: string | null;
  warningsInEffect: boolean;
  cameraLive: boolean;
  owner: string;
  graphics: GraphicEntry[];
  at: string;
}

let shared: Socket | null = null;
let users = 0;
let last: GraphicsSnapshot | null = null;
const listeners = new Set<(s: GraphicsSnapshot) => void>();

function getSocket(): Socket {
  if (!shared) {
    shared = io(SOCKET_URL, { transports: ["websocket"] });
    shared.on("graphics:update", (s: GraphicsSnapshot) => {
      last = s;
      for (const l of listeners) l(s);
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

/** The latest graphics snapshot from the hub, or null before the hub has answered (nothing is drawn then). */
export function useGraphics(): GraphicsSnapshot | null {
  const [snap, setSnap] = useState<GraphicsSnapshot | null>(() => last);
  useEffect(() => {
    getSocket();
    listeners.add(setSnap);
    // A snapshot that arrived between the first render and this subscription.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (last) setSnap(last);
    return () => {
      listeners.delete(setSnap);
      releaseSocket();
    };
  }, []);
  return snap;
}
