import { NextRequest, NextResponse } from "next/server";

const HUB_URL = process.env.HUB_URL || "http://localhost:3002";

/**
 * Thin proxy for Agent Mode commands.
 * Forwards requests to the hub (socket-server.mjs) which owns agent state,
 * auth, rate limiting, idempotency, audit logging, and OBS connections.
 *
 * The Next.js app does NOT hold any agent state. Agent mode, API keys,
 * and OBS credentials live exclusively in the hub.
 */

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const res = await fetch(`${HUB_URL}/agent/status`, {
      headers: {
        authorization: request.headers.get("authorization") || "",
      },
      cache: "no-store",
    });
    const body = await res.json();
    return NextResponse.json(body, { status: res.status });
  } catch {
    return NextResponse.json(
      { error: "Hub unreachable" },
      { status: 502 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const res = await fetch(`${HUB_URL}/agent/command`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: request.headers.get("authorization") || "",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const result = await res.json();
    return NextResponse.json(result, { status: res.status });
  } catch {
    return NextResponse.json(
      { error: "Hub unreachable" },
      { status: 502 }
    );
  }
}
