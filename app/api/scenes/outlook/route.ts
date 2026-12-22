import { NextRequest, NextResponse } from "next/server";
import { outlookSource, parseCategorical } from "@/lib/scenes/outlook.mjs";
import { weatherClient, TTL } from "@/lib/weather/http.mjs";

/**
 * GET /api/scenes/outlook?mode=live|replay&at=<ISO replay clock>
 * The SPC Day 1 categorical outlook for the Outlook scene, from SPC's official
 * GeoJSON (live), or SPC's archive for the replay time (replay; never live).
 * Answers what SPC published, parsed; nothing is filled in when it fails.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const serverReplay = (process.env.RADAR_MODE || "").toLowerCase() === "replay";
  const mode = sp.get("mode") === "replay" || serverReplay ? "replay" : "live";
  const at = sp.get("at") ? Date.parse(sp.get("at") as string) : NaN;
  const src = outlookSource({ mode, replayClockMs: at });
  const headers = { "cache-control": "no-store" };
  if (!src) return NextResponse.json({ ok: false, mode, error: "No replay clock yet: no outlook is shown (a replay never falls back to live)." }, { status: 409, headers });
  try {
    const r = await weatherClient().getJson(src.url, { ttlMs: TTL.medium });
    const parsed = parseCategorical(r.data);
    return NextResponse.json({ ok: true, mode, source: src.url, fetchedAt: r.fetchedAt ?? null, ...parsed }, { headers });
  } catch (e) {
    return NextResponse.json({ ok: false, mode, source: src.url, error: (e as Error).message }, { status: 502, headers });
  }
}
