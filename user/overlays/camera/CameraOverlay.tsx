"use client";

// Camera (editorial). A licence-checked public camera's frame, top right,
// with the place, a LIVE or "Snapshot <time>" label and the credit line.
// Its only props are sourceId and cameraId: everything it draws comes from
// /api/cameras/view, which re-checks the licence on the server (kill switch,
// terms re-check, verdict, the camera in its source's list) and probes the
// frame. The frame itself comes through /api/cameras/frame, which serves
// nothing for a blocked source. No credit line, no camera: the view never
// draws a frame without its credit.

import { useEffect, useState } from "react";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import { COLOR, SHADOW } from "@/lib/overlays/format.mjs";
import "@/user/overlays/shared/overlays.css";

export interface CameraViewModel {
  show: boolean;
  credit: string | null;
  place: string | null;
  source?: string | null;
  label: string | null;
  live: boolean;
  frameUrl: string | null;
}

export const CAMERA_BOX = { left: 1328, top: 48, width: 544, imageWidth: 528, imageHeight: 297 };

/** The camera card in 1920x1080 coordinates. Pure. Draws nothing without a frame and a credit. */
export function CameraView({ view, phase }: { view: CameraViewModel | null; phase?: AnimationPhase }) {
  if (!view || !view.show || !view.frameUrl || !view.credit || !view.credit.trim()) return null;
  const b = CAMERA_BOX;
  return (
    <div
      data-overlay="camera"
      data-live={view.live ? "true" : "false"}
      style={{
        position: "absolute",
        left: b.left,
        top: b.top,
        width: b.width,
        boxSizing: "border-box",
        padding: 8,
        background: COLOR.surface,
        border: `1px solid ${COLOR.border}`,
        borderRadius: 12,
        boxShadow: SHADOW,
        opacity: phase === "leaving" ? 0 : 1,
        transition: "opacity 400ms ease",
      }}
    >
      <div style={{ position: "relative", width: b.imageWidth, height: b.imageHeight, borderRadius: 6, overflow: "hidden", background: COLOR.black }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img data-part="frame" src={view.frameUrl} alt="" width={b.imageWidth} height={b.imageHeight} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
        <div
          data-part="label"
          style={{ position: "absolute", left: 10, top: 10, display: "flex", alignItems: "center", gap: 6, padding: "3px 8px", borderRadius: 6, background: "rgba(8,14,12,0.78)", color: COLOR.textPrimary, fontSize: 16, lineHeight: "20px", fontWeight: 500, whiteSpace: "nowrap" }}
        >
          {view.live ? <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: COLOR.textPrimary, display: "inline-block" }} /> : null}
          {view.label}
        </div>
      </div>
      {view.place ? (
        <div data-part="place" style={{ marginTop: 8, padding: "0 4px", color: COLOR.textPrimary, fontSize: 20, lineHeight: "26px", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {view.place}
        </div>
      ) : null}
      <div data-part="credit" style={{ marginTop: 2, padding: "0 4px", color: COLOR.textMuted, fontSize: 16, lineHeight: "21px", fontWeight: 400, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {view.credit}
      </div>
    </div>
  );
}

interface CameraProps {
  sourceId?: string;
  cameraId?: string;
  phase?: AnimationPhase;
}

const POLL_MS = 30_000;

export default function CameraOverlay({ sourceId = "", cameraId = "", phase }: CameraProps) {
  const [view, setView] = useState<CameraViewModel | null>(null);
  useEffect(() => {
    setView(null);
    if (!sourceId || !cameraId) return;
    let stop = false;
    const load = async () => {
      try {
        const r = await fetch(`/api/cameras/view?sourceId=${encodeURIComponent(sourceId)}&cameraId=${encodeURIComponent(cameraId)}`, { cache: "no-store" });
        const j = await r.json();
        if (!stop) setView(j && j.show ? (j as CameraViewModel) : null);
      } catch {
        if (!stop) setView(null);
      }
    };
    void load();
    const t = setInterval(load, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [sourceId, cameraId]);
  return (
    <Stage1080>
      <CameraView view={view} phase={phase} />
    </Stage1080>
  );
}
