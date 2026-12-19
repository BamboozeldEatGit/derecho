import { NextRequest, NextResponse } from "next/server";

const HUB_URL = process.env.HUB_URL || "http://localhost:3002";
const AGENT_API_KEY = process.env.AGENT_API_KEY || "";

/**
 * Server-side proxy for radar snapshot posts.
 * The Next.js route holds AGENT_API_KEY; the browser never sees it.
 * Forwards a radar.snapshot command to the hub with the server-side key.
 */

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!AGENT_API_KEY) {
    return NextResponse.json(
      { error: "Radar snapshot not configured (AGENT_API_KEY not set)" },
      { status: 500 },
    );
  }

  try {
    const body = await request.json();
    const { view, meta, image } = body;

    if (!view || typeof view !== "string") {
      return NextResponse.json({ error: "Missing view" }, { status: 400 });
    }

    const res = await fetch(`${HUB_URL}/agent/command`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AGENT_API_KEY}`,
      },
      body: JSON.stringify({
        command: "radar.snapshot",
        args: { view, meta, image },
      }),
      cache: "no-store",
    });

    const result = await res.json();
    return NextResponse.json(result, { status: res.status });
  } catch {
    return NextResponse.json({ error: "Hub unreachable" }, { status: 502 });
  }
}
