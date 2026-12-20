import { defineTool } from "eve/tools";
import { z } from "zod";
import { recordSource, guarded } from "@/lib/cameras/index.mjs";
import { feedSchema } from "@/lib/cameras/schemas";

export default defineTool({
  description:
    "Record your licence verdict for a camera source in the camera-sources cache (valid 30 days). The code re-reads termsUrl and refuses the record if your quote is not on the page word for word. allowed and allowed_with_attribution need the quote, the attribution to show on air, and a feed that lists cameras (check it with camera_probe_feed). If the terms page also has language that limits reuse, an allowed verdict is saved as unclear for a human to review. Record not_allowed and unclear sources too, so they are not checked again every storm.",
  inputSchema: z.object({
    id: z.string().min(2).max(64).optional().describe("Short stable id, e.g. usgs-nims or iowa-dot-cameras (made from name if omitted)"),
    name: z.string().min(2).max(120).describe("Source name, e.g. USGS HIVIS river cameras"),
    operator: z.string().max(120).optional().describe("Who runs the cameras"),
    homepage: z.string().url().optional(),
    termsUrl: z.string().url().describe("The page the quote comes from"),
    verdict: z.enum(["allowed", "allowed_with_attribution", "not_allowed", "unclear"]),
    quote: z.string().max(1500).optional().describe("The sentence(s) that decide the verdict, copied word for word from termsUrl"),
    attribution: z.string().max(200).optional().describe("The credit to show on air, e.g. \"Image: U.S. Geological Survey\""),
    reasoning: z.string().max(1000).optional().describe("One or two sentences on why the quote gives this verdict"),
    feed: feedSchema.optional(),
  }),
  async execute(input) {
    return guarded(() => recordSource(input));
  },
});
