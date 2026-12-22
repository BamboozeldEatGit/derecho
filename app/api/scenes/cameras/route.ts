import { NextRequest, NextResponse } from "next/server";
import { multicamDecision, MULTICAM_MAX_FEEDS } from "@/lib/scenes/multicam.mjs";
import { liveFeedsNear } from "@/lib/scenes/multicam-server.mjs";
import { hubCommand, hubUrlFromEnv } from "@/lib/show-runner/hub-command.mjs";

/** The hub's camera cut queue (best effort, 1.5 s): those cameras are shown first. */
async function queuedCameras(): Promise<{ sourceId: string; cameraId: string }[]> {
  if (!process.env.AGENT_API_KEY) return [];
  try {
    const r = await Promise.race([
      hubCommand({ url: hubUrlFromEnv(process.env), key: process.env.AGENT_API_KEY, command: "cameras.queue" }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    const entries = (r && r.ok && Array.isArray(r.body?.entries) ? r.body.entries : []) as { sourceId?: unknown; cameraId?: unknown }[];
    return entries.filter((e) => typeof e.sourceId === "string" && e.cameraId != null).map((e) => ({ sourceId: String(e.sourceId), cameraId: String(e.cameraId) }));
  } catch {
    return [];
  }
}

/**
 * POST /api/scenes/cameras { rings, limit, mode, warningCount }
 * Live approved public cameras near a warning polygon, for Split View panel B
 * (limit 1) and Multi-Cam (limit 4). Every camera passes the camera overlay's
 * own server check (licence verdict, terms re-check, kill switch, fresh frame);
 * the credit comes from the cache. Never in a replay.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const headers = { "cache-control": "no-store" };
  let body: { rings?: unknown; limit?: unknown; mode?: unknown; warningCount?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    // empty body: no polygon, no cameras
  }
  const serverReplay = (process.env.RADAR_MODE || "").toLowerCase() === "replay";
  const mode = body.mode === "replay" || serverReplay ? "replay" : "live";
  const warningCount = Number(body.warningCount) || 0;
  if (mode === "replay") {
    return NextResponse.json({ ok: true, feeds: [], decision: multicamDecision({ mode, warningCount }) }, { headers });
  }
  const limit = Math.min(Math.max(Number(body.limit) || MULTICAM_MAX_FEEDS, 1), MULTICAM_MAX_FEEDS);
  const rings = Array.isArray(body.rings) ? (body.rings as [number, number][][]) : null;
  const r = await liveFeedsNear({ rings, limit, preferred: await queuedCameras() });
  const decision = multicamDecision({ feeds: r.feeds, mode, autoEnabled: r.autoEnabled, warningCount, error: r.error });
  return NextResponse.json({ ok: true, feeds: r.feeds, decision }, { headers });
}
