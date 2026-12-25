import { NextRequest, NextResponse } from "next/server";
import { spcMesoscaleDiscussions } from "@/lib/weather/spc.mjs";
import { weatherClient } from "@/lib/weather/http.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get("mode") === "replay" || (process.env.RADAR_MODE || "").toLowerCase() === "replay" ? "replay" : "live";
  if (mode === "replay") return NextResponse.json({ ok: true, mode, discussions: [], source: "SPC replay archive unavailable for this clock; live MDs suppressed." }, { headers: { "cache-control": "no-store" } });
  try {
    const result = await spcMesoscaleDiscussions({}, { client: weatherClient() });
    return NextResponse.json({ ...result, mode }, { headers: { "cache-control": "no-store" } });
  } catch (e) { return NextResponse.json({ ok: false, mode, discussions: [], error: (e as Error).message }, { status: 502, headers: { "cache-control": "no-store" } }); }
}
