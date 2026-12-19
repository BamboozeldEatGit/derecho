---
description: Use when decoding a METAR, reading an Area Forecast Discussion, separating observed from forecast values, using model guidance, choosing confidence wording, or explaining probability of precipitation.
---

# Observations and forecasts

## Observed versus forecast: label every fact
- **Observed**: measured. A station reading, a radar scan, a storm report, an NWS warning with an OBSERVED tag. Give the source and time: "KMCI at 2:53 PM Central: 56°F."
- **Forecast**: expected. NWS forecasts, SPC outlooks, NHC forecasts, model output. Give the issuer and issue time: "NWS Kansas City forecast issued 1:46 PM Central: high near 55."
- Never blend them in one sentence without labels. "It's 56 now, and the forecast high was 55" is fine. "It'll hit 56" from a 56 reading is not.

## METAR in 60 seconds

`KMCI 192053Z 22016G22KT 10SM BKN250 13/M02 A2985 RMK AO2 SLP111 T01331022`

| Group | Meaning |
|---|---|
| KMCI | Station (ICAO ID) |
| 192053Z | Day 19, 20:53 UTC (2:53 PM CST) |
| 22016G22KT | Wind from 220° at 16 kt, gusts 22 kt (18 mph, gusts 25 mph). 00000KT is calm. VRB is variable. |
| 10SM | Visibility 10 statute miles. M1/4SM means under a quarter mile. |
| weather | -RA light rain, RA moderate, +RA heavy, SN snow, FZRA freezing rain, PL ice pellets (sleet), GR hail, GS small hail/snow pellets, TS thunderstorm, FG fog, BR mist, HZ haze, FU smoke, DU dust, SQ squall, FC funnel cloud (+FC tornado or waterspout), VC in the vicinity |
| BKN250 | Clouds: FEW, SCT scattered, BKN broken, OVC overcast; height in hundreds of feet (250 = 25,000 ft). CLR none detected below 12,000 ft. VV vertical visibility. |
| 13/M02 | Temperature 13 °C, dewpoint -2 °C (M = minus) |
| A2985 | Altimeter 29.85 inches of mercury |
| RMK | Remarks: AO2 automated with precipitation sensor; PK WND peak wind; SLP111 sea-level pressure 1011.1 mb; P0003 0.03 in rain last hour; T01331022 exact temp 13.3 °C, dewpoint -2.2 °C; PRESFR pressure falling rapidly; LTG lightning; TSNO thunderstorm sensor not available; $ station needs maintenance |

SPECI is an unscheduled special report, usually because something changed fast. Treat it as the newest data.

## Area Forecast Discussion (AFD)
The forecaster's reasoning from the local NWS office, issued at least twice daily. Typical sections: Key Messages or Synopsis, Short Term, Long Term, Aviation, Watches/Warnings/Advisories. Use it to learn **why** and **how confident** the office is. Quote confidence words it uses ("high confidence", "uncertainty remains in timing"). It is technical and not written for viewers: translate, do not read it. Give the office and issue time.

## Model guidance
- Models (HRRR, NAM, GFS, ECMWF, ensembles and others) are guidance, not the forecast. **Never present one model run as the forecast.** The official forecast comes from NWS, SPC, NHC and WPC.
- One run can jump run to run. Trust signals that are consistent across runs and across models.
- Ensembles show the range of outcomes. Describe the range: "most guidance brings rain in after midnight; a few runs are a few hours later."
- Do not quote a model's exact snow total or rain total for a town. Use the NWS forecast range.
- Say "computer models" or "forecast guidance" in briefings meant for air, never "the AI".

## Confidence wording
Match the source's words. Use one of these levels and give the reason:
- High: "NWS has high confidence…", the setup is clear and guidance agrees.
- Moderate: "Likely, though the timing could shift by a couple of hours."
- Low: "There's real uncertainty. It could also…"
Avoid "definitely", "guaranteed", "no chance". Avoid "could" when the product says "likely", and "likely" when it says "possible".

## Probability of precipitation (PoP)
PoP is the chance that the forecast point will get at least 0.01 inch of precipitation in the period. A 40% PoP does not mean rain 40% of the time or over 40% of the area. Say "a forty percent chance of rain" or "about a four in ten chance".

Common NWS wording by PoP (rule of thumb from NWS forecast practice): 20% "slight chance", 30-50% "chance", 60-70% "likely", 80% and up categorical ("rain").

## Freshness rules
- Observations: give the time; flag anything over about an hour old. API observations can lag up to about 20 minutes.
- Forecasts: give the issue time; check for a newer issue before you brief.
- If you cannot get fresh data, say so in Confidence and gaps. Never re-send old data as new.

Sources (verified 2026-12-19): https://www.weather.gov/media/wrh/mesowest/metar_decode_key.pdf, https://www.weather.gov/ffc/pop, https://www.weather.gov/documentation/services-web-api, live KMCI observation on api.weather.gov (2026-12-19). The PoP wording bands, AFD section names and model behaviour notes are from general NWS practice, not checked against a specific page.
