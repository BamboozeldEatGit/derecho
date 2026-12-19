# SPC probability-to-category conversion (in effect since March 3, 2026)

Rows are the probability (%). Columns are the Conditional Intensity Group drawn at that spot. "<CIG1" means no intensity level drawn. Read the category SPC publishes; use these tables only to understand why an area got its category.

## Tornado (Day 1 and 2)

| Prob | <CIG1 | CIG1 | CIG2 | CIG3 |
|---|---|---|---|---|
| 60 | 3 ENH | 5 HIGH | 5 HIGH | 5 HIGH |
| 45 | 3 ENH | 4 MDT | 5 HIGH | 5 HIGH |
| 30 | 3 ENH | 4 MDT | 5 HIGH | 5 HIGH |
| 15 | 3 ENH | 3 ENH | 4 MDT | 4 MDT |
| 10 | 2 SLGT | 3 ENH | 3 ENH | 3 ENH |
| 5 | 2 SLGT | 2 SLGT | 3 ENH | not used |
| 2 | 1 MRGL | 1 MRGL | 2 SLGT | not used |

## Wind (Day 1 and 2)

| Prob | <CIG1 | CIG1 | CIG2 | CIG3 |
|---|---|---|---|---|
| 90 | 3 ENH | 4 MDT | 5 HIGH | 5 HIGH |
| 75 | 3 ENH | 4 MDT | 5 HIGH | 5 HIGH |
| 60 | 3 ENH | 4 MDT | 5 HIGH | 5 HIGH |
| 45 | 3 ENH | 3 ENH | 4 MDT | 5 HIGH |
| 30 | 2 SLGT | 3 ENH | 3 ENH | not used |
| 15 | 2 SLGT | 2 SLGT | 3 ENH | not used |
| 5 | 1 MRGL | 1 MRGL | 2 SLGT | not used |

## Hail (Day 1 and 2)

| Prob | <CIG1 | CIG1 | CIG2 |
|---|---|---|---|
| 60 | 3 ENH | 4 MDT | 4 MDT |
| 45 | 3 ENH | 3 ENH | 4 MDT |
| 30 | 2 SLGT | 3 ENH | 3 ENH |
| 15 | 2 SLGT | 2 SLGT | 3 ENH |
| 5 | 1 MRGL | 1 MRGL | 2 SLGT |

## Day 3 total severe

| Prob | <CIG1 | CIG1 | CIG2 |
|---|---|---|---|
| 60 | 3 ENH | 4 MDT | 4 MDT |
| 45 | 3 ENH | 3 ENH | 4 MDT |
| 30 | 2 SLGT | 3 ENH | 3 ENH |
| 15 | 2 SLGT | 2 SLGT | 3 ENH |
| 5 | 1 MRGL | 1 MRGL | 2 SLGT |

Special case: on Days 2 and 3 a 5% total severe probability can be drawn as SLGT for tropical cyclones, because their threat is tornado-driven.

## What the intensity levels target (SPC, from 20 years of data at observed tornadoes)

Share of tornadoes that were EF2 or stronger: about 7% where no level is drawn, 20% at CIG1, 30% at CIG2, about 40% at CIG3. EF3 or stronger: about 1%, 6%, 12%, 19%. These are targets over many events, not a promise for one day.

## Before March 3, 2026 (for reading old outlooks)

Outlooks had a single black hatched area: 10% or higher probability of significant severe (EF2+ tornado, 65 kt / about 75 mph wind, 2 inch hail) within 25 miles, labelled SIGN in the points file.

## Points (PTS) file

Lines such as `0.15 29798988 ...` are probability contours; `CIG1`, `CIG2`, `CIG3` lines are intensity areas; the CATEGORICAL section lists HIGH, MDT, ENH, SLGT, MRGL, TSTM. Points are 8 digits: latitude and longitude in hundredths without decimals (29798988 = 29.79 N, 89.88 W; west longitudes below 100 are written without the leading 1, so 8988 means 89.88 W and 0112 means 101.12 W). Prefer the GeoJSON or KML versions when available.

Sources (verified 2026-12-19): https://www.spc.noaa.gov/about/outlooks, https://www.spc.noaa.gov/exper/conditional-intensity-information (tables, targets, PTS example), https://www.spc.noaa.gov/misc/SPC_probotlk_info.html (tropical 5% rule, old hatching). The PTS coordinate decoding rule is from general knowledge of SPC points files, not verified on an SPC page; prefer GeoJSON.
