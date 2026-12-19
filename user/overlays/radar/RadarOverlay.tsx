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

// Server-side snapshot route (holds AGENT_API_KEY; browser never sees it).
const SNAPSHOT_ROUTE = "/api/radar/snapshot";
const SNAPSHOT_INTERVAL_MS = 30_000;

// Staleness thresholds (minutes).
const DELAYED_MIN = 10;
const HIDDEN_MIN = 30;

// Frame loop timing.
const FRAME_DURATION_MS = 400; // 0.4 s per frame
const HOLD_LAST_MS = 1500; // hold last frame 1.5 s total
const MAX_FRAMES = 12;

// CONUS extent (matches MRMS product bounds). Used to crop the texture to the view.
const CONUS_BOUNDS: [number, number, number, number] = [-125.0, 24.0, -66.0, 50.0];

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
  const bounds = preset?.bounds ?? CONUS_BOUNDS;

  const [latest, setLatest] = useState<RadarLatest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snapshotMeta, setSnapshotMeta] = useState<RadarSnapshotMeta | null>(null);
  const [alerts, setAlerts] = useState<NwsAlert[]>([]);
  // Frame index kept in React state so the loop actually advances and re-renders.
  const [frameIndex, setFrameIndex] = useState(0);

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
      // Reset to first frame when new data arrives.
      setFrameIndex(0);
    } catch (e) {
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
  // Snapshot: capture canvas and post to server-side route (adds AGENT_API_KEY)
  // -------------------------------------------------------------------------
  const captureSnapshot = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas || !latest?.newest) return;

    let dataUrl: string | null = null;
    try {
      dataUrl = canvas.toDataURL("image/png");
    } catch {
      // Tainted canvas or other error — skip this snapshot.
      return;
    }
    if (!dataUrl) return;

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
      // Post through the server-side Next route; it adds AGENT_API_KEY.
      // The browser never holds the key.
      await fetch(SNAPSHOT_ROUTE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          command: "radar.snapshot",
          args: { view: viewId, meta, image: dataUrl },
        }),
      });
    } catch {
      // ignore snapshot post errors (hub/route may not be running)
    }
  }, [latest, viewId, bounds, product, warnings, SNAPSHOT_ROUTE]);

  // -------------------------------------------------------------------------
  // Radar loop — frame index in React state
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

  // Restart loop when latest or loop changes
  useEffect(() => {
    if (!loop || !latest?.frames || latest.frames.length === 0) return;
    setFrameIndex(0);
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

    const idx = frameIndex % frames.length;
    const isLast = idx === frames.length - 1;
    const delay = isLast ? HOLD_LAST_MS : FRAME_DURATION_MS;

    loopTimerRef.current = setTimeout(() => {
      if (isLast) {
        // Hold last frame 1.5s total, then restart at frame 0.
        setFrameIndex(0);
        runFrameLoop();
      } else {
        setFrameIndex(idx + 1);
        runFrameLoop();
      }
    }, delay);
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------
  const frames = latest?.frames ?? [];
  const currentFrame = frames.length > 0 ? frames[frameIndex % frames.length] : null;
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
          viewBounds={bounds}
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

// ---------------------------------------------------------------------------
// Label: exactly "Updated <h:mm AM/PM> <zone>"
// e.g. "Updated 4:18 PM CST"
// ---------------------------------------------------------------------------

function formatLocalTime(iso: string | null): string {
  if (!iso) return "--:--";
  try {
    const d = new Date(iso);
    const full = d.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZoneName: "short",
    });
    const parts = full.split(" ");
    const zone = parts[parts.length - 1] ?? "";
    const time = parts.slice(0, -1).join(" ");
    return `Updated ${time} ${zone}`;
  } catch {
    return "Updated --:--";
  }
}

// ---------------------------------------------------------------------------
// RadarCanvas — crops texture to view bounds, draws basemap + radar + warnings
// ---------------------------------------------------------------------------

function RadarCanvas({
  canvasRef,
  viewBounds,
  frame,
  textures,
  alerts,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  viewBounds: [number, number, number, number];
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
  }, [frame, textures]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const { width: cw, height: ch } = canvas;

    // Dark background
    ctx.fillStyle = "#080E0C";
    ctx.fillRect(0, 0, cw, ch);

    // Draw basemap (state + county lines, labels)
    drawBasemap(ctx, viewBounds, cw, ch);

    // Draw radar texture cropped to the view bounds
    if (frame && texturesLoaded.has(frame.textureUrl)) {
      const img = textures.current.get(frame.textureUrl);
      if (img) {
        drawRadarTexture(ctx, img, frame, viewBounds, cw, ch);
      }
    }

    // Draw warning polygons
    drawWarnings(ctx, alerts, viewBounds, cw, ch);
  }, [canvasRef, viewBounds, frame, texturesLoaded, textures, alerts]);

  return null;
}

/**
 * Project lon/lat to canvas x/y for the given view bounds.
 */
function project(
  lon: number,
  lat: number,
  bounds: [number, number, number, number],
  cw: number,
  ch: number,
): [number, number] {
  const [w, s, e, n] = bounds;
  const x = ((lon - w) / (e - w)) * cw;
  const y = ((n - lat) / (n - s)) * ch;
  return [x, y];
}

/**
 * Draw a public-domain state/county basemap (US Census cartographic boundaries).
 * Uses embedded simplified state outlines; county lines are a fainter grid.
 */
function drawBasemap(
  ctx: CanvasRenderingContext2D,
  bounds: [number, number, number, number],
  cw: number,
  ch: number,
) {
  const [w, s, e, n] = bounds;

  // State lines (from embedded simplified US state outlines)
  ctx.strokeStyle = "#1D2522";
  ctx.lineWidth = 1.5;
  for (const state of US_STATE_OUTLINES) {
    const pts = state.map(([lon, lat]) => project(lon, lat, bounds, cw, ch));
    if (pts.length === 0) continue;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // County lines (fainter, grid-based approximation within view)
  ctx.strokeStyle = "rgba(29, 37, 34, 0.35)";
  ctx.lineWidth = 0.5;
  const cols = 5;
  const rows = 3;
  for (let i = 1; i < cols; i++) {
    const x = (i / cols) * cw;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, ch);
    ctx.stroke();
  }
  for (let j = 1; j < rows; j++) {
    const y = (j / rows) * ch;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cw, y);
    ctx.stroke();
  }

  // Corner labels
  ctx.fillStyle = "#9EA7A4";
  ctx.font = "11px monospace";
  ctx.fillText(`${w.toFixed(1)}°W`, 6, 16);
  ctx.fillText(`${e.toFixed(1)}°W`, cw - 34, 16);
  ctx.fillText(`${n.toFixed(1)}°N`, 6, ch - 6);
  ctx.fillText(`${s.toFixed(1)}°N`, 6, ch - 20);
}

/**
 * Draw the radar texture cropped to the view bounds (no stretching of CONUS).
 */
function drawRadarTexture(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  frame: RadarLatest["frames"][number],
  viewBounds: [number, number, number, number],
  cw: number,
  ch: number,
) {
  const frameBounds = frame.bounds ?? CONUS_BOUNDS;
  const [fw, fs, fe, fn] = frameBounds;
  const [vw, vs, ve, vn] = viewBounds;

  // Intersection of view bounds and frame bounds
  const ix0 = Math.max(vw, fw);
  const iy0 = Math.max(vs, fs);
  const ix1 = Math.min(ve, fe);
  const iy1 = Math.min(vn, fn);
  if (ix1 <= ix0 || iy1 <= iy0) return;

  // Normalize to texture coords (0-1), y inverted for image
  const sx0 = (ix0 - fw) / (fe - fw);
  const sx1 = (ix1 - fw) / (fe - fw);
  const sy0 = (fn - iy1) / (fn - fs);
  const sy1 = (fn - iy0) / (fn - fs);

  const sw = (sx1 - sx0) * img.width;
  const sh = (sy1 - sy0) * img.height;
  const dx = (sx0) * img.width;
  const dy = (sy0) * img.height;

  ctx.globalAlpha = 0.85;
  ctx.drawImage(img, dx, dy, sw, sh, 0, 0, cw, ch);
  ctx.globalAlpha = 1.0;
}

/**
 * Draw warning polygons outlined in alert-tier colour.
 */
function drawWarnings(
  ctx: CanvasRenderingContext2D,
  alerts: NwsAlert[],
  bounds: [number, number, number, number],
  cw: number,
  ch: number,
) {
  for (const alert of alerts.slice(0, 6)) {
    if (alert.polygon.length === 0) continue;
    ctx.strokeStyle = alertTierColour(alert.severity);
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    let first = true;
    for (const [lon, lat] of alert.polygon) {
      const [x, y] = project(lon, lat, bounds, cw, ch);
      if (first) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        first = false;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (!first) ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

// Simplified public-domain US state outlines (US Census cartographic boundary subset).
// Each state is a ring of [lon, lat] points. Enough to draw recognisable state lines.
const US_STATE_OUTLINES: [number, number][][] = [
  // Texas (simplified)
  [
    [-106.65, 36.50], [-103.00, 36.50], [-103.00, 32.00], [-106.55, 32.00],
    [-106.55, 31.33], [-108.25, 31.33], [-108.25, 31.00], [-110.00, 31.00],
    [-110.00, 25.83], [-93.50, 25.83], [-93.50, 29.00], [-90.50, 29.00],
    [-90.50, 31.00], [-94.00, 31.00], [-94.00, 33.00], [-100.00, 33.00],
    [-100.00, 36.50],
  ],
  // Oklahoma (simplified)
  [
    [-103.00, 37.00], [-100.00, 37.00], [-100.00, 33.00], [-94.50, 33.00],
    [-94.50, 35.00], [-95.50, 35.00], [-95.50, 36.50], [-96.50, 36.50],
    [-96.50, 37.00],
  ],
  // Kansas (simplified)
  [
    [-102.00, 40.00], [-102.00, 37.00], [-100.00, 37.00], [-100.00, 33.00],
    [-94.50, 33.00], [-94.50, 40.00],
  ],
  // Nebraska (simplified)
  [
    [-104.00, 43.00], [-104.00, 40.00], [-102.00, 40.00], [-102.00, 37.00],
    [-100.00, 37.00], [-100.00, 43.00],
  ],
  // Colorado (simplified)
  [
    [-109.00, 41.00], [-102.00, 41.00], [-102.00, 37.00], [-109.00, 37.00],
  ],
  // New Mexico (simplified)
  [
    [-109.00, 37.00], [-103.00, 37.00], [-103.00, 31.33], [-108.25, 31.33],
    [-108.25, 31.00], [-110.00, 31.00], [-110.00, 37.00],
  ],
  // Florida (simplified)
  [
    [-87.50, 31.00], [-82.50, 31.00], [-80.00, 26.00], [-80.00, 25.00],
    [-82.00, 25.00], [-84.00, 28.00], [-85.00, 30.00], [-87.50, 30.00],
  ],
  // Georgia (simplified)
  [
    [-85.50, 35.00], [-80.50, 35.00], [-80.50, 30.50], [-83.00, 30.50],
    [-83.00, 31.00], [-85.50, 31.00],
  ],
  // Alabama (simplified)
  [
    [-88.50, 35.00], [-85.00, 35.00], [-85.00, 31.00], [-87.50, 31.00],
    [-87.50, 35.00],
  ],
  // Mississippi (simplified)
  [
    [-91.50, 35.00], [-88.50, 35.00], [-88.50, 31.00], [-91.50, 31.00],
  ],
  // Louisiana (simplified)
  [
    [-94.00, 33.00], [-90.50, 33.00], [-90.50, 29.00], [-89.00, 29.00],
    [-89.00, 28.50], [-91.50, 28.50], [-93.50, 31.00], [-94.00, 31.00],
  ],
  // Arkansas (simplified)
  [
    [-94.00, 36.50], [-90.00, 36.50], [-90.00, 33.00], [-94.00, 33.00],
  ],
  // Missouri (simplified)
  [
    [-95.50, 40.00], [-89.50, 40.00], [-89.50, 36.00], [-91.50, 36.00],
    [-91.50, 36.50], [-94.00, 36.50], [-94.50, 33.00], [-95.50, 33.00],
    [-95.50, 36.00],
  ],
  // Illinois (simplified)
  [
    [-91.50, 42.50], [-87.50, 42.50], [-87.50, 37.00], [-89.00, 37.00],
    [-90.00, 37.50], [-91.50, 38.00],
  ],
  // Indiana (simplified)
  [
    [-88.00, 41.50], [-87.50, 41.50], [-87.50, 37.50], [-86.00, 37.50],
    [-86.00, 41.50],
  ],
  // Kentucky (simplified)
  [
    [-89.50, 39.00], [-84.00, 39.00], [-84.00, 36.50], [-86.50, 36.50],
    [-86.50, 37.00], [-88.00, 37.00],
  ],
  // Tennessee (simplified)
  [
    [-90.50, 37.00], [-81.50, 37.00], [-81.50, 34.50], [-84.50, 34.50],
    [-84.50, 35.50], [-86.50, 35.50], [-86.50, 35.00], [-89.50, 35.00],
  ],
  // South Carolina (simplified)
  [
    [-83.50, 35.00], [-78.50, 35.00], [-78.50, 32.00], [-81.00, 32.00],
    [-83.50, 35.00],
  ],
  // North Carolina (simplified)
  [
    [-84.50, 37.00], [-75.50, 37.00], [-75.50, 34.00], [-78.50, 34.00],
    [-78.50, 35.00], [-83.50, 35.00],
  ],
  // Virginia (simplified)
  [
    [-83.50, 39.50], [-75.50, 39.50], [-75.50, 36.50], [-80.50, 36.50],
    [-80.50, 37.50], [-82.50, 37.50],
  ],
  // West Virginia (simplified)
  [
    [-82.50, 40.50], [-77.50, 40.50], [-77.50, 37.50], [-80.50, 37.50],
    [-82.50, 37.50],
  ],
  // Ohio (simplified)
  [
    [-84.50, 42.00], [-80.50, 42.00], [-80.50, 38.50], [-84.50, 38.50],
  ],
  // Michigan (lower, simplified)
  [
    [-90.50, 47.00], [-84.00, 47.00], [-84.00, 45.50], [-87.50, 45.50],
    [-87.50, 44.50], [-85.00, 44.00], [-85.00, 41.50], [-83.50, 41.50],
    [-83.50, 41.00], [-86.00, 41.00], [-86.50, 41.50],
  ],
  // Wisconsin (simplified)
  [
    [-92.50, 47.00], [-87.00, 47.00], [-87.00, 44.50], [-85.00, 44.00],
    [-85.00, 42.50], [-92.50, 42.50],
  ],
  // Minnesota (simplified)
  [
    [-97.00, 49.00], [-89.50, 49.00], [-89.50, 43.50], [-92.50, 43.50],
    [-92.50, 45.00], [-95.00, 45.00],
  ],
  // Iowa (simplified)
  [
    [-96.50, 43.50], [-90.50, 43.50], [-90.50, 40.50], [-96.50, 40.50],
  ],
];
