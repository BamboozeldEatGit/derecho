// api.weather.gov tools: alerts, points, forecasts, observations, text products.

import { weatherClient, TTL, WeatherError } from "./http.mjs";
import { envelope, guarded, parseTime } from "./result.mjs";
import { dedupeAndRank, mapAlert } from "./alerts.mjs";
import { convertQuantity } from "./units.mjs";

export const NWS_BASE = "https://api.weather.gov";

export const STALE_AFTER = {
  alerts: 10 * 60, // the active-alerts feed itself should be minutes old
  forecast: 12 * 3600,
  hourly: 6 * 3600,
  observation: 90 * 60,
  product: 24 * 3600,
};

const ll = (n) => Number(n).toFixed(4).replace(/\.?0+$/, "");

/** Build the /alerts/active URL from the tool's filters. */
export function activeAlertsUrl(input = {}) {
  const q = new URLSearchParams({ status: "actual" });
  if (input.area) q.set("area", String(input.area).toUpperCase());
  if (input.point) q.set("point", `${ll(input.point.lat)},${ll(input.point.lon)}`);
  if (input.zone) q.set("zone", String(input.zone).toUpperCase());
  if (input.event?.length) q.set("event", input.event.join(","));
  if (input.severity?.length) q.set("severity", input.severity.join(","));
  return `${NWS_BASE}/alerts/active?${q.toString()}`;
}

/** Ranked, deduped active alerts (meteorologist shape). */
export async function nwsActiveAlerts(input = {}, { client = weatherClient(), nowMs: clockMs = null } = {}) {
  const url = activeAlertsUrl(input);
  return guarded(url, async () => {
    const r = await client.getJson(url, { ttlMs: TTL.alerts });
    const nowMs = clockMs ?? client.now();
    const alerts = dedupeAndRank(r.data.features ?? [], { nowMs });
    return {
      ...envelope({ source: url, fetchedAt: r.fetchedAt, dataTime: r.data.updated ?? null, staleAfterSeconds: STALE_AFTER.alerts, nowMs }),
      count: alerts.length,
      alerts,
    };
  });
}

/** Presenter shape: only what Cheif and Gale need on air. */
export function presenterAlert(a) {
  return { id: a.id, event: a.event, headline: a.headline, areaDesc: a.areaDesc, ends: a.ends, until: a.until, untilSource: a.untilSource, impactTags: a.impactTags };
}

export async function nwsActiveAlertsForPresenter(input = {}, opts = {}) {
  const r = await nwsActiveAlerts(input, opts);
  if (!r.ok) return r;
  const { alerts, ...rest } = r;
  return { ...rest, alerts: alerts.map(presenterAlert) };
}

/**
 * One alert, with description and instruction exactly as issued. `nowMs`
 * sets the clock that ageSeconds and stale are measured on (the alert sync's
 * replay clock in a replay; lib/alerts/sync-clock.mjs).
 */
export async function nwsAlert({ id }, { client = weatherClient(), nowMs: clockMs = null } = {}) {
  const raw = String(id ?? "").trim();
  const url = raw.startsWith("http") ? raw : `${NWS_BASE}/alerts/${encodeURIComponent(raw)}`;
  return guarded(url, async () => {
    if (!raw) throw new WeatherError("Missing alert id", { source: url });
    if (!url.startsWith(`${NWS_BASE}/alerts/`)) throw new WeatherError("Alert id must be an api.weather.gov alert", { source: url });
    const r = await client.getJson(url, { ttlMs: TTL.alerts });
    const f = r.data;
    const { _text, references, ...a } = mapAlert(f);
    const p = f.properties ?? {};
    const nowMs = clockMs ?? client.now();
    const endMs = parseTime(a.until);
    return {
      ...envelope({ source: url, fetchedAt: r.fetchedAt, dataTime: p.sent ?? null, staleAfterSeconds: null, nowMs }),
      stale: endMs != null && endMs <= nowMs, // an alert is stale once it has ended
      alert: { ...a, description: p.description ?? null, instruction: p.instruction ?? null, references },
    };
  });
}

/** /points metadata. */
export async function nwsPoint({ lat, lon }, { client = weatherClient() } = {}) {
  const url = `${NWS_BASE}/points/${ll(lat)},${ll(lon)}`;
  return guarded(url, async () => {
    const r = await client.getJson(url, { ttlMs: TTL.medium });
    const p = r.data.properties ?? {};
    const rel = p.relativeLocation?.properties;
    return {
      ...envelope({ source: url, fetchedAt: r.fetchedAt, dataTime: null, staleAfterSeconds: null, nowMs: client.now() }),
      point: {
        office: p.gridId ?? p.cwa ?? null,
        gridX: p.gridX ?? null,
        gridY: p.gridY ?? null,
        forecast: p.forecast ?? null,
        forecastHourly: p.forecastHourly ?? null,
        forecastGridData: p.forecastGridData ?? null,
        observationStations: p.observationStations ?? null,
        forecastZone: p.forecastZone ?? null,
        county: p.county ?? null,
        fireWeatherZone: p.fireWeatherZone ?? null,
        timeZone: p.timeZone ?? null,
        radarStation: p.radarStation ?? null,
        nearestPlace: rel ? `${rel.city}, ${rel.state}` : null,
      },
    };
  });
}

/** Forecast periods (12-hour or hourly) via /points. */
export async function nwsForecast({ lat, lon, hourly = false }, { client = weatherClient() } = {}) {
  const pt = await nwsPoint({ lat, lon }, { client });
  if (!pt.ok) return pt;
  const url = hourly ? pt.point.forecastHourly : pt.point.forecast;
  return guarded(url, async () => {
    if (!url) throw new WeatherError("No forecast URL for this point", { source: pt.source });
    const r = await client.getJson(url, { ttlMs: TTL.medium });
    const p = r.data.properties ?? {};
    const periods = (p.periods ?? []).map((x) => ({
      number: x.number,
      name: x.name || null,
      startTime: x.startTime,
      endTime: x.endTime,
      isDaytime: x.isDaytime,
      temperature: x.temperature,
      temperatureUnit: x.temperatureUnit,
      probabilityOfPrecipitation: x.probabilityOfPrecipitation?.value ?? null,
      dewpoint: x.dewpoint ? convertQuantity(x.dewpoint) : undefined,
      relativeHumidity: x.relativeHumidity?.value ?? undefined,
      windSpeed: x.windSpeed,
      windDirection: x.windDirection,
      shortForecast: x.shortForecast,
      detailedForecast: x.detailedForecast || undefined,
    }));
    return {
      ...envelope({
        source: [pt.source, url],
        fetchedAt: r.fetchedAt,
        dataTime: p.updateTime ?? p.generatedAt ?? null,
        staleAfterSeconds: hourly ? STALE_AFTER.hourly : STALE_AFTER.forecast,
        nowMs: client.now(),
      }),
      office: pt.point.office,
      timeZone: pt.point.timeZone,
      updateTime: p.updateTime ?? null,
      generatedAt: p.generatedAt ?? null,
      hourly: Boolean(hourly),
      periods: hourly ? periods.slice(0, 48) : periods,
    };
  });
}

const OBS_FIELDS = [
  ["temperature"], ["dewpoint"], ["windDirection"], ["windSpeed"], ["windGust"],
  ["barometricPressure"], ["seaLevelPressure"], ["visibility", "visibility"], ["relativeHumidity"],
  ["windChill"], ["heatIndex"], ["precipitationLastHour"],
];

/** Latest observation for a station, or the nearest station to a point. */
export async function nwsObservations({ station, lat, lon } = {}, { client = weatherClient() } = {}) {
  let stationId = station ? String(station).toUpperCase() : null;
  let stationsUrl = null;
  if (!stationId) {
    if (lat == null || lon == null) return { ok: false, error: "Give a station or a lat/lon", source: null };
    const pt = await nwsPoint({ lat, lon }, { client });
    if (!pt.ok) return pt;
    stationsUrl = pt.point.observationStations;
    const s = await guarded(stationsUrl, () => client.getJson(`${stationsUrl}?limit=1`, { ttlMs: TTL.medium }));
    if (s.ok === false) return s;
    stationId = s.data.features?.[0]?.properties?.stationIdentifier ?? null;
    if (!stationId) return { ok: false, error: "No observation station found near that point", source: stationsUrl };
  }
  const url = `${NWS_BASE}/stations/${encodeURIComponent(stationId)}/observations/latest`;
  return guarded(url, async () => {
    const r = await client.getJson(url, { ttlMs: TTL.short });
    const p = r.data.properties ?? {};
    const values = {};
    for (const [k, lengthAs] of OBS_FIELDS) values[k] = convertQuantity(p[k], lengthAs ?? "visibility");
    return {
      ...envelope({ source: stationsUrl ? [stationsUrl, url] : url, fetchedAt: r.fetchedAt, dataTime: p.timestamp ?? null, staleAfterSeconds: STALE_AFTER.observation, nowMs: client.now() }),
      station: stationId,
      stationName: p.stationName ?? null,
      timestamp: p.timestamp ?? null,
      textDescription: p.textDescription || null,
      rawMetar: p.rawMessage || null,
      values,
    };
  });
}

/** The latest text product of a type from an office. */
export async function nwsProduct({ type, office }, { client = weatherClient() } = {}) {
  const t = String(type ?? "").toUpperCase();
  const o = String(office ?? "").toUpperCase().replace(/^K(?=[A-Z]{3}$)/, "");
  const listUrl = `${NWS_BASE}/products/types/${encodeURIComponent(t)}/locations/${encodeURIComponent(o)}`;
  return guarded(listUrl, async () => {
    const list = await client.getJson(listUrl, { ttlMs: TTL.short });
    const item = (list.data["@graph"] ?? [])[0];
    if (!item) throw new WeatherError(`No ${t} products from ${o}`, { source: listUrl });
    const url = item["@id"] ?? `${NWS_BASE}/products/${item.id}`;
    const r = await client.getJson(url, { ttlMs: TTL.medium });
    const p = r.data;
    return {
      ...envelope({ source: [listUrl, url], fetchedAt: r.fetchedAt, dataTime: p.issuanceTime ?? item.issuanceTime ?? null, staleAfterSeconds: STALE_AFTER.product, nowMs: client.now() }),
      id: p.id ?? item.id,
      productCode: p.productCode ?? t,
      productName: p.productName ?? item.productName ?? null,
      issuingOffice: p.issuingOffice ?? item.issuingOffice ?? null,
      issuanceTime: p.issuanceTime ?? item.issuanceTime ?? null,
      productText: p.productText ?? null,
    };
  });
}
