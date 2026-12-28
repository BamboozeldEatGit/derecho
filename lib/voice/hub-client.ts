// Hub client for the presenter speak tool. Reads the hub URL and AGENT_API_KEY
// from env; never logs the key.

const HUB_URL = process.env.RADAR_HUB_URL || process.env.HUB_URL || "http://localhost:3002";

export interface SpeakResult {
  ok: boolean;
  status: number;
  id?: string;
  error?: string;
  mode?: string;
  position?: number;
  onAir?: string | null;
}

export async function speakOnAir(speaker: "cheif" | "gale", text: string, priority: "normal" | "urgent", visual: unknown = { same: true }): Promise<SpeakResult> {
  const key = process.env.AGENT_API_KEY || "";
  if (!key) return { ok: false, status: 503, error: "Voice is not configured (AGENT_API_KEY not set)" };
  try {
    const res = await fetch(`${HUB_URL}/agent/command`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ command: "voice.speak", args: { speaker, text, priority, visual } }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      ok: res.ok && body.ok === true,
      status: res.status,
      ...(typeof body.id === "string" ? { id: body.id } : {}),
      ...(typeof body.error === "string" ? { error: body.error } : {}),
      ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
      ...(typeof body.position === "number" ? { position: body.position } : {}),
      ...("onAir" in body ? { onAir: (body.onAir as string | null) ?? null } : {}),
    };
  } catch {
    return { ok: false, status: 502, error: "Hub unreachable" };
  }
}
