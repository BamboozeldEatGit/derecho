"use client";

// Outlook (/scene/outlook): SPC's Day 1 categorical convective outlook, drawn
// from SPC's official GeoJSON on the same OpenFreeMap basemap as the radar, in
// SPC's own category colours. The issued time is shown in the coverage zone
// (the alert sync's bug zone, ALERT_TIMEZONE). Credit: "Outlook: NOAA SPC"
// plus the map credit, bottom right. In a replay: SPC's archived outlook for
// the replay time, never today's.
//
// Not built yet: the watch map toggle (SPC publishes active watches only as
// KMZ parallelograms; the official watch is its county list). See
// docs/SCENES.md.

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Map as MapLibreMap, GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import { syncClockMs, COLOR } from "@/lib/overlays/format.mjs";
import { issuedText } from "@/lib/scenes/outlook.mjs";
import {
  basemapConfig,
  buildRadarStyle,
  basemapHealth,
  initialBasemapHealth,
  fallbackChanges,
  OPENFREEMAP_ATTRIBUTION,
  CENSUS_ATTRIBUTION,
  BASEMAP_SOURCE,
  BASEMAP_TIMEOUT_MS,
  RADAR_LAYER,
  WARNINGS_LAYER,
} from "@/lib/radar/basemap.mjs";
import { SceneStage, CreditChip, EmptyState, SAFE_X } from "./SceneKit";

export const OUTLOOK_CREDIT = "Outlook: NOAA SPC";
const OUTLOOK_SOURCE = "spc-outlook";
const CONUS: [number, number, number, number] = [-125.0, 24.0, -66.5, 49.5];
const BASEMAP_CONFIG = basemapConfig(process.env.NEXT_PUBLIC_RADAR_BASEMAP, process.env.NEXT_PUBLIC_RADAR_BASEMAP_URL);
const POLL_MS = 5 * 60_000;

export interface OutlookCategory {
  label: string;
  name: string;
  legend: string;
  level: number;
  fill: string | null;
  stroke: string | null;
  geometry: unknown;
}
export interface OutlookData {
  ok: boolean;
  mode: "live" | "replay";
  issued: string | null;
  valid: string | null;
  expires: string | null;
  empty: boolean;
  categories: OutlookCategory[];
  error?: string;
}

/** The map style: the radar's basemap with the outlook fills where the radar layer sits; no radar, no warnings. */
export function outlookStyle(origin: string) {
  const style = buildRadarStyle({ config: BASEMAP_CONFIG, origin }) as { sources: Record<string, unknown>; layers: { id: string }[] };
  style.sources[OUTLOOK_SOURCE] = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
  const layers = style.layers.filter((l) => l.id !== WARNINGS_LAYER);
  const at = layers.findIndex((l) => l.id === RADAR_LAYER);
  const fills = [
    { id: "outlook-fill", type: "fill", source: OUTLOOK_SOURCE, paint: { "fill-color": ["get", "fill"], "fill-opacity": 0.62 } },
    { id: "outlook-line", type: "line", source: OUTLOOK_SOURCE, paint: { "line-color": ["get", "stroke"], "line-width": 1.5 } },
  ];
  layers.splice(at, 1, ...(fills as { id: string }[]));
  style.layers = layers;
  return style;
}

export function outlookFeatures(cats: OutlookCategory[]) {
  return {
    type: "FeatureCollection",
    features: cats
      .filter((c) => c.fill && c.geometry)
      .map((c) => ({ type: "Feature", properties: { label: c.label, fill: c.fill, stroke: c.stroke ?? c.fill, level: c.level }, geometry: c.geometry })),
  };
}

function OutlookMap({ outlook, onStatus }: { outlook: OutlookData | null; onStatus: (s: string) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);
  const [health, dispatch] = useReducer(basemapHealth, BASEMAP_CONFIG, initialBasemapHealth);

  useEffect(() => {
    let map: MapLibreMap | null = null;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const m = await import("maplibre-gl");
      m.setWorkerUrl("/api/radar/maplibre-worker");
      if (cancelled || !box.current) return;
      map = new m.Map({
        container: box.current,
        style: outlookStyle(window.location.origin) as never,
        bounds: CONUS,
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
        renderWorldCopies: false,
        pixelRatio: 1,
      });
      mapRef.current = map;
      map.on("data", (e) => {
        const ev = e as unknown as { dataType?: string; sourceId?: string; tile?: unknown };
        if (ev.dataType === "source" && ev.sourceId === BASEMAP_SOURCE && ev.tile) dispatch({ type: "tile" });
      });
      map.on("error", (e) => {
        const ev = e as unknown as { sourceId?: string; tile?: unknown };
        if (ev.sourceId === BASEMAP_SOURCE) dispatch({ type: "error", tile: !!ev.tile });
      });
      timer = setTimeout(() => dispatch({ type: "timeout" }), BASEMAP_TIMEOUT_MS);
      map.once("load", () => !cancelled && setReady(true));
      map.on("idle", () => box.current?.setAttribute("data-outlook-idle", "true"));
    })().catch(() => onStatus("fallback"));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      mapRef.current = null;
      map?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => onStatus(health.status), [health.status, onStatus]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || health.status !== "fallback") return;
    const style = buildRadarStyle({ config: BASEMAP_CONFIG, origin: window.location.origin });
    for (const [id, prop, value] of fallbackChanges(style)) {
      if (!map.getLayer(id as string)) continue;
      if (prop === "maxzoom") map.setLayerZoomRange(id as string, map.getLayer(id as string)?.minzoom ?? 0, value as number);
      else map.setLayoutProperty(id as string, prop as never, value as never);
    }
    // Census state and national lines for the fallback (as the radar does).
    import("us-atlas/states-10m.json").then(async (mod) => {
      const { mesh } = await import("topojson-client");
      const topo = ((mod as { default?: unknown }).default ?? mod) as never as { objects: { states: never; nation: never } };
      (map.getSource("census-states") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: mesh(topo as never, topo.objects.states, (a: unknown, b: unknown) => a !== b) }] } as never);
      (map.getSource("census-nation") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: mesh(topo as never, topo.objects.nation) }] } as never);
    }).catch(() => {});
  }, [ready, health.status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource(OUTLOOK_SOURCE) as GeoJSONSource | undefined)?.setData(outlookFeatures(outlook?.ok ? outlook.categories : []) as never);
  }, [ready, outlook]);

  return <div ref={box} data-outlook-map={health.status} className="absolute inset-0" style={{ width: 1920, height: 1080 }} />;
}

export function OutlookLegend({ outlook, timeZone }: { outlook: OutlookData; timeZone: string }) {
  const issued = issuedText(outlook.issued, timeZone);
  const cats = [...outlook.categories].sort((a, b) => b.level - a.level);
  return (
    <div data-outlook-legend className="absolute" style={{ right: SAFE_X, top: 118, width: 380, padding: "18px 20px", borderRadius: 12, background: "rgba(8, 14, 12, 0.88)", border: `1px solid ${COLOR.border}`, color: COLOR.textPrimary }}>
      <div style={{ fontSize: 26, lineHeight: "32px", fontWeight: 600 }}>SPC Day 1 Convective Outlook</div>
      {issued && <div style={{ fontSize: 17, lineHeight: "24px", color: COLOR.textMuted, marginTop: 2 }}>{issued}</div>}
      <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
        {cats.length === 0 && <div style={{ fontSize: 18, color: COLOR.textMuted }}>No thunderstorm areas in this outlook.</div>}
        {cats.map((c) => (
          <div key={c.label} className="flex items-center" style={{ gap: 12, fontSize: 19, lineHeight: "24px" }}>
            <span style={{ width: 22, height: 22, borderRadius: 4, background: c.fill ?? "transparent", border: `1.5px solid ${c.stroke ?? c.fill ?? COLOR.border}`, flex: "none" }} />
            <span>{c.legend}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OutlookView({ outlook, timeZone, mapStatus, map }: { outlook: OutlookData | null; timeZone: string; mapStatus: string; map: React.ReactNode }) {
  const mapCredit = mapStatus === "fallback" || mapStatus === "off" ? CENSUS_ATTRIBUTION : OPENFREEMAP_ATTRIBUTION;
  return (
    <SceneStage testId="outlook">
      {map}
      {outlook?.ok && <OutlookLegend outlook={outlook} timeZone={timeZone} />}
      {outlook && !outlook.ok && <EmptyState testId="outlook-unavailable" title="SPC outlook unavailable" detail={outlook.error ?? null} x={SAFE_X + 364} y={380} w={1000} h={200} />}
      <CreditChip text={`${OUTLOOK_CREDIT} · ${mapCredit}`} />
    </SceneStage>
  );
}

export default function OutlookScene() {
  const { data, receivedAt } = useOverlayData();
  const [outlook, setOutlook] = useState<OutlookData | null>(null);
  const [mapStatus, setMapStatus] = useState("loading");
  const mode = data?.status?.mode === "replay" ? "replay" : data ? "live" : null;
  const timeZone = data?.bug?.timeZone || "America/Chicago";
  const dataRef = useRef({ data, receivedAt });
  useEffect(() => {
    dataRef.current = { data, receivedAt };
  });

  useEffect(() => {
    if (!mode) return;
    let cancelled = false;
    const load = async () => {
      const { data: d, receivedAt: at } = dataRef.current;
      const clock = mode === "replay" ? syncClockMs(d?.bug, at, Date.now()) : null;
      if (mode === "replay" && clock == null) return;
      const qs = mode === "replay" ? `mode=replay&at=${encodeURIComponent(new Date(clock as number).toISOString())}` : "mode=live";
      try {
        const r = await fetch(`/api/scenes/outlook?${qs}`, { cache: "no-store" });
        const body = (await r.json()) as OutlookData;
        if (!cancelled) setOutlook(body);
      } catch (e) {
        if (!cancelled) setOutlook({ ok: false, mode, issued: null, valid: null, expires: null, empty: true, categories: [], error: (e as Error).message });
      }
    };
    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [mode]);

  const map = useMemo(() => <OutlookMap outlook={outlook} onStatus={setMapStatus} />, [outlook]);
  return <OutlookView outlook={outlook} timeZone={timeZone} mapStatus={mapStatus} map={map} />;
}
