import { defineTool } from "eve/tools";
import { z } from "zod";
import { nwsObservations } from "@/lib/weather/index.mjs";

export default defineTool({
  description:
    "Latest observation from a station (e.g. KDFW), or from the nearest station to a lat/lon. Values keep the API's SI value and unitCode plus a converted value (°F, mph, inHg, miles, inches). Includes the raw METAR when present. stale is true when the observation is over 90 minutes old.",
  inputSchema: z.object({
    station: z.string().optional().describe("Station id, e.g. KDFW"),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
  }),
  async execute(input) {
    return nwsObservations(input);
  },
});
