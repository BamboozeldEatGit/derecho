import { NextRequest, NextResponse } from "next/server";
import { mkdir, rm, stat, writeFile, readFile } from "fs/promises";
import { createReadStream, existsSync } from "fs";
import { Readable } from "stream";
import { join } from "path";
import { tmpdir } from "os";
import { spawn } from "child_process";
import type { TimelineState } from "@/lib/replay";

interface ExportJob {
  id: string;
  status: "running" | "done" | "error";
  logs: string[];
  frameCount: number;
  totalFrames: number;
  message: string;
  outputPath: string | null;
  tmpDir: string;
  createdAt: number;
  fileName?: string;
  format?: string;
}

const jobs = new Map<string, ExportJob>();

function log(job: ExportJob, message: string) {
  const ts = new Date().toLocaleTimeString();
  job.logs.push(`[${ts}] ${message}`);
}

const WORKER_PATH = join(process.cwd(), "remotion", "render-worker.cjs");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The Remotion bundler pulls in esbuild/webpack which Turbopack cannot
 * compile inside the route graph, so ALL Remotion work happens in a separate
 * Node process. The route spawns it and tails a progress log file.
 */
async function runWorker(job: ExportJob, inputJsonPath: string, outputPath: string, format: string, logPath: string) {
  return new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [WORKER_PATH, inputJsonPath, outputPath, format, logPath], {
      cwd: process.cwd(),
      stdio: "ignore",
    });

    child.on("error", (e: any) => {
      log(job, `Worker failed to start: ${e?.message ?? e}`);
      resolve();
    });

    child.on("exit", () => {
      resolve();
    });
  });
}

async function runExport(job: ExportJob, payload: RenderPayload) {
  const { timeline } = payload;
  const width = payload.width ?? 1920;
  const height = payload.height ?? 1080;
  const isMov = payload.format === "mov";

  try {
    if (!timeline?.tracks?.length) {
      job.status = "error";
      job.message = "No tracks to export";
      log(job, "Error: no tracks to export");
      return;
    }

    const ext = isMov ? "mov" : "mp4";
    job.totalFrames = Math.ceil(timeline.duration * timeline.fps);
    job.frameCount = 0;

    log(job, `Preparing export: ${timeline.tracks.length} overlay(s), ${timeline.duration}s @ ${timeline.fps}fps, ${width}x${height}${isMov ? " (alpha MOV)" : ""}`);

    const inputJsonPath = join(job.tmpDir, "input.json");
    const outputPath = join(job.tmpDir, `replay-export.${ext}`);
    const logPath = join(job.tmpDir, "progress.log");
    await mkdir(job.tmpDir, { recursive: true });

    await writeFile(inputJsonPath, JSON.stringify({ timeline, width, height }), "utf8");

    log(job, "Starting Remotion renderer (bundles once per export)...");

    const workerP = runWorker(job, inputJsonPath, outputPath, payload.format === "mov" ? "mov" : "mp4", logPath);

    // Tail the progress log until the worker finishes.
    let seen: Record<string, boolean> = {};
    let deadline = Date.now() + 10 * 60 * 1000; // 10 min safety cap
    let terminated = false;

    while (Date.now() < deadline) {
      try {
        const raw = await readFile(logPath, "utf8");
        const lines = raw.split("\n");
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || seen[trimmed]) continue;
          seen[trimmed] = true;

          if (trimmed.startsWith("LOG: ")) {
            log(job, trimmed.slice(5));
          } else if (trimmed.startsWith("FRAMES: ")) {
            job.totalFrames = parseInt(trimmed.slice(8), 10) || job.totalFrames;
          } else if (trimmed.startsWith("PROGRESS: ")) {
            const [f, t] = trimmed.slice(10).split("/").map((x) => parseInt(x, 10));
            job.frameCount = Math.max(job.frameCount, f || 0);
            job.totalFrames = t || job.totalFrames;
            const step = Math.max(1, Math.ceil(job.totalFrames / 10));
            if ((f ?? 0) > 0 && (f ?? 0) % step === 0) {
              log(job, `Frame ${f}/${job.totalFrames} rendered`);
            }
          } else if (trimmed.startsWith("DONE: ")) {
            job.outputPath = trimmed.slice(6).split(" ").slice(1).join(" ") || outputPath;
            const size = parseInt(trimmed.slice(6).split(" ")[0], 10);
            if (!isNaN(size)) log(job, `Encoding complete: ${(size / 1048576).toFixed(1)} MB`);
            log(job, "Export finished successfully.");
            job.status = "done";
            job.message = "Export complete";
            terminated = true;
            break;
          } else if (trimmed.startsWith("ERROR: ")) {
            job.status = "error";
            job.message = trimmed.slice(7);
            log(job, `Error: ${trimmed.slice(7)}`);
            terminated = true;
            break;
          }
        }
        if (terminated) break;
      } catch {
        // progress log not written yet — keep polling
      }

      await Promise.race([workerP, sleep(500)]);
      if (job.status === "done" || job.status === "error") break;
    }

    if (job.status === "running") {
      job.status = "error";
      job.message = "Export timed out or worker exited unexpectedly";
      log(job, "Export failed: worker did not finish");
    }

    await Promise.race([workerP, Promise.resolve()]);
  } catch (e: any) {
    job.status = "error";
    job.message = e?.message || "Export failed";
    log(job, `Error: ${e?.message || "Export failed"}`);
  } finally {
    if (job.status === "error") {
      try {
        await rm(job.tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

interface RenderPayload {
  timeline: TimelineState;
  width?: number;
  height?: number;
  name?: string;
  format?: "mp4" | "mov";
  /** legacy field; the Remotion pipeline is frame-deterministic regardless */
  mode?: "screen" | "deterministic";
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as RenderPayload;
    if (!payload?.timeline?.tracks?.length) {
      return NextResponse.json({ error: "No tracks to export" }, { status: 400 });
    }

    const jobId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tmpDir = join(tmpdir(), `vmix-replay-${jobId}`);
    await mkdir(tmpDir, { recursive: true });

    const job: ExportJob = {
      id: jobId,
      status: "running",
      logs: [],
      frameCount: 0,
      totalFrames: 0,
      message: "",
      outputPath: null,
      tmpDir,
      createdAt: Date.now(),
    };
    const safeName =
      String(payload.name ?? "replay")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "replay";
    job.fileName = safeName;
    job.format = payload.format === "mov" ? "mov" : "mp4";
    jobs.set(jobId, job);
    log(job, `Job started: ${jobId}`);
    log(job, `Rendering ${payload.width ?? 1920}x${payload.height ?? 1080} at ${payload.timeline.fps}fps`);

    void runExport(job, payload);

    return NextResponse.json({ jobId });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message || "Failed to start export" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const jobId = url.searchParams.get("jobId");

  if (!jobId) {
    return NextResponse.json({ error: "Missing jobId" }, { status: 400 });
  }

  const job = jobs.get(jobId);
  if (!job) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }

  if (url.searchParams.get("download") === "1") {
    if (job.status !== "done" || !job.outputPath) {
      return NextResponse.json({ error: "Job not ready for download" }, { status: 409 });
    }
    if (!existsSync(job.outputPath)) {
      return NextResponse.json({ error: "Output file missing" }, { status: 404 });
    }

    const st = await stat(job.outputPath);
    const stream = Readable.toWeb(
      createReadStream(job.outputPath)
    ) as unknown as ReadableStream;

    const tmpDir = job.tmpDir;
    Promise.resolve().then(() => {
      jobs.delete(jobId);
      rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    });

    return new NextResponse(stream, {
      headers: {
        "Content-Type": job.format === "mov" ? "video/quicktime" : "video/mp4",
        "Content-Length": String(st.size),
        "Content-Disposition": `attachment; filename="${job.fileName ?? "replay"}.${job.format === "mov" ? "mov" : "mp4"}"`,
      },
    });
  }

  return NextResponse.json({
    jobId,
    status: job.status,
    logs: job.logs,
    frameCount: job.frameCount,
    totalFrames: job.totalFrames,
    message: job.message,
    done: job.status === "done",
    error: job.status === "error" ? job.message : undefined,
  });
}