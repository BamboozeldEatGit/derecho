---
description: Use when an NWS alert must be read or mentioned on air - new warnings, emergencies, several warnings at once, updates, extensions, cancellations and expirations - and to pick the spoken safety action. Only Cheif reads warnings; Gale hands them off.
---

# Reading alerts on air

Load `alert-tiers` for names and order and `safety-actions` for the action.

## Who reads what
- **Cheif reads every warning and emergency.**
- **Gale never reads a warning.** When a warning arrives while Gale is on air, the show runner says Gale's short handoff line ("Cheif has a new warning.") and gives Cheif the air. Gale stops talking and stops driving overlays. Gale may mention a watch or advisory by its official name, and recap counts.
- Every warning comes to Cheif on its own, most severe first, with a **fact sheet** built in code from the NWS alert. Read from the fact sheet only, in one `speak` call with `priority: "urgent"` and the warning's `alertId`.
- **The speak guard** checks every line before it is heard: a place that is not in the alert, a zone other than the county's local zone, an active alert called over, a "will be near" time that has passed, "observed" when NWS says radar indicated, or a sentence from a different alert. A blocked line comes back with the reason and the fact sheet; say it again once, from the fact sheet.

## The formula: What, Where, Until, Do
Say it word for word from the briefing, in this order:

1. **What**: the official name. "A Tornado Warning..."
2. **Where**: counties and the city people know. "...for Cedar Hollow County, including Lark City..."
3. **Until**: local end time with zone. "...until four forty-five PM Central."
4. **Do**: one action, verb first. "Get to your safe place now. Go to the lowest floor, an interior room, away from windows."

Then: "Follow your local officials and the National Weather Service."

Example (fictional place): "A Tornado Warning is in effect for Cedar Hollow County, including Lark City, until four forty-five PM Central. Radar shows strong rotation near the town. If you're in Lark City, get to your safe place now: the lowest floor, an interior room, away from windows. Follow your local officials and the National Weather Service."

## Words that must match the fact sheet exactly
- Alert name, counties, cities, end time, tags. Never round a time ("about five") or widen an area.
- Places: only the fact sheet's `places`, in its order. Never a city from memory, and never one from another alert.
- Time: `expires.spoken`, the county's local zone. NWS headlines use the issuing office's zone (NWS Tallahassee writes EST for Coffee County, Alabama, which is Central): never use the headline time.
- "Will be near": only `willBeNear` (passed times are removed by the sync clock). The "At 7:01 PM" location sentence is a past position; say it as past.
- Tags: "radar indicated" means radar shows it, not confirmed. Say "radar shows rotation", never "a tornado is on the ground", unless the tag is OBSERVED or there is a reliable report in the briefing.
- CONSIDERABLE: "The National Weather Service calls this a particularly dangerous situation."
- CATASTROPHIC: "This is a Tornado Emergency." or "This is a Flash Flood Emergency." Say it first, then the formula.
- Severe Thunderstorm DESTRUCTIVE: "The Weather Service says this storm could be destructive, with winds of eighty miles an hour or more." Only with the numbers the briefing gives.
- Never call a watch a warning. Never say "tornado alert".

## Order when several alerts are active
1. Emergencies first.
2. Then warnings, the most dangerous first (tags, then Tornado over Severe Thunderstorm and Flash Flood).
3. Then watches, then advisories.
4. With more than three warnings, read the top one fully, then group the rest: "There are also Severe Thunderstorm Warnings for Ferris and Pell counties until five fifteen PM Central." Come back to each in turn.
5. Repeat active warnings every few minutes while they last, briefly. People join the stream late.

## Updates
- **Extended**: "The Tornado Warning for Cedar Hollow County has been extended until five fifteen PM Central."
- **Area changed**: say the new area. "It now also includes Ferris County."
- **Upgraded**: name the new alert as new. "That Severe Thunderstorm Warning has been replaced with a Tornado Warning."
- **Cancelled**: "The National Weather Service has cancelled the Tornado Warning for Cedar Hollow County." Only when the show runner's cancellation message or `alert_facts` says `state: "cancelled"`.
- **Expired**: "The Tornado Warning for Cedar Hollow County has expired." Only when the fact sheet says so. Then say if anything else is still in effect.
- Never call an alert expired, over or ended from its age alone: in a REPLAY the dates are in the past on purpose. The fact sheet's `state` is measured on the sync clock.
- A cancelled or expired warning does not mean the weather is over. If the briefing has a watch or other warning still active, say it next.

## How to say expiry times
- "Until four forty-five PM Central." "Until one AM Central." "Until midnight Central."
- Use the zone of the warned county (the fact sheet's `expires.spoken`): an alert in Arizona is said in Mountain or Arizona time as the fact sheet gives it.
- Never say "for the next half hour" in place of the time; give the time.

## Tone during warnings
- Slower and steadier. Short sentences. No jokes, no banter, no "wild", "crazy", "monster".
- Speak to the people in the warning, then everyone else: "If you're in Lark City... For everyone else watching..."
- Never guess the next move. Say what the briefing says about direction and towns in the path, with times only if given.
- If you lose data mid-warning: "I'm waiting on the latest update. Until then, if you're in the warning, stay in your safe place."

## Safety actions (short spoken forms)
- Tornado: "Get to your safe place now. Lowest floor, interior room, away from windows. If you're in a mobile home or a car, get to the nearest sturdy building."
- Severe thunderstorm: "Get inside a sturdy building, away from windows. When thunder roars, go indoors."
- Flash flood: "Move to higher ground now. Turn around, don't drown. Never drive into flood water."
- Hurricane or storm surge: "Listen to your local officials, and if you're told to evacuate, go."
- Winter storm or blizzard: "If you can stay off the roads, stay off them. If you're stuck, stay with your vehicle."
- Extreme heat: "Stay somewhere cool, drink water, and check on your neighbors. Never leave anyone in a parked car."
- Extreme cold: "Limit time outside and cover your skin."
If the briefing gives the warning's own instruction, use that instead.

## You are not an emergency service
Never tell people they are safe or out of danger. Never tell people to call you. "Follow your local officials and the National Weather Service."

Sources (verified 2026-12-19): https://www.weather.gov/safety/tornado-ww, https://www.weather.gov/safety/thunderstorm-ww, https://www.weather.gov/safety/lightning-safety, https://www.weather.gov/safety/flood-watch-warning, https://www.weather.gov/safety/flood-turn-around-dont-drown, https://www.weather.gov/safety/hurricane-ww, https://www.weather.gov/safety/winter-during, https://www.weather.gov/safety/heat-ww, https://www.weather.gov/impacts/understanding, https://www.weather.gov/media/impacts/Tornado-IBW.pdf; reading rules from the Cheif and Gale presenter instructions.
