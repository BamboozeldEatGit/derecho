import { defineTool } from "eve/tools";
import { nwsAlert } from "@/lib/weather/index.mjs";
import { alertInput } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "One NWS alert by id, with its description and instruction text exactly as issued, parsed VTEC, impact tags and the until time. Includes source, fetchedAt, dataTime (sent), ageSeconds and stale (true once it has ended).",
  inputSchema: alertInput,
  async execute(input) {
    return nwsAlert(input);
  },
});
