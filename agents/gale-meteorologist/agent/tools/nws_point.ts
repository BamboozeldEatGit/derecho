import { defineTool } from "eve/tools";
import { z } from "zod";
import { nwsPoint } from "@/lib/weather/index.mjs";
import { latLon } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "NWS /points metadata for a location: forecast office, grid, county and forecast zones, time zone, radar station, nearest place, and the forecast and observation-station URLs.",
  inputSchema: z.object(latLon),
  async execute(input) {
    return nwsPoint(input);
  },
});
