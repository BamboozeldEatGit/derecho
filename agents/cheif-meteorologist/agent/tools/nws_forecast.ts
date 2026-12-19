import { defineTool } from "eve/tools";
import { z } from "zod";
import { nwsForecast } from "@/lib/weather/index.mjs";
import { latLon } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "NWS forecast periods for a location (12-hour periods, or hourly with hourly: true, up to 48 hours), with updateTime. stale is true when the forecast update is over 12 h old (6 h for hourly).",
  inputSchema: z.object({ ...latLon, hourly: z.boolean().optional().describe("Hourly periods instead of 12-hour") }),
  async execute(input) {
    return nwsForecast(input);
  },
});
