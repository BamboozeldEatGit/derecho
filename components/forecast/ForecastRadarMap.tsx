"use client";

// Observed MRMS frame on the Derecho OpenFreeMap basemap, in the same visual
// language as RadarOverlay / OutlookMap. The image is the real NOAA MRMS PNG
// fetched at render time; it is laid out with the frame's Web Mercator
// coordinates and never replaced by a forecast frame.

import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  BASEMAP_TIMEOUT_MS,
  basemapConfig,
  buildRadarStyle,
  RADAR_SOURCE,
} from "@/lib/radar/basemap.mjs";
import type { ForecastRadarData } from "./types";

type Bounds = [number, number, number, number];

const MAPLIBRE_WORKER_URL = "/api/radar/maplibre-worker";
const BASEMAP_CONFIG = basemapConfig(process.env.NEXT_PUBLIC_RADAR_BASEMAP, process.env.NEXT_PUBLIC_RADAR_BASEMAP_URL);
const DEFAULT_BOUNDS: Bounds = [-125, 24, -66.5, 49.5];

export default function ForecastRadarMap({
  radar,
  bounds = DEFAULT_BOUNDS,
  width = 1728,
  height = 760,
  onStatus,
}: {
  radar: ForecastRadarData | null;
  bounds?: Bounds;
  width?: number;
  height?: number;
  onStatus?: (status: string) => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [status, setStatus] = useState(radar?.ok ? "loading" : "unavailable");
  const attrs = useRef({ width, height, bounds, radar });

  useEffect(() => {
    attrs.current = { width, height, bounds, radar };
  }, [width, height, bounds, radar]);

  useEffect(() => {
    onStatus?.(status);
  }, [status, onStatus]);

  useEffect(() => {
    if (!radar?.ok || !radar.image) {
      setStatus("unavailable");
      return;
    }
    const image = radar.image;
    const coords = radar.coords;
    let cancelled = false;
    let map: MapLibreMap | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const m = await import("maplibre-gl");
      m.setWorkerUrl(MAPLIBRE_WORKER_URL);
      if (cancelled || !box.current) return;
      const style = buildRadarStyle({
        config: BASEMAP_CONFIG,
        origin: window.location.origin,
        radarCoords: (coords ?? [[-130, 55], [-60, 55], [-60, 20], [-130, 20]]) as never,
      }) as unknown as { sources: Record<string, { url?: string | null; coordinates?: unknown }>; layers: unknown[] };
      if (style.sources?.[RADAR_SOURCE]) {
        style.sources[RADAR_SOURCE].url = image;
        style.sources[RADAR_SOURCE].coordinates = coords;
      }
      map = new m.Map({
        container: box.current,
        style: style as never,
        bounds: bounds,
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
        renderWorldCopies: false,
        pixelRatio: 1,
      });
      mapRef.current = map;
      map.on("error", (e) => {
        const ev = e as unknown as { sourceId?: string };
        if (ev.sourceId === RADAR_SOURCE) {
          setStatus("error");
          box.current?.setAttribute("data-radar-idle", "error");
        }
      });
      map.once("load", () => {
        if (!cancelled) setStatus("ok");
      });
      map.on("idle", () => {
        if (cancelled || !box.current) return;
        if (box.current.getAttribute("data-radar-idle") === "error") return;
        box.current.setAttribute("data-radar-idle", "true");
      });
      timeout = setTimeout(() => {
        if (cancelled || !box.current) return;
        if (box.current.getAttribute("data-radar-idle") === "error") return;
        box.current.setAttribute("data-radar-idle", "true");
      }, BASEMAP_TIMEOUT_MS + 6000);
    })().catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      mapRef.current = null;
      map?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radar?.ok, radar?.image]);

  return (
    <div className="absolute inset-0" style={{ width, height }}>
      <div ref={box} data-radar-map={status} className="absolute inset-0" style={{ width, height }} />
    </div>
  );
}
