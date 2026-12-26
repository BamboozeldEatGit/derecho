"use client";

// Video shots for the pre-recorded forecast. Reuses the existing 1920x1080
// scene stage, SPC Outlook map/legend, Radar Wide / Split View / Quiet Weather
// layouts, Derecho mark, crew orb and voice ring. Every shot carries the
// required attribution and uses the broadcast design tokens (surface #0F1513,
// border #1D2522, Geist, no shadows; only Gale's voice ring has any glow).

import { useMemo, useState } from "react";
import Mark from "@/user/overlays/shared/Mark";
import { CrewCharacter } from "@/user/overlays/crew/CrewOverlay";
import { COLOR } from "@/lib/overlays/format.mjs";
import { CreditChip, EmptyState, Panel, PanelLabel, SAFE_X, SceneStage } from "@/components/scenes/SceneKit";
import { OutlookLegend, OutlookMap, type OutlookData } from "@/components/scenes/OutlookScene";
import ForecastCard from "./ForecastCard";
import ForecastRadarMap from "./ForecastRadarMap";
import type { ForecastRadarData, ForecastRenderData, ForecastShotName } from "./types";

const REQUIRED_ATTRIBUTION = "NWS / SPC / NOAA MRMS / US Census Bureau";
const OPENFREEMAP_ATTRIBUTION = "Map data © OpenFreeMap / OpenMapTiles / OpenStreetMap";
const OUTLOOK_BOUNDS: [number, number, number, number] = [-104, 25, -72, 43];
const CONUS_BOUNDS: [number, number, number, number] = [-125, 24, -66.5, 49.5];
const FONT = "var(--font-geist-sans), Geist, sans-serif";

const labelStyle = {
  fontSize: 14,
  lineHeight: "18px",
  fontWeight: 600,
  letterSpacing: 1.45,
  textTransform: "uppercase" as const,
  color: COLOR.textMuted,
};

function BrandHeader({ dateLong, kind }: { dateLong: string; kind?: string }) {
  return (
    <div
      style={{
        position: "absolute",
        left: SAFE_X,
        top: 44,
        height: 40,
        display: "flex",
        alignItems: "center",
        gap: 14,
        zIndex: 70,
      }}
    >
      <Mark size={40} />
      <span style={{ fontSize: 20, lineHeight: "24px", fontWeight: 600, letterSpacing: 1.8, whiteSpace: "nowrap" }}>DERECHO FORECAST</span>
      <span style={{ width: 1, height: 22, background: COLOR.border, margin: "0 6px", flex: "none" }} />
      <span style={{ fontSize: 18, lineHeight: "24px", color: COLOR.textMuted, whiteSpace: "nowrap" }}>{dateLong}</span>
      {kind ? (
        <span style={{ fontSize: 14, lineHeight: "20px", fontWeight: 600, letterSpacing: 1.4, color: COLOR.mint, textTransform: "uppercase", marginLeft: 10, whiteSpace: "nowrap" }}>
          {kind}
        </span>
      ) : null}
    </div>
  );
}

function Attribution({ text, extra }: { text: string; extra?: string | null }) {
  return (
    <div
      data-attribution
      style={{
        position: "absolute",
        left: SAFE_X,
        bottom: 34,
        maxWidth: 1480,
        fontSize: 16,
        lineHeight: "22px",
        fontWeight: 500,
        letterSpacing: 0.25,
        color: COLOR.textMuted,
        whiteSpace: "nowrap",
        zIndex: 90,
      }}
    >
      {text}
      {extra ? <span style={{ color: COLOR.textMuted }}>{" · "}{extra}</span> : null}
    </div>
  );
}

/** Gale at home. The orb and the soft voice ring are the only glow. */
function GaleOrb({ speaking = true }: { speaking?: boolean }) {
  return (
    <div
      data-forecast-crew="gale"
      data-speaking={speaking ? "true" : "false"}
      aria-label={speaking ? "Gale speaking" : "Gale"}
      style={{ position: "absolute", left: 1624, top: 784, width: 200, height: 200, zIndex: 80 }}
    >
      <CrewCharacter character="gale" expression="neutral" ring={speaking ? 1.05 : 1} size={200} />
    </div>
  );
}

function categorySwatch(data: ForecastRenderData) {
  const outlook = data.outlook as OutlookData | null;
  const cats = outlook?.categories ?? [];
  const top = [...cats].sort((a, b) => b.level - a.level)[0];
  return {
    fill: top?.fill ?? COLOR.surface,
    stroke: top?.stroke ?? top?.fill ?? COLOR.border,
  };
}

function collectCoordinatePairs(node: unknown, out: [number, number][]) {
  if (!node) return;
  if (Array.isArray(node)) {
    if (node.length >= 2 && typeof node[0] === "number" && typeof node[1] === "number") {
      out.push([node[0], node[1]]);
      return;
    }
    for (const child of node) collectCoordinatePairs(child, out);
    return;
  }
  if (typeof node === "object") {
    const rec = node as { coordinates?: unknown; geometry?: unknown };
    if (rec.coordinates) collectCoordinatePairs(rec.coordinates, out);
    if (rec.geometry) collectCoordinatePairs(rec.geometry, out);
  }
}

function riskFocusBounds(outlook: OutlookData | null): [number, number, number, number] {
  const cats = [...(outlook?.categories ?? [])].sort((a, b) => b.level - a.level);
  const pairs: [number, number][] = [];
  for (const c of cats.slice(0, 1)) collectCoordinatePairs(c.geometry, pairs);
  if (!pairs.length) return OUTLOOK_BOUNDS;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [lon, lat] of pairs) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  // Give the highlighted area breathing room and never zoom past a useful
  // regional view (the risk area can be a single small polygon).
  const padX = Math.max((east - west) * 0.28, 2.5);
  const padY = Math.max((north - south) * 0.28, 1.8);
  return [Math.max(-130, west - padX), Math.max(20, south - padY), Math.min(-55, east + padX), Math.min(55, north + padY)];
}

function mapCredit(status: string) {
  return status === "fallback" || status === "off" || status === "unavailable" ? null : OPENFREEMAP_ATTRIBUTION;
}

function TitleCard({ data }: { data: ForecastRenderData }) {
  const brief = data.outlookBrief;
  const day = brief?.day ?? 1;
  const swatch = categorySwatch(data);
  const category = brief ? (brief.severe ? brief.category : "No severe risk highlighted") : null;
  const riskArea = brief?.riskArea;
  const timing = brief?.timing;
  return (
    <>
      <div style={{ position: "absolute", left: SAFE_X, top: 50, display: "flex", alignItems: "center", gap: 14, zIndex: 70 }}>
        <Mark size={46} />
        <span style={{ fontSize: 23, lineHeight: "28px", fontWeight: 600, letterSpacing: 3.4 }}>DERECHO</span>
      </div>

      <div style={{ position: "absolute", left: SAFE_X, top: 236, width: 1360, zIndex: 20 }}>
        <div style={{ fontSize: 18, lineHeight: "24px", fontWeight: 600, letterSpacing: 2.3, textTransform: "uppercase", color: COLOR.mint, marginBottom: 20 }}>
          National Forecast
        </div>
        <div style={{ fontSize: 132, lineHeight: "136px", fontWeight: 600, letterSpacing: -4 }}>Derecho Forecast</div>
        <div style={{ fontSize: 38, lineHeight: "46px", fontWeight: 400, color: COLOR.textMuted, marginTop: 16 }}>{data.dateLong}</div>
      </div>

      {brief ? (
        <div
          data-title-outlook
          style={{
            position: "absolute",
            left: SAFE_X,
            top: 566,
            width: 1360,
            boxSizing: "border-box",
            padding: "28px 32px",
            borderRadius: 12,
            background: COLOR.surface,
            border: `1px solid ${COLOR.border}`,
            display: "flex",
            gap: 30,
            alignItems: "stretch",
            zIndex: 30,
          }}
        >
          <div style={{ width: 360, flex: "none" }}>
            <div style={labelStyle}>SPC Day {day} Outlook</div>
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 12 }}>
              <span
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 5,
                  background: swatch.fill,
                  border: `2px solid ${swatch.stroke}`,
                  flex: "none",
                }}
              />
              <span style={{ fontSize: 44, lineHeight: "48px", fontWeight: 600, letterSpacing: -0.8 }}>{category}</span>
            </div>
          </div>
          <div style={{ width: 1, background: COLOR.border, flex: "none" }} />
          <div style={{ minWidth: 0, flex: 1 }}>
            {riskArea ? (
              <>
                <div style={labelStyle}>Highest risk area</div>
                <div style={{ fontSize: 27, lineHeight: "33px", fontWeight: 500, marginTop: 6 }}>{riskArea}</div>
              </>
            ) : null}
            {timing ? (
              <>
                <div style={{ ...labelStyle, marginTop: 14 }}>Timing</div>
                <div style={{ fontSize: 24, lineHeight: "30px", fontWeight: 500, marginTop: 4 }}>{timing}</div>
              </>
            ) : null}
            {!brief.severe ? <div style={{ fontSize: 24, lineHeight: "30px", marginTop: 10 }}>No severe thunderstorm area is highlighted for this period.</div> : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

function OutlookShot({ data, focus }: { data: ForecastRenderData; focus?: string | null }) {
  const [mapStatus, setMapStatus] = useState("loading");
  const brief = data.outlookBrief;
  const outlook = data.outlook as OutlookData | null;
  const swatch = categorySwatch(data);
  const category = brief ? (brief.severe ? brief.category : "No severe risk") : "Outlook unavailable";
  const bounds = useMemo(() => (focus === "risk" ? riskFocusBounds(outlook) : OUTLOOK_BOUNDS), [focus, outlook]);
  return (
    <>
      <BrandHeader dateLong={data.dateLong} kind={brief ? `SPC Day ${brief.day} Outlook` : "Outlook"} />

      <Panel x={SAFE_X} y={118} w={1728} h={760} testId="forecast-outlook-map" style={{ background: COLOR.forest }}>
        {outlook ? (
          <OutlookMap
            outlook={outlook}
            onStatus={setMapStatus}
            width={1728}
            height={760}
            bounds={bounds}
            mds={[]}
            watches={[]}
            report={false}
            layer={`day${brief?.day ?? outlook.day ?? 1}`}
            dim={false}
          />
        ) : (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: COLOR.textMuted, fontSize: 24 }}>
            SPC outlook unavailable
          </div>
        )}
      </Panel>

      {brief ? (
        <div
          data-outlook-summary
          style={{
            position: "absolute",
            left: 120,
            top: 142,
            width: 548,
            boxSizing: "border-box",
            padding: "22px 26px",
            borderRadius: 12,
            background: COLOR.surface,
            border: `1px solid ${COLOR.border}`,
            zIndex: 60,
          }}
        >
          <div style={{ fontSize: 15, lineHeight: "20px", fontWeight: 600, letterSpacing: 1.4, textTransform: "uppercase", color: COLOR.mint }}>
            SPC Day {brief.day} Categorical Outlook
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 12 }}>
            <span style={{ width: 26, height: 26, borderRadius: 5, background: swatch.fill, border: `2px solid ${swatch.stroke}`, flex: "none" }} />
            <span style={{ fontSize: 44, lineHeight: "48px", fontWeight: 600, letterSpacing: -0.8 }}>{category}</span>
          </div>
          {brief.riskArea ? (
            <>
              <div style={{ ...labelStyle, marginTop: 18 }}>Highest risk area</div>
              <div style={{ fontSize: 25, lineHeight: "31px", fontWeight: 500, marginTop: 4 }}>{brief.riskArea}</div>
            </>
          ) : null}
          {brief.timing ? (
            <>
              <div style={{ ...labelStyle, marginTop: 14 }}>Timing</div>
              <div style={{ fontSize: 23, lineHeight: "29px", fontWeight: 500, marginTop: 4 }}>{brief.timing}</div>
            </>
          ) : null}
          {brief.summary ? (
            <div style={{ fontSize: 17, lineHeight: "24px", color: COLOR.textMuted, marginTop: 16, paddingTop: 14, borderTop: `1px solid ${COLOR.border}` }}>
              {brief.summary}
            </div>
          ) : null}
        </div>
      ) : null}

      {outlook?.ok ? (
        <div style={{ position: "absolute", inset: 0, zIndex: 55, pointerEvents: "none" }}>
          <OutlookLegend outlook={outlook} timeZone="America/Chicago" />
        </div>
      ) : null}

      <div data-map-status={mapStatus} style={{ display: "none" }} />
      <Attribution text={data.attribution || REQUIRED_ATTRIBUTION} extra={mapCredit(mapStatus)} />
    </>
  );
}

function RadarWideShot({ data, radar }: { data: ForecastRenderData; radar?: ForecastRadarData | null }) {
  const [mapStatus, setMapStatus] = useState(radar?.ok ? "loading" : "unavailable");
  return (
    <>
      <BrandHeader dateLong={data.dateLong} kind="Radar Wide" />
      <Panel x={SAFE_X} y={118} w={1728} h={760} testId="forecast-radar-wide" style={{ background: COLOR.forest }}>
        {radar?.ok && radar.image ? (
          <>
            <ForecastRadarMap radar={radar} width={1728} height={760} onStatus={setMapStatus} />
            <PanelLabel title="National Radar" detail={radar.label ?? "Observed NOAA MRMS"} bottom={20} />
            <CreditChip text="Radar: NOAA MRMS · observed" style={{ right: 216 }} />
          </>
        ) : (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: COLOR.textMuted, fontSize: 24 }}>
            Observed MRMS radar unavailable at render time
          </div>
        )}
      </Panel>
      <div data-map-status={mapStatus} style={{ display: "none" }} />
      <Attribution text={data.attribution || REQUIRED_ATTRIBUTION} extra={mapCredit(mapStatus)} />
    </>
  );
}

function SplitViewShot({ data, radar }: { data: ForecastRenderData; radar?: ForecastRadarData | null }) {
  const [radarStatus, setRadarStatus] = useState(radar?.ok ? "loading" : "unavailable");
  const [outlookStatus, setOutlookStatus] = useState("loading");
  const brief = data.outlookBrief;
  const outlook = data.outlook as OutlookData | null;
  const extra = mapCredit(radarStatus) ?? mapCredit(outlookStatus);
  const outlookDetail = brief ? [brief.severe ? brief.category : null, brief.riskArea].filter(Boolean).join(" · ") : null;
  return (
    <>
      <BrandHeader dateLong={data.dateLong} kind="Split View" />

      <Panel x={SAFE_X} y={118} w={856} h={640} testId="forecast-split-radar" style={{ background: COLOR.forest }}>
        {radar?.ok && radar.image ? (
          <>
            <ForecastRadarMap radar={radar} width={856} height={640} onStatus={setRadarStatus} />
            <PanelLabel title="National Radar" detail={radar.label ?? "Observed NOAA MRMS"} bottom={16} small />
            <CreditChip text="Radar: NOAA MRMS · observed" />
          </>
        ) : (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: COLOR.textMuted, fontSize: 22 }}>
            Observed MRMS radar unavailable
          </div>
        )}
      </Panel>

      <Panel x={968} y={118} w={856} h={640} testId="forecast-split-outlook" style={{ background: COLOR.forest }}>
        {outlook ? (
          <>
            <OutlookMap
              outlook={outlook}
              onStatus={setOutlookStatus}
              width={856}
              height={640}
              bounds={CONUS_BOUNDS}
              mds={[]}
              watches={[]}
              report={false}
              layer={`day${brief?.day ?? outlook.day ?? 1}`}
              dim={false}
            />
            <PanelLabel title={brief ? `SPC Day ${brief.day} Outlook` : "SPC Outlook"} detail={outlookDetail} bottom={16} small />
            <CreditChip text="Outlook: NOAA SPC" />
          </>
        ) : (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: COLOR.textMuted, fontSize: 22 }}>
            SPC outlook unavailable
          </div>
        )}
      </Panel>

      <div data-map-status={radarStatus} style={{ display: "none" }} />
      <div data-outlook-status={outlookStatus} style={{ display: "none" }} />
      <Attribution text={data.attribution || REQUIRED_ATTRIBUTION} extra={extra} />
    </>
  );
}

function QuietShot({ data, radar }: { data: ForecastRenderData; radar?: ForecastRadarData | null }) {
  const [mapStatus, setMapStatus] = useState(radar?.ok ? "loading" : "unavailable");
  const brief = data.outlookBrief;
  const swatch = categorySwatch(data);
  return (
    <>
      <BrandHeader dateLong={data.dateLong} kind="Quiet Weather" />
      <Panel x={SAFE_X} y={118} w={1728} h={760} testId="forecast-quiet-map" style={{ background: COLOR.forest }}>
        {radar?.ok && radar.image ? (
          <>
            <ForecastRadarMap radar={radar} width={1728} height={760} onStatus={setMapStatus} />
            <PanelLabel title="National Radar" detail={radar.label ?? "Observed NOAA MRMS"} bottom={20} />
            <CreditChip text="Radar: NOAA MRMS · observed" style={{ right: 216 }} />
          </>
        ) : (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: COLOR.textMuted, fontSize: 24 }}>
            Observed MRMS radar unavailable at render time
          </div>
        )}
      </Panel>

      <div
        data-quiet-risk
        style={{
          position: "absolute",
          right: SAFE_X,
          top: 118,
          width: 520,
          boxSizing: "border-box",
          padding: "22px 26px",
          borderRadius: 12,
          background: COLOR.surface,
          border: `1px solid ${COLOR.border}`,
          zIndex: 60,
        }}
      >
        <div style={{ ...labelStyle, color: COLOR.mint }}>Next Risk Day</div>
        {brief ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 12 }}>
              <span style={{ width: 26, height: 26, borderRadius: 5, background: swatch.fill, border: `2px solid ${swatch.stroke}`, flex: "none" }} />
              <span style={{ fontSize: 42, lineHeight: "48px", fontWeight: 600, letterSpacing: -0.8 }}>
                {brief.severe ? brief.category : "No severe risk highlighted"}
              </span>
            </div>
            {brief.riskArea ? (
              <>
                <div style={{ ...labelStyle, marginTop: 16 }}>Highest risk area</div>
                <div style={{ fontSize: 23, lineHeight: "29px", fontWeight: 500, marginTop: 4 }}>{brief.riskArea}</div>
              </>
            ) : null}
            {brief.timing ? (
              <>
                <div style={{ ...labelStyle, marginTop: 14 }}>Timing</div>
                <div style={{ fontSize: 22, lineHeight: "28px", fontWeight: 500, marginTop: 4 }}>{brief.timing}</div>
              </>
            ) : null}
            {brief.summary ? (
              <div style={{ fontSize: 17, lineHeight: "24px", color: COLOR.textMuted, marginTop: 14, paddingTop: 12, borderTop: `1px solid ${COLOR.border}` }}>
                {brief.summary}
              </div>
            ) : null}
            <div style={{ fontSize: 15, lineHeight: "20px", color: COLOR.textMuted, marginTop: 12 }}>SPC Day {brief.day} outlook</div>
          </>
        ) : (
          <div style={{ fontSize: 22, lineHeight: "28px", color: COLOR.textMuted, marginTop: 12 }}>No SPC outlook is available for this render.</div>
        )}
      </div>

      <div data-map-status={mapStatus} style={{ display: "none" }} />
      <Attribution text={data.attribution || REQUIRED_ATTRIBUTION} extra={mapCredit(mapStatus)} />
    </>
  );
}

function BigPictureFallbackShot({ data }: { data: ForecastRenderData }) {
  const brief = data.outlookBrief;
  return (
    <>
      <BrandHeader dateLong={data.dateLong} kind="Big Picture" />
      <EmptyState
        testId="big-picture-fallback"
        title="Radar unavailable at render time"
        detail="The latest observed NOAA MRMS frame could not be fetched for this render; no forecast radar is substituted."
        x={SAFE_X}
        y={118}
        w={1728}
        h={760}
      />
      {brief?.summary ? (
        <div
          data-big-picture-summary
          style={{
            position: "absolute",
            left: 140,
            top: 540,
            width: 1100,
            boxSizing: "border-box",
            padding: "20px 24px",
            borderRadius: 12,
            background: COLOR.surface,
            border: `1px solid ${COLOR.border}`,
            color: COLOR.textMuted,
            fontSize: 20,
            lineHeight: "28px",
            zIndex: 60,
          }}
        >
          {brief.summary}
        </div>
      ) : null}
      <Attribution text={data.attribution || REQUIRED_ATTRIBUTION} />
    </>
  );
}

function CityShot({ data, cityId }: { data: ForecastRenderData; cityId?: string }) {
  const city = data.cities.find((c) => c.id === cityId) ?? data.cities[0];
  if (!city) {
    return (
      <>
        <BrandHeader dateLong={data.dateLong} kind="City Forecast" />
        <div style={{ position: "absolute", left: SAFE_X, top: 180, fontSize: 32, color: COLOR.textMuted }}>City forecast unavailable</div>
      </>
    );
  }
  return (
    <>
      <BrandHeader dateLong={data.dateLong} kind="City Forecast" />
      <div style={{ position: "absolute", left: SAFE_X, top: 142, width: 1728, height: 624, zIndex: 20 }}>
        <ForecastCard city={city} />
      </div>
    </>
  );
}

function EndCard({ data }: { data: ForecastRenderData }) {
  return (
    <>
      <div style={{ position: "absolute", left: SAFE_X, top: 168, zIndex: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
          <Mark size={88} />
          <div style={{ fontSize: 88, lineHeight: "92px", fontWeight: 600, letterSpacing: -2.6 }}>Derecho</div>
        </div>
        <div style={{ fontSize: 32, lineHeight: "40px", color: COLOR.textMuted, marginTop: 22 }}>Forecast for {data.dateLong}</div>
      </div>

      <div
        data-end-card
        style={{
          position: "absolute",
          left: SAFE_X,
          top: 532,
          width: 1320,
          boxSizing: "border-box",
          padding: "34px 38px",
          borderRadius: 12,
          background: COLOR.surface,
          border: `1px solid ${COLOR.border}`,
          zIndex: 30,
        }}
      >
        <div style={{ fontSize: 16, lineHeight: "20px", fontWeight: 600, letterSpacing: 1.7, textTransform: "uppercase", color: COLOR.mint }}>
          Derecho Forecast
        </div>
        <div style={{ fontSize: 54, lineHeight: "62px", fontWeight: 600, letterSpacing: -1.2, marginTop: 14 }}>Thanks for watching.</div>
        <div style={{ fontSize: 29, lineHeight: "38px", color: COLOR.textMuted, marginTop: 14 }}>
          Subscribe to Derecho for free, live weather coverage every day.
        </div>
      </div>
    </>
  );
}

const MAP_SHOTS = new Set<ForecastShotName>(["outlook", "radar-wide", "split-view", "quiet"]);

export default function ForecastShot({
  data,
  shot,
  cityId,
  focus,
  radar,
  speaking = true,
}: {
  data: ForecastRenderData;
  shot: ForecastShotName;
  cityId?: string;
  focus?: string | null;
  radar?: ForecastRadarData | null;
  speaking?: boolean;
}) {
  const attribution = data.attribution || REQUIRED_ATTRIBUTION;
  return (
    <SceneStage testId={`forecast-${shot}`} grid>
      <div data-forecast-shot={shot} data-forecast-ready="true" style={{ position: "absolute", inset: 0, fontFamily: FONT, color: COLOR.textPrimary }}>
        {shot === "title-card" ? <TitleCard data={data} /> : null}
        {shot === "outlook" ? <OutlookShot data={data} focus={focus} /> : null}
        {shot === "city-card" ? <CityShot data={data} cityId={cityId} /> : null}
        {shot === "end-card" ? <EndCard data={data} /> : null}
        {shot === "radar-wide" ? <RadarWideShot data={data} radar={radar} /> : null}
        {shot === "split-view" ? <SplitViewShot data={data} radar={radar} /> : null}
        {shot === "quiet" ? <QuietShot data={data} radar={radar} /> : null}
        {shot === "big-picture-fallback" ? <BigPictureFallbackShot data={data} /> : null}
        {!MAP_SHOTS.has(shot) ? <Attribution text={attribution} /> : null}
        <GaleOrb speaking={speaking} />
      </div>
    </SceneStage>
  );
}
