// Clients for the presenter overlay tools and the meteorologists'
// brief_presenter tool. Read the hub URL, the runner URL and AGENT_API_KEY
// from env; never log the key.

import { hubCommand } from "./hub-command.mjs";

const HUB_URL = process.env.RADAR_HUB_URL || process.env.HUB_URL || "http://localhost:3002";
const RUNNER_URL = process.env.SHOW_RUNNER_URL || `http://127.0.0.1:${process.env.SHOW_RUNNER_PORT || 3003}`;

export type HubCommand = (command: string, args?: unknown, idempotencyKey?: string) => Promise<{ ok: boolean; status: number; body: Record<string, unknown> }>;

/** Agent Mode commands with the agent key (never the admin key). */
export const agentHubCommand: HubCommand = (command, args, idempotencyKey) =>
  hubCommand({ url: HUB_URL, key: process.env.AGENT_API_KEY || "", command, args, idempotencyKey });

export interface BriefResult {
  ok: boolean;
  status: number;
  delivery?: "sent" | "queued";
  target?: string;
  position?: number;
  expiresInSeconds?: number;
  handoff?: unknown;
  error?: string;
  /** The briefing's cue ref at the hub (the presenter shows it with visual {"brief": ref}). */
  cueRef?: string;
}

/** Send a briefing to the show runner (POST /brief). */
export async function sendBrief(body: {
  from: "cheif-meteorologist" | "gale-meteorologist";
  presenter: "cheif" | "gale";
  text: string;
  priority: "urgent" | "queued";
  warning?: boolean;
  alertIds?: string[];
  /** What viewers see while the presenter reads it (lib/broadcast/visual.mjs); required from the meteorologists. */
  visual?: unknown;
}): Promise<BriefResult> {
  const key = process.env.AGENT_API_KEY || "";
  if (!key) return { ok: false, status: 503, error: "Briefings are not configured (AGENT_API_KEY not set)" };
  try {
    const res = await fetch(`${RUNNER_URL}/brief`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ...(json as object), ok: res.ok && json.ok === true, status: res.status } as BriefResult;
  } catch {
    return { ok: false, status: 502, error: "Show runner unreachable (is npm run dev running?)" };
  }
}
