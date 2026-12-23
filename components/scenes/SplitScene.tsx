"use client";

// Split View (/scene/split): the two most severe active warnings, a radar zoom
// on each polygon. With one warning, panel B is an approved live camera near
// it when the camera system has one, else one full-width radar zoom. With no
// warning, an honest empty state. Data: the alert sync (useOverlayData), the
// same feed as every data overlay; cameras from /api/scenes/cameras (never in
// a replay).

import { useEffect, useMemo, useState } from "react";
import { io, type Socket } from "socket.io-client";
import RadarOverlay from "@/user/overlays/radar/RadarOverlay";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { sceneWarnings, splitLayout } from "@/lib/scenes/warnings.mjs";
import { SceneStage, Panel, WarningLabel, CameraTile, EmptyState, SAFE_X, PANEL_TOP, HALF_W, SPLIT_H, RIGHT_X, type CameraFeed } from "./SceneKit";

type PanelState = { a: { type: string; value?: string }; b: { type: string; value?: string } };
const panelSnapshot = () => (typeof window === "undefined" ? null : (window as Window & { __derechoSplit?: PanelState }).__derechoSplit ?? null);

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

export function splitWarningSelection(warnings: SceneWarning[], camera: CameraFeed | null, manual: PanelState | null) {
  if (!manual) return { warnings, camera };
  const find = (value?: string) => warnings.find((w) => w.key === value || w.id === value);
  let selected = manual.a.type === "warning" ? [find(manual.a.value)].filter(Boolean) as SceneWarning[] : warnings.slice(0, 1);
  if (manual.b.type === "warning") {
    const second = find(manual.b.value);
    if (second && !selected.some((w) => w.key === second.key)) selected = [...selected, second];
  }
  if (manual.a.type === "auto" && manual.b.type === "auto") return { warnings, camera };
  const useCamera = manual.a.type === "camera" ? manual.a.value : manual.b.type === "camera" ? manual.b.value : undefined;
  return { warnings: selected, camera: useCamera && camera?.cameraId === useCamera ? camera : useCamera ? null : camera };
}

const CAMERA_POLL_MS = 60_000;
const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL ?? "http://localhost:3002";

function RadarPanel({ w, x, warning, stale }: { w: number; x: number; warning: SceneWarning; stale: boolean }) {
  return (
    <Panel x={x} y={PANEL_TOP} w={w} h={SPLIT_H} testId={`radar-${warning.key}`}>
      <RadarOverlay view="national" loop warnings bounds={warning.bounds} frameWidth={w} frameHeight={SPLIT_H} fixedScale={1} snapshots={false} timeZone={warning.timeZone ?? undefined} />
      <WarningLabel event={warning.event} tier={warning.tier} areas={warning.areas} untilText={warning.untilText} stale={stale} />
    </Panel>
  );
}

export function SplitView({ warnings, camera, stale = false, state, manual = null }: { warnings: SceneWarning[]; camera: CameraFeed | null; stale?: boolean; state: "unknown" | "stale" | "ok"; manual?: PanelState | null }) {
  const { warnings: visible, camera: shownCamera } = splitWarningSelection(warnings, camera, manual);
  const { layout, panels } = splitLayout(visible, shownCamera) as { layout: string; panels: SceneWarning[] };
  return (
    <SceneStage testId={`split-${layout}`}>
      {layout === "two-warnings" && (
        <>
          <RadarPanel x={SAFE_X} w={HALF_W} warning={panels[0]} stale={stale} />
          <RadarPanel x={RIGHT_X} w={HALF_W} warning={panels[1]} stale={stale} />
        </>
      )}
      {layout === "warning-camera" && camera && (
        <>
          <RadarPanel x={SAFE_X} w={HALF_W} warning={panels[0]} stale={stale} />
          <Panel x={RIGHT_X} y={PANEL_TOP} w={HALF_W} h={SPLIT_H} testId="camera">
            <CameraTile feed={camera} />
          </Panel>
        </>
      )}
      {layout === "single" && <RadarPanel x={SAFE_X} w={1920 - 2 * SAFE_X} warning={panels[0]} stale={stale} />}
      {layout === "empty" && state !== "unknown" && <EmptyState testId="no-warnings" title="No warnings with a polygon in effect" detail="Split View shows the two most severe active warnings." />}
    </SceneStage>
  );
}

/** Live camera near the only warning (Split View panel B); null in a replay or when none is live. */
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

export default function SplitScene() {
  const { data, receivedAt } = useOverlayData();
  const now = useNow(5_000);
  const sw = useMemo(() => sceneWarnings(data, receivedAt, now) as { state: "unknown" | "stale" | "ok"; mode: string | null; warnings: SceneWarning[] }, [data, receivedAt, now]);
  const only = sw.warnings.length === 1 ? sw.warnings[0] : null;
  const camera = useSplitCamera(only, sw.mode, !!only);
  const [manualState, setManualState] = useState<{ ready: boolean; value: PanelState | null }>({ ready: false, value: null });
  const manual = manualState.ready ? manualState.value : panelSnapshot();
  useEffect(() => {
    const update = (e: Event) => {
      const detail = (e as CustomEvent<PanelState>).detail;
      if (detail) { setManualState({ ready: true, value: detail }); (window as Window & { __derechoSplit?: PanelState }).__derechoSplit = detail; }
    };
    const socket: Socket = io(SOCKET_URL, { transports: ["websocket", "polling"] });
    socket.on("split:view", (detail: PanelState) => update(new CustomEvent("split:view", { detail })));
    window.addEventListener("split:view", update);
    return () => { window.removeEventListener("split:view", update); socket.disconnect(); };
  }, []);
  return <SplitView warnings={sw.warnings} camera={camera} stale={sw.state === "stale"} state={sw.state} manual={manual} />;
}
