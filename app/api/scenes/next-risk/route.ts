import { NextResponse } from "next/server";
import { liveOutlookUrl, parseCategorical, nextRiskDay } from "@/lib/scenes/outlook.mjs";
import { weatherClient, TTL } from "@/lib/weather/http.mjs";

/**
 * GET /api/scenes/next-risk
 * The next day with an SPC Slight risk or higher in the Day 2 and Day 3
 * categorical outlooks (Quiet Weather's card). Live only: in a replay the card
 * is not shown (409), since SPC's archive is not read for Days 2-3 here.
 * status "unknown" when an outlook could not be read: the card draws nothing.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "cache-control": "no-store" };
  if ((process.env.RADAR_MODE || "").toLowerCase() === "replay") {
    return NextResponse.json({ ok: false, status: "unknown", error: "Replay rehearsal: today's SPC outlooks are not shown." }, { status: 409, headers });
  }
  const client = weatherClient();
  const read = async (day: number) => {
    try {
      const r = await client.getJson(liveOutlookUrl(day), { ttlMs: TTL.medium });
      return parseCategorical(r.data);
    } catch {
      return null;
    }
  };
  const [day2, day3] = await Promise.all([read(2), read(3)]);
  const timeZone = process.env.ALERT_TIMEZONE || "America/Chicago";
  const result = nextRiskDay({ day2, day3 }, { timeZone });
  return NextResponse.json({ ok: true, timeZone, sources: [liveOutlookUrl(2), liveOutlookUrl(3)], ...result }, { headers });
}
