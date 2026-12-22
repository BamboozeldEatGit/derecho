---
description: Use to understand the lower third on screen. The meteorologists run it (set, change, hide); you never stage, change or hide it.
---

# Lower thirds

A lower third is the headline strip at the bottom of the screen. It tells a viewer who just joined what you are talking about.

**The meteorologists run the lower third, not you.** They set, update and clear it with their own tool; `overlay_stage` refuses it and a take that would change it is refused. The rules below are what they follow, so you know what is on screen. If it is wrong or stale, tell your meteorologist and keep talking.

## When to show one
- You are starting a topic that will last at least about 20 seconds: a region, a forecast, a storm, an alert.
- An alert is active and you are talking about it.
- A viewer could not tell from the map alone what place or story this is.

## When to change it
- The topic changes (new place, new story).
- The facts on it change: a warning extended, a new end time, a new area.
- Change it as you start the new topic, not before.

## When to hide it
- The topic is over and nothing replaces it yet.
- It is no longer true: the alert expired or was cancelled, the time passed, the storm moved on.
- You are handing off and the next presenter will start a different topic.
- The screen is crowded and the viewer needs to see the map.
A stale lower third is a false statement on screen. Hide it before it goes stale, not after.

## Alert names on a lower third
- The headline is a short summary of what is happening now ("Damaging winds pushing into Lubbock"), never only an alert name. An alert name in it is the exact NWS name with nothing added: no "(Updated)", "Expired", "New" or "Cancelled". The place goes in `details`.
- When the alert ends, the meteorologists clear it or replace it; it is never relabelled.

## Writing the headline
1. **Sentence case.** First word capitalised, then lower case, except proper nouns: places and official NWS alert names keep their capitals (Tornado Warning, Flash Flood Emergency).
2. **Under 60 characters**, spaces included. Count them. Shorter is better.
3. **Place first, then what's happening.** "Lark City: heavy rain through 9 PM".
4. A colon after the place. No full stop at the end. No exclamation marks, emojis, hashtags or all caps.
5. Times: short form with no zone if space is tight ("until 4:45 PM"); say the zone aloud. If the lower third covers places in two time zones, add the zone ("until 4:45 PM CT").
6. Every fact on it comes from your briefing: names, places, times, numbers.
7. Plain words. No "monster", "slammed", "brutal", "!!".

## Examples (fictional places)

| Good | Why not the bad one |
|---|---|
| "Cedar Hollow County: Tornado Warning until 4:45 PM" (50) | "TORNADO WARNING!!! Take cover" (all caps, no place) |
| "Dunmore: sunny and cool, high near 47" (37) | "Gorgeous day ahead for everyone" (no place, vague) |
| "Ferris County: Flash Flood Emergency until 1 AM" (47) | "Ferris County flooding disaster unfolding right now across town tonight" (hype, over 60 characters) |
| "Southern Plains: storms likely this evening" (43) | "Severe outbreak coming" (not in the briefing, hype) |
| "Lark City: Severe Thunderstorm Watch until 9 PM" (47) | "Lark City: severe warning" (wrong name; watch is not a warning) |

If the alert name and place won't fit in 60 characters, shorten the place ("Cedar Hollow Co.") or drop "until" details, never the official name. If it still doesn't fit, use the place and "Tornado Warning" only, and say the time aloud.

## Alert-colour tile
- Use the alert style (for example a `tone` or colour prop set to an alert option, or the red tab) **only when the topic is an active NWS alert** that is in your briefing right now.
- Use the normal style for everything else, including forecasts of possible storms, SPC risk areas and past events.
- When the alert ends, switch back to normal or hide the lower third at once.
- Use only the style options that `overlays.list` gives for that overlay. If there is no alert option, use the red tab for alert topics (see `scenes-and-tabs`).

## Checklist before you send
- [ ] Matches what I'm saying right now.
- [ ] Every fact is in my briefing and still true.
- [ ] Sentence case, official names capitalised, under 60 characters.
- [ ] Place first.
- [ ] Alert style only for an active alert.
- [ ] Not stacking on top of another editorial overlay.

Sources: Derecho producers' rules (sentence case, under 60 characters, place then what's happening, alert colour only for active alerts) given 2026-12-19, and the presenter instructions. Character counts in the table were checked by script.
