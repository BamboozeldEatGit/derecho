"use client";

// useAlertData(): the latest data the alert sync published through the hub,
// for the data overlays (counter, ticker, new-alert box, bug time). Null until
// the hub has data. onAlert gets each alert.new event (for the box's entrance).
// Visibility stays with the scene/operator; this only supplies the data.

import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { AlertNewEvent, AlertOverlayData } from "./types";

const SOCKET_URL = "http://localhost:3002";

let shared: Socket | null = null;
let users = 0;
// The latest data on this page, so an overlay that mounts later (a lower third
// taken live mid-show) starts with it instead of waiting for the next poll.
let last: AlertOverlayData | null = null;
let lastAt = 0;

/** When this page received the latest data (ms), 0 if none yet. */
export function lastAlertDataAt(): number {
  return lastAt;
}

function getSocket(): Socket {
  if (!shared) {
    shared = io(SOCKET_URL, { transports: ["websocket"] });
    shared.on("data:update", (d: AlertOverlayData) => {
      last = d;
      lastAt = Date.now();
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

export function useAlertData(onAlert?: (e: AlertNewEvent) => void): AlertOverlayData | null {
  const [data, setData] = useState<AlertOverlayData | null>(() => last);
  useEffect(() => {
    const socket = getSocket();
    const onData = (d: AlertOverlayData) => setData(d);
    const onNew = (e: AlertNewEvent) => onAlert?.(e);
    socket.on("data:update", onData);
    socket.on("alert.new", onNew);
    return () => {
      socket.off("data:update", onData);
      socket.off("alert.new", onNew);
      releaseSocket();
    };
  }, [onAlert]);
  return data;
}
