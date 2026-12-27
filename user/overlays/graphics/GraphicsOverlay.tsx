"use client";
/* eslint-disable @typescript-eslint/no-explicit-any -- the layout plan is the hub's JSON (lib/graphics/spec.mjs layoutGraphic) */

// On-air graphics (docs/DESIGN.md §12): the meteorologists compose them with
// their graphic tool from a typed spec; the hub lays each one out
// (lib/graphics/spec.mjs) and keeps the one record (lib/graphics/desk.mjs).
// This overlay only draws that layout: every line, size and position comes
// from the hub, so every /N page and /streamout show the same graphic. Nothing
// here reads model text as markup; every string is drawn as plain text.
//
// Components (docs/DESIGN.md §5): card (#0F1513, 1 px #1D2522, radius 12,
// padding 24, no shadow), Label kicker (mint for the one accent per view,
// else muted), title (H1 48 or H2 32), stat (Display Light 96/88 on the
// dot-matrix number backdrop), list, table, ranked bars, key-value rows,
// legend, chips, alert pill (NWS colour, textOn text, exact NWS name), small
// timeline, mini map (radar / warnings / outlook), and the source + as-of
// footer. Motion: fade + 18 px rise in 420 ms (enter ease), out 320 ms (exit
// ease), one after the other. Hidden on a scene where its slot is not shown
// or a zone now sits under it (the camera, a scene's own card).

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import DerechoIcon from "@/user/overlays/shared/DerechoIcon";
import DotMatrix from "@/user/overlays/shared/DotMatrix";
import { STALE_STYLE, alertPalette, alertColorForEvent, dataState } from "@/lib/overlays/format.mjs";
import { TOKENS, MOTION, TYPE_CSS, visibleOn, MAP_REGIONS, SPC_CATEGORIES } from "@/lib/graphics/view.mjs";
import { useGraphics, type GraphicEntry, type GraphicsSnapshot } from "@/lib/graphics/useGraphics";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import { sceneForPath } from "@/lib/overlays/crew-point.mjs";
import "@/user/overlays/shared/overlays.css";

type Css = React.CSSProperties;
const T = TYPE_CSS as Record<string, Css>;
const line = (style: string, extra: Css = {}): Css => ({ ...T[style], whiteSpace: "pre", overflow: "hidden", ...extra });
const nb = (s: string) => String(s ?? "");

// ---------------------------------------------------------------------------
// Blocks

function StatBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="stat" style={{ position: "relative", width: w, height: b.h }}>
      <div aria-hidden data-part="number-backdrop" data-tint={b.backdrop} style={{ position: "absolute", left: 0, top: 0, width: w, height: b.numH, opacity: 0.45, overflow: "hidden", borderRadius: 8 }}>
        <DotMatrix color={b.tint} width={w} height={b.numH} pitch={10} cell={8} fade="left" seed={11} />
      </div>
      <div style={{ position: "absolute", left: 0, top: 8, display: "flex", alignItems: "baseline", gap: 8 }}>
        <span data-part="stat-value" style={line(b.style, { color: TOKENS.textPrimary, fontVariantNumeric: "tabular-nums" })}>{b.value}</span>
        {b.unit && <span data-part="stat-unit" style={line("unit", { color: TOKENS.textMuted })}>{b.unit}</span>}
      </div>
      {b.label && (
        <div style={{ position: "absolute", left: 0, top: b.numH + 8 }}>
          {b.label.map((l: string, i: number) => (
            <div key={i} data-part="stat-label" style={line("h3", { color: TOKENS.textPrimary })}>{l}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function ListBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="list" style={{ width: w }}>
      {b.items.map((it: any, i: number) => (
        <div key={i} data-part="list-row" style={{ height: b.rowH, display: "flex", alignItems: "center", gap: 12, borderTop: i ? `1px solid ${TOKENS.border}` : "none" }}>
          {it.n != null && <span style={line("data", { color: TOKENS.textMuted, width: 20, flex: "none" })}>{it.n}</span>}
          {it.tab && <span data-part="alert-tab" data-event={it.alertEvent} style={{ width: 8, height: 28, borderRadius: 2, background: it.tab, flex: "none" }} />}
          {it.icon && <DerechoIcon name={it.icon} size={24} color={TOKENS.textPrimary} />}
          <span data-part="text" style={line("h3", { color: TOKENS.textPrimary, minWidth: 0 })}>{it.text}</span>
        </div>
      ))}
    </div>
  );
}

function TableBlock({ b, w }: { b: any; w: number }) {
  const cell = (ci: number, numeric: boolean, head = false): Css => ({ width: b.colW[ci], flex: "none", textAlign: numeric && ci > 0 ? "right" : "left", ...(head ? line("h3", { color: TOKENS.textMuted }) : numeric ? line("data", { color: TOKENS.textPrimary }) : line("h3", { color: TOKENS.textPrimary })) });
  return (
    <div data-block="table" style={{ width: w }}>
      <div style={{ height: b.headH, display: "flex", alignItems: "center", gap: b.gapX, borderBottom: `1px solid ${TOKENS.border}` }}>
        {b.columns.map((c: string, ci: number) => (
          <span key={ci} data-part="th" style={cell(ci, b.numeric[ci], true)}>{c}</span>
        ))}
      </div>
      {b.rows.map((r: string[], ri: number) => (
        <div key={ri} data-part="tr" style={{ height: b.rowH, display: "flex", alignItems: "center", gap: b.gapX, borderTop: ri ? `1px solid ${TOKENS.border}` : "none" }}>
          {r.map((c, ci) => (
            <span key={ci} data-part="td" style={cell(ci, b.numeric[ci])}>{c}</span>
          ))}
        </div>
      ))}
    </div>
  );
}

function BarsBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="bars" style={{ width: w }}>
      {b.items.map((it: any, i: number) => (
        <div key={i} data-part="bar-row" style={{ position: "relative", height: b.rowH }}>
          <span style={line("h3", { position: "absolute", left: 0, top: 8, color: TOKENS.textPrimary })}>{it.label}</span>
          <span style={{ position: "absolute", left: b.barX, top: 16, width: b.barW, height: 12, borderRadius: 6, background: TOKENS.surfaceRaised }} />
          <span data-part="bar" style={{ position: "absolute", left: b.barX, top: 16, width: Math.max(6, Math.round(b.barW * it.frac)), height: 12, borderRadius: 6, background: TOKENS.neutral500 }} />
          <span style={line("data", { position: "absolute", right: 0, top: 8, color: TOKENS.textPrimary, textAlign: "right", fontVariantNumeric: "tabular-nums" })}>{it.value}</span>
        </div>
      ))}
    </div>
  );
}

function KvBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="kv" style={{ width: w }}>
      {b.rows.map((r: any, i: number) => (
        <div key={i} data-part="kv-row" style={{ height: b.rowH, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, borderTop: i ? `1px solid ${TOKENS.border}` : "none" }}>
          <span style={line("h3", { color: TOKENS.textMuted })}>{r.label}</span>
          <span style={line("data", { color: TOKENS.textPrimary, fontVariantNumeric: "tabular-nums" })}>{r.value}</span>
        </div>
      ))}
    </div>
  );
}

function Swatch({ color }: { color: string }) {
  return <span data-part="swatch" style={{ width: 18, height: 18, borderRadius: 3, background: color, flex: "none" }} />;
}

function LegendBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="legend" style={{ width: w }}>
      {b.items.map((it: any, i: number) => (
        <div key={i} data-part="legend-row" style={{ height: b.rowH, display: "flex", alignItems: "center", gap: 12 }}>
          <Swatch color={it.swatch} />
          <span style={line("h3", { color: TOKENS.textPrimary, flex: 1, minWidth: 0 })}>{it.name}</span>
          {it.count && <span style={line("data", { color: TOKENS.textPrimary })}>{it.count}</span>}
        </div>
      ))}
    </div>
  );
}

function Chip({ text, icon, style }: { text: string; icon?: string | null; style?: Css }) {
  return (
    <span data-part="chip" style={{ height: 32, display: "inline-flex", alignItems: "center", gap: 8, padding: "0 12px", borderRadius: TOKENS.radiusChip, background: TOKENS.surfaceRaised, boxSizing: "border-box", ...style }}>
      {icon && <DerechoIcon name={icon} size={20} color={TOKENS.textMuted} />}
      <span style={line("chip", { color: TOKENS.textMuted })}>{text}</span>
    </span>
  );
}

function ChipsBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="chips" style={{ position: "relative", width: w, height: b.h }}>
      {b.rows.map((row: any[], ri: number) =>
        row.map((c, ci) => <Chip key={`${ri}-${ci}`} text={c.text} icon={c.icon} style={{ position: "absolute", left: c.x, top: ri * 40, width: c.w }} />),
      )}
    </div>
  );
}

/** The alert pill: the alert's NWS colour, textOn() text and icon, the exact NWS name (the band also carries its detail inside). */
function AlertPill({ b, withDetail = false }: { b: any; withDetail?: boolean }) {
  return (
    <span data-block="alert" data-event={b.event} style={{ height: 40, width: b.pillW ?? b.w, boxSizing: "border-box", display: "inline-flex", alignItems: "center", gap: 8, padding: "0 16px", borderRadius: 9999, background: b.fill, flex: "none" }}>
      <DerechoIcon name="map/warning-polygon" size={20} color={b.text} />
      <span style={line("h3", { color: b.text })}>{b.event}</span>
      {withDetail && b.detail && <span style={line("h3", { color: b.text, fontWeight: 400, marginLeft: 4 })}>{b.detail}</span>}
    </span>
  );
}

/** On a card: the pill, then its detail beside it (or under it when the row is narrow). */
function AlertBlock({ b, w }: { b: any; w: number }) {
  return (
    <div style={{ position: "relative", width: w, height: b.h }}>
      <AlertPill b={b} />
      {b.detail && <span data-part="alert-detail" style={line("h3", { position: "absolute", left: b.beside ? b.pillW + 12 : 0, top: b.beside ? 6 : 48, color: TOKENS.textPrimary })}>{b.detail}</span>}
    </div>
  );
}

function TimelineBlock({ b, w }: { b: any; w: number }) {
  return (
    <div data-block="timeline" style={{ position: "relative", width: w, height: b.h }}>
      <span aria-hidden style={{ position: "absolute", left: b.timeW + 16 + 5, top: b.rowH / 2, width: 2, height: b.rowH * (b.items.length - 1), background: TOKENS.border }} />
      {b.items.map((it: any, i: number) => (
        <div key={i} data-part="timeline-row" style={{ position: "absolute", left: 0, top: i * b.rowH, height: b.rowH, width: w, display: "flex", alignItems: "center" }}>
          <span style={line("data", { color: TOKENS.textMuted, width: b.timeW, flex: "none" })}>{it.time}</span>
          <span style={{ marginLeft: 16, width: 12, height: 12, borderRadius: 9999, background: TOKENS.surface, border: `2px solid ${TOKENS.textMuted}`, boxSizing: "border-box", flex: "none" }} />
          <span style={line("h3", { color: TOKENS.textPrimary, marginLeft: 16, minWidth: 0 })}>{it.text}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mini map: US Census borders (us-atlas) in an equirectangular frame, so the
// radar frame (an MRMS lat/lon grid) maps onto it exactly; warning outlines in
// their NWS colours; or SPC's categorical outlook in SPC's colours. Forest
// land, never mint UI on it; a legend of only what is visible; its credit.

type Bounds = [number, number, number, number];
let statesPromise: Promise<any> | null = null;
function loadStates() {
  if (!statesPromise) {
    statesPromise = Promise.all([import("us-atlas/states-10m.json"), import("topojson-client")]).then(([mod, topo]) => {
      const t = (mod as any).default ?? mod;
      return { mesh: topo.mesh(t, t.objects.states, (a: any, b: any) => a !== b), nation: topo.mesh(t, t.objects.nation) };
    });
  }
  return statesPromise;
}

function fitFrame(b: Bounds, w: number, h: number) {
  const [W, S, E, N] = b;
  const k = Math.cos((((S + N) / 2) * Math.PI) / 180);
  const spanX = (E - W) * k;
  const spanY = N - S;
  const scale = Math.min(w / spanX, h / spanY);
  const ox = (w - spanX * scale) / 2;
  const oy = (h - spanY * scale) / 2;
  return { x: (lon: number) => ox + (lon - W) * k * scale, y: (lat: number) => oy + (N - lat) * scale };
}

function pathOf(lines: number[][][], f: ReturnType<typeof fitFrame>) {
  return lines.map((l) => l.map(([lon, lat], i) => `${i ? "L" : "M"}${f.x(lon).toFixed(1)},${f.y(lat).toFixed(1)}`).join("")).join("");
}

function bboxOfRings(rings: number[][][]): Bounds | null {
  let W = Infinity, S = Infinity, E = -Infinity, N = -Infinity;
  for (const r of rings ?? []) for (const [x, y] of r) {
    W = Math.min(W, x); E = Math.max(E, x); S = Math.min(S, y); N = Math.max(N, y);
  }
  return Number.isFinite(W) ? [W, S, E, N] : null;
}
const inBounds = (bb: Bounds | null, b: Bounds) => !!bb && bb[0] < b[2] && bb[2] > b[0] && bb[1] < b[3] && bb[3] > b[1];

export function MiniMap({ b, w, alertData, radarFrame, outlook }: { b: any; w: number; alertData: any; radarFrame?: { url: string; bounds: Bounds } | null; outlook?: any }) {
  const [geo, setGeo] = useState<any>(null);
  useEffect(() => {
    let live = true;
    loadStates().then((g) => live && setGeo(g)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const warnings = (alertData?.warnings?.items ?? []) as any[];
  let bounds: Bounds = (MAP_REGIONS as any)[b.region] ?? (MAP_REGIONS as any).national;
  const focus = /^alert:(.+)$/.exec(b.region ?? "");
  if (focus) {
    const wv = warnings.find((x) => x.id === focus[1] || x.key === focus[1]);
    const bb = wv ? bboxOfRings(wv.polygons) : null;
    if (bb) {
      const px = Math.max(0.6, (bb[2] - bb[0]) * 0.8);
      const py = Math.max(0.4, (bb[3] - bb[1]) * 0.8);
      bounds = [bb[0] - px, bb[1] - py, bb[2] + px, bb[3] + py];
    }
  }
  const h = b.mapH;
  const f = fitFrame(bounds, w, h);
  const showWarnings = b.view !== "outlook";
  const visible = showWarnings ? warnings.filter((x) => inBounds(bboxOfRings(x.polygons), bounds)) : [];
  const legend: { name: string; color: string }[] = [];
  if (showWarnings) {
    for (const x of visible) if (!legend.some((l) => l.name === x.event)) legend.push({ name: x.event, color: alertPalette(alertColorForEvent(x.event) ?? TOKENS.textMuted).ink });
  } else {
    for (const c of [...(outlook?.categories ?? [])].sort((a: any, z: any) => z.level - a.level)) legend.push({ name: c.name ?? c.legend, color: c.fill ?? (SPC_CATEGORIES as any)[c.name] ?? TOKENS.textMuted });
  }
  const credit = b.view === "outlook" ? "Outlook: NOAA SPC · Borders: US Census Bureau" : `${b.view === "radar" ? "Radar: NOAA MRMS · " : ""}Alerts: NWS · Borders: US Census Bureau`;
  const fx = f.x(bounds[0]);
  return (
    <div data-block="map" data-view={b.view} style={{ width: w, height: b.h }}>
      <div style={{ position: "relative", width: w, height: h, borderRadius: 8, overflow: "hidden", background: TOKENS.forest, border: `1px solid ${TOKENS.border}`, boxSizing: "border-box" }}>
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ position: "absolute", inset: 0 }} aria-hidden>
          {b.view === "outlook" &&
            (outlook?.categories ?? []).map((c: any, i: number) => (
              <path key={i} d={geomPath(c.geometry, f)} fill={c.fill ?? "none"} fillOpacity={0.55} stroke={c.stroke ?? c.fill ?? "none"} strokeWidth={1} />
            ))}
          {b.view === "radar" && radarFrame && <image href={radarFrame.url} x={f.x(radarFrame.bounds[0])} y={f.y(radarFrame.bounds[3])} width={f.x(radarFrame.bounds[2]) - f.x(radarFrame.bounds[0])} height={f.y(radarFrame.bounds[1]) - f.y(radarFrame.bounds[3])} preserveAspectRatio="none" style={{ imageRendering: "pixelated" }} />}
          {geo && <path d={pathOf(geo.mesh.coordinates, f)} fill="none" stroke="#5A6360" strokeWidth={0.75} />}
          {geo && <path d={pathOf(geo.nation.coordinates, f)} fill="none" stroke="#79837F" strokeWidth={1} />}
          {showWarnings &&
            visible.map((x, i) => {
              const c = alertColorForEvent(x.event) ?? TOKENS.textMuted;
              return <path key={i} data-event={x.event} d={x.polygons.map((r: number[][]) => r.map(([lon, lat], j) => `${j ? "L" : "M"}${f.x(lon).toFixed(1)},${f.y(lat).toFixed(1)}`).join("") + "Z").join("")} fill={c} fillOpacity={0.18} stroke={c} strokeWidth={2} />;
            })}
        </svg>
        <span data-part="map-credit" style={{ position: "absolute", right: 8, bottom: 8, padding: "2px 8px", borderRadius: 4, background: "rgba(8, 14, 12, 0.85)", color: "#C5CCCA", fontSize: 14, lineHeight: "20px", whiteSpace: "nowrap" }}>{credit}</span>
        <span hidden data-fx={fx} />
      </div>
      <div data-part="map-legend" style={{ marginTop: 8, height: 28, display: "flex", alignItems: "center", gap: 16, overflow: "hidden", whiteSpace: "nowrap" }}>
        {legend.slice(0, 3).map((l) => (
          <span key={l.name} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Swatch color={l.color} />
            <span style={line("h3", { color: TOKENS.textPrimary })}>{l.name}</span>
          </span>
        ))}
        {legend.length > 3 && <span style={line("h3", { color: TOKENS.textMuted })}>+{legend.length - 3} more</span>}
      </div>
    </div>
  );
}

function geomPath(g: any, f: ReturnType<typeof fitFrame>) {
  if (!g) return "";
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  return polys.map((p: number[][][]) => p.map((r) => r.map(([lon, lat], i) => `${i ? "L" : "M"}${f.x(lon).toFixed(1)},${f.y(lat).toFixed(1)}`).join("") + "Z").join("")).join("");
}

// ---------------------------------------------------------------------------
// One graphic

export type GraphicPhase = "entering" | "visible" | "exiting";

export interface GraphicViewProps {
  entry: Pick<GraphicEntry, "id" | "slot" | "spec" | "layout">;
  /** This graphic carries the view's one mint accent (its kicker). */
  accent?: boolean;
  phase?: GraphicPhase;
  delayMs?: number;
  stale?: boolean;
  /** Test and preview renders only: a "Sample" chip (docs/DESIGN.md §9). */
  sample?: boolean;
  alertData?: any;
  radarFrame?: { url: string; bounds: Bounds } | null;
  outlook?: any;
}

/** One graphic in 1920x1080 coordinates, exactly as laid out by the hub. Pure (the mini map loads its borders). */
export function GraphicView({ entry, accent = true, phase = "visible", delayMs = 0, stale = false, sample = false, alertData = null, radarFrame = null, outlook = null }: GraphicViewProps) {
  const L = entry.layout;
  const r = L.rect;
  const cls = phase === "entering" ? "derecho-gfx--entering" : phase === "exiting" ? "derecho-gfx--exiting" : undefined;
  const kickerColor = accent ? TOKENS.mint : TOKENS.textMuted;
  const card: Css = { position: "absolute", left: r.x, top: r.y, width: r.w, height: r.h, boxSizing: "border-box", background: TOKENS.surface, border: `1px solid ${TOKENS.border}`, borderRadius: TOKENS.radiusCard, overflow: "hidden", animationDelay: delayMs ? `${delayMs}ms` : undefined, ...(stale ? STALE_STYLE : null) };
  if (L.kind === "band") {
    return (
      <div data-graphic={entry.slot} data-graphic-id={entry.id} data-phase={phase} className={cls} style={{ ...card, display: "block", ...(sample ? { overflow: "visible" } : null) }}>
        {L.parts.map((p: any) => (
          <span key={p.part} data-part={p.part} style={line(p.part === "kicker" ? "label" : "h3", { position: "absolute", left: p.x - 1, top: p.part === "kicker" ? 27 : 25, color: p.part === "kicker" ? kickerColor : TOKENS.textPrimary })}>{p.text}</span>
        ))}
        {L.cells.map((c: any, i: number) => (
          <span key={i} data-part={`cell-${c.kind}`} style={{ position: "absolute", left: c.x - 1, top: 0, height: r.h - 2, display: "flex", alignItems: "center" }}>
            {c.kind === "chip" && <Chip text={c.text} icon={c.icon} style={{ width: c.w }} />}
            {c.kind === "kv" && (
              <>
                <span style={line("body", { color: TOKENS.textMuted })}>{c.label}</span>
                <span style={line("data", { color: TOKENS.textPrimary, marginLeft: 8 })}>{c.value}</span>
              </>
            )}
            {c.kind === "time" && (
              <>
                <span style={line("data", { color: TOKENS.textMuted })}>{c.time}</span>
                <span style={line("h3", { color: TOKENS.textPrimary, marginLeft: 8 })}>{c.text}</span>
              </>
            )}
            {c.kind === "alert" && <AlertPill b={c} withDetail />}
            {c.kind === "legend" && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Swatch color={c.swatch} />
                <span style={line("h3", { color: TOKENS.textPrimary })}>{c.name}</span>
                {c.count && <span style={line("data", { color: TOKENS.textPrimary })}>{c.count}</span>}
              </span>
            )}
          </span>
        ))}
        <span data-part="footer" style={line("body", { position: "absolute", left: L.footer.x - 1, top: 25, color: TOKENS.textMuted })}>{L.footer.text}</span>
        {/* Above the band's right end: inside the row it would cover items or the source line. */}
        {sample && <SampleChip right={-1} top={-45} />}
      </div>
    );
  }
  return (
    <div data-graphic={entry.slot} data-graphic-id={entry.id} data-phase={phase} className={cls} style={card}>
      {L.parts.map((p: any) =>
        p.part === "kicker" ? (
          <div key="k" data-part="kicker" style={line("label", { position: "absolute", left: 23, top: p.y - 1, color: kickerColor })}>{p.text}</div>
        ) : (
          <div key="t" data-part="title" style={{ position: "absolute", left: 23, top: p.y - 1 }}>
            {p.lines.map((l: string, i: number) => (
              <div key={i} style={line(p.style, { color: TOKENS.textPrimary })}>{l}</div>
            ))}
          </div>
        ),
      )}
      {L.blocks.map((b: any, i: number) => (
        <div key={i} style={{ position: "absolute", left: b.x - 1, top: b.y - 1, width: b.w }}>
          {b.type === "stat" && <StatBlock b={b} w={b.w} />}
          {b.type === "list" && <ListBlock b={b} w={b.w} />}
          {b.type === "table" && <TableBlock b={b} w={b.w} />}
          {b.type === "bars" && <BarsBlock b={b} w={b.w} />}
          {b.type === "kv" && <KvBlock b={b} w={b.w} />}
          {b.type === "legend" && <LegendBlock b={b} w={b.w} />}
          {b.type === "chips" && <ChipsBlock b={b} w={b.w} />}
          {b.type === "alert" && <AlertBlock b={b} w={b.w} />}
          {b.type === "timeline" && <TimelineBlock b={b} w={b.w} />}
          {b.type === "map" && <MiniMap b={b} w={b.w} alertData={alertData} radarFrame={radarFrame} outlook={outlook} />}
        </div>
      ))}
      <div aria-hidden style={{ position: "absolute", left: 23, right: 23, top: L.footer.dividerY - 1, height: 1, background: TOKENS.border }} />
      <div data-part="footer" style={{ position: "absolute", left: 23, top: L.footer.y - 1 }}>
        {L.footer.lines.map((l: string, i: number) => (
          <div key={i} style={line("body", { color: TOKENS.textMuted })}>{nb(l)}</div>
        ))}
      </div>
      {sample && <SampleChip right={24} top={20} />}
    </div>
  );
}

function SampleChip({ right, top }: { right: number; top: number }) {
  return (
    <span data-part="sample" style={{ position: "absolute", right, top, height: 32, display: "inline-flex", alignItems: "center", padding: "0 12px", borderRadius: TOKENS.radiusChip, background: TOKENS.surfaceRaised }}>
      <span style={line("chip", { color: TOKENS.textMuted })}>Sample</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Live: the hub's graphics on this output

const noSubscribe = () => () => {};
const pathScene = () => sceneForPath(window.location.pathname) as string | null;
const serverScene = () => null;

const RADAR_PORT = process.env.NEXT_PUBLIC_RADAR_PORT || "8077";

/** The newest radar frame for a mini map (live latest.json; in a replay the archived frames, never live). */
function useRadarFrame(on: boolean, replay: boolean, clockMs: number | null) {
  const [frame, setFrame] = useState<{ url: string; bounds: Bounds } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const base = `http://localhost:${RADAR_PORT}`;
    const load = async () => {
      try {
        const url = replay ? (clockMs != null ? `${base}/radar/replay.json?at=${encodeURIComponent(new Date(clockMs).toISOString())}` : null) : `${base}/radar/latest.json`;
        if (!url) return;
        const r = await fetch(url, { cache: "no-store" });
        const body = await r.json();
        if (replay && body?.mode !== "replay") return;
        const frames = (body?.frames ?? []).filter((f: any) => f?.textureUrl && Array.isArray(f.bounds));
        const newest = frames[frames.length - 1];
        if (live && newest) setFrame({ url: newest.textureUrl.startsWith("http") ? newest.textureUrl : `${base}${newest.textureUrl}`, bounds: newest.bounds });
      } catch {
        /* no radar: the map shows borders and outlines only */
      }
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [on, replay, clockMs == null]); // eslint-disable-line react-hooks/exhaustive-deps
  return frame;
}

function useMiniOutlook(day: number | null, replay: boolean) {
  const [o, setO] = useState<any>(null);
  useEffect(() => {
    if (day == null || replay) return; // the outlook route needs the replay clock; a replay graphic shows its borders only
    let live = true;
    fetch(`/api/scenes/outlook?day=${day}&mode=live`, { cache: "no-store" })
      .then((r) => r.json())
      .then((b) => live && b?.ok && setO(b))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [day, replay]);
  return o;
}

interface Shown {
  key: string;
  entry: GraphicEntry;
  phase: GraphicPhase;
  delayMs: number;
}

export default function GraphicsOverlay({ phase }: { phase?: AnimationPhase }) {
  const snap = useGraphics();
  const { data } = useOverlayData();
  const pageScene = useSyncExternalStore(noSubscribe, pathScene, serverScene);
  const scene = pageScene ?? snap?.scene ?? null;
  const want = useMemo(() => visibleGraphics(snap, scene), [snap, scene]);
  const [shown, setShown] = useState<Shown[]>([]);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    const keys = new Set(want.map((e) => `${e.id}:${e.updatedAt}`));
    // Follows the hub's record (an external store): entering and exiting phases for the motion.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown((prev) => {
      const next: Shown[] = [];
      let leaving = 0;
      for (const s of prev) {
        if (keys.has(s.key)) next.push({ ...s });
        else if (s.phase !== "exiting") {
          next.push({ ...s, phase: "exiting", delayMs: 0 });
          leaving++;
        } else next.push(s);
      }
      let entering = 0;
      for (const e of want) {
        const key = `${e.id}:${e.updatedAt}`;
        if (next.some((s) => s.key === key)) {
          const s = next.find((x) => x.key === key)!;
          s.entry = e;
          continue;
        }
        // One after the other: wait for anything leaving, then stagger entrances.
        next.push({ key, entry: e, phase: "entering", delayMs: (leaving ? MOTION.exitMs : 0) + entering * MOTION.staggerMs });
        entering++;
      }
      return next;
    });
  }, [want]);

  useEffect(() => {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
    for (const s of shown) {
      if (s.phase === "exiting") timers.current.push(setTimeout(() => setShown((p) => p.filter((x) => x.key !== s.key)), MOTION.exitMs + 40));
      if (s.phase === "entering") timers.current.push(setTimeout(() => setShown((p) => p.map((x) => (x.key === s.key && x.phase === "entering" ? { ...x, phase: "visible", delayMs: 0 } : x))), MOTION.enterMs + s.delayMs + 40));
    }
    return () => {
      for (const t of timers.current) clearTimeout(t);
    };
  }, [shown]);

  const replay = snap?.mode === "replay";
  const mapBlock = shown.flatMap((s) => s.entry.layout?.blocks ?? []).find((b: any) => b.type === "map");
  const clockMs = data?.bug?.time ? Date.parse(data.bug.time) : null;
  const radarFrame = useRadarFrame(mapBlock?.view === "radar", replay, clockMs);
  const outlook = useMiniOutlook(mapBlock?.view === "outlook" ? mapBlock.day ?? 1 : null, replay);
  const stale = dataState(data) === "stale";
  if (!shown.length) return null;
  // The one accent: the oldest graphic on screen keeps the mint kicker.
  const accentKey = [...shown].filter((s) => s.phase !== "exiting").sort((a, b) => Date.parse(a.entry.setAt) - Date.parse(b.entry.setAt))[0]?.key;
  return (
    <Stage1080>
      <div data-overlay="graphics" data-scene={scene ?? ""} style={{ position: "absolute", inset: 0, opacity: phase === "leaving" ? 0 : 1, transition: `opacity ${MOTION.exitMs}ms ${MOTION.exit}` }}>
        {shown.map((s) => (
          <GraphicView key={s.key} entry={s.entry} phase={s.phase} delayMs={s.delayMs} accent={s.key === accentKey} stale={stale && s.entry.alertIds.length > 0} alertData={data} radarFrame={radarFrame} outlook={outlook} />
        ))}
      </div>
    </Stage1080>
  );
}

/** The graphics this output shows: hub entries visible on its scene. */
export function visibleGraphics(snap: GraphicsSnapshot | null, scene: string | null): GraphicEntry[] {
  if (!snap?.graphics?.length) return [];
  return snap.graphics.filter((e) => visibleOn(e, scene, { cameraLive: snap.cameraLive, warningsInEffect: snap.warningsInEffect }).visible);
}
