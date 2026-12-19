import { NextRequest, NextResponse } from "next/server";
import { mkdir, readdir, readFile, writeFile, stat } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const runtime = "nodejs";

const REPLAY_DIR = join(process.cwd(), "user", "replay-projects");

async function ensureDir() {
  await mkdir(REPLAY_DIR, { recursive: true });
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "project"
  );
}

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

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  trackCount: number;
  duration: number;
}

function toMeta(id: string, data: ProjectData): ProjectMeta {
  return {
    id,
    name: data.name ?? id,
    createdAt: data.createdAt ?? "",
    updatedAt: data.updatedAt ?? "",
    trackCount: data.timeline?.tracks?.length ?? 0,
    duration: data.timeline?.duration ?? 0,
  };
}

export async function GET() {
  try {
    await ensureDir();
    const files = (await readdir(REPLAY_DIR)).filter((f) =>
      f.endsWith(".json")
    );
    const projects: ProjectMeta[] = [];
    for (const file of files) {
      try {
        const id = file.replace(/\.json$/, "");
        const data = JSON.parse(await readFile(join(REPLAY_DIR, file), "utf8"));
        const st = await stat(join(REPLAY_DIR, file));
        const meta = toMeta(id, data);
        meta.createdAt = data.createdAt ?? st.birthtime.toISOString();
        meta.updatedAt = data.updatedAt ?? st.mtime.toISOString();
        projects.push(meta);
      } catch {}
    }
    projects.sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
    return NextResponse.json({ projects });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const name = (body.name as string)?.trim();
    if (!name) {
      return NextResponse.json({ error: "Project name is required" }, { status: 400 });
    }
    await ensureDir();

    let id = slugify(name);
    let counter = 2;
    while (existsSync(join(REPLAY_DIR, `${id}.json`))) {
      id = `${slugify(name)}-${counter++}`;
    }

    const now = new Date().toISOString();
    const data: ProjectData = {
      id,
      name,
      version: 1,
      createdAt: now,
      updatedAt: now,
      timeline: { duration: 10, fps: 30, tracks: [] },
    };
    await writeFile(
      join(REPLAY_DIR, `${id}.json`),
      JSON.stringify(data, null, 2)
    );

    return NextResponse.json({ project: toMeta(id, data) });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}