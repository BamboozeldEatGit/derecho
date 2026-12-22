import { NextResponse } from "next/server";

/** GET /api/health: the app answers (the standby watchdog, scripts/standby-watchdog.mjs). */
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
