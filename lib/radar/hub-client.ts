// Shared hub client for Derecho radar agent tools.
// Used by view_radar (meteorologists) and radar_status (presenters).
// Reads the hub URL and AGENT_API_KEY from env. Never logs the key.

const HUB_URL = process.env.RADAR_HUB_URL || "http://localhost:3002";
const AGENT_API_KEY = process.env.AGENT_API_KEY || "";

// Radar snapshot metadata (matches the hub's radar.snapshot/radar.status shapes).
export interface RadarSnapshotMeta {
  view: string;
  bounds: [number, number, number, number];
  product: string;
  newestValidTimeUtc: string | null;
  ageSeconds: number | null;
  stale: boolean;
  hidden: boolean;
  warningsShown: boolean;
  warningsMode?: "live" | "replay" | null;
  warningsStale?: boolean;
  frameCount: number;
  radarMode?: "live" | "replay"; // replay: archived radar on the replay clock, never live
  replayClockUtc?: string | null; // replay time the frames were picked for (replay only)
  capturedAt: string;
}

export interface RadarStatusResult {
  ok: boolean;
  view: string;
  meta: RadarSnapshotMeta;
}

export interface RadarSnapshotResult {
  ok: boolean;
  view: string;
  meta: RadarSnapshotMeta;
  imageUrl: string;
}

function authHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${AGENT_API_KEY}`,
    "Content-Type": "application/json",
  };
}

// Never log the key.
function redactKey(key: string): string {
  if (!key) return "";
  return key.slice(0, 4) + "…" + key.slice(-4);
}

async function hubJson<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${HUB_URL}${path}`, {
    method: body ? "POST" : "GET",
    headers: authHeaders(),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`hub ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

/** Call radar.status on the hub. Returns metadata only. */
export async function radarStatus(view: string): Promise<RadarStatusResult> {
  if (process.env.NODE_ENV !== "test" && !AGENT_API_KEY) {
    throw new Error("AGENT_API_KEY is not set");
  }
  // eslint-disable-next-line no-console
  console.debug("[radar hub client] radar.status view=", view, "key=", redactKey(AGENT_API_KEY));
  return hubJson<RadarStatusResult>(`/agent/command`, {
    command: "radar.status",
    args: { view },
  });
}

/**
 * Read the latest radar snapshot for a view: metadata from radar.status plus
 * the hub URL of its PNG (GET /agent/radar/snapshot/:view, agent key required).
 * Read-only: radar.snapshot is the overlay's write command and is never sent here.
 */
export async function radarSnapshot(view: string): Promise<RadarSnapshotResult> {
  const status = await radarStatus(view);
  return { ...status, imageUrl: snapshotImageUrl(view) };
}

/** Fetch the snapshot PNG bytes from the hub with the agent key. */
export async function fetchSnapshotPng(view: string): Promise<Uint8Array> {
  const res = await fetch(snapshotImageUrl(view), {
    headers: { Authorization: `Bearer ${AGENT_API_KEY}` },
  });
  if (!res.ok) throw new Error(`hub ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!type.startsWith("image/png")) throw new Error(`hub returned ${type || "no content type"}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Base URL for snapshot images served by the hub. */
export function snapshotImageUrl(view: string): string {
  return `${HUB_URL}/agent/radar/snapshot/${encodeURIComponent(view)}`;
}

/** Check whether AGENT_API_KEY is configured (without revealing it). */
export function isHubConfigured(): boolean {
  return Boolean(AGENT_API_KEY);
}
