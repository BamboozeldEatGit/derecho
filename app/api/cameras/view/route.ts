import { NextRequest, NextResponse } from "next/server";
import { cameraView } from "@/lib/cameras/auto.mjs";

/**
 * GET /api/cameras/view?sourceId=&cameraId=
 * What the `camera` overlay may draw, decided here on the server: the kill
 * switch, a terms re-check (hourly per source), the licence rule, the camera
 * in its source's list, and a live probe of its frame. The credit line and the
 * place come from the licence check, never from the presenter. A blocked
 * camera answers { ok: false, show: false } and nothing to draw.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const sourceId = sp.get("sourceId") ?? "";
  const cameraId = sp.get("cameraId") ?? "";
  try {
    const v = await cameraView({ sourceId, cameraId });
    return NextResponse.json(v, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ ok: false, show: false, reasons: [(e as Error).message] }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
