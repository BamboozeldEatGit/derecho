import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcStormReports } from "@/lib/weather/index.mjs";

export default defineTool({
  description:
    "SPC's preliminary storm reports (tornado, wind, hail) for today or yesterday (12Z-to-12Z report days), with times converted to UTC. Every report is labelled preliminary and unverified.",
  inputSchema: z.object({ day: z.enum(["today", "yesterday"]).default("today") }),
  async execute(input) {
    return spcStormReports(input);
  },
});
