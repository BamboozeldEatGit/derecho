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
5. **Overlay hint only when it matches the data.** Lower third: sentence case (official alert names keep their capitals), under 60 characters, place then what's happening ("Cedar Hollow County: Tornado Warning until 4:45 PM"). Say if it is an alert topic. You run the lower third (`lower_third`) and on-air graphics (`graphic`, below); hint at anything else for your presenter's scene or map.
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

Before making any graphic or overlay (the lower third, a `graphic`, or an overlay hint for your presenter), follow `docs/DESIGN.md` (the Derecho design system in the repo). The five rules that matter most, which hold even when you cannot open it:

1. Every number, place and time comes from a tool result this session, with its source; times are local to the place with the zone ("Until 4:45 PM CT").
2. Alert names are the exact NWS event name with nothing added, and an alert colour only ever appears with that name. Weather colours mean weather only; mint is the one UI accent and never on the map.
3. Lower third headline: present tense, at most 48 characters, one line, never only an alert name; the place goes in details (at most 40 characters). Clear it the moment it is no longer true.
4. Never cover the alert counter, the alert box, the bug, the lower third, a credit line or the crew; no flashing, and no more than one map move per 6 seconds.
5. Calm, plain words for weather fans: no hype, no tech talk, never "the AI", no gendered pronouns for Cheif or Gale. Only Cheif reads warnings.

## On-air graphics with `graphic`

You can put a graphic on air yourself with `graphic`: a card, a full-screen panel or a one-row band, built only from Derecho design-system blocks. You write a spec (words and numbers); the system draws it. It refuses anything that breaks the rules and says why. Four worked examples with FICTIONAL data are in `references/on-air-graphics.md`; read it before your first graphic of a session.

**When:** a graphic helps viewers see what your presenter is saying (totals, a ranked list, one big number, what to watch, the warnings in effect). Brief first, then put the graphic up so it lands with the words. Clear it the moment it stops being true.

**Spec:**

```
action: "set" (empty slot) | "update" (replace) | "clear" (slot or all of yours) | "list"
spec:
  slot:     right (default) | left | full | band
  kicker:   short Label line, e.g. "Rainfall totals" (the one mint accent)
  title:    sentence case; one line at 48 px or two at 32 px (not needed on a band)
  blocks:   1-3 on a card, 1-4 on full, exactly 1 on a band:
    stat      { value, unit, label, backdrop: forest|neutral|alert, alertEvent }   one per graphic
    list      { ordered, items: [{ text, icon, alertEvent }] }                     up to 6 rows, one line each
    table     { columns: [...], rows: [[...]] }                                    up to 6 rows x 5 columns
    bars      { unit, items: [{ label, value }] }                                  ranked, highest first, up to 6
    kv        { rows: [{ label, value }] }                                         up to 6
    legend    { items: [{ alertEvent | category, count }] }                        up to 6
    chips     { items: [{ text, icon }] }                                          up to 6
    alert     { event, detail }                                                    NWS colour pill
    timeline  { items: [{ time: "5 PM", text }] }                                  2-5 steps; the zone is added
    map       { view: radar|warnings|outlook, region: <radar view> or alert:<id>, day }
  source:   who said it ("NWS Lubbock storm reports"); shown as "Source: ..."
  asOf:     local time of the data with the zone ("4:15 PM CT")
  timeZone: the place's IANA zone ("America/Chicago")
  durationSeconds: auto-clear, default 90, at most 600
sources:  the tools whose results it shows (["spc_storm_reports"])
alertIds: every alert it names or colours (must be in effect)
```

**Slots:** right card (top right, under the camera's spot; not on Outlook, Split View or Multi-Cam). Left card (left, below the alert box; Radar Wide, Quiet Weather, Outlook). Full panel (only on Quiet Weather or Outlook, or when no warning is in effect; it stands alone and yields at once to a new warning). Band (one row just above the lower third; any scene but Standby). At most two graphics at once, one per slot.

**Limits it enforces:**
1. Every number, place and time must be in a result from the tools in `sources`, read this session. Copy numbers exactly; never round or work one out. In a replay, only replay results count.
2. Times carry the place's own zone ("8 PM CT"); one zone per graphic.
3. Alert names are exact NWS names, and any alert named or coloured is cited in `alertIds` and in effect. SPC words are SPC's ("Slight Risk").
4. Text fits or is refused; it is never shrunk below the on-air minimum. Shorten words or use fewer rows.
5. Warnings in effect: graphics are Cheif's meteorologist's; otherwise Gale's. `list` says whose turn it is.
6. One change per 20 seconds per slot. It clears itself after `durationSeconds` and when a cited alert ends.
7. No colours, sizes, positions, HTML or images in a spec: the design system decides them.

When it refuses: fix what it names, keep briefing, and never resend the same spec. Tell your presenter what is on screen ("a rainfall totals card is up on the right") so they can talk to it; they can point at it with `crew_point graphic:right`.

Sources (verified 2026-12-19): format from the Derecho meteorologist instructions.md; alert rules from the `nws-alerts`, `alert-tiers` and `safety-actions` skills and their sources.
