import { defineTool, toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { radarSnapshot, snapshotImageUrl, isHubConfigured } from "@/lib/radar/hub-client";

export default defineTool({
  description:
    "Fetch the latest Derecho radar snapshot for a view. Returns the radar image (reflectivity dBZ, Derecho palette) as an inline image part the model can see, plus metadata (view, bounds, newest valid time, age, staleness, warnings) as text. Use this to brief on current precipitation and storm location.",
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

    // Fetch the snapshot PNG from the hub with the agent key and return the
    // bytes as an inline image part. The model cannot fetch a localhost URL itself.
    let imageBase64: string | null = null;
    try {
      const imgRes = await fetch(imageUrl, {
        headers: {
          Authorization: `Bearer ${process.env.AGENT_API_KEY}`,
        },
      });
      if (imgRes.ok) {
        const buffer = await imgRes.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        imageBase64 = btoa(binary);
      }
    } catch {
      // Ignore image fetch errors; still return metadata.
    }

    const parts = [
      toolOutputPart.text(
        `Radar snapshot — view: ${meta.view}, product: ${meta.product}, newest valid: ${meta.newestValidTimeUtc ?? "—"}, age: ${meta.ageSeconds != null ? Math.round(meta.ageSeconds / 60) : "—"} min, stale: ${meta.stale}, hidden: ${meta.hidden}, warnings: ${meta.warningsShown}, frames: ${meta.frameCount}.`,
      ),
    ];
    if (imageBase64) {
      parts.push(toolOutputPart.file(imageBase64, { mediaType: "image/png" }));
    } else {
      parts.push(
        toolOutputPart.text(
          `Image URL (fetch with agent key): ${imageUrl}`,
        ),
      );
    }
    return toolOutput.content(parts);
  },
});
