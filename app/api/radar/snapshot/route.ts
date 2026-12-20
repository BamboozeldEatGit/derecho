import { NextRequest, NextResponse } from "next/server";
import { getRadarView } from "@/lib/radar/presets";

/**
 * Server-side proxy for radar snapshot posts from the radar overlay.
 * This route holds AGENT_API_KEY; the browser never sees it. It forwards a
 * radar.snapshot command to the hub with args.view set from the request.
 *
 * Body: { view, meta, image } (image is a data:image/png;base64 URL).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE_CHARS = 12_000_000; // ~9 MB PNG

export async function POST(request: NextRequest) {
  const hubUrl = process.env.RADAR_HUB_URL || process.env.HUB_URL || "http://localhost:3002";
  const agentKey = process.env.AGENT_API_KEY || "";
  if (!agentKey) {
    return NextResponse.json(
      { ok: false, error: "Radar snapshot not configured (AGENT_API_KEY not set on the server)" },
      { status: 503 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Body must be JSON" }, { status: 400 });
  }
  // Accept { view, meta, image } or the hub-style { args: { view, meta, image } }.
  const src = (body.args && typeof body.args === "object" ? body.args : body) as Record<string, unknown>;
  const view = typeof src.view === "string" ? src.view : typeof body.view === "string" ? body.view : "";
  const meta = src.meta;
  const image = src.image;

  if (!view || !getRadarView(view)) {
    return NextResponse.json({ ok: false, error: "Missing or unknown view" }, { status: 400 });
  }
  if (!meta || typeof meta !== "object") {
    return NextResponse.json({ ok: false, error: "Missing meta" }, { status: 400 });
  }
  // Replay mode (`npm run dev:replay` sets RADAR_MODE=replay): only a snapshot of
  // the archived replay radar is passed to the agents, and a replay snapshot is
  // never passed on as live. The browser says which it drew in meta.radarMode.
  const serverMode = (process.env.RADAR_MODE || "").trim().toLowerCase() === "replay" ? "replay" : "live";
  const metaMode = (meta as Record<string, unknown>).radarMode === "replay" ? "replay" : "live";
  if (metaMode !== serverMode) {
    return NextResponse.json(
      { ok: false, error: `Radar is in ${serverMode} mode; refused a ${metaMode} snapshot` },
      { status: 409 },
    );
  }
  if (image != null && (typeof image !== "string" || !image.startsWith("data:image/png;base64,"))) {
    return NextResponse.json({ ok: false, error: "image must be a PNG data URL" }, { status: 400 });
  }
  if (typeof image === "string" && image.length > MAX_IMAGE_CHARS) {
    return NextResponse.json({ ok: false, error: "image too large" }, { status: 413 });
  }

  try {
    const res = await fetch(`${hubUrl}/agent/command`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${agentKey}`,
      },
      body: JSON.stringify({
        command: "radar.snapshot",
        args: { view, meta: { ...(meta as object), view }, image: image ?? null },
      }),
      cache: "no-store",
    });
    const result = await res.json().catch(() => ({ ok: false, error: `hub ${res.status}` }));
    return NextResponse.json(result, { status: res.status });
  } catch {
    return NextResponse.json({ ok: false, error: "Hub unreachable" }, { status: 502 });
  }
}
