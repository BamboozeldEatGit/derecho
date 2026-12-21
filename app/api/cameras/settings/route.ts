import { NextRequest, NextResponse } from "next/server";
import { autoState, setAuto } from "@/lib/cameras/auto.mjs";

/**
 * GET  /api/cameras/settings          { enabled, by, envOff, fileAuto }
 * POST /api/cameras/settings { auto }  sets the camera auto-approval switch in
 *   the gitignored agents/camera-scout/data/camera-settings.json. CAMERAS_AUTO=off
 *   in the environment always wins. A POST must come from this app's own page
 *   (same origin) or carry AGENT_ADMIN_KEY as a bearer token.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(autoState(), { headers: { "cache-control": "no-store" } });
}

function allowed(request: NextRequest): boolean {
  const admin = process.env.AGENT_ADMIN_KEY || "";
  const auth = request.headers.get("authorization") ?? "";
  if (admin && auth === `Bearer ${admin}`) return true;
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  if (!allowed(request)) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  let body: { auto?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Body must be JSON" }, { status: 400 });
  }
  if (typeof body.auto !== "boolean") return NextResponse.json({ ok: false, error: "auto must be true or false" }, { status: 400 });
  const st = setAuto(body.auto, { by: "settings page" });
  return NextResponse.json({ ok: true, ...st }, { headers: { "cache-control": "no-store" } });
}
