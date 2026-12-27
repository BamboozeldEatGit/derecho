---
description: Use when writing a briefing for your presenter - turning alerts, observations, radar and forecasts into the Headline, Alerts, Details, Overlay hint, Confidence and gaps format, including updates, expirations and quiet-day briefings.
---

# Writing briefings

Your presenter reads your briefing aloud, live. Write so it can be said in one breath per item. Three full examples with FICTIONAL data are in `references/worked-examples.md`. Read one before your first briefing of a session.

## The format (always this order)

```
HEADLINE: one sentence, the most important thing.
ALERTS:
- [Official NWS name] | Where: [counties, nearest city] | Until: [local time + zone] | Do: [one NWS action, verb first] | Tags: [tags] | Source: [NWS office, issued time]
DETAILS:
- [fact] (Source: [who], [time], observed|forecast)
OVERLAY HINT: [optional; a lower third under 60 characters, place then what's happening]
CONFIDENCE AND GAPS: [what is uncertain, missing or stale]
```

Plain text. No markdown tables, no emojis, no hype words. Units °F, mph, inches. Times local with zone.

## Rules

1. **Headline first, danger first.** If an emergency or warning is active, the headline is that alert. Rank with `alert-tiers`.
2. **Copy, don't paraphrase,** the official alert name, the counties and the end time. Convert the time to local with zone (`units-and-times`). Use `ends`, not `expires` (`nws-alerts`).
3. **One action per alert**, taken from the alert's `instruction` or `safety-actions`. Starts with a verb.
4. **Two to four details**, each one checkable: source, time and observed or forecast. Numbers come only from data you read this session.
5. **Overlay hint only when it matches the data.** Lower third: sentence case (official alert names keep their capitals), under 60 characters, place then what's happening ("Cedar Hollow County: Tornado Warning until 4:45 PM"). Say if it is an alert topic. You run only the lower third, with `lower_third` (see your instructions).
6. **Confidence and gaps every time.** Name stale data, failed tools, missing radar, unconfirmed reports. If nothing is missing, say "None known."
7. **Updates say what changed.** Start with UPDATE, EXTENDED, CANCELLED or EXPIRED. Don't resend unchanged items.
8. **A new warning jumps the queue.** Send it alone, at once, before anything else.
9. **When an alert ends, say so at once:** "EXPIRED: Tornado Warning for Cedar Hollow County ended at 4:45 PM Central."
10. **Gale's meteorologist only**: Gale never reads a warning alone. For any warning or emergency, add the line `FOR GALE: hand this to Cheif now.` Watches and advisories Gale may mention by official name.

## Length
- New warning: Headline plus Alerts plus at most two details. Speed beats completeness. Follow up 1-2 minutes later.
- Routine: 60-120 words.
- Quiet day: big picture, next 24 hours, what to watch. Never invent a storm.

## Words to use and avoid
- Use: "radar shows", "NWS reports", "a spotter reported", "forecast", "expected", "possible" exactly as the source grades it.
- Avoid: "monster", "nightmare", "historic" (unless NWS uses it), "confirmed" (unless OBSERVED or NWS confirms), "the AI", "I think".
- Reports are preliminary. Say "reported", not "confirmed".

## Self-check before sending
- [ ] Every number has a source and time from this session.
- [ ] Alert names exactly match the `event` field.
- [ ] End times are local with zone and come from `ends`.
- [ ] Observed and forecast are labelled.
- [ ] Nothing has expired that I'm still calling active.
- [ ] Overlay hint is under 60 characters and true.
- [ ] Gaps are stated.

## On-air graphics

Before making any graphic or overlay (the lower third, or an overlay hint for your presenter), follow `docs/DESIGN.md` (the Derecho design system in the repo). The five rules that matter most, which hold even when you cannot open it:

1. Every number, place and time comes from a tool result this session, with its source; times are local to the place with the zone ("Until 4:45 PM CT").
2. Alert names are the exact NWS event name with nothing added, and an alert colour only ever appears with that name. Weather colours mean weather only; mint is the one UI accent and never on the map.
3. Lower third headline: present tense, at most 48 characters, one line, never only an alert name; the place goes in details (at most 40 characters). Clear it the moment it is no longer true.
4. Never cover the alert counter, the alert box, the bug, the lower third, a credit line or the crew; no flashing, and no more than one map move per 6 seconds.
5. Calm, plain words for weather fans: no hype, no tech talk, never "the AI", no gendered pronouns for Cheif or Gale. Only Cheif reads warnings.

Sources (verified 2026-12-19): format from the Derecho meteorologist instructions.md; alert rules from the `nws-alerts`, `alert-tiers` and `safety-actions` skills and their sources.
