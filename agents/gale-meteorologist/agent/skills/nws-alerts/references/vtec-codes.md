# VTEC code tables (NWS VTEC Explanation, version 9.0, March 2025)

## P-VTEC string

`/k.aaa.cccc.pp.s.####.yymmddThhnnZB-yymmddThhnnZE/`

- k: product class. O operational, T test, E experimental, X experimental VTEC in an operational product.
- aaa: action. NEW, CON, EXT, EXA, EXB, UPG, CAN, EXP, COR, ROU.
- cccc: office ID (for example KLWX).
- pp: phenomenon (table below).
- s: significance. W warning, F forecast, A watch, O outlook, Y advisory, N synopsis, S statement.
- ####: event tracking number (ETN).
- Begin and end date-time in UTC. yy year, mm month, dd day, T fixed, hh hour, nn minute, Z UTC.

## Actions

| Code | Meaning |
|---|---|
| NEW | New event |
| CON | Event continued |
| EXT | Event extended (time) |
| EXA | Event extended (area) |
| EXB | Event extended (both time and area) |
| UPG | Event upgraded |
| CAN | Event cancelled |
| EXP | Event expired |
| COR | Correction |
| ROU | Routine |

## Phenomena

| Code | Phenomenon | Code | Phenomenon |
|---|---|---|---|
| AF | Ashfall (land) | LO | Low Water |
| AS | Air Stagnation | LS | Lakeshore Flood |
| BH | Beach Hazard | LW | Lake Wind |
| BW | Brisk Wind | MA | Marine |
| BZ | Blizzard | MF | Dense Fog (marine) |
| CF | Coastal Flood | MH | Ashfall (marine) |
| CW | Cold Weather | MS | Dense Smoke (marine) |
| DF | Debris Flow | RB | Small Craft for Rough Bar |
| DS | Dust Storm | RP | Rip Current Risk |
| DU | Blowing Dust | SC | Small Craft |
| EC | Extreme Cold | SE | Hazardous Seas |
| EW | Extreme Wind | SI | Small Craft for Winds |
| FA | Flood | SM | Dense Smoke (land) |
| FF | Flash Flood | SQ | Snow Squall |
| FG | Dense Fog (land) | SR | Storm |
| FL | Flood (forecast point) | SS | Storm Surge |
| FR | Frost | SU | High Surf |
| FW | Fire Weather | SV | Severe Thunderstorm |
| FZ | Freeze | SW | Small Craft for Hazardous Seas |
| GL | Gale | TO | Tornado |
| HF | Hurricane Force Wind | TR | Tropical Storm |
| HT | Heat | TS | Tsunami |
| HU | Hurricane | TY | Typhoon |
| HW | High Wind | UP | (Heavy) Freezing Spray; "Heavy" only with W and A |
| HY | Hydrologic | WI | Wind |
| IS | Ice Storm | WS | Winter Storm |
| LE | Lake Effect Snow | WW | Winter Weather |
| | | XH | Extreme Heat |
| | | ZF | Freezing Fog |
| | | ZR | Freezing Rain |

Retired codes you may see in old data: EH (Excessive Heat, replaced by XH in March 2025), HZ (Hard Freeze, retired October 2024), WC (Wind Chill, replaced by EC/CW in October 2024).

## Examples

- `FF.W` Flash Flood Warning. `FA.Y` Flood Advisory. `FL.W` Flood Warning for a river point.
- `TO.A` Tornado Watch. `SV.A` Severe Thunderstorm Watch. `FF.A` Flash Flood Watch.
- `XH.W` Extreme Heat Warning. `HT.Y` Heat Advisory. `EC.W` Extreme Cold Warning. `CW.Y` Cold Weather Advisory.
- `FW.W` Red Flag Warning. `FW.A` Fire Weather Watch. `FG.Y` Dense Fog Advisory.

## H-VTEC (hydrologic, flood products)

`/nwsli.s.ic.begin.crest.end.fr/`

- nwsli: NWS location ID of the river point (00000 for non-point products).
- s, flood severity: N none, 0 non-forecast-point or flash flood, 1 minor, 2 moderate, 3 major, U unknown.
- ic, immediate cause: ER excessive rainfall, SM snowmelt, RS rain and snowmelt, DM dam or levee failure, IJ ice jam, GO glacier-dammed lake outburst, IC rain/snowmelt/ice jam, FS upstream flooding plus storm surge, FT upstream flooding plus tidal effects, ET elevated upstream flow plus tidal effects, WT wind and/or tidal effects, DR upstream dam or reservoir release, MC other multiple causes, OT other effects, UU unknown.
- Times: flood begin (stage exceeded), crest (maximum), end (falls below flood stage).
- fr, flood record: NO record not expected, NR near record or record expected, UU no period of record, OO not applicable.

Source: https://www.weather.gov/media/vtec/VTEC_explanation_ver9.pdf (verified 2026-12-19). Retired-code notes: https://www.weather.gov/media/tbw/cold/scn23-44_public_program_text_products_freeze_cold_aab.pdf and https://www.weather.gov/media/notification/pdf_2023_24/scn24-88_heat_haz_simp.pdf (seen as search excerpts; the renames themselves were verified on weather.gov news pages). WC as the old wind chill code is from memory, not verified.
