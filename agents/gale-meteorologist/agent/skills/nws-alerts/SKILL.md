---
description: Use when reading, decoding, ranking, deduplicating or tracking the expiry of NWS alerts, including VTEC strings and impact-based warning tags (radar indicated, observed, considerable, destructive, catastrophic, PDS, emergency).
---

# Reading and ranking NWS alerts

Load `alert-tiers` for names and ranking, `safety-actions` for the call to action, and `nws-api` for the fields. Full VTEC code tables are in `references/vtec-codes.md`.

## Step by step for each alert

1. Read `event` (official name), `messageType` (Alert, Update, Cancel), `sent`, `ends`, `expires`, `areaDesc`, `parameters`.
2. Decode the VTEC string(s) in `parameters.VTEC`.
3. Read the impact tags in `parameters` (below).
4. Decide: new, still in effect, changed, or gone.
5. Rank it, then brief.

## VTEC in one line

`/O.NEW.KMFL.TO.W.0007.261215T1012Z-261215T1045Z/`

| Part | Here | Meaning |
|---|---|---|
| k | O | Operational (T = test: never brief a test) |
| aaa | NEW | Action |
| cccc | KMFL | Issuing office (NWS Miami) |
| pp | TO | Phenomenon: Tornado |
| s | W | Significance: Warning |
| #### | 0007 | Event tracking number (ETN) |
| times | 261215T1012Z-261215T1045Z | Begin and end, UTC (yymmddThhmmZ) |

Action codes: **NEW** new event; **CON** continued (no change); **EXT** extended in time; **EXA** extended in area; **EXB** extended in both; **UPG** upgraded (for example a watch replaced by a warning); **CAN** cancelled; **EXP** expired; **COR** correction; **ROU** routine.

Significance codes: **W** Warning, **A** Watch, **Y** Advisory, **S** Statement, **F** Forecast, **O** Outlook, **N** Synopsis.

Common phenomena: TO tornado, SV severe thunderstorm, FF flash flood, FA flood (areal), FL flood (river forecast point), EW extreme wind, SQ snow squall, WS winter storm, BZ blizzard, IS ice storm, WW winter weather, EC extreme cold, CW cold weather, FZ freeze, XH extreme heat, HT heat, HW high wind, WI wind, FW fire weather (red flag), FG dense fog, HU hurricane, TR tropical storm, SS storm surge, TS tsunami, MA marine, DS dust storm.

A begin time of `000000T0000Z` means "already in effect". The event key is **office + phenomenon + significance + ETN** (here KMFL.TO.W.0007). One message can carry two VTEC strings, for example a watch `UPG` plus a warning `NEW`.

Note: NWS asked for comments (through September 21, 2026) on moving to CAP-only alerts and possibly discontinuing VTEC. If `VTEC` is missing, fall back to the CAP fields (`event`, `references`, `ends`) and say so.

## Impact-based warning tags (in `parameters`)

**Tornado Warning**
- `tornadoDetection`: RADAR INDICATED (radar suggests a tornado, not confirmed) or OBSERVED (confirmed by radar, such as a debris signature, or reliable reports).
- `tornadoDamageThreat`: none (base warning), CONSIDERABLE (rare; strong tornado; the text uses "particularly dangerous situation" wording) or CATASTROPHIC (exceedingly rare; violent tornado; the text says TORNADO EMERGENCY). All Tornado Warnings trigger Wireless Emergency Alerts.

**Severe Thunderstorm Warning** (`windThreat`, `maxWindGust`, `hailThreat`, `maxHailSize`, `thunderstormDamageThreat`)
- Base (no tag): 58 mph wind and/or 1 inch (quarter) hail. Base warnings usually print 60 mph in `maxWindGust`; copy whatever the warning says.
- CONSIDERABLE: at least 70 mph and/or 1.75 inch (golf ball) hail.
- DESTRUCTIVE: at least 80 mph and/or 2.75 inch (baseball) hail. Triggers Wireless Emergency Alerts.
- The highest qualifying tag wins. `maxHailSize` can read "1.00", "0.00" or "Up to .75": copy it, then say it plainly.
- "TORNADO...POSSIBLE" in the text does not make it a Tornado Warning.

**Flash Flood Warning** (`flashFloodDetection`, `flashFloodDamageThreat`)
- Detection: RADAR INDICATED or OBSERVED (confirmed by spotters, officials, media).
- Damage threat: none (most of the time), CONSIDERABLE (rare, urgent action needed), CATASTROPHIC (exceedingly rare; FLASH FLOOD EMERGENCY; water at levels rarely if ever seen). Considerable and Catastrophic trigger Wireless Emergency Alerts.
- Causes may be tagged, such as a dam or levee failure "imminent" or "occurring".

**Snow Squall Warning**: SIGNIFICANT tag means a substantial threat to safe travel.

An Emergency keeps the `event` name of its warning ("Tornado Warning"). Detect it by the CATASTROPHIC tag or the words TORNADO EMERGENCY or FLASH FLOOD EMERGENCY in the text, and rank it first.

## Polygons versus counties

- Storm-based warnings (Tornado, Severe Thunderstorm, Flash Flood, Snow Squall, Extreme Wind, Special Marine) come with a polygon (`geometry` is not null). The polygon is the real warned area. `areaDesc` lists every county the polygon touches, so say "parts of" a county unless the text says the whole county.
- Watches and most other products are zone or county based (`geometry` null; use `affectedZones` and `areaDesc`). Tornado Watch alerts in the API come from the local office's county list (WCN), not SPC's text.

## Updates, extensions, cancellations, expiry

- Track each event key. The newest `sent` message wins.
- CON or an Update: restate only what changed (time, area, tags). EXT/EXA/EXB: new end time or area, brief it as a change. UPG: the old alert is gone and a higher one replaced it.
- CAN: tell your presenter at once. It can cancel part of an area; check what remains.
- EXP or past end time: the alert is over. Tell your presenter at once.
- "Until" time: use `ends` (the event end). `expires` is when this message expires and can be earlier than the event end. If `ends` is null, use the VTEC end time. If the VTEC end is `000000T0000Z`, the end is not set ("until further notice").
- Re-check active alerts at least every few minutes during severe weather. Never say an alert is still in effect from memory.

## Dedupe and rank

1. Drop test, exercise and `status` other than Actual.
2. Group by event key; keep the newest message per key. Products without VTEC (Special Weather Statement) dedupe by `id` and `references`.
3. Drop CAN and EXP and anything past its end time, after telling your presenter it ended.
4. Rank with the `alert-tiers` order: emergencies, then warnings by tag (CATASTROPHIC/DESTRUCTIVE, CONSIDERABLE, OBSERVED, RADAR INDICATED), then watches (PDS first), then advisories.
5. Merge only identical events. Two Tornado Warnings for different storms stay separate.

Sources (verified 2026-12-19): https://www.weather.gov/media/vtec/VTEC_explanation_ver9.pdf, https://www.weather.gov/vtec/, https://www.weather.gov/media/notification/pdf_2026/PNS26-62_CAP_Transition.pdf, https://www.weather.gov/impacts/understanding, https://www.weather.gov/media/impacts/Tornado-IBW.pdf, https://www.weather.gov/media/impacts/Flash-Flood-IBW.pdf, https://www.weather.gov/impacts/examples, https://www.weather.gov/media/directives/010_pdfs/pd01005011curr.pdf, https://www.weather.gov/documentation/services-web-api, live api.weather.gov alert samples (parameter names), https://vlab.noaa.gov/web/nws-common-alerting-protocol/cap-documentation.
