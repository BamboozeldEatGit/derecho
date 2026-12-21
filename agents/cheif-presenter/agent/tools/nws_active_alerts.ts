import { defineTool } from "eve/tools";
import { nwsActiveAlertsOnSyncClock } from "@/lib/alerts/sync-clock.mjs";
import { activeAlertsInput } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "Active NWS alerts, read-only and small: each has only id, event, headline, areaDesc, ends (with until and untilSource) and the impact tags, ranked most dangerous first. In a REPLAY rehearsal (mode: \"replay\") these are the replay's active alerts from the alert sync, on the replay clock. Use alert_facts with an id for a warning's fact sheet.",
  inputSchema: activeAlertsInput,
  async execute(input) {
    return nwsActiveAlertsOnSyncClock(input, { presenter: true });
  },
});
