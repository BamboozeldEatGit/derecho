"use client";

// Split View (/scene/split). Layouts and panels: lib/scenes/split-layout.mjs.
//
//   two-panel  A and B, 856 x 640 (x 96 / x 968, y 118): two warnings, or
//              whatever the presenters chose (a warning, a place, county or
//              state, an MD, a watch, an SPC outlook day, an approved live
//              camera).
//   radar-cam  one radar panel x 96-1392, y 118-910, and the right column:
//              the crew at its top, the camera (408 x 230) bottom-aligned
//              with the radar, fully off the map.
//   single     one warning and no camera: one full-width zoom.
//
// Automatic by default (the two most severe warnings, or one warning and an
// approved live camera near it). Presenters (split_view), the runner's shot
// plans and map-follow set panels and the layout through the hub
// (lib/scenes/view-hub.mjs, "view:update"), so every page agrees; a page that
// connects later gets the state at once. A chosen panel whose data goes stale
// (warning ended, camera gone, MD / watch over) falls back to auto. The page
// reports what it drew (split:rendered) for the crew and crew_point.
//
// Labels bottom left inside each panel (alert name exactly as NWS gives it,
// areas, "Until <time>" in the counties' zone; "MD 1234" with SPC's
// concerning line; the watch name and number; the camera's place and credit).
// Panels: neutral/925 with a 1 px neutral/800 border. Mint never on a map.
// The empty forest around the panels carries the slow dot grid.

import { useEffect, useMemo, useState } from "react";
import RadarOverlay from "@/user/overlays/radar/RadarOverlay";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { alertColor, alertPalette } from "@/lib/overlays/format.mjs";
import { sceneWarnings } from "@/lib/scenes/warnings.mjs";
import { resolveSplit, renderedSummary } from "@/lib/scenes/split-layout.mjs";
import { mercatorFit, projectToFrame } from "@/lib/overlays/crew-point.mjs";
import { useViewState, reportToHub, type SpcMd, type SpcWatch, type SplitPanelChoice } from "@/lib/scenes/useViewState";
import { SceneStage, Panel, PanelLabel, CreditChip, EmptyState, type CameraFeed } from "./SceneKit";
import { OutlookMap, useOutlook, watchColour, MD_LINE } from "./OutlookScene";
import { issuedText } from "@/lib/scenes/outlook.mjs";

type Bounds = [number, number, number, number];
export interface SceneWarning {
  key: string;
  id: string;
  event: string;
  tier: string;
  severity: string;
  areas: string[];
  place: string | null;
  timeZone: string | null;
  until: string | null;
  untilText: string | null;
  rings: [number, number][][];
  bounds: Bounds | null;
}
type Rect = { x: number; y: number; w: number; h: number };
type ResolvedPanel = { slot: "a" | "b"; rect: Rect; type: string; source: string; data: Record<string, unknown> };

const CAMERA_POLL_MS = 60_000;
const areasText = (areas: string[]) => (areas.length > 3 ? `${areas.slice(0, 3).join("; ")} +${areas.length - 3} more` : areas.join("; "));

/** An MD outline or watch counties drawn over a panel's radar, projected the way the radar fits its bounds. */
function SpcOutline({ rect, bounds, md, watch }: { rect: Rect; bounds: Bounds; md?: SpcMd | null; watch?: SpcWatch | null }) {
  const view = { viewBox: mercatorFit(bounds, rect.w, rect.h) as Bounds, rect: { x: 0, y: 0, w: rect.w, h: rect.h }, projection: "mercator" as const };
  const path = (ring: [number, number][]) => ring.map(([lon, lat], i) => { const p = projectToFrame(lon, lat, view); return `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join("") + "Z";
  let d = "";
  let colour = MD_LINE;
  if (md?.polygon) d = path(md.polygon);
  if (watch?.geometry?.type === "MultiPolygon") {
    colour = watchColour(watch.event);
    for (const poly of watch.geometry.coordinates as [number, number][][][]) for (const ring of poly) d += path(ring);
  }
  if (!d) return null;
  return (
    <svg className="absolute inset-0 pointer-events-none" width={rect.w} height={rect.h} style={{ zIndex: 10 }} aria-hidden>
      <path d={d} fill={watch ? colour : "none"} fillOpacity={watch ? 0.18 : 0} stroke={colour} strokeWidth={md ? 3 : 2} strokeDasharray={md ? "9 6" : undefined} />
    </svg>
  );
}

function OutlookPanel({ rect, day, stale }: { rect: Rect; day: number; stale: boolean }) {
  const outlook = useOutlook(day);
  const [, setStatus] = useState("loading");
  const { data } = useOverlayData();
  const tz = data?.bug?.timeZone || "America/Chicago";
  return (
    <>
      <OutlookMap outlook={outlook} onStatus={setStatus} width={rect.w} height={rect.h} bounds={[-125, 24, -66.5, 49.5]} />
      <PanelLabel title={`SPC Day ${day} Convective Outlook`} detail={outlook?.ok ? issuedText(outlook.issued, tz) : outlook?.error ?? null} stale={stale} bottom={16} />
      <CreditChip text="Outlook: NOAA SPC" />
    </>
  );
}

function CameraPanel({ feed, small }: { feed: CameraFeed; small: boolean }) {
  if (!feed?.credit || !feed.frameUrl) return null;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={feed.frameUrl} alt={feed.place ?? "camera"} className="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      <PanelLabel title={feed.live ? `LIVE${feed.place ? ` · ${feed.place}` : ""}` : feed.place ?? feed.label ?? "Camera"} small={small} bottom={small ? 40 : 52} />
      <CreditChip text={`Camera: ${feed.credit}`} style={small ? { right: 8, bottom: 8, fontSize: 12 } : undefined} />
    </>
  );
}

function PanelBody({ p, stale }: { p: ResolvedPanel; stale: boolean }) {
  const d = p.data as Record<string, unknown> & { bounds?: Bounds };
  const radar = (bounds: Bounds, tz?: string | null) => (
    <RadarOverlay view="national" loop warnings bounds={bounds} frameWidth={p.rect.w} frameHeight={p.rect.h} fixedScale={1} snapshots={false} timeZone={tz ?? undefined} />
  );
  if (p.type === "camera") return <CameraPanel feed={d as unknown as CameraFeed} small={p.rect.w < 600} />;
  if (p.type === "outlook") return <OutlookPanel rect={p.rect} day={Number(d.day) || 1} stale={stale} />;
  if (!d.bounds) return null;
  if (p.type === "warning") {
    const w = d as unknown as SceneWarning;
    const fill = alertColor({ event: w.event, tier: w.tier });
    return (
      <>
        {radar(d.bounds, w.timeZone)}
        <PanelLabel title={w.event} detail={[areasText(w.areas ?? []), w.untilText].filter(Boolean).join(" · ")} colour={fill ? alertPalette(fill).ink : null} stale={stale} />
      </>
    );
  }
  if (p.type === "md") {
    const md = d as unknown as SpcMd;
    return (
      <>
        {radar(d.bounds)}
        <SpcOutline rect={p.rect} bounds={d.bounds} md={md} />
        <PanelLabel title={`Mesoscale Discussion ${md.number}`} detail={[md.concerning, md.untilText].filter(Boolean).join(" · ")} colour={MD_LINE} stale={stale} />
      </>
    );
  }
  if (p.type === "watch") {
    const w = d as unknown as SpcWatch;
    return (
      <>
        {radar(d.bounds)}
        <SpcOutline rect={p.rect} bounds={d.bounds} watch={w} />
        <PanelLabel title={`${w.event} ${w.number}`} detail={w.untilText} colour={watchColour(w.event)} stale={stale} />
      </>
    );
  }
  // A place, county or state the presenter named.
  return (
    <>
      {radar(d.bounds)}
      <PanelLabel title={String(d.label ?? "")} detail="Radar" stale={stale} />
    </>
  );
}

export function SplitView({ resolved, stale = false, state }: { resolved: ReturnType<typeof resolveSplit>; stale?: boolean; state: "unknown" | "stale" | "ok" }) {
  return (
    <SceneStage testId={`split-${resolved.layout}`} grid>
      {resolved.panels.map((p) => (
        <Panel key={`${p.slot}:${p.type}:${(p.data as { key?: string; id?: string; cameraId?: string })?.key ?? (p.data as { id?: string })?.id ?? (p.data as { cameraId?: string })?.cameraId ?? ""}`} x={p.rect.x} y={p.rect.y} w={p.rect.w} h={p.rect.h} testId={`${p.slot}-${p.type}`}>
          <PanelBody p={p as ResolvedPanel} stale={stale} />
        </Panel>
      ))}
      {resolved.layout === "empty" && state !== "unknown" && <EmptyState testId="no-warnings" title="No warnings with a polygon in effect" detail="Split View shows the two most severe active warnings." />}
    </SceneStage>
  );
}

/** Live camera near the only warning (auto radar-cam); null in a replay or when none is live. */
export function useSplitCamera(warning: SceneWarning | null, mode: string | null, enabled: boolean) {
  const [cameraState, setCameraState] = useState<{ key: string; camera: CameraFeed | null }>({ key: "", camera: null });
  const ringsKey = warning ? JSON.stringify(warning.rings) : "";
  useEffect(() => {
    if (!enabled || !warning || mode !== "live") return;
    let cancelled = false;
    const load = async () => {
      try {
        const r = await fetch("/api/scenes/cameras", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ rings: warning.rings, limit: 1, mode, warningCount: 1 }),
        });
        const body = await r.json();
        const feed = Array.isArray(body?.feeds) ? body.feeds[0] : null;
        if (!cancelled) setCameraState({ key: ringsKey, camera: feed && feed.live && feed.credit ? feed : null });
      } catch {
        if (!cancelled) setCameraState({ key: ringsKey, camera: null });
      }
    };
    load();
    const id = setInterval(load, CAMERA_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringsKey, mode, enabled]);
  return cameraState.key === ringsKey ? cameraState.camera : null;
}

/** A presenter-chosen camera (from the approved queue): its frame through the camera overlay's own server check. Never in a replay. */
function chosenCameraFeed(p: SplitPanelChoice, mode: string | null): CameraFeed | null {
  if (mode !== "live" || !p.cameraId || !p.sourceId || !p.credit) return null;
  return {
    sourceId: p.sourceId,
    cameraId: p.cameraId,
    credit: p.credit,
    place: p.label ?? null,
    source: null,
    label: null,
    live: true,
    frameUrl: `/api/cameras/frame?sourceId=${encodeURIComponent(p.sourceId)}&cameraId=${encodeURIComponent(p.cameraId)}`,
  };
}

export default function SplitScene() {
  const { data, receivedAt } = useOverlayData();
  const now = useNow(5_000);
  const view = useViewState();
  const sw = useMemo(() => sceneWarnings(data, receivedAt, now) as { state: "unknown" | "stale" | "ok"; mode: string | null; warnings: SceneWarning[] }, [data, receivedAt, now]);
  const withPolygon = sw.warnings.filter((w) => w.bounds);
  const only = withPolygon.length === 1 ? withPolygon[0] : null;
  const camera = useSplitCamera(only, sw.mode, !!only);
  const resolved = useMemo(
    () =>
      resolveSplit({
        split: view?.split ?? null,
        warnings: withPolygon,
        autoCamera: camera,
        cameraFeed: (p: SplitPanelChoice) => chosenCameraFeed(p, sw.mode),
        mds: view?.spcData?.mds ?? [],
        watches: view?.spcData?.watches ?? [],
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, sw, camera],
  );
  const summary = JSON.stringify(renderedSummary(resolved));
  useEffect(() => {
    reportToHub("split:rendered", JSON.parse(summary));
  }, [summary]);
  return <SplitView resolved={resolved} stale={sw.state === "stale"} state={sw.state} />;
}

