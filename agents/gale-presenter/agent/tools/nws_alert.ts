import { defineTool } from "eve/tools";
import { nwsAlertOnSyncClock } from "@/lib/alerts/sync-clock.mjs";
import { alertInput } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "One NWS alert by id, with its description and instruction text exactly as issued, parsed VTEC, impact tags and the until time. Includes source, fetchedAt, dataTime (sent), ageSeconds and stale (true once it has ended), measured on the alert sync's clock. In a REPLAY rehearsal that is the replay clock (mode: \"replay\", syncClock, syncState: active, cancelled or expired), never today's clock.",
  inputSchema: alertInput,
  async execute(input) {
    return nwsAlertOnSyncClock(input);
  },
});
