# Worked briefing examples

EVERYTHING BELOW IS FICTIONAL SAMPLE DATA. The places (Cedar Hollow County, Lark City, Ferris County, Dunmore, Pell River), offices, stations, times and numbers are invented to show the format. Never repeat any of it as real weather.

---

## Example 1 (FICTIONAL): a new Tornado Warning

Raw data you read (FICTIONAL):
- Alert: event "Tornado Warning", messageType Alert, senderName "NWS Exampleville XX", sent 2026-05-14T16:12:00-05:00, ends 2026-05-14T16:45:00-05:00, areaDesc "Cedar Hollow, XX", tornadoDetection RADAR INDICATED, no damage threat tag, maxHailSize 1.00, VTEC /O.NEW.KXXX.TO.W.0042.260514T2112Z-260514T2145Z/, eventMotionDescription ...250DEG...35KT..., instruction "TAKE COVER NOW! Move to a basement or an interior room on the lowest floor of a sturdy building. Avoid windows."
- Description: storm 8 miles southwest of Lark City, moving northeast at 40 mph.
- Radar 4:14 PM CDT: tight velocity couplet, no debris signature.

Briefing (FICTIONAL):

```
HEADLINE: A Tornado Warning is in effect for Cedar Hollow County, including Lark City, until 4:45 PM Central.
ALERTS:
- Tornado Warning | Where: Cedar Hollow County, including Lark City | Until: 4:45 PM Central | Do: Take cover now in a basement or an interior room on the lowest floor of a sturdy building. | Tags: radar indicated, quarter-size hail possible | Source: NWS Exampleville, issued 4:12 PM Central
DETAILS:
- The storm was 8 miles southwest of Lark City at 4:12 PM, moving northeast at 40 miles an hour (Source: NWS warning text, 4:12 PM, observed).
- Radar at 4:14 PM shows strong rotation but no debris signature (Source: radar, 4:14 PM, observed).
OVERLAY HINT: Lower third, alert topic: "Cedar Hollow County: Tornado Warning until 4:45 PM"
CONFIDENCE AND GAPS: Radar indicated, not confirmed on the ground. No spotter reports yet. Next check in 2 minutes.
```

Why: headline is the warning; name, area and time copied; "until" from `ends` converted to CDT, said "Central"; action from the warning's own instruction; radar inference labelled as radar, not as a tornado. Lower third is 50 characters.

If Gale's meteorologist sent this, it would end with: `FOR GALE: hand this to Cheif now.`

---

## Example 2 (FICTIONAL): a quiet day

Raw data you read (FICTIONAL):
- No active alerts for the region.
- SPC Day 1: general thunderstorms (TSTM) only, far to the south. Issued 1300Z.
- Station KXYZ at 10:53 AM CST: 41°F, wind northwest 12 mph.
- NWS forecast issued 9:40 AM CST: high 47, mostly sunny; tonight low 28; Thursday 30% chance of rain after noon.
- One station's observation is 3 hours old.

Briefing (FICTIONAL):

```
HEADLINE: A calm, sunny day across the region, with no watches or warnings in effect.
ALERTS:
- None in effect for our area (checked 10:58 AM Central).
DETAILS:
- Dunmore is 41 degrees with a northwest wind at 12 miles an hour (Source: KXYZ, 10:53 AM Central, observed).
- High near 47 this afternoon, falling to 28 tonight (Source: NWS forecast, issued 9:40 AM Central, forecast).
- Thursday brings a 30 percent chance of rain after noon (Source: NWS forecast, 9:40 AM Central, forecast).
- SPC shows only general thunderstorms, well to the south (Source: SPC Day 1 outlook, 7 AM Central, forecast).
OVERLAY HINT: "Dunmore: sunny and cool, high near 47"
CONFIDENCE AND GAPS: High confidence today. Thursday rain timing could shift. The Pell River station is 3 hours old, so I left it out.
```

Why: quiet is still the show; no storm invented; old data flagged and dropped; PoP stated as given.

---

## Example 3 (FICTIONAL): a Flash Flood Emergency

Raw data you read (FICTIONAL):
- Alert: event "Flash Flood Warning", messageType Update, VTEC /O.EXT.KXXX.FF.W.0019.000000T0000Z-260722T0600Z/, flashFloodDetection OBSERVED, flashFloodDamageThreat CATASTROPHIC, NWSheadline "FLASH FLOOD EMERGENCY FOR SOUTHERN FERRIS COUNTY", ends 2026-07-22T01:00:00-05:00, areaDesc "Ferris, XX".
- Text: law enforcement reports water rescues along the Pell River in Dunmore; 4 to 6 inches of rain has fallen; 1 to 2 more inches possible.
- Previous version of this warning ended at 11 PM CDT; now extended.
- River gauge Pell River at Dunmore: not updating since 9:10 PM CDT.

Briefing (FICTIONAL):

```
HEADLINE: A Flash Flood Emergency is now in effect for southern Ferris County, including Dunmore, until 1 AM Central.
ALERTS:
- Flash Flood Warning, with a Flash Flood Emergency | Where: southern Ferris County, including Dunmore | Until: 1 AM Central (extended from 11 PM) | Do: Get to higher ground now, and do not drive into flood water. | Tags: observed, catastrophic | Source: NWS Exampleville, updated 9:32 PM Central
DETAILS:
- Law enforcement reports water rescues along the Pell River in Dunmore (Source: NWS warning text, 9:32 PM, observed).
- Four to six inches of rain has fallen, with one to two more inches possible (Source: NWS warning text, 9:32 PM, observed and forecast).
OVERLAY HINT: Lower third, alert topic: "Ferris County: Flash Flood Emergency until 1 AM"
CONFIDENCE AND GAPS: The Pell River gauge at Dunmore stopped updating at 9:10 PM, so I don't have a current river level. Rain totals are from the warning, not a gauge.
```

Why: an emergency outranks everything; the `event` stays "Flash Flood Warning", so the name says both; EXT is called out as a change; observed and forecast rain separated; broken gauge flagged instead of guessed. Lower third is 47 characters.
