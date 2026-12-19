---
description: Use when judging a severe weather setup - moisture, instability (CAPE, CIN), lift, wind shear (bulk shear, storm-relative helicity), LCL, composite indices (STP, SCP), storm modes (supercell, multicell, QLCS, derecho), drylines, warm fronts, triple points and capping.
---

# Severe weather ingredients

Severe storms need four things: **moisture, instability, lift and shear**. The first three make a storm. Shear organizes it into something long-lived and dangerous. No single number decides anything. Ranges below are rough guides from forecasting practice, not rules; say so if you quote one.

## Moisture
- Low-level moisture fuels storms. Dewpoints in the 60s °F or higher are typical for Plains and Southeast severe days in spring; lower dewpoints can still support severe storms in cold-season or high-shear setups. (Rule of thumb.)

## Instability
- **CAPE** (J/kg): energy available to a rising parcel.
  - SBCAPE: parcel from the surface. MLCAPE: parcel mixed through the lowest 100 mb, the most representative for surface-based storms. MUCAPE: the most unstable parcel in the lowest 300 mb; catches elevated storms above a cool surface layer.
  - Rough guide: under about 1,000 weak, 1,000-2,500 moderate, over about 2,500 strong. Strong shear can make low-CAPE setups dangerous (cool-season tornadoes).
- **CIN** (J/kg, negative): energy that must be overcome. A "cap" (capping inversion, lid) is a layer that holds storms down until something lifts parcels through it. A strong cap can mean nothing happens, or that storms that do break it become isolated and intense. Rough guide: weaker than about -50 easy to break; stronger than about -200 hard.

## Lift
- Fronts, drylines, outflow boundaries, terrain, low-level jets and upper-level disturbances. Without lift, high CAPE can sit unused.
- **Dryline**: boundary between moist air (east, in the Plains) and dry desert air (west). Storms often fire on or just east of it in the afternoon.
- **Warm front**: boundary where warm moist air advances. Winds back and low-level shear increases near it, favouring tornadoes with storms that ride along it.
- **Triple point**: where the dryline, the warm front (or cold front) and the surface low meet. A common focus for tornadic supercells.

## Shear
- **0-6 km bulk shear** (kt): wind difference between the surface and 6 km. Rough guide: above about 35-40 kt supports supercells; 20-35 kt multicells and lines; below 20 kt pulse storms.
- **Effective bulk wind difference (EBWD)**: like 0-6 km but over the storm's actual depth. SPC: supercells become more likely as EBWD increases through 25-40 kt and higher.
- **SRH** (m²/s², storm-relative helicity): low-level spin available to a storm. 0-1 km SRH matters most for tornadoes. **Effective SRH** limits the layer to where parcels are buoyant and not strongly capped; SPC finds it discriminates significant tornadic from non-tornadic supercells as well as 0-1 km SRH.
- **LCL height** (cloud base): lower bases favour tornadoes. STP treats under 1,000 m as most favourable and over 2,000 m as unfavourable.

## Composite indices (handle with care)
- **STP** (effective-layer Significant Tornado Parameter) = (MLCAPE/1500) × ((2000 - MLLCL)/1000) × (ESRH/150) × (EBWD/20 m/s) × ((200 + MLCIN)/150), with caps and floors. SPC: most significant tornadoes (EF2+) had STP above 1 within an hour; most non-tornadic supercells had values below 1. It is set to 0 when the inflow base is elevated.
- **SCP** (Supercell Composite Parameter) = (MUCAPE/1000) × (ESRH/50) × (EBWD/20 m/s) × CIN term. Higher means more overlap of supercell ingredients. Only positive values, for right-moving supercells.
- Caveats: they assume storms form and are surface-based; they say nothing about storm mode or whether storms will initiate; they come from model analyses and can be wrong. Brief an index as "the environment supports" not "there will be".

## Storm modes
- **Single cell / pulse**: weak shear, short lived (often 30-50 minutes), brief hail or wind.
- **Multicell**: clusters of cells, new ones forming on the flanks. Hail, wind, heavy rain.
- **Supercell**: a single long-lived rotating updraft (mesocyclone). Produces most large hail and strong tornadoes. Discrete supercells (separate from other storms) are the most dangerous tornado mode.
- **QLCS / squall line**: storms in a line. Mainly damaging wind; brief tornadoes from mesovortices, often hard to warn.
- **MCS**: a large organized storm complex lasting hours, often at night.
- **Derecho** (SPC definition, modified 2025): a widespread, severe windstorm from a mid-latitude MCS driven by its cold pool. The wind damage swath must be at least 250 miles (about 400 km) long, with gusts of at least 58 mph along its length and several well-separated gusts of 75 mph or more. The system must move faster than the mean wind and should show radar features such as bow echoes and rear-inflow jets. Only call an event a derecho after the fact or when SPC or NWS does. During an event say "a long-lived line of damaging winds".

## How to brief a setup
1. Say what is present and what is missing ("plenty of shear, but moisture is thin").
2. Name the likely mode and its main hazard.
3. Give timing and the trigger.
4. Point to the SPC outlook category and probabilities as the official forecast. Your read supports it; it does not replace it.

Sources (verified 2026-12-19): https://www.spc.noaa.gov/exper/mesoanalysis/help/help_stpc.html, https://www.spc.noaa.gov/exper/mesoanalysis/help/help_scp.html, https://www.spc.noaa.gov/exper/mesoanalysis/help/help_eshr.html, https://www.spc.noaa.gov/exper/mesoanalysis/help/help_effh.html, https://www.spc.noaa.gov/misc/AbtDerechos/derechofacts.htm, https://training.weather.gov/wdtd/courses/rac/documentation/rac19-conv-storms-glossary.pdf (cap, supercell, ordinary cell). Dewpoint, CAPE, CIN and 0-6 km shear ranges are common forecasting rules of thumb, not official thresholds.
