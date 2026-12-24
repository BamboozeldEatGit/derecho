import { NextRequest, NextResponse } from "next/server";
import { outlookSource, parseCategorical } from "@/lib/scenes/outlook.mjs";
import { weatherClient, TTL } from "@/lib/weather/http.mjs";

/**
 * GET /api/scenes/outlook?day=1|2|3&mode=live|replay&at=<ISO replay clock>
 * An SPC categorical convective outlook (Day 1 by default) for the Outlook
 * scene, from SPC's official GeoJSON (live), or SPC's archive for the replay
 * time (replay; never live). Answers what SPC published, parsed; nothing is
 * filled in when it fails.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const serverReplay = (process.env.RADAR_MODE || "").toLowerCase() === "replay";
  const mode = sp.get("mode") === "replay" || serverReplay ? "replay" : "live";
  const at = sp.get("at") ? Date.parse(sp.get("at") as string) : NaN;
  const day = Number(sp.get("day") || 1);
  const headers = { "cache-control": "no-store" };
  if (![1, 2, 3].includes(day)) return NextResponse.json({ ok: false, mode, day, error: "day is 1, 2 or 3" }, { status: 400, headers });
  const src = outlookSource({ mode, replayClockMs: at, day });
  if (!src) return NextResponse.json({ ok: false, mode, day, error: "No replay clock yet: no outlook is shown (a replay never falls back to live)." }, { status: 409, headers });
  let lastError = "no outlook";
  for (const url of src.urls) {
    try {
      const r = await weatherClient().getJson(url, { ttlMs: TTL.medium });
      const parsed = parseCategorical(r.data);
      return NextResponse.json({ ok: true, mode, day, source: url, fetchedAt: r.fetchedAt ?? null, ...parsed }, { headers });
    } catch (e) {
      lastError = (e as Error).message;
    }
  }
  return NextResponse.json({ ok: false, mode, day, source: src.url, error: lastError }, { status: 502, headers });
}
