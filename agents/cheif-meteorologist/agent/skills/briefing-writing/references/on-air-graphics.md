# On-air graphics: worked examples

EVERYTHING BELOW IS FICTIONAL SAMPLE DATA. The places (Cedar Hollow County, Lark City, Ferris County, Dunmore, Pell River), offices, times and numbers are invented to show the shape of a `graphic` call. Never put any of it on air: on air, every number, place and time comes from your own tool results this session.

Each example: what you read (FICTIONAL), the call, and why it passes. The spec is checked against the results of the tools in `sources`, so a number you did not read, a place no result names or a time without its zone is refused.

---

## Example 1 (FICTIONAL): Rainfall totals, ranked

You read (`nws_product`, a Public Information Statement from NWS Exampleville, issued 4:15 PM CT, period since 7 AM CT): Lark City 2.41 in, Dunmore 1.87 in, Pell River 0.95 in.

```json
{
  "action": "set",
  "spec": {
    "slot": "right",
    "kicker": "Rainfall totals",
    "title": "Since 7 AM CT Sunday",
    "blocks": [
      { "type": "bars", "unit": "in", "items": [
        { "label": "Lark City", "value": "2.41" },
        { "label": "Dunmore", "value": "1.87" },
        { "label": "Pell River", "value": "0.95" }
      ] }
    ],
    "source": "NWS Exampleville rainfall reports",
    "asOf": "4:15 PM CT",
    "timeZone": "America/Chicago"
  },
  "sources": ["nws_product"]
}
```

Why: ranked highest first; values copied exactly (2.41, not 2.4); the period start and the as-of time are times the product gave, with the zone. Observed totals: the source says "reports".

---

## Example 2 (FICTIONAL): What to watch tonight

You read (`spc_outlook`, Day 1, issued 11:30 AM CT): damaging gusts possible after 8 PM CT, large hail with the strongest storms, isolated tornadoes possible near Lark City.

```json
{
  "action": "set",
  "spec": {
    "slot": "left",
    "kicker": "What to watch",
    "title": "Tonight in Ferris County",
    "blocks": [
      { "type": "list", "items": [
        { "icon": "severe/damaging-wind", "text": "Damaging gusts after 8 PM CT" },
        { "icon": "precipitation/hail", "text": "Large hail with the strongest storms" },
        { "icon": "basics/tornado", "text": "Isolated tornadoes near Lark City" }
      ] }
    ],
    "source": "SPC Day 1 Convective Outlook",
    "asOf": "11:30 AM CT",
    "timeZone": "America/Chicago",
    "durationSeconds": 120
  },
  "sources": ["spc_outlook"]
}
```

Why: one line per item, SPC's own grading kept ("possible" stays possible, "isolated" stays isolated); no time SPC did not give.

---

## Example 3 (FICTIONAL): Single stat with a number backdrop

You read (`spc_storm_reports`): a 72 mph measured gust at Lark City at 3:42 PM CT, preliminary.

```json
{
  "action": "set",
  "spec": {
    "slot": "right",
    "kicker": "Peak gust",
    "title": "Strongest wind so far",
    "blocks": [
      { "type": "stat", "value": "72", "unit": "mph", "label": "Lark City at 3:42 PM CT", "backdrop": "forest" }
    ],
    "source": "SPC storm reports, preliminary",
    "asOf": "4:15 PM CT",
    "timeZone": "America/Chicago"
  },
  "sources": ["spc_storm_reports"]
}
```

Why: one big number per graphic; Forest backdrop because no alert is tied to it (an alert backdrop needs `alertEvent`, that alert in `alertIds`, and the alert in effect).

---

## Example 4 (FICTIONAL): Warning summary table

You read (`nws_active_alerts`): two Severe Thunderstorm Warnings from NWS Exampleville, one for Cedar Hollow and Ferris counties until 4:45 PM CT (id "urn:oid:fictional.1"), one for Dunmore County until 5:00 PM CT (id "urn:oid:fictional.2"). Warnings are Cheif's meteorologist's.

```json
{
  "action": "set",
  "spec": {
    "slot": "right",
    "kicker": "In effect now",
    "title": "Severe storms east of Lark City",
    "blocks": [
      { "type": "alert", "event": "Severe Thunderstorm Warning", "detail": "2 in effect" },
      { "type": "table", "columns": ["Counties", "Until"], "rows": [
        ["Cedar Hollow, Ferris", "4:45 PM CT"],
        ["Dunmore", "5:00 PM CT"]
      ] }
    ],
    "source": "NWS Exampleville",
    "asOf": "4:15 PM CT",
    "timeZone": "America/Chicago"
  },
  "sources": ["nws_active_alerts"],
  "alertIds": ["urn:oid:fictional.1", "urn:oid:fictional.2"]
}
```

Why: the exact NWS name in its official colour, both warnings cited, end times from `ends` in the counties' zone. When either warning ends the graphic clears itself; update it with the one still in effect if it still helps.

---

## After a refusal

The reason names the field and the rule ("blocks[0].items[1].value: the number "2.5" is not in your cited tool results"). Fix that, or drop the graphic and keep briefing. Never send the same spec again.
