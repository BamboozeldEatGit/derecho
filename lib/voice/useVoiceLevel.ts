"use client";

// useVoiceLevel(speaker): the live speaking level (0-1) for Cheif or Gale, from
// the hub's voice.level events, so a crew overlay's outline ring can pulse
// with speech. Falls back to 0 when that speaker is quiet.

import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";

const SOCKET_URL = "http://localhost:3002";
const QUIET_AFTER_MS = 250;

let shared: Socket | null = null;
let users = 0;

function getSocket(): Socket {
  if (!shared) shared = io(SOCKET_URL, { transports: ["websocket"] });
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

export function useVoiceLevel(speaker: "cheif" | "gale"): number {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const socket = getSocket();
    let last = 0;
    const onLevel = (e: { speaker: string; level: number }) => {
      if (e.speaker !== speaker) return;
      last = Date.now();
      setLevel(e.level);
    };
    const decay = setInterval(() => {
      if (Date.now() - last > QUIET_AFTER_MS) setLevel(0);
    }, QUIET_AFTER_MS);
    socket.on("voice.level", onLevel);
    return () => {
      socket.off("voice.level", onLevel);
      clearInterval(decay);
      releaseSocket();
    };
  }, [speaker]);
  return level;
}
