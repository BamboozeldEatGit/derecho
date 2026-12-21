import { defineTool } from "eve/tools";
import { nwsActiveAlertsOnSyncClock } from "@/lib/alerts/sync-clock.mjs";
import { activeAlertsInput } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "Active NWS alerts from api.weather.gov, Actual status only, deduped by VTEC event and ranked most dangerous first (alert-tiers order). Each alert has id, event, headline, areaDesc, severity, urgency, certainty, sent, onset, ends, expires, until (with untilSource: ends, vtec_end or expires), messageType, status, parsed VTEC, impact tags, instruction, bbox and url. The result also has source, fetchedAt, dataTime, ageSeconds and stale. In a REPLAY rehearsal (mode: \"replay\") these are the replay's active alerts from the alert sync, on the replay clock, never today's. On failure: { ok: false, error, source }.",
  inputSchema: activeAlertsInput,
  async execute(input) {
    return nwsActiveAlertsOnSyncClock(input);
  },
});
