"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Download,
  Loader2,
  Play,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TimelineState } from "@/lib/replay";

type ExportStatus = "idle" | "running" | "done" | "error";

interface ReplayExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  timeline: TimelineState;
  name?: string;
}

interface ExportLogPoll {
  status?: "running" | "done" | "error";
  logs?: string[];
  frameCount?: number;
  totalFrames?: number;
  message?: string;
  done?: boolean;
  error?: string;
}

export default function ReplayExportDialog({
  open,
  onOpenChange,
  timeline,
  name,
}: ReplayExportDialogProps) {
  const [status, setStatus] = useState<ExportStatus>("idle");
  const [jobId, setJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [frameCount, setFrameCount] = useState(0);
  const [totalFrames, setTotalFrames] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<"mp4" | "mov">("mp4");
  const [renderStarted, setRenderStarted] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setStatus("idle");
      setJobId(null);
      setLogs([]);
      setFrameCount(0);
      setTotalFrames(0);
      setError(null);
      setRenderStarted(false);
    }
  }, [open]);

  useEffect(() => {
    if (logRef.current)
      logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  const trackCount = timeline.tracks.length;

  const startExport = useCallback(async () => {
    if (trackCount === 0) return;
    setStatus("running");
    setError(null);
    setLogs(["Initializing export..."]);

    try {
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timeline,
          width: 1920,
          height: 1080,
          name: name?.trim() || "replay",
          format,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.jobId) {
        throw new Error(data.error || "Failed to start export");
      }
      setJobId(data.jobId);
      setLogs((l) => [...l, `Job started: ${data.jobId}`]);
    } catch (e: any) {
      setStatus("error");
      setError(e?.message || "Failed to start export");
      setLogs((l) => [...l, `Error: ${e?.message || "Failed to start export"}`]);
    }
  }, [timeline, trackCount, name]);

  const poll = useCallback(async () => {
    if (!jobId) return;
    try {
      const res = await fetch(`/api/export?jobId=${encodeURIComponent(jobId)}`);
      const data: ExportLogPoll = await res.json();
      if (!res.ok) {
        setStatus("error");
        setError(data.error || "Export job not found");
        return;
      }
      if (data.logs?.length) setLogs(data.logs);
      if (typeof data.frameCount === "number") setFrameCount(data.frameCount);
      if (typeof data.totalFrames === "number") setTotalFrames(data.totalFrames);
      // Show the live frame screenshot once rendering actually begins (after
      // the final init/prep log: "Rendering N frame(s) at Xfps...").
      setRenderStarted(
        (started) =>
          started ||
          (typeof data.frameCount === "number" && data.frameCount > 0) ||
          (data.logs?.some((l) => /Rendering\s+\d+\s+frame/i.test(l)) ?? false)
      );
      if (data.done) {
        setStatus("done");
      } else if (data.error) {
        setStatus("error");
        setError(data.error);
      }
    } catch {
      // transient network errors — keep polling
    }
  }, [jobId]);

  useEffect(() => {
    if (status !== "running" || !jobId) return;
    const id = window.setInterval(poll, 500);
    return () => window.clearInterval(id);
  }, [status, jobId, poll]);

  const downloadHref =
    status === "done" && jobId
      ? `/api/export?jobId=${encodeURIComponent(jobId)}&download=1`
      : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="w-[70vw] max-w-none sm:max-w-none h-[70vh] max-h-[70vh] flex flex-col gap-0 p-0 overflow-hidden bg-zinc-900 text-zinc-100"
      >
        <DialogHeader className="px-5 pt-4 pb-3 shrink-0 border-b border-zinc-800">
          <DialogTitle className="flex items-center gap-2">
            <Clapperboard className="size-4 text-blue-400" />
            Export Replay
          </DialogTitle>
          <DialogDescription className="text-zinc-400">
            Renders the timeline to a video file using your browser + ffmpeg.
            MP4 (H.264) plays on Windows by default; choose MOV for a
            transparent ProRes 4444 file with an alpha channel.
          </DialogDescription>
        </DialogHeader>

        {/* Summary row */}
        <div className="px-5 py-3 shrink-0 grid grid-cols-4 gap-3 text-[11px] items-start">
          <div>
            <div className="text-zinc-500">Format</div>
            <div className="mt-1.5 flex gap-1">
              <button
                type="button"
                onClick={() => setFormat("mp4")}
                className={
                  format === "mp4"
                    ? "h-6 px-2.5 rounded-md text-[11px] font-medium bg-blue-600 text-white"
                    : "h-6 px-2.5 rounded-md text-[11px] font-medium border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
                }
              >
                MP4 · H.264
              </button>
              <button
                type="button"
                onClick={() => setFormat("mov")}
                className={
                  format === "mov"
                    ? "h-6 px-2.5 rounded-md text-[11px] font-medium bg-blue-600 text-white"
                    : "h-6 px-2.5 rounded-md text-[11px] font-medium border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
                }
              >
                MOV · ProRes
                <span className="ml-1 text-emerald-400">α</span>
              </button>
            </div>
            <div className="text-zinc-500 mt-1.5">
              {format === "mp4"
                ? "Plays in Windows default"
                : "With alpha channel"}
            </div>
          </div>
          <div>
            <div className="text-zinc-500">Resolution</div>
            <div className="text-zinc-200 mt-0.5">1920 × 1080</div>
          </div>
          <div>
            <div className="text-zinc-500">Timeline</div>
            <div className="text-zinc-200 mt-0.5">
              {timeline.duration}s @ {timeline.fps}fps
            </div>
          </div>
          <div>
            <div className="text-zinc-500">Overlays</div>
            <div className="text-zinc-200 mt-0.5">{trackCount} · {Math.ceil(timeline.duration * timeline.fps)} frames</div>
          </div>
        </div>

        {/* Progress display — live screenshot of the currently rendered frame */}
        <div className="flex-1 min-h-0 px-5 pb-3">
          {status === "running" ? (
            <div className="h-full rounded-lg bg-black border border-zinc-800 flex flex-col items-center justify-center overflow-hidden select-text p-3">
              <div className="flex items-center gap-2 text-zinc-400 text-[11px] uppercase tracking-widest mb-2 shrink-0">
                <Loader2 className="size-3.5 animate-spin text-blue-400" />
                Rendering · Frame{" "}
                <span className="font-mono text-white">{frameCount}</span>
                <span className="font-mono text-zinc-500">
                  / {totalFrames || "…"}
                </span>
              </div>
              <div className="relative flex-1 min-h-0 w-full overflow-hidden rounded flex items-center justify-center">
                {jobId && (
                  <img
                    src={`/api/export?jobId=${encodeURIComponent(
                      jobId
                    )}&preview=1&v=${frameCount}`}
                    alt={`Current frame ${frameCount}`}
                    className="max-w-full max-h-full object-contain"
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                    onLoad={(e) => {
                      e.currentTarget.style.display = "";
                    }}
                  />
                )}
              </div>
              <div className="w-full max-w-md mt-2 shrink-0 h-1 bg-zinc-800 rounded overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all"
                  style={{
                    width: totalFrames
                      ? `${Math.min(100, (frameCount / totalFrames) * 100)}%`
                      : "4%",
                  }}
                />
              </div>
            </div>
          ) : (
            <div
              ref={logRef}
              className="h-full overflow-y-auto rounded-lg bg-black border border-zinc-800 p-3 font-mono text-[11px] leading-relaxed text-zinc-300 select-text"
            >
              {logs.length === 0 && (
                <span className="text-zinc-600">
                  Press "Start Export" to begin. Detailed progress will appear
                  here.
                </span>
              )}
              {logs.map((line, i) => (
                <div
                  key={i}
                  className={
                    line.includes("Error")
                      ? "text-red-400"
                      : line.includes("complete") ||
                          line.includes("successfully") ||
                          line.includes("Encoding complete")
                        ? "text-emerald-400"
                        : line.includes("failed")
                          ? "text-amber-400"
                          : "text-zinc-300"
                  }
                >
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer with progress + actions */}
        <div className="shrink-0 border-t border-zinc-800 px-5 py-3 flex items-center gap-3 bg-zinc-900/60 rounded-b-xl">
          {status === "running" && (
            <div className="flex-1 flex items-center gap-2 text-[11px] text-zinc-400">
              <Loader2 className="size-3.5 animate-spin text-blue-400" />
              <span className="font-mono">
                Frame {frameCount}/{totalFrames || "…"}
              </span>
            </div>
          )}
          {status === "error" && (
            <div className="flex-1 flex items-center gap-2 text-[11px] text-red-400">
              <AlertTriangle className="size-3.5" />
              {error || "Export failed"}
            </div>
          )}
          {status === "done" && (
            <div className="flex-1 flex items-center gap-2 text-[11px] text-emerald-400">
              <CheckCircle2 className="size-3.5" />
              Export complete — ready to download.
            </div>
          )}
          <div className="flex items-center gap-2">
            {status === "idle" && (
              <Button
                size="sm"
                disabled={trackCount === 0}
                onClick={startExport}
                className="bg-blue-600 text-white hover:bg-blue-500 text-xs h-7 px-3"
              >
                <Play className="size-3 mr-1" /> Start Export
              </Button>
            )}
            {status === "running" && (
              <Button
                size="sm"
                disabled
                className="text-xs h-7 px-3 opacity-60"
              >
                <Loader2 className="size-3 animate-spin mr-1" /> Rendering…
              </Button>
            )}
            {downloadHref && (
              <a
                href={downloadHref}
                className="inline-flex items-center text-xs h-7 px-3 rounded-md bg-emerald-600 text-white hover:bg-emerald-500 font-medium"
              >
                <Download className="size-3.5 mr-1" /> Download .mov
              </a>
            )}
            <Button
              size="sm"
              variant="outline"
              className="text-xs h-7 px-3 bg-zinc-800 text-zinc-200 border-zinc-700 hover:bg-zinc-700 hover:text-white"
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}