import { defineTool } from "eve/tools";
import { nwsActiveAlertsForPresenter } from "@/lib/weather/index.mjs";
import { activeAlertsInput } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "Active NWS alerts, read-only and small: each has only id, event, headline, areaDesc, ends (with until and untilSource) and the impact tags, ranked most dangerous first. Use nws_alert with the id to read a warning's text exactly as issued.",
  inputSchema: activeAlertsInput,
  async execute(input) {
    return nwsActiveAlertsForPresenter(input);
  },
});
