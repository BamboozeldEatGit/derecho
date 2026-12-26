// The sync's link to the hub (socket-server.mjs): the /data namespace.
//
//   data:publish   the full overlay data object (hub caches it and sends it to
//                  every browser as data:update)
//   data:alert.new one structured alert.new event (hub forwards it to /agent as
//                  agent.event { type: "alert.new" } and to browsers as alert.new)
//   data:alert.end  an alert that was cancelled or expired (hub forwards it to
//                  /agent as agent.event { type: "alert.end" }; the show runner uses it)
//   data:alert.known an alert already in effect when the sync started (its
//                  baseline): facts for the hub's registry only, never announced
//                  (resent after a hub restart)
//   data:alert.update one update to an alert in effect (hub forwards it to /agent
//                  as agent.event { type: "alert.update" }; the show runner uses it)
//
// Auth: ALERT_SYNC_KEY when set on both sides; without it the hub only accepts
// /data connections from this machine (loopback).

import { io } from "socket.io-client";

/**
 * @param {{ url?: string, key?: string | null, log?: (m: string) => void }} o
 */
export function connectHub({ url = "http://localhost:3002", key = null, log = () => {} } = {}) {
  const socket = io(`${url.replace(/\/$/, "")}/data`, {
    auth: key ? { token: key } : {},
    transports: ["websocket"],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  });
  let latest = null;
  /** key -> alert.known payload (the baseline the hub's registry must hold) */
  const known = new Map();
  let wasConnected = false;
  let warned = false;
  socket.on("connect", () => {
    log(`[alerts] connected to hub ${url}/data`);
    wasConnected = true;
    warned = false;
    if (latest) socket.emit("data:publish", latest); // resend after a hub restart
    for (const p of known.values()) socket.emit("data:alert.known", p);
  });
  socket.on("connect_error", (e) => {
    // Say it once (the hub may simply not be up yet); socket.io keeps retrying.
    if (!warned || !socket.active) log(`[alerts] hub not reachable at ${url} (${e?.message ?? e}); retrying`);
    warned = true;
  });
  socket.on("disconnect", (r) => log(`[alerts] hub disconnected: ${r}`));
  return {
    socket,
    publish(data) {
      latest = data;
      if (socket.connected) socket.emit("data:publish", data);
    },
    emitAlert(payload) {
      // alert.new is an event, not state: send it only while connected (a show
      // runner that missed it still sees the alert in the published data).
      if (socket.connected) socket.emit("data:alert.new", payload);
    },
    emitKnown(payload) {
      // alert.known: facts for the hub's registry (the guard), never announced.
      if (payload?.key) known.set(payload.key, payload);
      while (known.size > 300) known.delete(known.keys().next().value);
      if (socket.connected) socket.emit("data:alert.known", payload);
    },
    emitUpdate(payload) {
      // alert.update: an update to an alert already in effect (facts only); the
      // show runner decides whether it is worth re-announcing.
      if (socket.connected) socket.emit("data:alert.update", payload);
    },
    emitEnd(payload) {
      // alert.end: a warning or watch was cancelled or expired (facts only).
      if (socket.connected) socket.emit("data:alert.end", payload);
    },
    close: () => socket.close(),
  };
}
