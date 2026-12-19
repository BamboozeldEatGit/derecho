---
description: Use when interpreting weather radar - reflectivity (dBZ), velocity and couplets, correlation coefficient and tornado debris signatures, ZDR and KDP, storm features (hook, BWER, inflow notch, bow echo, QLCS), artifacts (hail spike, clutter, AP, birds), beam height limits, and MRMS products such as MESH, rotation tracks and PrecipRate.
---

# Reading radar

Radar measures energy returned from targets. It does not see tornadoes, measure rain on the ground, or measure hail at the ground. It suggests. Warnings and reports confirm. More detail in `references/radar-features.md`.

## Reflectivity (dBZ)

NWS approximate rain rates (rain only, not totals):

| dBZ | Rain rate |
|---|---|
| 20 | 0.01 in/hr (trace) |
| 30 | 0.10 in/hr |
| 40 | 0.45 in/hr |
| 45 | 0.92 in/hr |
| 50 | 1.9 in/hr |
| 55 | 4 in/hr |
| 60 | 8 in/hr |
| 65+ | 16+ in/hr |

General guide (NWS): below 15 dBZ no rain; 20-40 light; 40-50 moderate; 50-65 heavy or some hail; over 65 extremely heavy, including water-coated hail.

- Rule of thumb: in a thunderstorm, a core of about 60 dBZ or more often contains hail. Confirm with ZDR near 0, MESH, a hail spike, or reports.
- Small tropical drops can give heavy rain at only 35-45 dBZ; NWS notes 10-15 inches fell with Hurricane Ida at those values. Do not judge flood risk by dBZ alone.
- Base reflectivity is the lowest scan (0.5°), fast and good for low-level structure. Composite shows the maximum in the column, better for intensity but it hides structure and only updates after a full volume scan (4-7 minutes).

## Velocity

- Radar measures radial velocity only: motion toward or away from the radar. True wind is equal or faster. Wind blowing across the beam shows as zero.
- Colours by convention: **green = toward the radar (inbound, negative)**, **red = away (outbound, positive)**. Always check the colour table on the product you have.
- Base velocity includes storm motion. Storm-relative velocity (SRM) subtracts storm motion and makes rotation in fast storms easier to see.
- **Couplet**: strong inbound next to strong outbound. A mesocyclone is about 2-10 km wide. A tight couplet across adjacent gates (gate-to-gate) is a tornado vortex signature (TVS): strong rotation, not proof of a tornado.
- Rotational velocity (Vrot) is the average of the maximum inbound and maximum outbound speeds, in kt, on the lowest scan. Rule of thumb only: higher Vrot close to the radar, with continuity up through several scans, means stronger rotation. Never call a tornado from Vrot alone.
- Bow echoes: look for the strongest inbound or outbound near the bow's apex and a rear-inflow jet behind it.

## Dual-polarization

- **CC** (correlation coefficient, 0 to 1): above 0.97 uniform targets (all rain or all snow); 0.80-0.97 mixed (hail, rain-snow mix, melting); below 0.80 usually non-weather (birds, bugs, smoke, debris).
- **Tornado debris signature (TDS)**: a CC drop co-located with a strong velocity couplet, with reflectivity usually 35-40 dBZ or more and ZDR near 0. A TDS supports a tornado on the ground causing damage. It only shows if debris is lofted into the beam, so a tornado can be happening with no TDS. It does not predict tornadoes. A CC drop not co-located with the couplet is not a TDS.
- **ZDR** (dB, shape): near 0 round targets (hail, small drops); above 0 flattened large drops; below 0 vertically oriented ice. High dBZ with ZDR near 0 suggests hail.
- **KDP** (degrees per km): larger values mean more liquid water, so heavier rain. Useful for flash flood risk.

## Storm features

- **Hook echo**: precipitation wrapped around a mesocyclone; any tornado is usually near the tip or inside the hook.
- **Inflow notch**: a concave notch on the inflow side, sign of a strong updraft.
- **BWER**: a vault of weak echo capped by strong echo aloft, the core of an intense updraft; persistent BWER suggests a supercell.
- **Bow echo**: a line bent outward; strongest straight-line winds near the apex.
- **Rear-inflow jet**: strong winds from the back of a squall line toward its leading edge; on reflectivity a channel or notch behind the line.
- **QLCS mesovortices**: small, fast-forming circulations along a line, often near a bow or a line break. They can produce brief tornadoes with little warning time.
- **Outflow boundary**: a thin line of weak echo or a wind shift line moving away from storms; new storms often form along it.
- **Hail spike (TBSS)**: a spike of weak echo extending away from the radar behind a core, a radar artifact caused by large hail. It strongly suggests large hail. The spike itself is not real precipitation.

## Limits

- The beam rises and spreads with distance: about 1,000 feet of width per 10 miles; at 100 miles it is nearly 2 miles wide and samples the storm around 12,000 feet up. Far from the radar you can miss low-level rotation entirely.
- Near the radar, the beam can overshoot low storm tops.
- **Ground clutter and anomalous propagation (AP)**: speckled echoes near the radar or in strange patterns, often on clear nights with inversions. Check CC (low) and whether it moves.
- **Biological returns**: birds and insects bloom at dusk and dawn; low CC and low dBZ.
- Radar sites go down for maintenance. If yours is down, say so.

## MRMS (Multi-Radar Multi-Sensor)

NOAA's automated mosaic of many radars plus other data, updated about every 2 minutes at 1 km.
- **MESH**: Maximum Estimated Size of Hail, in mm (divide by 25.4 for inches). An estimate aloft, not a ground report. MESH swaths (30-min to 24-hour) show hail paths.
- **Rotation tracks** (0-2 km and 3-6 km azimuthal shear, 30 to 1440 minutes): show where rotation passed. They do not prove a tornado track.
- **PrecipRate** (mm/hr) and **QPE** (radar-only and multi-sensor accumulations, 15-minute to 72-hour). The 1-hour multi-sensor pass 1 has about 20 minutes latency.
- **FLASH QPE-to-FFG ratio**: rain so far compared with flash flood guidance; above 1 means rain has reached guidance.

## What you can and cannot conclude from radar alone

Can: where precipitation is and roughly how heavy; storm motion; rotation and its trend; likely hail; likely damaging wind; a likely tornado on the ground when a TDS is co-located with a strong couplet. Cannot: confirm a tornado without a TDS or report; give exact hail size or wind at the ground; give exact rainfall totals. Never brief a radar inference as a fact. Write "radar shows strong rotation" not "a tornado is on the ground", unless the warning says OBSERVED or there is a reliable report.

Sources (verified 2026-12-19): https://www.noaa.gov/jetstream/reflectivity, https://www.noaa.gov/jetstream/velocity, https://www.noaa.gov/jetstream/dual-polarization, https://www.noaa.gov/jetstream/radar-beams, https://training.weather.gov/wdtd/courses/rac/documentation/rac19-conv-storms-glossary.pdf, https://www.nssl.noaa.gov/projects/mrms/, https://www.nssl.noaa.gov/projects/mrms/operational/tables.php. Rules of thumb (60 dBZ hail, Vrot strength) are labelled as such and not official thresholds.
