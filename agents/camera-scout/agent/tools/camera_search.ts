import { defineTool } from "eve/tools";
import { z } from "zod";
import { cameraSearch } from "@/lib/cameras/index.mjs";

export default defineTool({
  description:
    "Search the web for public cameras near a place (Tavily Search). Returns titles, URLs and snippets, and marks any URL whose source is already in the cache with its verdict. Results are leads only: a camera is never usable until you read its source's terms with camera_check_terms and record a verdict with camera_record_source. Good queries name the place and the kind of camera: \"<county> <state> traffic cameras API\", \"<city> live webcam\", \"<state> DOT camera data feed terms of use\", \"USGS river camera <river>\".",
  inputSchema: z.object({
    query: z.string().min(3).max(200).optional(),
    queries: z.array(z.string().min(3).max(200)).max(4).optional().describe("Up to 4 queries in one call"),
    count: z.number().int().min(1).max(20).optional(),
  }),
  async execute(input) {
    try {
      return await cameraSearch(input);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
});
