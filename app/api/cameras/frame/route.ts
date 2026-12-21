import { NextRequest, NextResponse } from "next/server";
import { cameraFrame } from "@/lib/cameras/auto.mjs";

/**
 * GET /api/cameras/frame?sourceId=&cameraId=
 * The camera's current frame, fetched on the server from the image URL in its
 * licence-checked source's camera list (never a URL from the caller). Serves
 * nothing (404) for a blocked source, a camera that is not listed, or while
 * camera auto-approval is off.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const sourceId = sp.get("sourceId") ?? "";
  const cameraId = sp.get("cameraId") ?? "";
  try {
    const f = await cameraFrame({ sourceId, cameraId });
    if (!f.ok) return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
    return new NextResponse(Buffer.from(f.bytes), {
      status: 200,
      headers: { "content-type": f.mediaType, "cache-control": "no-store", ...(f.frameTime ? { "x-frame-time": f.frameTime } : {}) },
    });
  } catch {
    return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
}
