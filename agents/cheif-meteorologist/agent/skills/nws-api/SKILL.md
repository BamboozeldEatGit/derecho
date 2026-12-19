---
description: Use when reading data from api.weather.gov (alerts, point forecasts, hourly forecasts, gridpoint data, station observations, text products such as the Area Forecast Discussion), or when a tool result contains its fields and units.
---

# Reading api.weather.gov

This is a reading guide. Your tools may wrap these endpoints under other names; use the tools you are actually given. If you also have a research computer, you may call the API directly. Never claim a tool or endpoint exists that you have not seen work this session.

## Basics

- Base URL: `https://api.weather.gov`. Free, no key.
- **User-Agent header is required.** Make it unique and include contact info, for example `User-Agent: (derechowx.com, contact@example.com)`. Requests without one can be refused.
- Default format is GeoJSON (`application/geo+json`). Other formats: JSON-LD, CAP XML (`application/cap+xml`), ATOM, DWML for forecasts.
- Rate limit is not public but generous. If you hit it, the request fails; wait about 5 seconds and retry once. Do not hammer it.
- All times are ISO 8601 with an offset, for example `2026-12-19T13:29:00-08:00` (the issuing office's local offset). Convert to the local time of the place before briefing (see `units-and-times`).

## Alerts

- `GET /alerts/active`: all active alerts. Useful filters: `area=KS` (state or marine area), `point=39.10,-94.58`, `zone=MOZ037`, `event=Tornado%20Warning`, `status=actual`, `message_type=alert,update`, `severity=`, `urgency=`, `certainty=`.
- `GET /alerts?...`: alerts from the past seven days (same filters plus `start`, `end`, `limit`). Use it to find recent cancellations.
- `GET /alerts/{id}`: one alert. `GET /alerts/types`: the list of official event names.
- Tornado Watch alerts come from the local office's county notice (WCN), not from SPC's watch text. Get the SPC watch text and probabilities from SPC.

Key alert `properties`:

| Field | What it is |
|---|---|
| `event` | Official alert name. Use it word for word. |
| `messageType` | Alert (new), Update, Cancel |
| `status` | Actual, Exercise, System, Test, Draft. Brief only Actual. |
| `sent`, `effective` | When issued and when in effect |
| `onset` | When the hazard is expected to begin |
| `ends` | When the event ends. Use this for "until". |
| `expires` | When this message expires. Can be earlier than `ends`. |
| `areaDesc` | Human-readable areas (counties, zones), separated by semicolons |
| `affectedZones`, `geocode.UGC`, `geocode.SAME` | Zone and county codes |
| `geometry` | Polygon for storm-based warnings; null for zone-based alerts |
| `severity` | Extreme, Severe, Moderate, Minor, Unknown (CAP field; do not use it instead of the NWS tags) |
| `certainty` | Observed, Likely, Possible, Unlikely, Unknown |
| `urgency` | Immediate, Expected, Future, Past, Unknown |
| `headline`, `description`, `instruction` | Summary, full text, call to action |
| `senderName` | Issuing office, for example "NWS Spokane WA" |
| `references` | Earlier messages this one updates |

`parameters` (each value is a list; take the first item):

| Key | Example |
|---|---|
| `VTEC` | `/O.NEW.KMFL.TO.W.0007.261215T1012Z-261215T1045Z/` |
| `NWSheadline` | "TORNADO WARNING IS CANCELLED FOR..." |
| `eventEndingTime` | ISO time the event ends |
| `tornadoDetection` | RADAR INDICATED or OBSERVED |
| `tornadoDamageThreat` | CONSIDERABLE or CATASTROPHIC (absent at base) |
| `windThreat`, `hailThreat` | RADAR INDICATED or OBSERVED |
| `maxWindGust` | "60 MPH" |
| `maxHailSize` | "1.00", "0.00" or "Up to .75" (inches) |
| `thunderstormDamageThreat` | CONSIDERABLE or DESTRUCTIVE |
| `flashFloodDetection` | RADAR INDICATED or OBSERVED |
| `flashFloodDamageThreat` | CONSIDERABLE or CATASTROPHIC |
| `snowSquallDetection`, `snowSquallImpact` | snow squall tags |
| `eventMotionDescription` | time...storm...231DEG...26KT...lat,lon (moving from 231 degrees at 26 kt) |
| `AWIPSidentifier`, `WMOidentifier` | product IDs, for example TORMFL |
| `CMAMtext` | the short Wireless Emergency Alert text, with local end time |
| `expiredReferences` | older messages now expired |

A missing tag means no tag, not "unknown danger". Do not invent one.

## Points and forecasts

1. `GET /points/{lat},{lon}` (up to four decimals). Returns `gridId` (office), `gridX`, `gridY`, `forecast`, `forecastHourly`, `forecastGridData`, `observationStations`, `forecastZone`, `county`, `timeZone`, `radarStation`. Follow those URLs; do not build them by hand. The grid mapping can change, so re-check `/points` now and then.
2. `forecast`: 12-hour periods for about seven days. Each period has `name` ("This Afternoon"), `startTime`, `endTime`, `isDaytime`, `temperature` with `temperatureUnit` ("F"), `probabilityOfPrecipitation.value` (percent), `windSpeed` (a string like "10 to 15 mph"), `windDirection` ("SW"), `shortForecast`, `detailedForecast`. Also `updateTime` and `generatedAt` at the top.
3. `forecastHourly`: the same shape, one period per hour.
4. `forecastGridData` (`/gridpoints/{wfo}/{x},{y}`): raw grids in SI units (`uom` such as `wmoUnit:degC`, `wmoUnit:km_h-1`, `wmoUnit:mm`, `wmoUnit:percent`). Each value has a `validTime` interval like `2026-12-19T13:00:00+00:00/PT1H` (start plus duration). Convert before use.

## Observations

- `GET /stations/{id}/observations/latest` (for example KMCI). `GET /stations/{id}/observations` for recent ones (kept 7 days).
- Fields: `timestamp`, `rawMessage` (the METAR), `textDescription`, `temperature`, `dewpoint`, `windDirection`, `windSpeed`, `windGust`, `barometricPressure`, `seaLevelPressure`, `visibility`, `relativeHumidity`, `windChill`, `heatIndex`, `precipitationLastHour`.
- **Units are SI**: temperature in °C, wind in km/h, pressure in Pa, visibility in meters, precipitation in mm. Convert to °F, mph, inches of mercury, miles, inches.
- A `value` of null means missing. Never fill it in.
- Observations can lag up to about 20 minutes behind real time because of quality control. Always give the observation time.
- Precipitation values are rounded down to the nearest centimeter in this API, so small amounts can show as 0. Do not report "no rain" from this field alone.
- Most stations are not NWS-maintained; ASOS stations are. Prefer ASOS airports.

## Text products

- `GET /products/types/AFD/locations/{office}` lists Area Forecast Discussions for an office (use the three-letter ID, for example EAX). Each item has `id`, `issuanceTime`, `issuingOffice`, `productName`. Then `GET /products/{id}` returns `productText`.
- Other useful types: HWO (Hazardous Weather Outlook), SPS (Special Weather Statement), LSR (Local Storm Report), SVS, FFS.

## Radar

The API's radar endpoints give radar status only, not images. Get radar data from your radar tools or MRMS (see `radar`).

## Staleness check before every briefing

- Note `sent` or `timestamp` for every value. If an observation is more than about an hour old, or a forecast's `updateTime` is many hours old, say so in Confidence and gaps.
- If a call fails, say which one failed. Do not reuse an old value as if it were new.

Sources (verified 2026-12-19): https://www.weather.gov/documentation/services-web-api, https://api.weather.gov/alerts/types, live requests to /alerts/active, /alerts, /points, /gridpoints/EAX, /stations/KMCI/observations/latest and /products/types/AFD/locations/EAX on 2026-12-19, https://vlab.noaa.gov/web/nws-common-alerting-protocol/cap-documentation (parameter names). The CAP `severity`, `certainty`, `urgency` and `status` value lists are from the CAP standard as used by the API, not re-verified line by line.
