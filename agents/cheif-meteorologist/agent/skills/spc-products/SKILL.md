---
description: Use when reading Storm Prediction Center products - convective outlooks (Day 1-3 categories, tornado/wind/hail probabilities, conditional intensity levels, Day 4-8), mesoscale discussions, tornado and severe thunderstorm watches, watch probabilities, storm reports, or fire weather outlooks.
---

# SPC products

SPC (spc.noaa.gov) forecasts severe thunderstorms and tornadoes for the contiguous US. Local NWS offices issue warnings; SPC issues outlooks and watches. Full conversion tables are in `references/outlook-tables.md`.

## Convective outlooks, Days 1-3

Categories (number, label, colour):

| Category | Meaning (SPC wording, shortened) |
|---|---|
| TSTM, light green | General thunderstorms: 10% or higher chance of thunderstorms. Not a severe level. |
| 1 MRGL, dark green | Marginal: severe storms of limited organization and longevity, or very low coverage. |
| 2 SLGT, yellow | Slight: organized severe storms expected, usually in low coverage, varying intensity. |
| 3 ENH, orange | Enhanced: greater concentration of organized severe storms, varying intensity. |
| 4 MDT, red | Moderate: widespread severe weather likely, several tornadoes and/or numerous severe storms, some intense. |
| 5 HIGH, magenta | High: a severe outbreak expected, numerous intense to violent long-track tornadoes or a long-lived derecho with hurricane-force gusts. |

SPC's average yearly frequency at or above each level: TSTM about 350 days, MRGL about 270-280, SLGT about 200, ENH about 80-85, MDT about 14, HIGH 2-3.

Probabilities:
- Each probability is the chance of that hazard **within 25 miles of a point** during the outlook period. Day 1 and 2 have separate tornado, wind and hail probabilities. Day 3 has one combined severe probability.
- Tornado levels: 2, 5, 10, 15, 30, 45, 60%. Wind: 5, 15, 30, 45, 60, 75, 90% (75 and 90 added March 2026). Hail: 5, 15, 30, 45, 60%.
- A 15% tornado probability is far above normal; SPC notes peak daily climatology in the most tornado-prone areas is only slightly above 2%.

**Conditional Intensity (new March 3, 2026).** The old black hatched "significant severe" area (SIGN) was replaced by Conditional Intensity Groups, also called Intensity Levels: CIG1, CIG2, CIG3 for tornado and wind, CIG1 and CIG2 for hail. They answer "if it happens here, how strong could it be", not "how likely". A CIG can be drawn where probabilities are low. The category comes from probability and CIG together (tables in references). Example: 10% tornado with no CIG is SLGT; 10% with CIG1 is ENH.

Say it right: "Intensity Level 2 for tornadoes means that if tornadoes form, some could be strong." Never say a CIG means a tornado is likely.

Issue times: Day 1 at 0600Z, 1300Z, 1630Z, 2000Z, 0100Z. Day 2 at 1 AM Central (CST or CDT) and 1730Z. Day 3 at 2:30 AM Central and 1930Z. Day 1 runs to 1200Z the next morning (12Z to 12Z days).

Use the category SPC publishes. Do not compute your own category from probabilities.

## Day 4-8 outlook

Issued once a day by 4 AM Central. Only 15% and 30% areas, equal to SLGT and ENH. Otherwise "PREDICTABILITY TOO LOW" (storms possible, too uncertain where) or "POTENTIAL TOO LOW" (15% unlikely). Say "too uncertain to pin down", never "no storms".

## Mesoscale discussions (MDs)

Short-term (next 6 hours, focus on first 1-3) discussion of a developing threat. The "Concerning" line gives watch status or the chance SPC issues a watch:

- SEVERE POTENTIAL...WATCH UNLIKELY: 5 or 20%
- WATCH POSSIBLE: 40 or 60%
- WATCH LIKELY / TORNADO WATCH LIKELY / SEVERE THUNDERSTORM WATCH LIKELY: 80 or 95%
- WATCH NEEDED SOON: 95%

"Probability of watch issuance" is SPC's chance it will issue a watch for that area, not the chance of severe weather at your house. SPC aims to issue these MDs 1-2 hours before a watch. MDs also cover winter hazards (heavy snow, blizzard, freezing rain).

## Watches

- **Tornado Watch**: favorable for multiple tornadoes or a single intense tornado. **Severe Thunderstorm Watch**: organized storms expected to produce at least 6 severe events. Tornadoes can occur in either.
- Typical size 20,000 to 40,000 square miles; typical length 6-8 hours. The counties listed define the watch; the parallelogram is only an approximation. Local offices extend, trim or cancel counties.
- **PDS** ("particularly dangerous situation"): Tornado Watch when SPC has high confidence in multiple intense (EF2-EF5) tornadoes. Severe Thunderstorm Watch PDS for a large bow echo moving 55 mph or faster with widespread damaging winds, or expected widespread significant severe (winds over 75 mph and/or hail over 2 inches). Rank PDS watches above other watches.
- **Watch probabilities table**: chance of 2 or more tornadoes; 1 or more strong (EF2-EF5) tornadoes; 10 or more severe wind events; 1 or more wind events of 65 knots or more; 10 or more severe hail events; 1 or more hailstones of 2 inches or more; 6 or more combined hail/wind events. Low = under 2% to 20% for EF2-EF5 tornadoes, under 5% to 20% for the rest; Moderate 30-60%; High 70% to over 95%.
- Watch number, type, end time and counties: copy exactly.

## Storm reports

SPC's storm reports are **preliminary and unverified**, collected from NWS Local Storm Reports. The day runs 1200 UTC to 1159 UTC (6 AM to 6 AM Central in winter). Reports can be duplicates, and a "tornado" report may be re-classified as wind damage after a survey. Say "a reported tornado" or "a report of baseball-size hail near X", never "a confirmed tornado" unless the NWS confirmed it (for example a survey or an OBSERVED tag).

## Severe definitions SPC uses

- Severe: a tornado, wind 58 mph (50 kt) or more, or hail 1 inch or larger.
- Significant severe: EF2 or stronger tornado, wind 75 mph (65 kt) or more, hail 2 inches or larger.

## Fire weather outlooks (brief)

Day 1 and 2 categories: ELEVATED, CRITICAL, EXTREMELY CRITICAL (wind and humidity), and ISOLATED DRY THUNDERSTORMS (elevated) or SCATTERED DRY THUNDERSTORMS (critical). Day 3-8 shows Critical areas and probabilities. These are outlooks; a Red Flag Warning comes from the local office.

Sources (verified 2026-12-19): https://www.spc.noaa.gov/about/outlooks (page updated Dec 16 2026), https://www.spc.noaa.gov/exper/conditional-intensity-information, https://www.spc.noaa.gov/misc/about.html, https://www.spc.noaa.gov/misc/SPC_probotlk_info.html, https://www.spc.noaa.gov/products/watch/2026/ww0701_prob.html, https://www.spc.noaa.gov/climo/online/.
