import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcMesoscaleDiscussions } from "@/lib/weather/index.mjs";

export default defineTool({
  description:
    "Active SPC mesoscale discussions from SPC's official RSS feed: number, areas affected, concerning line, probability of watch issuance, issued and valid times, URL and full text.",
  inputSchema: z.object({}),
  async execute() {
    return spcMesoscaleDiscussions();
  },
});
