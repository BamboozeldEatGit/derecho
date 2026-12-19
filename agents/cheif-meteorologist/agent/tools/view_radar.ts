import { defineTool, toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { radarSnapshot, snapshotImageUrl, isHubConfigured } from "@/lib/radar/hub-client";

export default defineTool({
  description:
    "Fetch the latest Derecho radar snapshot for a view. Returns the radar image (reflectivity dBZ, Derecho palette) as an image part the model can see, plus metadata (view, bounds, newest valid time, age, staleness, warnings). Use this to brief on current precipitation and storm location.",
  inputSchema: z.object({
    view: z
      .string()
      .default("national")
      .describe(
        "Radar view: national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, or austin. Defaults to national.",
      ),
  }),
  async execute({ view }) {
    if (!isHubConfigured()) {
      return toolOutput.errorText(
        "Radar hub is not configured (AGENT_API_KEY not set). Cannot fetch radar snapshot.",
      );
    }
    const result = await radarSnapshot(view);
    if (!result.ok) {
      return toolOutput.errorText(
        `Radar snapshot unavailable for view "${view}": no snapshot yet or it is over 2 minutes old.`,
      );
    }
    const { meta, imageUrl } = result;
    const parts = [
      toolOutputPart.text(
        `Radar snapshot — view: ${meta.view}, product: ${meta.product}, newest valid: ${meta.newestValidTimeUtc ?? "—"}, age: ${meta.ageSeconds != null ? Math.round(meta.ageSeconds / 60) : "—"} min, stale: ${meta.stale}, hidden: ${meta.hidden}, warnings: ${meta.warningsShown}, frames: ${meta.frameCount}. Image: ${imageUrl}`,
      ),
    ];
    // The image URL is served by the hub with the same auth. As a fileUrl part,
    // the provider fetches it when it supports image/file types.
    parts.push(
      toolOutputPart.fileUrl(imageUrl, { mediaType: "image/png" }),
    );
    return toolOutput.content(parts);
  },
});
