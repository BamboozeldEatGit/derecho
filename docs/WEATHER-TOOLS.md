# Weather data tools (NWS, SPC, NHC)

Read-only eve tools that give the Derecho agents live official data. Shared code lives in `lib/weather/` (plain ESM so the tools and the tests use the same files); each tool file in `agents/*/agent/tools/` is a thin wrapper.

## Setup

`.env` needs `NWS_USER_AGENT`, for example `NWS_USER_AGENT="Derecho (contact@example.com)"`. api.weather.gov requires a User-Agent with contact details; the tools return a clear error without it. No API keys are needed.

## Fetch client (`lib/weather/http.mjs`)

- User-Agent from `NWS_USER_AGENT` on every request.
- 10 s timeout. One retry on 5xx, timeouts and network errors; never on 4xx.
- In-memory cache: alerts 30 s, observations and SPC feeds 2 min, everything else 5 min.

## Every result

`ok`, `source` (the exact URL or URLs fetched), `fetchedAt` (UTC), `dataTime` (the product's own issued/updated/valid time), `ageSeconds`, `stale`. On failure: `{ ok: false, error, source }` and nothing else; values are never guessed or filled in. Quantities keep the API's `value` and `unitCode` and add `converted` (°F, mph, inHg, miles, inches) from `lib/weather/units.mjs`.

| Tool | Agents | Stale when |
|---|---|---|
| `nws_active_alerts` | meteorologists (full), presenters (id, event, headline, areaDesc, ends, impact tags) | feed `updated` over 10 min old |
| `nws_alert` | all four | the alert has ended |
| `nws_point` | meteorologists | never (metadata) |
| `nws_forecast` | meteorologists | `updateTime` over 12 h (hourly: 6 h) |
| `nws_observations` | meteorologists | observation over 90 min old |
| `nws_product` | meteorologists | issued over 24 h ago |
| `spc_outlook` | meteorologists | past the outlook's expiry |
| `spc_mesoscale_discussions` | meteorologists | — |
| `spc_storm_reports` | meteorologists | — (always labelled preliminary) |
| `nhc_active_storms` | meteorologists | newest storm update over 12 h old |

### Alerts

Actual status only. Deduped by VTEC event key (office.phenomenon.significance.ETN): the newest message wins, each zone segment of it is kept once, and events whose newest message is a Cancel or CAN/EXP are dropped (so are alerts past their end). Ranked in the alert-tiers order: emergencies (CATASTROPHIC tag or EMERGENCY wording), then Tornado / Severe Thunderstorm / Flash Flood warnings by tag (CATASTROPHIC/DESTRUCTIVE, CONSIDERABLE, OBSERVED, RADAR INDICATED; Tornado first within a tag), other life-threatening warnings, other warnings, watches (PDS first), advisories, statements. `until` is `ends`, else the VTEC end, else `expires`, and `untilSource` says which.

### SPC outlooks

Official GeoJSON from `https://www.spc.noaa.gov/products/outlook/day{1,2,3}otlk_{cat,torn,wind,hail,cig*}.nolyr.geojson` (Day 3: `prob` and `cigprob`, one combined severe probability). Features are typed as category, probability (%) or intensity (the 2026 Conditional Intensity Groups CIG1-CIG3). With a point, the tool returns the category, probability and intensity level there.

## Tests

- `npm run test:weather`: recorded real responses under `test/fixtures/weather/`, no network.
- `npm run test:weather:live`: calls each endpoint once and checks the shape. Network problems are reported but do not fail.
