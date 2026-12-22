// A small obs-websocket v5 client for Node scripts (the standby watchdog),
// independent of the hub: the watchdog must work when the hub is down.
// Node 22+ has a global WebSocket. Auth: SHA-256 challenge (obs-websocket
// protocol, "Creating an authentication string").

import { createHash } from "node:crypto";

const b64sha = (s) => createHash("sha256").update(s).digest("base64");

/** The obs-websocket authentication string for a password, salt and challenge. */
export function obsAuth(password, salt, challenge) {
  return b64sha(b64sha(password + salt) + challenge);
}

export function createObsClient(url, password = "", { WebSocketImpl = globalThis.WebSocket, timeoutMs = 5000 } = {}) {
  let ws = null;
  let ready = false;
  let seq = 0;
  const pending = new Map();

  function connect() {
    return new Promise((resolve, reject) => {
      if (!WebSocketImpl) return reject(new Error("no WebSocket in this Node (needs Node 22+)"));
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        if (err) reject(err);
        else resolve();
      };
      const t = setTimeout(() => {
        done(new Error("OBS connect timeout"));
        try { ws?.close(); } catch {}
      }, timeoutMs);
      ws = new WebSocketImpl(url);
      ws.onerror = () => done(new Error(`cannot reach OBS at ${url}`));
      ws.onclose = () => {
        ready = false;
        for (const p of pending.values()) p.reject(new Error("OBS connection closed"));
        pending.clear();
        done(new Error("OBS connection closed"));
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data)); } catch { return; }
        if (msg.op === 0) {
          const auth = msg.d?.authentication;
          const d = { rpcVersion: 1, eventSubscriptions: 0 };
          if (auth) {
            if (!password) return done(new Error("OBS asks for a password: set OBS_PASSWORD"));
            d.authentication = obsAuth(password, auth.salt, auth.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d }));
        } else if (msg.op === 2) {
          ready = true;
          done();
        } else if (msg.op === 7) {
          const p = pending.get(msg.d?.requestId);
          if (!p) return;
          pending.delete(msg.d.requestId);
          if (msg.d.requestStatus?.result) p.resolve(msg.d.responseData ?? {});
          else p.reject(new Error(msg.d.requestStatus?.comment || `OBS refused ${p.type}`));
        }
      };
    });
  }

  function request(requestType, requestData = {}) {
    if (!ws || !ready) return Promise.reject(new Error("OBS not connected"));
    const requestId = `wd-${++seq}`;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`${requestType} timed out`));
      }, timeoutMs);
      pending.set(requestId, {
        type: requestType,
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }

  return {
    connect,
    request,
    get connected() { return ready; },
    close() { try { ws?.close(); } catch {} ready = false; },
    async programScene() {
      const d = await request("GetCurrentProgramScene");
      return d.currentProgramSceneName ?? d.sceneName ?? null;
    },
    setProgramScene(sceneName) {
      return request("SetCurrentProgramScene", { sceneName });
    },
  };
}
