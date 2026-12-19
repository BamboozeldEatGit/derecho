# Radar feature glossary (NWS Warning Decision Training Division wording, condensed)

- **Mesocyclone**: storm-scale (about 2-10 km) rotation inside the updraft of a thunderstorm. The defining feature of a supercell. Tornadoes sometimes form in mesocyclones.
- **Supercell**: a storm with a single, long-lived rotating updraft, often lasting hours, usually in strong vertical wind shear.
- **Tornado vortex signature (TVS)**: a strong, tight velocity couplet, often across adjacent gates, indicating tornado-strength rotation aloft. Radar detects the rotation, not the tornado.
- **Rotational velocity (LLDV / Vrot)**: the training glossary defines the low-level velocity difference as the sum of the absolute maximum inbound and outbound speeds in the vortex; Vrot is half of that.
- **Hook echo**: a curved band of reflectivity where precipitation is drawn into the mesocyclone. Shallow (about 3-4 km deep). A tornado, if present, is inside the "6" shape or at the hook's tip.
- **Inflow notch**: low-level concave reflectivity gradient open to the inflow side; a very strong updraft with strong inflow.
- **BWER (bounded weak echo region, vault)**: cone of weak echo surrounded and capped by strong echo, typically 3-10 km above ground and a few km wide, capped by rapidly growing hail (often over 2 inches). Persistent BWER suggests a supercell. Hard to see beyond about 80 nm.
- **Debris ball**: an isolated reflectivity maximum (above about 51-55 dBZ) co-located with a tornado signature and very low CC (below about 0.72). Detection generally limited to about 80 nm.
- **Tornado debris signature (TDS)**: localized CC minimum below 0.9 (typically below 0.8) centred on the vortex, reflectivity at least about 40 dBZ, ZDR near zero. ZDR is a confirmatory check.
- **Bow echo**: line bent outward like an archer's bow, 20-200 km across, often lasting 3-6 hours. Strongest winds near the apex. Key parts: rear-inflow jet, bookend vortices at the ends (the northern, cyclonic one often dominates later, giving a comma shape; tornadoes sometimes occur with it).
- **Rear-inflow jet (RIJ)**: strong winds from the trailing stratiform rain toward the leading edge of a squall line. Seen as a weak-echo channel or rear-inflow notch.
- **QLCS (quasi-linear convective system)**: a line or bowing system of storms. Mesovortices along it can produce damaging wind and brief tornadoes.
- **Derecho (radar view)**: a long-lived MCS with bow echoes and rear-inflow jets producing a long swath of damaging wind. See `severe-ingredients` for the definition.
- **Three-body scatter spike (TBSS, hail spike)**: artifact from large hail: energy bounces hail to ground to hail to radar, so it appears 10-30 km downrange behind the hail core as a spike of weak echo.
- **ZDR column**: ZDR above 1-2 dB extending above the freezing level; large drops lofted by a strong updraft.
- **KDP column**: KDP above 2-3 °/km in a column; high liquid water in a strong updraft.
- **Outflow boundary / gust front**: leading edge of rain-cooled air from storms. A thin line on reflectivity; new storms often form where boundaries meet.
- **Anomalous propagation (AP)**: false echoes when the beam bends to the ground (ducting), common with strong low-level inversions.

Velocity basics (JetStream): radial velocity is always less than or equal to true velocity; equal only when motion is straight toward or away from the radar; zero when motion is perpendicular to the beam (the zero isodop). Green and blue colours are toward the radar (negative), red and yellow away (positive).

Beam basics (JetStream): WSR-88D beam width is about 1°, spreading about 1,000 feet per 10 miles. Under normal refraction the beam curves less than the Earth, so it rises with range. Subrefraction makes it overshoot storms (underestimates intensity). Superrefraction bends it down (can overestimate intensity), and extreme cases (ducting) cause AP.

Sources (verified 2026-12-19): https://training.weather.gov/wdtd/courses/rac/documentation/rac19-conv-storms-glossary.pdf, https://www.noaa.gov/jetstream/velocity, https://www.noaa.gov/jetstream/radar-beams, https://www.noaa.gov/jetstream/dual-polarization.
