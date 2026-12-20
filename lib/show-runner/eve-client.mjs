// The show runner's link to one eve agent, over eve's own HTTP session API
// (the eve channel, /eve/v1; see node_modules/eve/docs/channels/eve.mdx and
// docs/concepts/sessions-runs-and-streaming.md):
//
//   POST /eve/v1/session              { message }                 create the show session + first turn
//   POST /eve/v1/session/:id          { message, turnPolicy, idempotencyKey }
//        turnPolicy "steer": joins the running turn at its next safe point
//                            (eve stops pending generation before output, or
//                            applies at the next step boundary)
//        turnPolicy "queue": waits until the running turn ends
//   GET  /eve/v1/session/:id/stream?startIndex=N&follow=false
//        bounded NDJSON read of the recorded events; the runner folds
//        turn.started / turn.settled / delivery.settled / session.ended to know
//        whether the presenter is idle (no open turn, nothing undelivered)
//
// One long-lived session per presenter: the show's conversation. A 409
// session_not_active (the eve dev server restarted, or the session ended)
// starts a new one. `eve dev` admits loopback callers with localDev(); no key
// is sent.

/**
 * @param {{ name: string, url: string, fetch?: typeof fetch, now?: () => number, log?: (m: string) => void, busyMaxMs?: number }} o
 */
export function createEveLink({ name, url, fetch: f = fetch, now = () => Date.now(), log = () => {}, busyMaxMs = 5 * 60_000 }) {
  const base = String(url).replace(/\/$/, "");
  let sessionId = null;
  let cursor = 0;
  /** open turn ids */
  const openTurns = new Set();
  /** deliveryId -> sent at */
  const pending = new Map();
  let lastError = null;

  function resetSession(reason) {
    if (sessionId) log(`[runner] ${name}: show session ${sessionId} ${reason}; the next message starts a new one`);
    sessionId = null;
    cursor = 0;
    openTurns.clear();
    pending.clear();
  }

  async function post(path, body) {
    const res = await f(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  }

  /**
   * Send one message.
   * @param {string} message
   * @param {{ turnPolicy?: "steer" | "queue", idempotencyKey?: string }} [o]
   */
  async function send(message, { turnPolicy = "queue", idempotencyKey } = {}) {
    try {
      if (sessionId) {
        const body = { message, turnPolicy, ...(idempotencyKey ? { idempotencyKey } : {}) };
        const r = await post(`/eve/v1/session/${encodeURIComponent(sessionId)}`, body);
        if (r.status === 409) {
          resetSession(`is not active (${r.body?.code ?? 409})`);
        } else if (r.status >= 200 && r.status < 300 && r.body?.ok !== false) {
          if (r.body?.deliveryId) pending.set(r.body.deliveryId, now());
          lastError = null;
          return { ok: true, sessionId, deliveryId: r.body?.deliveryId ?? null, created: false, turnPolicy };
        } else {
          lastError = `HTTP ${r.status}: ${r.body?.error ?? ""}`;
          return { ok: false, error: lastError, status: r.status };
        }
      }
      // No session yet (or it ended): create one with this message as its first turn.
      const r = await post(`/eve/v1/session`, { message });
      if (r.status >= 200 && r.status < 300 && r.body?.sessionId) {
        sessionId = r.body.sessionId;
        cursor = 0;
        if (r.body.deliveryId) pending.set(r.body.deliveryId, now());
        log(`[runner] ${name}: show session ${sessionId} (watch it: eve remote connect --url ${base} --session ${sessionId})`);
        lastError = null;
        return { ok: true, sessionId, deliveryId: r.body.deliveryId ?? null, created: true, turnPolicy: "new-session" };
      }
      lastError = `HTTP ${r.status}: ${r.body?.error ?? ""}`;
      return { ok: false, error: lastError, status: r.status };
    } catch (e) {
      lastError = `unreachable (${e?.message ?? e})`;
      return { ok: false, error: lastError, status: 0 };
    }
  }

  function fold(fact) {
    const d = fact?.data ?? {};
    switch (fact?.type) {
      case "turn.started":
        if (d.turnId ?? fact.scope?.turnId) openTurns.add(d.turnId ?? fact.scope.turnId);
        break;
      case "turn.settled":
        openTurns.delete(d.turnId ?? fact.scope?.turnId);
        break;
      case "delivery.settled":
        if (d.deliveryId) pending.delete(d.deliveryId);
        break;
      case "session.ended":
        return "ended";
    }
    return null;
  }

  /** Read the events recorded since the last poll (bounded read, never follows). */
  async function poll() {
    if (!sessionId) return { ok: true, idle: true };
    try {
      const res = await f(`${base}/eve/v1/session/${encodeURIComponent(sessionId)}/stream?startIndex=${cursor}&follow=false`);
      if (res.status === 404 || res.status === 409 || res.status === 410) {
        resetSession(`stream answered ${res.status}`);
        return { ok: true, idle: true };
      }
      if (!res.ok) return { ok: false, error: `stream HTTP ${res.status}`, idle: isIdle() };
      const text = await res.text();
      let lines = 0;
      let ended = false;
      for (const raw of text.split("\n")) {
        const line = raw.trim();
        if (!line) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        if (rec.$eve) {
          if (rec.$eve === "stream.ended") ended = true;
          continue; // transport record, not a stored line
        }
        lines++;
        for (const fact of rec.facts ?? []) if (fold(fact) === "ended") ended = true;
      }
      const tail = Number(res.headers.get("x-eve-stream-tail-index"));
      cursor = Number.isFinite(tail) && tail >= cursor - 1 ? tail + 1 : cursor + lines;
      if (ended) resetSession("ended");
      // Never wait forever on a delivery whose settle we missed.
      const t = now();
      for (const [id, at] of pending) if (t - at > busyMaxMs) pending.delete(id);
      return { ok: true, idle: isIdle() };
    } catch (e) {
      return { ok: false, error: `stream unreachable (${e?.message ?? e})`, idle: isIdle() };
    }
  }

  function isIdle() {
    return !sessionId || (openTurns.size === 0 && pending.size === 0);
  }

  return {
    name,
    url: base,
    send,
    poll,
    isIdle,
    sessionId: () => sessionId,
    status: () => ({ name, url: base, sessionId, idle: isIdle(), openTurns: [...openTurns], pending: pending.size, lastError }),
  };
}
