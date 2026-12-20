"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { MultiLineString } from "geojson";
import { mesh } from "topojson-client";
import {
  RadarOverlayProps,
  DEFAULT_RADAR_OVERLAY_PROPS,
  RadarLatest,
  RadarFrameInfo,
  RadarSnapshotMeta,
  NwsAlert,
  alertTierColour,
} from "./types";
import { getRadarView } from "@/lib/radar/presets";
import { RADAR_PALETTE } from "@/lib/radar/palette";
import { formatUpdatedLabel, frameAgeSeconds, radarStaleness } from "@/lib/radar/label.mjs";
import { loopFrames, loopStep } from "@/lib/radar/loop.mjs";
import { radarWarnings, drawOrder, STALE_ALPHA } from "@/lib/radar/warnings.mjs";
import { radarMode, replayClockMs, radarFramesUrl, acceptReplayFrames, REPLAY_POLL_MS } from "@/lib/radar/replay.mjs";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Ingester HTTP endpoint (published on 127.0.0.1 only by `npm run radar:ingest`).
const RADAR_INGESTER_PORT = process.env.NEXT_PUBLIC_RADAR_PORT || "8077";
const RADAR_BASE_URL = `http://localhost:${RADAR_INGESTER_PORT}`;
// Replay mode (`npm run dev:replay`): archived frames on the alert sync's
// replay clock, never live ones (lib/radar/replay.mjs, docs/RADAR.md).
const RADAR_MODE = radarMode(process.env.NEXT_PUBLIC_RADAR_MODE);

// Server-side snapshot route (it holds AGENT_API_KEY; the browser never does).
const SNAPSHOT_ROUTE = "/api/radar/snapshot";
const SNAPSHOT_INTERVAL_MS = 30_000;
const LATEST_POLL_MS = 15_000;

const CANVAS_W = 1920;
const CANVAS_H = 1080;
const CONUS_BOUNDS: [number, number, number, number] = [-125.0, 24.0, -66.0, 50.0];

type Bounds = [number, number, number, number];

// ---------------------------------------------------------------------------
// Basemap: US Census cartographic boundaries (public domain) via us-atlas,
// loaded once on the client.
// ---------------------------------------------------------------------------

interface Basemap {
  states: MultiLineString;
  counties: MultiLineString;
  nation: MultiLineString;
}

let basemapPromise: Promise<Basemap> | null = null;

function loadBasemap(): Promise<Basemap> {
  if (!basemapPromise) {
    basemapPromise = import("us-atlas/counties-10m.json").then((mod) => {
      const topo = ((mod as { default?: unknown }).default ?? mod) as unknown as Topology<{
        counties: GeometryCollection;
        states: GeometryCollection;
        nation: GeometryCollection;
      }>;
      const stateOf = (id: unknown) => String(id ?? "").slice(0, 2);
      return {
        nation: mesh(topo, topo.objects.nation),
        states: mesh(topo, topo.objects.states, (a, b) => a !== b),
        counties: mesh(
          topo,
          topo.objects.counties,
          (a, b) => a !== b && stateOf(a.id) === stateOf(b.id),
        ),
      };
    });
    basemapPromise.catch(() => {
      basemapPromise = null;
    });
  }
  return basemapPromise;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RadarOverlay({
  view = DEFAULT_RADAR_OVERLAY_PROPS.view,
  loop = DEFAULT_RADAR_OVERLAY_PROPS.loop,
  warnings = DEFAULT_RADAR_OVERLAY_PROPS.warnings,
  product = DEFAULT_RADAR_OVERLAY_PROPS.product,
}: Partial<RadarOverlayProps>) {
  const viewId = view ?? DEFAULT_RADAR_OVERLAY_PROPS.view;
  const preset = getRadarView(viewId);
  const bounds: Bounds = preset?.bounds ?? CONUS_BOUNDS;
  const timeZone = preset?.timeZone ?? "America/Chicago";

  const [latest, setLatest] = useState<RadarLatest | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Warning polygons come from the alert sync (hub data:update), like every
  // other data overlay: replay alerts in a replay, the sync's live alerts live.
  // The browser never asks the NWS API itself.
  const { data: alertData, receivedAt } = useOverlayData();
  const alertNow = useNow(5_000);
  const warningLayer = useMemo(
    () => radarWarnings(alertData, receivedAt, alertNow) as { state: "unknown" | "stale" | "ok"; mode: "live" | "replay" | null; alerts: NwsAlert[] },
    [alertData, receivedAt, alertNow],
  );
  const alerts = warningLayer.alerts;
  const warningsStale = warningLayer.state === "stale";
  const [basemap, setBasemap] = useState<Basemap | null>(null);
  // Frame index lives in React state so each step re-renders the canvas.
  const [frameIndex, setFrameIndex] = useState(0);
  const [loadedCount, setLoadedCount] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // The clock frames are aged against: the wall clock live, the sync's replay
  // clock in replay (null until the replay's data arrives).
  const ageClockMs = RADAR_MODE === "replay" ? replayClockMs(alertData, receivedAt, nowMs) : nowMs;
  const clockSrc = useRef({ alertData, receivedAt });
  useEffect(() => {
    clockSrc.current = { alertData, receivedAt };
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const texturesRef = useRef<Map<string, HTMLImageElement>>(new Map());

  // Frames to play: newest 12, oldest first. Never interpolated.
  const frames = useMemo(() => loopFrames(latest?.frames ?? []) as RadarFrameInfo[], [latest]);
  const frameKey = frames.map((f) => f.textureUrl).join("|");
  const newest = frames.length > 0 ? frames[frames.length - 1] : null;

  // Age from the GRIB valid time, recomputed every few seconds.
  const ageSeconds = ageClockMs == null ? null : frameAgeSeconds(newest?.validTimeUtc ?? null, ageClockMs);
  const staleness = radarStaleness(ageSeconds);
  const hidden = staleness === "hidden";
  const delayed = staleness === "delayed";
  const label = hidden ? null : formatUpdatedLabel(newest?.validTimeUtc ?? null, timeZone);

  // Without the loop, show the newest frame.
  const shownIndex = loop ? Math.min(frameIndex, Math.max(0, frames.length - 1)) : frames.length - 1;
  const currentFrame = frames.length > 0 && shownIndex >= 0 ? frames[shownIndex] : null;

  // -------------------------------------------------------------------------
  // Data: ingester frames (live latest.json, or the archived frames at the
  // replay clock), NWS alerts, basemap, clock
  // -------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const replay = RADAR_MODE === "replay";
    const fetchLatest = async () => {
      const clock = replay ? replayClockMs(clockSrc.current.alertData, clockSrc.current.receivedAt, Date.now()) : null;
      const framesUrl = radarFramesUrl(RADAR_BASE_URL, RADAR_MODE, clock);
      if (!framesUrl) {
        // Replay with no replay clock yet: ask for nothing, show nothing.
        if (!cancelled) {
          setLatest(null);
          setError("waiting for the replay clock");
        }
        return;
      }
      try {
        const res = await fetch(framesUrl, { cache: "no-store" });
        if (replay) {
          const body = await res.json().catch(() => null);
          const checked = res.ok ? acceptReplayFrames(body, clock) : { ok: false as const, error: body?.error || `ingester ${res.status}` };
          if (cancelled) return;
          if (checked.ok) {
            setLatest(checked.latest as RadarLatest);
            setError(null);
          } else {
            // No archived frame for this replay time: the unavailable state, never live radar.
            setLatest(null);
            setError(checked.error);
          }
          return;
        }
        if (!res.ok) throw new Error(`ingester ${res.status}`);
        const data: RadarLatest = await res.json();
        if (!cancelled) {
          setLatest(data);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) {
          if (replay) setLatest(null);
          setError(e instanceof Error ? e.message : "ingester unavailable");
        }
      }
    };
    fetchLatest();
    const id = setInterval(fetchLatest, replay ? REPLAY_POLL_MS : LATEST_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadBasemap()
      .then((b) => !cancelled && setBasemap(b))
      .catch(() => !cancelled && setError("basemap unavailable"));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

  // -------------------------------------------------------------------------
  // Textures: preload every frame in the window, drop ones that left it
  // -------------------------------------------------------------------------
  useEffect(() => {
    const cache = texturesRef.current;
    const wanted = new Set(frames.map((f) => f.textureUrl));
    for (const url of [...cache.keys()]) if (!wanted.has(url)) cache.delete(url);
    for (const f of frames) {
      if (cache.has(f.textureUrl)) continue;
      const img = new Image();
      img.crossOrigin = "anonymous"; // the ingester sends CORS headers, so the canvas stays readable
      img.onload = () => setLoadedCount((n) => n + 1);
      img.src = `${RADAR_BASE_URL}${f.textureUrl}`;
      cache.set(f.textureUrl, img);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey]);

  // -------------------------------------------------------------------------
  // Loop: 0.4 s per frame, last frame held 1.5 s in total, then back to the first
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!loop || frames.length === 0) return;
    const idx = Math.min(frameIndex, frames.length - 1);
    const { delayMs, next } = loopStep(idx, frames.length);
    const id = setTimeout(() => setFrameIndex(next), delayMs);
    return () => clearTimeout(id);
  }, [loop, frameIndex, frames.length]);

  // -------------------------------------------------------------------------
  // Draw: background, radar cropped to the view, county + state lines, warnings
  // -------------------------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const cw = canvas.width;
    const ch = canvas.height;

    ctx.globalAlpha = 1;
    ctx.fillStyle = RADAR_PALETTE.background;
    ctx.fillRect(0, 0, cw, ch);

    if (!hidden && currentFrame) {
      const img = texturesRef.current.get(currentFrame.textureUrl);
      if (img && img.complete && img.naturalWidth > 0) {
        drawRadarTexture(ctx, img, currentFrame.bounds ?? null, bounds, cw, ch);
      }
    }
    if (basemap) drawBasemap(ctx, basemap, bounds, cw, ch);
    if (!hidden && warnings) drawWarnings(ctx, alerts, bounds, cw, ch, warningsStale);
  }, [currentFrame, bounds, basemap, alerts, warnings, warningsStale, hidden, loadedCount]);

  // -------------------------------------------------------------------------
  // Snapshot every 30 s (and on view change) through the server-side route.
  // A ref holds the latest values so the interval never goes stale.
  // -------------------------------------------------------------------------
  const warningsMode = warningLayer.mode;
  const warningsState = warningLayer.state;
  const snapRef = useRef({ viewId, bounds, product, warnings, warningsMode, warningsState, newest, ageSeconds, hidden, delayed, count: frames.length, ageClockMs });
  useEffect(() => {
    snapRef.current = { viewId, bounds, product, warnings, warningsMode, warningsState, newest, ageSeconds, hidden, delayed, count: frames.length, ageClockMs };
  });

  useEffect(() => {
    const capture = async () => {
      const s = snapRef.current;
      const canvas = canvasRef.current;
      if (!canvas) return;
      let image: string;
      try {
        image = canvas.toDataURL("image/png");
      } catch {
        return; // tainted canvas: skip this snapshot rather than crash the overlay
      }
      const meta: RadarSnapshotMeta = {
        view: s.viewId,
        bounds: s.bounds,
        product: s.product,
        newestValidTimeUtc: s.newest?.validTimeUtc ?? null,
        ageSeconds: s.ageSeconds,
        stale: s.delayed || s.hidden,
        hidden: s.hidden,
        warningsShown: s.warnings && !s.hidden && s.warningsState !== "unknown",
        warningsMode: s.warningsMode,
        warningsStale: s.warningsState === "stale",
        frameCount: s.count,
        radarMode: RADAR_MODE,
        replayClockUtc: RADAR_MODE === "replay" && s.ageClockMs != null ? new Date(s.ageClockMs).toISOString() : null,
        capturedAt: new Date().toISOString(),
      };
      try {
        await fetch(SNAPSHOT_ROUTE, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ view: s.viewId, meta, image }),
        });
      } catch {
        // hub or app route not running: try again next interval
      }
    };
    const first = setTimeout(capture, 2_000);
    const id = setInterval(capture, SNAPSHOT_INTERVAL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [viewId]);

  return (
    <div className="absolute inset-0 overflow-hidden" style={{ background: RADAR_PALETTE.background, zIndex: 0 }}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0"
        width={CANVAS_W}
        height={CANVAS_H}
        style={{ width: "100%", height: "100%", display: "block" }}
      />
      {label && (
        <div className="absolute bottom-4 left-4 flex items-center gap-2 text-[14px] font-mono">
          <span className="px-2 py-1 rounded bg-black/40" style={{ color: RADAR_PALETTE.labels }}>
            {label}
          </span>
          {delayed && (
            <span className="px-2 py-1 rounded bg-black/60" style={{ color: RADAR_PALETTE.labels }}>
              Delayed
            </span>
          )}
        </div>
      )}
      {error && !hidden && (
        <div className="absolute top-4 left-4 text-[12px] px-2 py-1 rounded bg-black/60" style={{ color: RADAR_PALETTE.labels }}>
          Radar: {error}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Drawing helpers (plain lon/lat projection over the view bounds)
// ---------------------------------------------------------------------------

function project(lon: number, lat: number, b: Bounds, cw: number, ch: number): [number, number] {
  const [w, s, e, n] = b;
  return [((lon - w) / (e - w)) * cw, ((n - lat) / (n - s)) * ch];
}

/** Draw only the part of the CONUS texture inside the view bounds. */
function drawRadarTexture(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  frameBounds: Bounds | null,
  view: Bounds,
  cw: number,
  ch: number,
) {
  if (!frameBounds) return; // without the frame's own bounds we can't place it truthfully
  const [fw, fs, fe, fn] = frameBounds;
  const [vw, vs, ve, vn] = view;
  const x0 = Math.max(vw, fw);
  const x1 = Math.min(ve, fe);
  const y0 = Math.max(vs, fs);
  const y1 = Math.min(vn, fn);
  if (x1 <= x0 || y1 <= y0) return;

  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const sx = ((x0 - fw) / (fe - fw)) * iw;
  const sy = ((fn - y1) / (fn - fs)) * ih;
  const sw = ((x1 - x0) / (fe - fw)) * iw;
  const sh = ((y1 - y0) / (fn - fs)) * ih;
  const [dx, dy] = project(x0, y1, view, cw, ch);
  const [dx1, dy1] = project(x1, y0, view, cw, ch);

  ctx.imageSmoothingEnabled = false; // keep palette steps exact
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dx1 - dx, dy1 - dy);
  ctx.imageSmoothingEnabled = true;
}

function strokeLines(
  ctx: CanvasRenderingContext2D,
  lines: MultiLineString,
  view: Bounds,
  cw: number,
  ch: number,
) {
  const [w, s, e, n] = view;
  const padLon = (e - w) * 0.05;
  const padLat = (n - s) * 0.05;
  ctx.beginPath();
  for (const line of lines.coordinates) {
    let pen = false;
    for (const [lon, lat] of line) {
      const inside = lon >= w - padLon && lon <= e + padLon && lat >= s - padLat && lat <= n + padLat;
      if (!inside) {
        pen = false;
        continue;
      }
      const [x, y] = project(lon, lat, view, cw, ch);
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    }
  }
  ctx.stroke();
}

function drawBasemap(ctx: CanvasRenderingContext2D, map: Basemap, view: Bounds, cw: number, ch: number) {
  const span = view[2] - view[0];
  // County lines only once zoomed in past the national view.
  if (span < 30) {
    ctx.strokeStyle = RADAR_PALETTE.countyLines;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 0.75;
    strokeLines(ctx, map.counties, view, cw, ch);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = RADAR_PALETTE.stateLines;
  ctx.lineWidth = span < 30 ? 2 : 1.5;
  strokeLines(ctx, map.states, view, cw, ch);
  ctx.lineWidth = 2;
  strokeLines(ctx, map.nation, view, cw, ch);
}

/**
 * Warning polygons outlined in their alert-tier colour, most severe drawn last
 * (on top). Stale sync data: the last real polygons, dimmed like the other
 * data overlays' stale state.
 */
function drawWarnings(ctx: CanvasRenderingContext2D, alerts: NwsAlert[], view: Bounds, cw: number, ch: number, stale: boolean) {
  const [w, s, e, n] = view;
  const visible = drawOrder(alerts.filter((a) => a.polygon.some(([lon, lat]) => lon >= w && lon <= e && lat >= s && lat <= n))) as NwsAlert[];
  ctx.lineWidth = 2.5;
  ctx.globalAlpha = stale ? STALE_ALPHA : 1;
  for (const alert of visible) {
    ctx.strokeStyle = alertTierColour(alert.severity);
    ctx.beginPath();
    alert.polygon.forEach(([lon, lat], i) => {
      const [x, y] = project(lon, lat, view, cw, ch);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
