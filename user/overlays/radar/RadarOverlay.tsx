"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { MultiLineString } from "geojson";
import { mesh } from "topojson-client";
import {
  RadarOverlayProps,
  RadarEmbedProps,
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
import { sceneWarnings, pickFocus } from "@/lib/scenes/warnings.mjs";
import { radarMode, replayClockMs, radarFramesUrl, acceptReplayFrames, REPLAY_POLL_MS } from "@/lib/radar/replay.mjs";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import {
  basemapConfig,
  buildRadarStyle,
  basemapHealth,
  initialBasemapHealth,
  fallbackChanges,
  attributionText,
  RADAR_ATTRIBUTION,
  mercatorRowPlan,
  boundsToCoords,
  warningsGeoJSON,
  BASEMAP_SOURCE,
  BASEMAP_TIMEOUT_MS,
  CENSUS_SOURCES,
  RADAR_SOURCE,
  RADAR_LAYER,
  WARNINGS_SOURCE,
  PLACES_SOURCE,
} from "@/lib/radar/basemap.mjs";
import {
  echoMask,
  visiblePlaces,
  placeFromFeature,
  placesGeoJSON,
  fadeOpacity,
  DECLUTTER_CLASSES,
  LABEL_FADE_MS,
} from "@/lib/radar/labels.mjs";
import { publishRadarView } from "@/lib/radar/view-store";
import {
  COMPOSITE,
  productFramesUrl,
  productShown,
  productFrames,
  productStaleness,
  productLabel,
  productLegend,
  productCredit,
  productMasksLabels,
  PRODUCTS,
} from "@/lib/radar/products.mjs";
import { useViewState, reportToHub } from "@/lib/scenes/useViewState";
import { FLY_MS, flyEasing } from "@/lib/scenes/fly.mjs";
import type { Map as MapLibreMap, ImageSource, GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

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
// Weather products (lib/radar/products.mjs): asked again every few seconds while the ingester makes them.
const PRODUCT_LOADING_POLL_MS = 4_000;
const PRODUCT_POLL_MS = 30_000;

interface ProductAnswer {
  key: string;
  status: "ok" | "loading" | "error";
  error?: string;
  meta?: Record<string, unknown> & { site?: string; satellite?: string; runUtc?: string; model?: string };
  frames?: (RadarFrameInfo & { forecastHour?: number; runUtc?: string; site?: string; elevationDeg?: number })[];
}
interface HubProduct {
  id: string;
  kind: string;
  label: string;
  site?: string;
  siteName?: string;
  model?: string;
  hour?: number | null;
  lon?: number | null;
}

// Basemap under the radar: OpenFreeMap public instance (default), a self-hosted
// PMTiles extract, or off (plain Census borders). docs/RADAR.md, "Basemap".
const BASEMAP_CONFIG = basemapConfig(process.env.NEXT_PUBLIC_RADAR_BASEMAP, process.env.NEXT_PUBLIC_RADAR_BASEMAP_URL);
// Credit chip: neutral/300 on neutral/950 at 85 %, so map labels and echoes never show through it.
const ATTRIBUTION_TEXT = "#C5CCCA";
const ATTRIBUTION_BG = "rgba(8, 14, 12, 0.85)";
// MapLibre's web worker, served from node_modules by app/api/radar/maplibre-worker.
const MAPLIBRE_WORKER_URL = "/api/radar/maplibre-worker";

const CANVAS_W = 1920;
const CANVAS_H = 1080;
const CONUS_BOUNDS: [number, number, number, number] = [-125.0, 24.0, -66.0, 50.0];

type Bounds = [number, number, number, number];

// A small place (town, village, smaller city) the label declutter can show.
interface Place {
  id: number;
  class: string;
  rank: number;
  name: string | null;
  "name:en": string | null;
  name_en: string | null;
  lon: number;
  lat: number;
  x: number;
  y: number;
}
type EchoMask = ReturnType<typeof echoMask>;
interface LabelFade {
  from: number;
  to: number;
  start: number;
  value: number;
}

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

const asFeatureCollection = (geometry: MultiLineString) => ({
  type: "FeatureCollection" as const,
  features: [{ type: "Feature" as const, properties: {}, geometry }],
});

// MapLibre loads once per page; the PMTiles protocol is registered once.
let maplibrePromise: Promise<typeof import("maplibre-gl")> | null = null;
let pmtilesRegistered = false;

function hasWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

async function loadMapLibre() {
  if (!maplibrePromise) {
    maplibrePromise = import("maplibre-gl").then((m) => {
      m.setWorkerUrl(MAPLIBRE_WORKER_URL);
      return m;
    });
    maplibrePromise.catch(() => {
      maplibrePromise = null;
    });
  }
  const m = await maplibrePromise;
  if (BASEMAP_CONFIG.mode === "pmtiles" && !pmtilesRegistered) {
    const { Protocol } = await import("pmtiles");
    m.addProtocol("pmtiles", new Protocol().tile);
    pmtilesRegistered = true;
  }
  return m;
}

/** Scale of the 1920x1080 map frame to the page (1:1 in OBS at 1920x1080); a fixed scale when embedded. */
function useStageScale(fixed?: number) {
  const [scale, setScale] = useState(fixed ?? 1);
  useEffect(() => {
    if (fixed != null) {
      setScale(fixed);
      return;
    }
    const update = () => setScale(Math.min(window.innerWidth / CANVAS_W, window.innerHeight / CANVAS_H) || 1);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [fixed]);
  return scale;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RadarOverlay({
  view = DEFAULT_RADAR_OVERLAY_PROPS.view,
  loop = DEFAULT_RADAR_OVERLAY_PROPS.loop,
  warnings = DEFAULT_RADAR_OVERLAY_PROPS.warnings,
  product = DEFAULT_RADAR_OVERLAY_PROPS.product,
  focus = DEFAULT_RADAR_OVERLAY_PROPS.focus,
  focusAlert = DEFAULT_RADAR_OVERLAY_PROPS.focusAlert,
  bounds: embedBounds = null,
  frameWidth = CANVAS_W,
  frameHeight = CANVAS_H,
  fixedScale,
  snapshots = true,
  timeZone: embedTimeZone,
}: Partial<RadarOverlayProps> & RadarEmbedProps) {
  const FW = Math.max(16, Math.round(frameWidth));
  const FH = Math.max(16, Math.round(frameHeight));
  const viewId = view ?? DEFAULT_RADAR_OVERLAY_PROPS.view;
  const preset = getRadarView(viewId);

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
  // The hub's view (radar_view, the runner's shot plans and map-follow:
  // lib/scenes/view-hub.mjs) moves the full-frame radar on Radar Wide and
  // Warning Focus: a preset, a warning, a place, county or state, an MD or a
  // watch. Panel radars (embedBounds) are Split View's own.
  const hubView = useViewState();
  const hubTarget = !embedBounds ? hubView?.radar?.target ?? null : null;
  // The weather product on the full-frame radar (radar_view product / a cue's radar.product); panels keep the composite.
  const hubProduct: HubProduct | null = !embedBounds ? hubView?.product ?? null : null;
  const hubProductKey = hubProduct ? `${hubProduct.id}|${hubProduct.site ?? ""}|${hubProduct.lon ?? ""}` : "";
  const [productAnswer, setProductAnswer] = useState<ProductAnswer | null>(null);
  // Warning Focus: zoom on the most severe active warning polygon (or the one
  // named in focusAlert), from the same alert sync data. No warning: the preset.
  const focused = useMemo(() => {
    if (focus !== "most-severe" || embedBounds) return null;
    const sw = sceneWarnings(alertData, receivedAt, alertNow) as { warnings: { key: string; id: string; event: string; bounds: Bounds | null; timeZone: string | null }[] };
    return pickFocus(sw.warnings, focusAlert) as { key: string; bounds: Bounds | null; timeZone: string | null } | null;
  }, [focus, focusAlert, embedBounds, alertData, receivedAt, alertNow]);
  const hubBounds = hubTarget?.bounds && hubTarget.bounds.length === 4 ? (hubTarget.bounds as Bounds) : null;
  const bounds: Bounds = embedBounds ?? hubBounds ?? focused?.bounds ?? preset?.bounds ?? CONUS_BOUNDS;
  // The view the map is made at: whatever this radar should show when its map
  // is created (a panel's warning, the zoom, the preset), never the whole US
  // first. A map made while its page is hidden (OBS throttles sources off
  // program) cannot fit until it is shown; made at CONUS it would show the
  // whole US, then nothing while the zoomed tiles load (Split View, r4).
  const mountBoundsRef = useRef<Bounds>(bounds);
  mountBoundsRef.current = bounds;
  // The hub's target carries its local zone when it has one (a warning's counties, a one-zone state).
  const hubZone = (hubTarget as { timeZone?: string | null } | null)?.timeZone ?? null;
  const timeZone = embedTimeZone ?? hubZone ?? focused?.timeZone ?? preset?.timeZone ?? "America/Chicago";
  // Snapshots carry the preset's view id; a zoom is not that view, so it never posts one.
  const postSnapshots = snapshots && !embedBounds && !focused && !hubBounds;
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

  // Renderer: MapLibre with the basemap ("map"), or the plain 2D canvas when
  // WebGL / MapLibre is unavailable ("2d", the borders-only radar of v1).
  const [renderer, setRenderer] = useState<"pending" | "map" | "2d">("pending");
  const mapBoxRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [health, dispatchHealth] = useReducer(basemapHealth, BASEMAP_CONFIG, initialBasemapHealth);
  // The map's real visible bounds after fitting the view (Web Mercator keeps
  // the whole preset on screen, so one axis shows a little more than it).
  const [viewBox, setViewBox] = useState<Bounds | null>(null);
  // Radar frames redrawn for the current view in Mercator rows: blob URLs by frame.
  const radarImagesRef = useRef<{ key: string; urls: Map<string, Promise<string>> }>({ key: "", urls: new Map() });
  const stageScale = useStageScale(fixedScale);
  const shownRadarRef = useRef<string>("");
  // Label declutter (lib/radar/labels.mjs): an echo mask per prepared frame,
  // the small places in view, and the labels on the map with their fades.
  const echoMasksRef = useRef<{ key: string; masks: Map<string, EchoMask> }>({ key: "", masks: new Map() });
  const [maskVersion, setMaskVersion] = useState(0);
  const [places, setPlaces] = useState<{ key: string; list: Place[] }>({ key: "", list: [] });
  const basemapTilesRef = useRef(0);
  const placesQueryRef = useRef("");
  const labelsRef = useRef<{ data: Map<number, Place>; fades: Map<number, LabelFade>; shown: Set<number>; raf: number }>({
    data: new Map(),
    fades: new Map(),
    shown: new Set(),
    raf: 0,
  });

  // The product's answer only counts for the product asked now.
  const answer = productAnswer && productAnswer.key === hubProductKey ? productAnswer : null;
  const productNewest = answer?.status === "ok" && answer.frames?.length ? answer.frames[answer.frames.length - 1] : null;
  const productAge = ageClockMs == null || !productNewest ? null : frameAgeSeconds(productNewest.validTimeUtc ?? null, ageClockMs);
  const shownInfo = productShown(hubProduct, answer, productAge) as { shown: string; fallback: string | null };
  const productOn = shownInfo.shown !== COMPOSITE;
  const shownId = shownInfo.shown;

  // Frames to play: newest 12, oldest first (a model: its forecast hours). Never interpolated.
  const frames = useMemo(
    () => (productOn ? (productFrames(hubProduct, answer?.frames ?? []) as RadarFrameInfo[]) : (loopFrames(latest?.frames ?? []) as RadarFrameInfo[])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [latest, productOn, answer, hubProduct?.hour],
  );
  const frameKey = frames.map((f) => f.textureUrl).join("|");
  const newest = frames.length > 0 ? frames[frames.length - 1] : null;

  // Age from the GRIB valid time, recomputed every few seconds.
  const ageSeconds = ageClockMs == null ? null : frameAgeSeconds(newest?.validTimeUtc ?? null, ageClockMs);
  const staleness = productOn ? (productStaleness(shownId, ageSeconds) as string) : radarStaleness(ageSeconds);
  const hidden = staleness === "hidden";
  const delayed = staleness === "delayed";
  const label = hidden || productOn ? null : formatUpdatedLabel(newest?.validTimeUtc ?? null, timeZone);

  // Without the loop, show the newest frame.
  const shownIndex = loop ? Math.min(frameIndex, Math.max(0, frames.length - 1)) : frames.length - 1;
  const currentFrame = frames.length > 0 && shownIndex >= 0 ? frames[shownIndex] : null;
  // A product's label (bottom left, the view's zone): what it is, from where, and its time; a model also its run and valid time.
  const pLabel = productOn && !hidden ? (productLabel(shownId, currentFrame, answer?.meta ?? null, timeZone) as { kicker: string | null; text: string; model: boolean } | null) : null;
  const pLegend = productOn ? (productLegend(shownId) as { units: string; name: string; ends: string[]; stops: string[]; line: string | null } | null) : null;
  const modelHours = productOn && PRODUCTS[shownId]?.kind === "model" ? frames.map((f) => (f as RadarFrameInfo & { forecastHour?: number }).forecastHour ?? null) : [];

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

  // Weather product frames from the ingester (made on demand; 202 while loading, an error keeps the composite).
  useEffect(() => {
    if (!hubProduct) {
      setProductAnswer(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const key = hubProductKey;
    const ask = async () => {
      const clock = RADAR_MODE === "replay" ? replayClockMs(clockSrc.current.alertData, clockSrc.current.receivedAt, Date.now()) : null;
      const productUrl = productFramesUrl(RADAR_BASE_URL, hubProduct, { at: clock });
      let next: ProductAnswer;
      try {
        if (!productUrl) throw new Error("no product");
        const res = await fetch(productUrl, { cache: "no-store" });
        const body = await res.json().catch(() => null);
        if (res.status === 202) next = { key, status: "loading" };
        else if (res.ok && body?.status === "ok") next = { key, status: "ok", meta: body.meta, frames: body.frames };
        else next = { key, status: "error", error: body?.error ?? `ingester ${res.status}` };
      } catch (e) {
        next = { key, status: "error", error: e instanceof Error ? e.message : "ingester unavailable" };
      }
      if (cancelled) return;
      // keep the frames on air through a refresh that is still loading
      setProductAnswer((prev) => (next.status === "loading" && prev?.key === key && prev.status === "ok" ? prev : next));
      timer = setTimeout(ask, next.status === "ok" ? PRODUCT_POLL_MS : PRODUCT_LOADING_POLL_MS);
    };
    ask();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hubProductKey]);

  // Tell the hub what the full-frame radar draws (on_air_state radar.product): the product, or the composite and why.
  const reportedProductRef = useRef("");
  const reportFrame = productOn ? (currentFrame as (RadarFrameInfo & { runUtc?: string }) | null) : null;
  useEffect(() => {
    if (embedBounds) return;
    const payload = {
      requested: hubProduct?.id ?? COMPOSITE,
      shown: shownId,
      fallback: hubProduct ? shownInfo.fallback : null,
      site: productOn ? ((answer?.meta?.site as string | undefined) ?? null) : null,
      model: productOn ? ((answer?.meta?.model as string | undefined) ?? null) : null,
      runUtc: productOn ? ((answer?.meta?.runUtc as string | undefined) ?? null) : null,
      validUtc: productOn ? (newest?.validTimeUtc ?? null) : null,
      label: pLabel ? `${pLabel.kicker ? `${pLabel.kicker} · ` : ""}${pLabel.text.replace(/ · Valid .*$/, "")}` : null,
      frames: productOn ? frames.length : null,
    };
    const k = JSON.stringify(payload);
    if (reportedProductRef.current === k) return;
    reportedProductRef.current = k;
    reportToHub("radar:rendered", payload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedBounds, hubProduct?.id, shownId, shownInfo.fallback, productOn, newest?.validTimeUtc, frames.length, reportFrame?.runUtc]);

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
    if (renderer !== "2d") return;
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
  }, [renderer, currentFrame, bounds, basemap, alerts, warnings, warningsStale, hidden, loadedCount]);

  // -------------------------------------------------------------------------
  // MapLibre: the map, its basemap health, the view, the radar and warnings
  // -------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    let map: MapLibreMap | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      if (!hasWebGL()) {
        setRenderer("2d");
        return;
      }
      try {
        const maplibre = await loadMapLibre();
        if (cancelled || !mapBoxRef.current) return;
        map = new maplibre.Map({
          container: mapBoxRef.current,
          style: buildRadarStyle({ config: BASEMAP_CONFIG, origin: window.location.origin }) as never,
          bounds: mountBoundsRef.current,
          interactive: false,
          attributionControl: false, // the credit is drawn by the overlay, always on screen
          fadeDuration: 0,
          renderWorldCopies: false,
          pixelRatio: 1, // the broadcast frame is 1920x1080
          canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true }, // snapshots read the canvas
        });
        mapRef.current = map;
        setRenderer("map");
        map.on("data", (e) => {
          const ev = e as unknown as { dataType?: string; sourceId?: string; tile?: unknown };
          if (ev.dataType === "source" && ev.sourceId === BASEMAP_SOURCE && ev.tile) {
            basemapTilesRef.current++;
            dispatchHealth({ type: "tile" });
          }
        });
        map.on("error", (e) => {
          const ev = e as unknown as { sourceId?: string; tile?: unknown; error?: Error };
          if (ev.sourceId === BASEMAP_SOURCE) dispatchHealth({ type: "error", tile: !!ev.tile });
          else if (ev.sourceId !== RADAR_SOURCE) console.warn("[radar] map:", ev.error?.message ?? e);
        });
        timer = setTimeout(() => dispatchHealth({ type: "timeout" }), BASEMAP_TIMEOUT_MS);
        map.once("load", () => !cancelled && setMapReady(true));
        // For tests and capture scripts: "idle" once every tile and frame is drawn.
        map.on("idle", () => mapBoxRef.current?.setAttribute("data-radar-idle", "true"));
        // Label declutter: read the small places again shortly after basemap
        // tiles arrive or the view moves (not on "idle": a running loop keeps
        // the map busy, so it may never go idle on air).
        let placesTimer: ReturnType<typeof setTimeout> | undefined;
        const schedulePlaces = () => {
          clearTimeout(placesTimer);
          placesTimer = setTimeout(() => map && !cancelled && queryPlaces(map), 300);
        };
        map.on("sourcedata", (e) => {
          const ev = e as unknown as { sourceId?: string; isSourceLoaded?: boolean };
          if (ev.sourceId === BASEMAP_SOURCE && ev.isSourceLoaded) schedulePlaces();
        });
        map.on("moveend", schedulePlaces);
        map.on("dataloading", () => mapBoxRef.current?.setAttribute("data-radar-idle", "false"));
        // Whatever moved the map (the view, a resize), redraw the radar for what is on screen.
        map.on("moveend", () => {
          const b = map?.getBounds();
          if (b && !cancelled) setViewBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
        });
        // Dev only: capture scripts reach the map (never in a production build).
        if (process.env.NODE_ENV !== "production") (window as unknown as { __derechoRadarMap?: MapLibreMap }).__derechoRadarMap = map;
      } catch (err) {
        console.warn("[radar] MapLibre unavailable, drawing the plain 2D radar:", err);
        if (!cancelled) setRenderer("2d");
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(labelsRef.current.raf);
      labelsRef.current = { data: new Map(), fades: new Map(), shown: new Set(), raf: 0 };
      mapRef.current = null;
      if (process.env.NODE_ENV !== "production") delete (window as unknown as { __derechoRadarMap?: MapLibreMap }).__derechoRadarMap;
      map?.remove();
      for (const p of radarImagesRef.current.urls.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
      radarImagesRef.current = { key: "", urls: new Map() };
    };
  }, []);

  // Census lines (counties below z9, and the fallback borders) once both are ready.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !basemap) return;
    (map.getSource(CENSUS_SOURCES.counties) as GeoJSONSource | undefined)?.setData(asFeatureCollection(basemap.counties));
    (map.getSource(CENSUS_SOURCES.states) as GeoJSONSource | undefined)?.setData(asFeatureCollection(basemap.states));
    (map.getSource(CENSUS_SOURCES.nation) as GeoJSONSource | undefined)?.setData(asFeatureCollection(basemap.nation));
  }, [mapReady, basemap]);

  // Basemap tiles failed: plain borders, the radar keeps drawing.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || health.status !== "fallback") return;
    console.warn(`[radar] ${health.reason}: plain border fallback`);
    const style = buildRadarStyle({ config: BASEMAP_CONFIG, origin: window.location.origin });
    for (const [id, prop, value] of fallbackChanges(style)) {
      if (!map.getLayer(id as string)) continue;
      if (prop === "maxzoom") map.setLayerZoomRange(id as string, map.getLayer(id as string)?.minzoom ?? 0, value as number);
      else map.setLayoutProperty(id as string, prop as never, value as never);
    }
  }, [mapReady, health.status, health.reason]);

  // The view: fit the preset, remember what is really on screen.
  // A change of view flies there (FLY_MS, ease standard, no bounce): the radar
  // frame drawn for the old view rides along with the map (it is geo-anchored)
  // and the frames are redrawn for the new view when the move ends.
  const boundsKey = bounds.join(",");
  const firstFitRef = useRef(true);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.resize();
    const settle = () => {
      const b = map.getBounds();
      setViewBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    };
    if (firstFitRef.current) {
      firstFitRef.current = false;
      map.fitBounds(bounds, { padding: 0, animate: false });
      settle();
      return;
    }
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      settle();
    };
    map.once("moveend", end);
    map.fitBounds(bounds, { padding: 0, duration: FLY_MS, easing: flyEasing, essential: true });
    const guard = setTimeout(end, FLY_MS + 400);
    return () => {
      clearTimeout(guard);
      map.off("moveend", end);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, boundsKey]);

  // The frame changed size (a Split View panel kept its map across a layout
  // change): resize the map and fit the same view again.
  const sizeKeyRef = useRef(`${FW}x${FH}`);
  useEffect(() => {
    const map = mapRef.current;
    const key = `${FW}x${FH}`;
    if (!map || !mapReady || sizeKeyRef.current === key) return;
    sizeKeyRef.current = key;
    map.resize();
    map.fitBounds(bounds, { padding: 0, animate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, FW, FH]);

  // Radar frames for this view, redrawn in Mercator rows (nearest, no blending).
  const viewKey = viewBox ? viewBox.map((v) => v.toFixed(5)).join(",") : "";
  const radarImage = (frame: RadarFrameInfo): Promise<string> | null => {
    const box = viewBox;
    const img = texturesRef.current.get(frame.textureUrl);
    if (!box || !frame.bounds || !img || !img.complete || img.naturalWidth === 0) return null;
    const cache = radarImagesRef.current;
    if (cache.key !== viewKey) {
      for (const p of cache.urls.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
      radarImagesRef.current = { key: viewKey, urls: new Map() };
      echoMasksRef.current = { key: viewKey, masks: new Map() };
    }
    const prepKey = viewKey;
    const urls = radarImagesRef.current.urls;
    const hit = urls.get(frame.textureUrl);
    if (hit) return hit;
    const p = new Promise<string>((resolve, reject) => {
      const out = document.createElement("canvas");
      out.width = FW;
      out.height = FH;
      const ctx = out.getContext("2d");
      if (!ctx) return reject(new Error("no 2d context"));
      const plan = mercatorRowPlan(frame.bounds, box, FW, FH, img.naturalWidth, img.naturalHeight);
      ctx.imageSmoothingEnabled = false; // keep palette steps exact
      if (plan.dw > 0) {
        for (let j = 0; j < plan.rows.length; j++) {
          const sy = plan.rows[j];
          if (sy >= 0) ctx.drawImage(img, plan.sx, sy, plan.sw, 1, plan.dx, j, plan.dw, 1);
        }
      }
      out.toBlob((blob) => {
        if (!blob) return reject(new Error("radar frame encode failed"));
        resolve(URL.createObjectURL(blob));
        // Echo mask for the label declutter: read once per frame and view, in
        // its own task after the encode, never from the WebGL canvas per frame.
        if (echoMasksRef.current.key === prepKey) {
          echoMasksRef.current.masks.set(frame.textureUrl, echoMask(ctx.getImageData(0, 0, FW, FH).data, FW, FH));
          setMaskVersion((v) => v + 1);
        }
      }, "image/png");
    });
    urls.set(frame.textureUrl, p);
    p.catch(() => urls.delete(frame.textureUrl));
    return p;
  };

  // Prepare every loaded frame for the loop in the background.
  useEffect(() => {
    if (renderer !== "map" || !viewBox) return;
    for (const f of frames) radarImage(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderer, viewKey, frameKey, loadedCount]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !viewBox || !map.getLayer(RADAR_LAYER)) return;
    if (hidden || !currentFrame) {
      map.setLayoutProperty(RADAR_LAYER, "visibility", "none");
      shownRadarRef.current = "";
      return;
    }
    const p = radarImage(currentFrame);
    if (!p) return;
    let stale = false;
    p.then((url) => {
      if (stale || mapRef.current !== map) return;
      const shown = `${url}|${viewKey}`;
      if (shownRadarRef.current !== shown) {
        (map.getSource(RADAR_SOURCE) as ImageSource | undefined)?.updateImage({ url, coordinates: boundsToCoords(viewBox) as never });
        shownRadarRef.current = shown;
      }
      map.setLayoutProperty(RADAR_LAYER, "visibility", "visible");
    }).catch(() => {});
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, viewKey, currentFrame, hidden, loadedCount]);

  // -------------------------------------------------------------------------
  // Place labels follow the echoes (lib/radar/labels.mjs, docs/RADAR.md):
  // major cities always; towns, villages and smaller cities only under an
  // echo in the last ECHO_HOLD_FRAMES loop frames, or inside a warning.
  // -------------------------------------------------------------------------

  // The small places in the loaded tiles for this view, re-read when the map
  // settles after new basemap tiles or a view change.
  function queryPlaces(map: MapLibreMap) {
    if (!map.getSource(PLACES_SOURCE) || !map.getSource(BASEMAP_SOURCE)) return;
    const b = map.getBounds();
    const key = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(5)).join(",");
    const stamp = `${key}|${basemapTilesRef.current}`;
    if (placesQueryRef.current === stamp) return;
    placesQueryRef.current = stamp;
    const seen = new Map<number, Place>();
    const hits = map.querySourceFeatures(BASEMAP_SOURCE, {
      sourceLayer: "place",
      filter: ["in", ["get", "class"], ["literal", DECLUTTER_CLASSES]] as never,
    });
    for (const f of hits) {
      const p = placeFromFeature(f);
      if (!p || seen.has(p.id)) continue;
      const pt = map.project([p.lon, p.lat]);
      if (pt.x < -40 || pt.y < -40 || pt.x > FW + 40 || pt.y > FH + 40) continue;
      seen.set(p.id, { ...p, x: pt.x, y: pt.y });
    }
    setPlaces({ key, list: [...seen.values()] });
  }

  // Fade the labels in and out (feature-state "o", standard easing), adding a
  // place to the source before it fades in and dropping it after it fades out.
  function applyLabels(map: MapLibreMap, target: Set<number>, byId: Map<number, Place>) {
    const st = labelsRef.current;
    const now = performance.now();
    let changed = false;
    for (const id of target) {
      const f = st.fades.get(id);
      if (!st.data.has(id)) {
        const p = byId.get(id);
        if (!p) continue;
        st.data.set(id, p);
        changed = true;
        st.fades.set(id, { from: 0, to: 1, start: now, value: 0 });
      } else if (f && f.to !== 1) {
        st.fades.set(id, { from: f.value, to: 1, start: now, value: f.value });
      }
    }
    for (const id of st.data.keys()) {
      if (target.has(id)) continue;
      const f = st.fades.get(id);
      if (!f || f.to !== 0) st.fades.set(id, { from: f ? f.value : 1, to: 0, start: now, value: f ? f.value : 1 });
    }
    st.shown = target;
    const source = map.getSource(PLACES_SOURCE) as GeoJSONSource | undefined;
    if (changed) source?.setData(placesGeoJSON([...st.data.values()]) as never);
    mapBoxRef.current?.setAttribute("data-radar-labels", String([...target].length));
    if (st.fades.size === 0 || st.raf) return;
    const tick = () => {
      st.raf = 0;
      if (mapRef.current !== map) return;
      const t = performance.now();
      let removed = false;
      for (const [id, f] of st.fades) {
        f.value = fadeOpacity(f.from, f.to, f.start, t, LABEL_FADE_MS);
        map.setFeatureState({ source: PLACES_SOURCE, id }, { o: f.value });
        if (t - f.start >= LABEL_FADE_MS) {
          st.fades.delete(id);
          if (f.to === 0) {
            st.data.delete(id);
            removed = true;
          }
        }
      }
      if (removed) (map.getSource(PLACES_SOURCE) as GeoJSONSource | undefined)?.setData(placesGeoJSON([...st.data.values()]) as never);
      if (st.fades.size > 0) st.raf = requestAnimationFrame(tick);
    };
    st.raf = requestAnimationFrame(tick);
  }

  // Each loop step, new frame mask, new places or warnings: which small places show.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || renderer !== "map" || !map.getSource(PLACES_SOURCE)) return;
    if (health.status === "fallback") return; // the label layers are hidden with the basemap
    const masks = echoMasksRef.current.key === viewKey ? echoMasksRef.current.masks : new Map<string, EchoMask>();
    const list = places.key === viewKey ? places.list : [];
    const radarOn = !hidden && !!currentFrame;
    const target = visiblePlaces({
      places: list,
      masks: frames.map((f) => (productOn && !productMasksLabels(shownId) ? null : masks.get(f.textureUrl) ?? null)),
      frameIndex: radarOn ? shownIndex : -1,
      warnings: !hidden && warnings ? alerts.map((a) => a.polygon) : [],
      previous: labelsRef.current.shown,
    }) as Set<number>;
    // A view whose places are not read yet keeps the labels it has (no flash on a view change).
    if (places.key !== viewKey && labelsRef.current.data.size > 0) return;
    applyLabels(map, target, new Map(list.map((p) => [p.id, p])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, renderer, health.status, viewKey, places, maskVersion, frameKey, shownIndex, currentFrame, hidden, warnings, alerts]);

  // Warning polygons: most severe on top, dimmed when the sync is stale.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const shown = !hidden && warnings ? (drawOrder(alerts) as NwsAlert[]) : [];
    (map.getSource(WARNINGS_SOURCE) as GeoJSONSource | undefined)?.setData(warningsGeoJSON(shown, alertTierColour, warningsStale, STALE_ALPHA) as never);
  }, [mapReady, alerts, warnings, warningsStale, hidden]);

  // -------------------------------------------------------------------------
  // Snapshot every 30 s (and on view change) through the server-side route.
  // A ref holds the latest values so the interval never goes stale.
  // -------------------------------------------------------------------------
  const warningsMode = warningLayer.mode;
  const warningsState = warningLayer.state;
  const snapProduct = (productOn ? shownId : product) as RadarSnapshotMeta["product"];
  const snapRef = useRef({ viewId, bounds, product: snapProduct, warnings, warningsMode, warningsState, newest, ageSeconds, hidden, delayed, count: frames.length, ageClockMs });
  useEffect(() => {
    snapRef.current = { viewId, bounds, product: snapProduct, warnings, warningsMode, warningsState, newest, ageSeconds, hidden, delayed, count: frames.length, ageClockMs };
  });

  useEffect(() => {
    if (!postSnapshots) return;
    const capture = async () => {
      const s = snapRef.current;
      const canvas = mapRef.current ? mapRef.current.getCanvas() : canvasRef.current;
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
  }, [viewId, postSnapshots]);

  // -------------------------------------------------------------------------
  // The view on screen, for overlays drawn over the full-frame radar (the crew
  // pointing at a warning or a place: lib/overlays/crew-point.mjs). Panel
  // radars (embedBounds) do not publish.
  // -------------------------------------------------------------------------
  const publishedPlacesKey = places.key === viewKey ? `${places.key}|${places.list.length}` : "";
  useEffect(() => {
    if (embedBounds || renderer === "pending") return;
    const box = renderer === "map" ? viewBox : bounds;
    if (!box) return;
    const list = places.key === viewKey ? places.list : [];
    publishRadarView({
      viewBox: [box[0], box[1], box[2], box[3]],
      width: FW,
      height: FH,
      projection: renderer === "map" ? "mercator" : "linear",
      places: renderer === "map" ? list.map((p) => ({ name: p.name_en || p["name:en"] || p.name || "", lon: p.lon, lat: p.lat, rank: p.rank })).filter((p) => p.name) : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedBounds, renderer, viewKey, boundsKey, publishedPlacesKey, FW, FH]);
  useEffect(() => {
    if (embedBounds) return;
    return () => publishRadarView(null);
  }, [embedBounds]);

  // The place labels this map shows go to the hub: the only places radar_view,
  // split_view and map-follow may name (never geocoded).
  const reportedPlacesRef = useRef("");
  useEffect(() => {
    if (renderer !== "map" || places.key !== viewKey || !places.list.length) return;
    const k = `${places.key}|${places.list.length}`;
    if (reportedPlacesRef.current === k) return;
    reportedPlacesRef.current = k;
    reportToHub(
      "radar:places",
      places.list.map((p) => ({ name: p.name_en || p["name:en"] || p.name || "", lon: p.lon, lat: p.lat, rank: p.rank })).filter((p) => p.name),
    );
  }, [renderer, places, viewKey]);

  return (
    <div className="absolute inset-0 overflow-hidden" style={{ background: RADAR_PALETTE.background, zIndex: 0 }}>
      {renderer === "2d" ? (
        <canvas
          ref={canvasRef}
          className="absolute inset-0"
          width={FW}
          height={FH}
          style={{ width: "100%", height: "100%", display: "block" }}
        />
      ) : (
        <div
          className="absolute left-0 top-0"
          style={{ width: FW, height: FH, transform: `scale(${stageScale})`, transformOrigin: "0 0" }}
        >
          <div ref={mapBoxRef} data-radar-map={health.status} style={{ position: "absolute", inset: 0 }} />
        </div>
      )}
      <div
        data-radar-attribution
        className="absolute bottom-4 right-4 px-2 py-1 rounded text-[13px] leading-[18px] font-sans whitespace-nowrap"
        style={{ color: ATTRIBUTION_TEXT, background: ATTRIBUTION_BG }}
      >
        {attributionText(renderer === "2d" ? "2d" : health.status).replace(RADAR_ATTRIBUTION, productOn ? productCredit(shownId, answer?.meta ?? null) : RADAR_ATTRIBUTION)}
      </div>
      {pLabel && (
        <div data-radar-product={shownId} className="absolute bottom-4 left-4 flex items-center gap-2 text-[14px] leading-[18px]">
          {pLabel.kicker && (
            <span className="px-2 py-1 rounded font-sans font-medium uppercase tracking-[0.06em] text-[12px]" style={{ color: "#080E0C", background: "#E6EBE9" }}>
              {pLabel.kicker}
            </span>
          )}
          <span className="px-2 py-1 rounded font-mono" style={{ color: RADAR_PALETTE.labels, background: ATTRIBUTION_BG }}>
            {pLabel.text}
          </span>
          {modelHours.length > 1 && (
            <span data-radar-hours className="flex items-center gap-[3px] px-2 py-[7px] rounded" style={{ background: ATTRIBUTION_BG }} aria-label="forecast hours">
              {modelHours.map((h, i) => (
                <span key={`${h}-${i}`} style={{ width: 10, height: 4, borderRadius: 2, background: i === shownIndex ? "#FFFFFF" : "#4A5451" }} />
              ))}
            </span>
          )}
          {pLegend && (pLegend.stops.length > 0 || pLegend.line) && (
            <span className="flex items-center gap-2 px-2 py-1 rounded font-sans text-[12px]" style={{ color: RADAR_PALETTE.labels, background: ATTRIBUTION_BG }}>
              {pLegend.ends[0] && pLegend.stops.length > 0 && <span>{pLegend.ends[0]}</span>}
              {pLegend.stops.length > 0 ? (
                <span className="flex" style={{ height: 10 }}>
                  {pLegend.stops.map((c, i) => (
                    <span key={i} style={{ width: 12, height: 10, background: c }} />
                  ))}
                </span>
              ) : (
                <span style={{ width: 24, height: 2, background: pLegend.line ?? "#E6EBE9" }} />
              )}
              <span>{pLegend.stops.length > 0 ? pLegend.ends[1] ?? "" : pLegend.ends[0]}</span>
              {pLegend.units && pLegend.stops.length > 0 && <span className="font-mono">{pLegend.units}</span>}
            </span>
          )}
          {delayed && (
            <span className="px-2 py-1 rounded bg-black/60" style={{ color: RADAR_PALETTE.labels }}>
              Delayed
            </span>
          )}
        </div>
      )}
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
        <div className={`absolute top-4 ${embedBounds ? "right-4" : "left-4"} text-[12px] px-2 py-1 rounded bg-black/60`} style={{ color: RADAR_PALETTE.labels }}>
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
