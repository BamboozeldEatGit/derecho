import { NextRequest, NextResponse } from "next/server";
import { readFile, writeFile, stat } from "fs/promises";
import { join } from "path";

export const runtime = "nodejs";

const REPLAY_DIR = join(process.cwd(), "user", "replay-projects");

interface ProjectData {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  timeline: {
    duration: number;
    fps: number;
    tracks: unknown[];
  };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const raw = await readFile(join(REPLAY_DIR, `${id}.json`), "utf8");
    const data = JSON.parse(raw) as ProjectData;
    return NextResponse.json({
      id: data.id ?? id,
      name: data.name,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
      timeline: data.timeline,
    });
  } catch {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const existingRaw = await readFile(join(REPLAY_DIR, `${id}.json`), "utf8");
    const existing = JSON.parse(existingRaw) as ProjectData;
    const body = await request.json().catch(() => ({}));
    const timeline = body.timeline ?? existing.timeline;
    const next: ProjectData = {
      ...existing,
      id,
      updatedAt: new Date().toISOString(),
      timeline,
    };
    await writeFile(
      join(REPLAY_DIR, `${id}.json`),
      JSON.stringify(next, null, 2)
    );
    return NextResponse.json({
      ok: true,
      updatedAt: next.updatedAt,
      id,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message || "Failed to save project" },
      { status: 404 }
    );
  }
}