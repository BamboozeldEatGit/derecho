"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { RadarOverlayProps, DEFAULT_RADAR_OVERLAY_PROPS, RadarLatest, RadarSnapshotMeta, NwsAlert, alertTierColour } from "./types";
import { getRadarView, DEFAULT_RADAR_VIEW, RADAR_VIEW_IDS } from "@/lib/radar/presets";
import { store } from "@/lib/store";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Ingester HTTP endpoint (localhost only, bound by the ingester).
const RADAR_INGESTER_PORT = process.env.NEXT_PUBLIC_RADAR_PORT || "8077";
const RADAR_BASE_URL = `http://localhost:${RADAR_INGESTER_PORT}`;
const RADAR_LATEST_URL = `${RADAR_BASE_URL}/radar/latest.json`;

// Hub agent API for snapshot posting.
const HUB_API_URL = typeof window !== "undefined" ? window.location.origin : "";
const HUB_AGENT_URL = `${HUB_API_URL}/api/agent`;
const SNAPSHOT_INTERVAL_MS = 30_000;

// Staleness thresholds (minutes).
const DELAYED_MIN = 10;
const HIDDEN_MIN = 30;

// Frame loop timing.
const FRAME_DURATION_MS = 400; // 0.4 s per frame
const HOLD_LAST_MS = 1500; // hold last frame 1.5 s
const MAX_FRAMES = 12;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RadarOverlay({
  view = DEFAULT_RADAR_OVERLAY_PROPS.view,
  loop = DEFAULT_RADAR_OVERLAY_PROPS.loop,
  warnings = DEFAULT_RADAR_OVERLAY_PROPS.warnings,
  product = DEFAULT_RADAR_OVERLAY_PROPS.product,
}: Partial<RadarOverlayProps> & { view?: RadarOverlayProps["view"] }) {
  const viewId = view ?? DEFAULT_RADAR_OVERLAY_PROPS.view;
  const preset = getRadarView(viewId);
  const bounds = preset?.bounds ?? RADAR_VIEWS_FALLBACK[0].bounds;

  const [latest, setLatest] = useState<RadarLatest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snapshotMeta, setSnapshotMeta] = useState<RadarSnapshotMeta | null>(null);
  const [alerts, setAlerts] = useState<NwsAlert[]>([]);

  const frameIndexRef = useRef(0);
  const loopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const texturesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const alertsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // -------------------------------------------------------------------------
  // Fetch radar latest from ingester
  // -------------------------------------------------------------------------
  const fetchLatest = useCallback(async () => {
    try {
      const res = await fetch(RADAR_LATEST_URL, { cache: "no-store" });
      if (!res.ok) {
        setError(`ingester ${res.status}`);
        return;
      }
      const data: RadarLatest = await res.json();
      setLatest(data);
      setError(null);
    } catch (e) {
      // Ingester may not be running in dev; that's OK — show blank radar.
      setError(e instanceof Error ? e.message : "ingester unavailable");
    }
  }, []);

  // -------------------------------------------------------------------------
  // Fetch NWS active alerts (for warning polygons)
  // -------------------------------------------------------------------------
  const fetchAlerts = useCallback(async () => {
    if (!warnings) return;
    try {
      const res = await fetch("https://api.weather.gov/alerts/active?status=actual", {
        headers: { "User-Agent": "Derecho Radar Engine (contact: derecho@example.com)" },
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const features = data.features ?? [];
      const parsed: NwsAlert[] = features.map((f: any) => {
        const props = f.properties ?? {};
        const geometry = f.geometry ?? {};
        const polygons = geometry.coordinates ?? [];
        const rings: [number, number][] = [];
        for (const ring of polygons) {
          for (const coord of ring) {
            rings.push([coord[0], coord[1]]);
          }
        }
        return {
          id: props.id ?? "",
          event: props.event ?? "",
          severity: props.severity ?? "Unknown",
          certainty: props.certainty ?? "",
          urgency: props.urgency ?? "",
          polygon: rings,
          expires: props.expires ?? null,
        };
      });
      setAlerts(parsed);
    } catch {
      // ignore alert fetch errors
    }
  }, [warnings]);

  // -------------------------------------------------------------------------
  // Snapshot: capture canvas and post to hub
  // -------------------------------------------------------------------------
  const captureSnapshot = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas || !latest?.newest) return;

    const dataUrl = canvas.toDataURL("image/png");
    const newest = latest.newest;

    const meta: RadarSnapshotMeta = {
      view: viewId,
      bounds,
      product,
      newestValidTimeUtc: newest.validTimeUtc,
      ageSeconds: newest.ageSeconds,
      stale: newest.ageSeconds != null && newest.ageSeconds > DELAYED_MIN * 60,
      hidden: newest.ageSeconds != null && newest.ageSeconds > HIDDEN_MIN * 60,
      warningsShown: warnings,
      frameCount: latest.frames.length,
      capturedAt: new Date().toISOString(),
    };
    setSnapshotMeta(meta);

    try {
      await fetch(`${HUB_AGENT_URL}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          command: "radar.snapshot",
          args: { meta, image: dataUrl },
        }),
      });
    } catch {
      // ignore snapshot post errors (hub may not be running)
    }
  }, [latest, viewId, bounds, product, warnings]);

  // -------------------------------------------------------------------------
  // Radar loop
  // -------------------------------------------------------------------------
  useEffect(() => {
    fetchLatest();
    fetchAlerts();

    const latestInterval = setInterval(fetchLatest, 15_000);
    const alertsInterval = setInterval(fetchAlerts, 60_000);
    snapshotTimerRef.current = setInterval(captureSnapshot, SNAPSHOT_INTERVAL_MS);

    // Initial snapshot after mount
    setTimeout(captureSnapshot, 1000);

    return () => {
      clearInterval(latestInterval);
      clearInterval(alertsInterval);
      if (snapshotTimerRef.current) clearInterval(snapshotTimerRef.current);
      if (loopTimerRef.current) clearTimeout(loopTimerRef.current);
    };
  }, [fetchLatest, fetchAlerts, captureSnapshot]);

  // Restart loop when latest changes
  useEffect(() => {
    if (!loop || !latest?.frames || latest.frames.length === 0) return;
    frameIndexRef.current = 0;
    runFrameLoop();
  }, [latest, loop]);

  // Re-capture snapshot when view changes
  useEffect(() => {
    captureSnapshot();
  }, [viewId, captureSnapshot]);

  function runFrameLoop() {
    if (loopTimerRef.current) clearTimeout(loopTimerRef.current);
    if (!latest?.frames) return;
    const frames = latest.frames;
    if (frames.length === 0) return;

    const idx = frameIndexRef.current;
    const isLast = idx === frames.length - 1;
    const delay = isLast ? HOLD_LAST_MS : FRAME_DURATION_MS;

    loopTimerRef.current = setTimeout(() => {
      if (isLast) {
        // Hold last frame, then restart
        loopTimerRef.current = setTimeout(() => {
          frameIndexRef.current = 0;
          runFrameLoop();
        }, HOLD_LAST_MS);
      } else {
        frameIndexRef.current = (idx + 1) % frames.length;
        runFrameLoop();
      }
    }, delay);
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------
  const currentFrame = latest?.frames?.[frameIndexRef.current % (latest.frames.length || 1)];
  const newest = latest?.newest;
  const ageSeconds = newest?.ageSeconds;
  const hidden = ageSeconds != null && ageSeconds > HIDDEN_MIN * 60;
  const delayed = ageSeconds != null && ageSeconds > DELAYED_MIN * 60;

  return (
    <div
      className="absolute inset-0 overflow-hidden"
      style={{ background: "#080E0C", zIndex: 0 }}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0"
        width={1920}
        height={1080}
        style={{ width: "100%", height: "100%", display: "block" }}
      />
      {!hidden && currentFrame && (
        <RadarCanvas
          canvasRef={canvasRef}
          bounds={bounds}
          frame={currentFrame}
          textures={texturesRef}
          alerts={warnings ? alerts : []}
        />
      )}
      <div className="absolute bottom-4 left-4 text-[14px] font-mono text-white/90 backdrop-blur-sm backdrop-filter bg-black/40 px-2 py-1 rounded">
        {hidden
          ? "Radar hidden — no data for over 30 minutes"
          : delayed
            ? `Radar delayed — newest frame ${Math.round(ageSeconds! / 60)} min old`
            : `Updated ${formatLocalTime(newest?.validTimeUtc ?? null)}`}
      </div>
      {error && !hidden && (
        <div className="absolute top-4 left-4 text-[12px] text-orange-300 bg-black/60 px-2 py-1 rounded border border-orange-500/40">
          Radar: {error}
        </div>
      )}
    </div>
  );
}

// Fallback bounds if preset lookup fails (should not happen).
const RADAR_VIEWS_FALLBACK = [
  { id: "national", bounds: [-125.0, 24.0, -66.0, 50.0] as [number, number, number, number] },
];

function formatLocalTime(iso: string | null): string {
  if (!iso) return "--:--";
  try {
    const d = new Date(iso);
    const tz = d.toLocaleString(undefined, { timeZoneName: "short" }).split(/,\s*/);
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) + " " + (tz.pop() ?? "");
  } catch {
    return "--:--";
  }
}

// ---------------------------------------------------------------------------
// RadarCanvas — WebGL/canvas renderer
// ---------------------------------------------------------------------------

function RadarCanvas({
  canvasRef,
  bounds,
  frame,
  textures,
  alerts,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  bounds: [number, number, number, number];
  frame: RadarLatest["frames"][number];
  textures: React.MutableRefObject<Map<string, HTMLImageElement>>;
  alerts: NwsAlert[];
}) {
  const [texturesLoaded, setTexturesLoaded] = useState<Set<string>>(new Set());

  // Load the frame texture
  useEffect(() => {
    if (!frame) return;
    const url = frame.textureUrl;
    if (textures.current.has(url)) {
      setTexturesLoaded((prev) => new Set([...prev, url]));
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      textures.current.set(url, img);
      setTexturesLoaded((prev) => new Set([...prev, url]));
    };
    img.onerror = () => {
      // ignore individual texture load failures
    };
    img.src = url;
    return () => {
      // keep texture in map for reuse
    };
  }, [frame, textures]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    // Draw dark background
    ctx.fillStyle = "#080E0C";
    ctx.fillRect(0, 0, 1920, 1080);

    // Draw map boundaries (simplified: state outline rect for the view bounds)
    // In production this would use US Census cartographic boundary GeoJSON.
    drawMapBounds(ctx, bounds);

    // Draw radar texture if loaded
    if (frame && texturesLoaded.has(frame.textureUrl)) {
      const img = textures.current.get(frame.textureUrl);
      if (img) {
        // Stretch texture to fill the frame (map bounds cover full view)
        ctx.globalAlpha = 0.85;
        ctx.drawImage(img, 0, 0, 1920, 1080);
        ctx.globalAlpha = 1.0;
      }
    }

    // Draw warning polygons (simplified: draw alert boxes near center)
    // Real implementation would project lat/lon to canvas coords.
    drawWarnings(ctx, alerts);

    ctx.restore?.();
  }, [canvasRef, bounds, frame, texturesLoaded, textures, alerts]);

  return null;
}

function drawMapBounds(ctx: CanvasRenderingContext2D, bounds: [number, number, number, number]) {
  const [w, s, e, n] = bounds;
  const [wMin, wMax] = [-125, -66];
  const [sMin, sMax] = [24, 50];

  // Normalize bounds to [0,1] across the CONUS extent
  const x0 = ((w - wMin) / (wMax - wMin)) * 1920;
  const x1 = ((e - wMin) / (wMax - wMin)) * 1920;
  const y0 = ((sMax - n) / (sMax - sMin)) * 1080;
  const y1 = ((sMax - s) / (sMax - sMin)) * 1080;

  // State lines
  ctx.strokeStyle = "#1D2522";
  ctx.lineWidth = 1;
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

  // County lines (fainter grid)
  ctx.strokeStyle = "rgba(29, 37, 34, 0.5)";
  ctx.lineWidth = 0.5;
  const cols = 6;
  const rows = 4;
  for (let i = 1; i < cols; i++) {
    const x = x0 + (x1 - x0) * (i / cols);
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y1);
    ctx.stroke();
  }
  for (let j = 1; j < rows; j++) {
    const y = y0 + (y1 - y0) * (j / rows);
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
  }

  // Labels (corners)
  ctx.fillStyle = "#9EA7A4";
  ctx.font = "11px monospace";
  ctx.fillText(`${w.toFixed(1)}°W`, x0 + 4, y0 - 6);
  ctx.fillText(`${e.toFixed(1)}°W`, x1 - 24, y0 - 6);
  ctx.fillText(`${n.toFixed(1)}°N`, x0 + 4, y1 + 16);
  ctx.fillText(`${s.toFixed(1)}°N`, x0 + 4, y1 - 4);
}

function drawWarnings(ctx: CanvasRenderingContext2D, alerts: NwsAlert[]) {
  for (const alert of alerts.slice(0, 6)) {
    ctx.strokeStyle = alertTierColour(alert.severity);
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    // Draw a marker near center-left for each alert (simplified projection)
    const cx = 120;
    const cy = 120 + alerts.indexOf(alert) * 26;
    ctx.beginPath();
    ctx.moveTo(cx - 8, cy);
    ctx.lineTo(cx + 8, cy);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - 8);
    ctx.lineTo(cx, cy + 8);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "12px monospace";
    ctx.fillText(`${alert.event}`, cx + 12, cy + 4);
  }
}
