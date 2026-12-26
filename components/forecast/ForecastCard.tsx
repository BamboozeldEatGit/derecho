"use client";

// One city's three-day forecast card for the pre-recorded forecast video.
// Flat surface (#0F1513), 1 px neutral/800 border, Geist, no shadow. Values
// come straight from render-data.json (NWS forecast periods); mint is UI
// accent only and never touches a map.

import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { COLOR } from "@/lib/overlays/format.mjs";
import type { ForecastCity } from "./types";

function conditionIcon(condition: string): LucideIcon {
  const c = String(condition ?? "").toLowerCase();
  if (/thunder|storm/.test(c)) return CloudLightning;
  if (/snow|sleet|ice|flurr/.test(c)) return CloudSnow;
  if (/fog|haze|mist/.test(c)) return CloudFog;
  if (/rain|shower|drizzle/.test(c)) return CloudRain;
  if (/partly|mostly sunny|mostly clear/.test(c)) return CloudSun;
  if (/sunny|clear/.test(c)) return Sun;
  return Cloud;
}

function ConditionIcon({ condition, size = 52 }: { condition: string; size?: number }) {
  const Icon = conditionIcon(condition);
  return <Icon size={size} strokeWidth={1.5} color={COLOR.textPrimary} aria-hidden="true" />;
}

function formatShortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d);
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 13, lineHeight: "18px", fontWeight: 600, letterSpacing: 1.25, textTransform: "uppercase", color: COLOR.textMuted, whiteSpace: "nowrap" }}>
        {label}
      </div>
      <div style={{ fontSize: 38, lineHeight: "44px", fontWeight: 600, letterSpacing: -0.6, marginTop: 4, whiteSpace: "nowrap" }}>{value}</div>
    </div>
  );
}

export default function ForecastCard({ city }: { city: ForecastCity }) {
  const location = `${city.city}, ${city.stateName || city.state}`;
  return (
    <div
      data-forecast-card={city.id}
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        padding: "34px 40px",
        borderRadius: 12,
        background: COLOR.surface,
        border: `1px solid ${COLOR.border}`,
        color: COLOR.textPrimary,
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 32 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: COLOR.mint, flex: "none" }} />
            <span style={{ fontSize: 16, lineHeight: "20px", fontWeight: 600, letterSpacing: 1.7, textTransform: "uppercase", color: COLOR.mint }}>
              Three-Day City Forecast
            </span>
          </div>
          <div style={{ fontSize: 64, lineHeight: "70px", fontWeight: 600, letterSpacing: -1.3 }}>{location}</div>
        </div>
        <div style={{ flex: "none", textAlign: "right", paddingTop: 22 }}>
          <div style={{ fontSize: 14, lineHeight: "18px", fontWeight: 600, letterSpacing: 1.3, textTransform: "uppercase", color: COLOR.textMuted }}>
            Local update
          </div>
          <div style={{ fontSize: 24, lineHeight: "30px", fontWeight: 500, marginTop: 4 }}>{city.updatedLabel}</div>
          <div style={{ fontSize: 16, lineHeight: "22px", color: COLOR.textMuted, marginTop: 4 }}>NWS office {city.office}</div>
        </div>
      </div>

      <div style={{ height: 1, background: COLOR.border, marginTop: 26, flex: "none" }} />

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        {city.days.map((day, i) => (
          <div
            key={day.date}
            data-forecast-day={day.date}
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              paddingTop: 28,
              paddingLeft: i === 0 ? 0 : 34,
              paddingRight: i === city.days.length - 1 ? 0 : 34,
              borderLeft: i === 0 ? "none" : `1px solid ${COLOR.border}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
              <div style={{ fontSize: 20, lineHeight: "26px", fontWeight: 600, letterSpacing: 1.5, textTransform: "uppercase", color: COLOR.mint }}>
                {day.dayName}
              </div>
              <div style={{ fontSize: 19, lineHeight: "26px", color: COLOR.textMuted }}>{formatShortDate(day.date)}</div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 20, marginTop: 26, minHeight: 98 }}>
              <div
                style={{
                  width: 82,
                  height: 82,
                  flex: "none",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 12,
                  border: `1px solid ${COLOR.border}`,
                  background: COLOR.surface,
                }}
              >
                <ConditionIcon condition={day.condition} size={52} />
              </div>
              <div style={{ fontSize: 31, lineHeight: "37px", fontWeight: 600, letterSpacing: -0.3, maxWidth: 340 }}>{day.condition}</div>
            </div>

            <div style={{ display: "flex", gap: 30, marginTop: "auto", paddingTop: 24 }}>
              <Metric label="High" value={`${day.high}°F`} />
              <Metric label="Low" value={`${day.low}°F`} />
              <Metric label="Precip chance" value={`${day.precip}%`} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
