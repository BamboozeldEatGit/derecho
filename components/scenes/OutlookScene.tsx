"use client";

// Outlook (/scene/outlook): SPC's categorical convective outlook (Day 1 by
// default, Day 2 or Day 3 on request), drawn from SPC's official GeoJSON on
// the same OpenFreeMap basemap as the radar, in SPC's own category colours,
// with SPC's active mesoscale discussions (outline + "MD 1234") and the
// Tornado / Severe Thunderstorm Watches in effect (their counties, in the
// official NWS colours, with the watch number). The layer, and the MD or watch
// in focus, come from the hub (spc_view, the runner's shot plans and
// map-follow: lib/scenes/view-hub.mjs). A focused MD or watch flies the map to
// it and opens a card with SPC's exact wording. Times in the area's own zone.
// Credit: SPC (outlook, discussions, watches) plus the map credit, bottom
// right. In a replay: SPC's archive for the replay time, never today's.
// Mint is UI only: nothing on the map is mint.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Map as MapLibreMap, GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import { syncClockMs, COLOR, alertColorForEvent, alertPalette } from "@/lib/overlays/format.mjs";
import { issuedText } from "@/lib/scenes/outlook.mjs";
import { useViewState, reportToHub, type SpcMd, type SpcWatch, type ViewState } from "@/lib/scenes/useViewState";
import { FLY_MS, flyEasing } from "@/lib/scenes/fly.mjs";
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
const MD_SOURCE = "spc-mds";
const WATCH_SOURCE = "nws-watches";
type Bounds = [number, number, number, number];
const CONUS: Bounds = [-125.0, 24.0, -66.5, 49.5];
const BASEMAP_CONFIG = basemapConfig(process.env.NEXT_PUBLIC_RADAR_BASEMAP, process.env.NEXT_PUBLIC_RADAR_BASEMAP_URL);
const POLL_MS = 5 * 60_000;
/** A failed load (a 404, or a fetch before the sync clock settled) is retried this soon, not after POLL_MS (rehearsal r6: "SPC outlook unavailable HTTP 404" stuck on screen). */
export const OUTLOOK_RETRY_MS = 20_000;
/** SPC's MD outline: a neutral light line (never mint on the map). */
export const MD_LINE = "#E6EAE8";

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
  day?: number;
  issued: string | null;
  valid: string | null;
  expires: string | null;
  empty: boolean;
  categories: OutlookCategory[];
  error?: string;
}

/** The map style: the radar's basemap with the outlook fills where the radar layer sits, then the watches and MDs; no radar, no warnings. */
export function outlookStyle(origin: string) {
  const style = buildRadarStyle({ config: BASEMAP_CONFIG, origin }) as { sources: Record<string, unknown>; layers: { id: string }[] };
  const empty = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
  style.sources[OUTLOOK_SOURCE] = empty;
  style.sources[WATCH_SOURCE] = { ...empty };
  style.sources[MD_SOURCE] = { ...empty };
  const layers = style.layers.filter((l) => l.id !== WARNINGS_LAYER);
  const at = layers.findIndex((l) => l.id === RADAR_LAYER);
  const fills = [
    { id: "outlook-fill", type: "fill", source: OUTLOOK_SOURCE, paint: { "fill-color": ["get", "fill"], "fill-opacity": ["get", "opacity"] } },
    { id: "outlook-line", type: "line", source: OUTLOOK_SOURCE, paint: { "line-color": ["get", "stroke"], "line-width": 1.5, "line-opacity": ["get", "lineOpacity"] } },
    { id: "watch-fill", type: "fill", source: WATCH_SOURCE, paint: { "fill-color": ["get", "colour"], "fill-opacity": ["get", "fillOpacity"] } },
    { id: "watch-line", type: "line", source: WATCH_SOURCE, paint: { "line-color": ["get", "colour"], "line-width": ["get", "width"] } },
    { id: "md-line", type: "line", source: MD_SOURCE, paint: { "line-color": MD_LINE, "line-width": ["get", "width"], "line-dasharray": [3, 2] } },
  ];
  layers.splice(at, 1, ...(fills as { id: string }[]));
  style.layers = layers;
  return style;
}

/** Outlook fills: full strength on the outlook layers, dimmed under MDs / watches so they read. */
export function outlookFeatures(cats: OutlookCategory[], dim = false) {
  return {
    type: "FeatureCollection",
    features: cats
      .filter((c) => c.fill && c.geometry)
      .map((c) => ({ type: "Feature", properties: { label: c.label, fill: c.fill, stroke: c.stroke ?? c.fill, level: c.level, opacity: dim ? 0.28 : 0.62, lineOpacity: dim ? 0.4 : 1 }, geometry: c.geometry })),
  };
}

/** Watch colour: the event's official NWS colour (Tornado Watch yellow, Severe Thunderstorm Watch pale violet red). */
export function watchColour(event: string) {
  return alertColorForEvent(event) ?? COLOR.border;
}

export function watchFeatures(watches: SpcWatch[], focus: number | null) {
  return {
    type: "FeatureCollection",
    features: watches
      .filter((w) => w.geometry)
      .map((w) => ({ type: "Feature", properties: { number: w.number, colour: watchColour(w.event), fillOpacity: focus == null || focus === w.number ? 0.34 : 0.14, width: focus === w.number ? 3 : 1.5 }, geometry: w.geometry })),
  };
}

export function mdFeatures(mds: SpcMd[], focus: number | null) {
  return {
    type: "FeatureCollection",
    features: mds
      .filter((m) => m.polygon && m.polygon.length >= 4)
      .map((m) => ({ type: "Feature", properties: { number: m.number, width: focus === m.number ? 3.5 : 2 }, geometry: { type: "Polygon", coordinates: [m.polygon] } })),
  };
}

/** What the Outlook scene shows from the hub's state: the day, which overlays, and the focus. */
export function outlookShow(view: ViewState | null) {
  const layer = view?.spc?.layer ?? "day1";
  const day = layer === "day2" ? 2 : layer === "day3" ? 3 : 1;
  const focus = view?.spc?.focus ?? null;
  const mds = view?.spcData?.mds ?? [];
  const watches = view?.spcData?.watches ?? [];
  const showMds = layer === "mds" || layer === "day1";
  const showWatches = layer === "watches" || layer === "day1" || layer === "mds";
  const focusMd = focus?.kind === "md" ? mds.find((m) => m.number === focus.number) ?? null : null;
  const focusWatch = focus?.kind === "watch" ? watches.find((w) => w.number === focus.number) ?? null : null;
  let bounds: Bounds = CONUS;
  if (focus?.bounds) bounds = focus.bounds as Bounds;
  else if (layer === "mds" && mds.length) bounds = unionBox(mds.map((m) => m.bounds));
  else if (layer === "watches" && watches.length) bounds = unionBox(watches.map((w) => w.bounds));
  return { layer, day, mds: day === 1 && showMds ? mds : [], watches: day === 1 && showWatches ? watches : [], focusMd, focusWatch, bounds, dim: layer === "mds" || layer === "watches" || !!focus };
}

function unionBox(list: (Bounds | null)[]): Bounds {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const b of list) {
    if (!b) continue;
    w = Math.min(w, b[0]);
    s = Math.min(s, b[1]);
    e = Math.max(e, b[2]);
    n = Math.max(n, b[3]);
  }
  if (!Number.isFinite(w)) return CONUS;
  const px = Math.max((e - w) * 0.15, 0.8);
  const py = Math.max((n - s) * 0.15, 0.6);
  return [w - px, s - py, e + px, n + py];
}

/** The map: fills, watches, MDs; flies to `bounds`; numbers on the MDs and watches. Reports its view to the hub. */
export function OutlookMap({
  outlook,
  onStatus,
  width = 1920,
  height = 1080,
  bounds = CONUS,
  mds = [],
  watches = [],
  focusNumber = null,
  dim = false,
  report = false,
  layer = "day1",
  focusKey = null,
}: {
  outlook: OutlookData | null;
  onStatus: (s: string) => void;
  width?: number;
  height?: number;
  bounds?: Bounds;
  mds?: SpcMd[];
  watches?: SpcWatch[];
  focusNumber?: { kind: string; number: number } | null;
  dim?: boolean;
  report?: boolean;
  layer?: string;
  focusKey?: string | null;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);
  const [health, dispatch] = useReducer(basemapHealth, BASEMAP_CONFIG, initialBasemapHealth);
  const [labels, setLabels] = useState<{ key: string; x: number; y: number; text: string; colour: string; ink: string }[]>([]);
  const initialBounds = useRef(bounds);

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
        bounds: initialBounds.current,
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
    (map.getSource(OUTLOOK_SOURCE) as GeoJSONSource | undefined)?.setData(outlookFeatures(outlook?.ok ? outlook.categories : [], dim) as never);
  }, [ready, outlook, dim]);

  const fw = focusNumber?.kind === "watch" ? focusNumber.number : null;
  const fm = focusNumber?.kind === "md" ? focusNumber.number : null;
  const mdKey = mds.map((m) => m.number).join(",");
  const watchKey = watches.map((w) => w.number).join(",");
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource(WATCH_SOURCE) as GeoJSONSource | undefined)?.setData(watchFeatures(watches, fw) as never);
    (map.getSource(MD_SOURCE) as GeoJSONSource | undefined)?.setData(mdFeatures(mds, fm) as never);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, mdKey, watchKey, fw, fm]);

  // Number labels (HTML, positioned with the map): "MD 2544" at each MD's north edge, the watch number at its centre.
  const placeLabels = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const out: { key: string; x: number; y: number; text: string; colour: string; ink: string }[] = [];
    for (const m of mds) {
      if (!m.polygon?.length) continue;
      const top = m.polygon.reduce((a, p) => (p[1] > a[1] ? p : a), m.polygon[0]);
      const pt = map.project(top as [number, number]);
      out.push({ key: `md${m.number}`, x: pt.x, y: pt.y - 18, text: m.label, colour: MD_LINE, ink: "#000000" });
    }
    for (const w of watches) {
      if (!w.bounds) continue;
      const pt = map.project([(w.bounds[0] + w.bounds[2]) / 2, (w.bounds[1] + w.bounds[3]) / 2]);
      const c = watchColour(w.event);
      out.push({ key: `w${w.number}`, x: pt.x, y: pt.y, text: `${w.event === "Tornado Watch" ? "TOR" : "SVR"} ${w.number}`, colour: c, ink: alertPalette(c).text ?? "#000000" });
    }
    setLabels(out);
  }, [mds, watches]);

  // Fly to the bounds (FLY_MS, ease standard); report the view when settled.
  const boundsKey = bounds.join(",");
  const first = useRef(true);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const settle = () => {
      placeLabels();
      if (report) {
        const b = map.getBounds();
        reportToHub("outlook:rendered", { viewBox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], layer, focus: focusKey });
      }
    };
    map.on("move", placeLabels);
    if (first.current) {
      first.current = false;
      map.fitBounds(bounds, { padding: 0, animate: false });
      settle();
    } else {
      map.once("moveend", settle);
      map.fitBounds(bounds, { padding: 0, duration: FLY_MS, easing: flyEasing, essential: true });
    }
    return () => {
      map.off("move", placeLabels);
      map.off("moveend", settle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, boundsKey, placeLabels, layer, focusKey]);

  return (
    <div className="absolute inset-0" style={{ width, height }}>
      <div ref={box} data-outlook-map={health.status} className="absolute inset-0" style={{ width, height }} />
      {labels.map((l) => (
        <div
          key={l.key}
          data-spc-label={l.key}
          className="absolute whitespace-nowrap"
          style={{ left: l.x, top: l.y, transform: "translate(-50%, -50%)", padding: "2px 8px", borderRadius: 4, background: l.colour, color: l.ink, fontSize: width < 1000 ? 13 : 16, lineHeight: "20px", fontWeight: 700, zIndex: 5 }}
        >
          {l.text}
        </div>
      ))}
    </div>
  );
}

export function OutlookLegend({ outlook, timeZone, compact = false }: { outlook: OutlookData; timeZone: string; compact?: boolean }) {
  const issued = issuedText(outlook.issued, timeZone);
  const cats = [...outlook.categories].sort((a, b) => b.level - a.level);
  return (
    <div data-outlook-legend className="absolute" style={{ right: SAFE_X, top: 118, width: 380, padding: compact ? "14px 18px" : "18px 20px", borderRadius: 12, background: COLOR.surface, border: `1px solid ${COLOR.border}`, color: COLOR.textPrimary }}>
      <div style={{ fontSize: 26, lineHeight: "32px", fontWeight: 600 }}>SPC Day {outlook.day ?? 1} Convective Outlook</div>
      {issued && <div style={{ fontSize: 17, lineHeight: "24px", color: COLOR.textMuted, marginTop: 2 }}>{issued}</div>}
      {!compact && (
        <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
          {cats.length === 0 && <div style={{ fontSize: 18, color: COLOR.textMuted }}>No thunderstorm areas in this outlook.</div>}
          {cats.map((c) => (
            <div key={c.label} className="flex items-center" style={{ gap: 12, fontSize: 19, lineHeight: "24px" }}>
              <span style={{ width: 22, height: 22, borderRadius: 4, background: c.fill ?? "transparent", border: `1.5px solid ${c.stroke ?? c.fill ?? COLOR.border}`, flex: "none" }} />
              <span>{c.legend}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The card for a focused MD: SPC's own words, the valid time in the area's zone. */
export function MdCard({ md }: { md: SpcMd }) {
  const rows: [string, string | null][] = [
    ["Concerning", md.concerning],
    ["Areas affected", md.areasAffected],
    ["Probability of Watch Issuance", md.probabilityOfWatchPercent != null ? `${md.probabilityOfWatchPercent} percent` : null],
  ];
  return (
    <div data-spc-card={`md:${md.number}`} className="absolute" style={{ right: SAFE_X, top: 118, width: 460, padding: "18px 20px", borderRadius: 12, background: COLOR.surface, border: `1px solid ${COLOR.border}`, color: COLOR.textPrimary }}>
      <div style={{ fontSize: 15, lineHeight: "20px", color: COLOR.textMuted, fontWeight: 600, letterSpacing: 0.4 }}>SPC</div>
      <div style={{ fontSize: 26, lineHeight: "32px", fontWeight: 600, marginTop: 2 }}>Mesoscale Discussion {md.number}</div>
      {md.untilText && <div style={{ fontSize: 17, lineHeight: "24px", color: COLOR.textMuted, marginTop: 2 }}>{md.untilText}</div>}
      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k}>
            <div style={{ fontSize: 14, lineHeight: "18px", color: COLOR.textMuted }}>{k}</div>
            <div style={{ fontSize: 19, lineHeight: "25px" }}>{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The card for a focused watch: its NWS name and number, colour, until time in the counties' zone, the areas. */
export function WatchCard({ watch }: { watch: SpcWatch }) {
  const c = watchColour(watch.event);
  const areas = watch.areas ?? [];
  const place = areas.length > 6 ? `${areas.slice(0, 6).join("; ")} +${areas.length - 6} more` : areas.join("; ");
  return (
    <div data-spc-card={`watch:${watch.number}`} className="absolute" style={{ right: SAFE_X, top: 118, width: 460, borderRadius: 12, background: COLOR.surface, border: `1px solid ${COLOR.border}`, color: COLOR.textPrimary, overflow: "hidden", display: "flex" }}>
      <div style={{ width: 8, background: c, flex: "none" }} />
      <div style={{ padding: "18px 20px", minWidth: 0 }}>
        <div style={{ fontSize: 15, lineHeight: "20px", color: COLOR.textMuted, fontWeight: 600, letterSpacing: 0.4 }}>SPC · NWS</div>
        <div style={{ fontSize: 26, lineHeight: "32px", fontWeight: 600, marginTop: 2 }}>{watch.event} {watch.number}</div>
        {watch.untilText && <div style={{ fontSize: 17, lineHeight: "24px", color: COLOR.textMuted, marginTop: 2 }}>{watch.untilText}</div>}
        {place && <div style={{ fontSize: 17, lineHeight: "24px", marginTop: 10 }}>{place}</div>}
      </div>
    </div>
  );
}

export function OutlookView({ outlook, timeZone, mapStatus, map, show }: { outlook: OutlookData | null; timeZone: string; mapStatus: string; map: React.ReactNode; show?: ReturnType<typeof outlookShow> | null }) {
  const mapCredit = mapStatus === "fallback" || mapStatus === "off" ? CENSUS_ATTRIBUTION : OPENFREEMAP_ATTRIBUTION;
  const card = show?.focusMd ? <MdCard md={show.focusMd} /> : show?.focusWatch ? <WatchCard watch={show.focusWatch} /> : null;
  const spcWords = [show?.mds?.length ? "Discussions" : null, show?.watches?.length ? "Watches" : null].filter(Boolean);
  return (
    <SceneStage testId="outlook">
      {map}
      {card ?? (outlook?.ok && <OutlookLegend outlook={outlook} timeZone={timeZone} compact={!!show?.dim} />)}
      {outlook && !outlook.ok && !card && <EmptyState testId="outlook-unavailable" title="SPC outlook unavailable" detail={outlook.error ?? null} x={SAFE_X + 364} y={380} w={1000} h={200} />}
      <CreditChip text={`${OUTLOOK_CREDIT}${spcWords.length ? ` · ${spcWords.join(" and ")}: NOAA SPC` : ""} · ${mapCredit}`} />
    </SceneStage>
  );
}

/** One SPC categorical outlook (day 1-3) for the live or replay clock; polls every 5 minutes. */
export function useOutlook(day: number) {
  const { data, receivedAt } = useOverlayData();
  const [outlook, setOutlook] = useState<OutlookData | null>(null);
  const mode = data?.status?.mode === "replay" ? "replay" : data ? "live" : null;
  const dataRef = useRef({ data, receivedAt });
  useEffect(() => {
    dataRef.current = { data, receivedAt };
  });
  useEffect(() => {
    if (!mode) return;
    let cancelled = false;
    let lastOk = false;
    let lastAt = 0;
    const load = async () => {
      lastAt = Date.now();
      const { data: d, receivedAt: at } = dataRef.current;
      const clock = mode === "replay" ? syncClockMs(d?.bug, at, Date.now()) : null;
      if (mode === "replay" && clock == null) return;
      const qs = `day=${day}&` + (mode === "replay" ? `mode=replay&at=${encodeURIComponent(new Date(clock as number).toISOString())}` : "mode=live");
      try {
        const r = await fetch(`/api/scenes/outlook?${qs}`, { cache: "no-store" });
        const body = (await r.json()) as OutlookData;
        lastOk = !!body?.ok;
        if (!cancelled) setOutlook(body);
      } catch (e) {
        lastOk = false;
        if (!cancelled) setOutlook({ ok: false, mode, day, issued: null, valid: null, expires: null, empty: true, categories: [], error: (e as Error).message });
      }
    };
    setOutlook(null);
    load();
    const id = setInterval(() => {
      if (!lastOk || Date.now() - lastAt >= POLL_MS) load();
    }, OUTLOOK_RETRY_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [mode, day]);
  return outlook;
}

export default function OutlookScene() {
  const { data } = useOverlayData();
  const view = useViewState();
  const show = useMemo(() => outlookShow(view), [view]);
  const outlook = useOutlook(show.day);
  const [mapStatus, setMapStatus] = useState("loading");
  const timeZone = data?.bug?.timeZone || "America/Chicago";
  const focus = view?.spc?.focus ?? null;
  const focusNumber = focus && (focus.kind === "md" || focus.kind === "watch") && focus.number != null ? { kind: focus.kind, number: focus.number } : null;
  const map = (
    <OutlookMap
      outlook={outlook}
      onStatus={setMapStatus}
      bounds={show.bounds}
      mds={show.mds}
      watches={show.watches}
      focusNumber={focusNumber}
      dim={show.dim}
      report
      layer={show.layer}
      focusKey={focus?.key ?? null}
    />
  );
  return <OutlookView outlook={outlook} timeZone={timeZone} mapStatus={mapStatus} map={map} show={show} />;
}
