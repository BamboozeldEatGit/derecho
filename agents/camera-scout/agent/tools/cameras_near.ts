import { defineTool } from "eve/tools";
import { z } from "zod";
import { camerasNear, guarded } from "@/lib/cameras/index.mjs";
import { stormInput } from "@/lib/cameras/schemas";

export default defineTool({
  description:
    "Cameras near a storm, from licence-checked sources only (verdict allowed or allowed_with_attribution, with a quote and terms URL, checked within 30 days). Give lat/lon or an NWS alertId (its polygon centre is used, and cameras inside the polygon are marked). Each camera has its distance (mi) and bearing from the storm centre, source, attribution, image or video URL, the last image time and flags (stale, offline, image-time-unknown). Sources that are not usable are listed under refusedSources with the reason.",
  inputSchema: z.object({
    ...stormInput,
    radiusMi: z.number().min(1).max(150).optional().describe("Search radius in miles (default 25; the alert polygon's reach is added)"),
    limit: z.number().int().min(1).max(100).optional(),
    includeStale: z.boolean().optional().describe("Also list offline cameras (stale ones are always listed, flagged)"),
  }),
  async execute(input) {
    return guarded(() => camerasNear(input));
  },
});
