// One Agent Mode command over HTTP (POST /agent/command), the same route the
// speak and radar tools use. Shared by the show runner and the presenter
// overlay tools. Never logs a key. No socket.io here, so tool bundles stay small.

export function hubUrlFromEnv(env = process.env) {
  return env.SHOW_RUNNER_HUB_URL || env.HUB_URL || env.RADAR_HUB_URL || `http://localhost:${env.SOCKET_PORT || 3002}`;
}

/**
 * @param {{ url: string, key: string | null | undefined, command: string, args?: any, idempotencyKey?: string, fetch?: typeof fetch }} o
 * @returns {Promise<{ ok: boolean, status: number, body: any }>}
 */
export async function hubCommand({ url, key, command, args, idempotencyKey, fetch: f = fetch }) {
  if (!key) return { ok: false, status: 503, body: { ok: false, error: "Hub key not set (AGENT_API_KEY)" } };
  try {
    const res = await f(`${String(url).replace(/\/$/, "")}/agent/command`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ command, args: args ?? {}, ...(idempotencyKey ? { idempotencyKey } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok && body?.ok !== false, status: res.status, body };
  } catch {
    return { ok: false, status: 502, body: { ok: false, error: "Hub unreachable" } };
  }
}
