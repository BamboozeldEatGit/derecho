// Hub access for the show runner and the presenter overlay tools.
//
// - hubCommand() (hub-command.mjs): one Agent Mode command over HTTP.
// - connectRunnerHub(): the runner's socket.io links. The /agent namespace
//   (AGENT_API_KEY) delivers agent.event (alert.new, alert.update,
//   voice.onAir) and agent:status (frozen). The operator namespace answers
//   voice:get-status once at connect so the runner knows who is on air even
//   while Agent Mode is off; that socket is closed straight after.

import { io } from "socket.io-client";

export { hubCommand, hubUrlFromEnv } from "./hub-command.mjs";

/**
 * @param {{ url: string, key: string, onEvent: (e: any) => void, onStatus?: (s: any) => void, onOnAir?: (speaker: string | null) => void, onConnect?: () => void, log?: (m: string) => void }} o
 */
export function connectRunnerHub({ url, key, onEvent, onStatus = () => {}, onOnAir = () => {}, onConnect = () => {}, log = () => {} }) {
  const base = String(url).replace(/\/$/, "");
  const agent = io(`${base}/agent`, {
    auth: { token: key },
    transports: ["websocket"],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  });
  let warned = false;

  function readOnAir() {
    const ui = io(base, { transports: ["websocket"], reconnection: false, timeout: 5000 });
    const done = () => {
      try {
        ui.close();
      } catch {}
    };
    ui.on("connect", () => {
      ui.emit("voice:get-status", (s) => {
        if (s && "onAir" in s) onOnAir(s.onAir ?? null);
        done();
      });
    });
    ui.on("connect_error", done);
    setTimeout(done, 6000);
  }

  agent.on("connect", () => {
    warned = false;
    log(`[runner] connected to hub ${base}/agent`);
    agent.emit("agent:get-status");
    readOnAir();
    try {
      onConnect();
    } catch {}
  });
  agent.on("connect_error", (e) => {
    if (!warned) log(`[runner] hub not reachable at ${base} (${e?.message ?? e}); retrying`);
    warned = true;
  });
  agent.on("agent:status", (s) => onStatus(s));
  agent.on("agent.event", (e) => {
    if (e?.type === "voice.onAir") onOnAir(e.speaker ?? null);
    onEvent(e);
  });
  return {
    close: () => agent.close(),
    connected: () => agent.connected,
  };
}
