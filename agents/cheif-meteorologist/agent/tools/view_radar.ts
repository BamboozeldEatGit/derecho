import { defineTool, toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { radarSnapshot, fetchSnapshotPng, isHubConfigured } from "@/lib/radar/hub-client";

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
    let result;
    try {
      result = await radarSnapshot(view);
    } catch {
      return toolOutput.errorText(
        `Radar snapshot unavailable for view "${view}": no snapshot yet or it is over 2 minutes old.`,
      );
    }
    const { meta } = result;
    const summary = `Radar snapshot — view: ${meta.view}, product: ${meta.product}, newest valid: ${meta.newestValidTimeUtc ?? "—"}, age: ${meta.ageSeconds != null ? Math.round(meta.ageSeconds / 60) : "—"} min, stale: ${meta.stale}, hidden: ${meta.hidden}, warnings layer shown: ${meta.warningsShown} (the alert sync's warning polygons; nws_active_alerts lists which alerts are in effect, so never call the view alert-free from this flag), frames: ${meta.frameCount}.${meta.radarMode === "replay" ? ` REPLAY rehearsal: archived radar for replay time ${meta.replayClockUtc ?? "—"}, not live.` : ""}`;

    // Return the PNG bytes inline; the model can't fetch a localhost URL itself.
    let png: Uint8Array;
    try {
      png = await fetchSnapshotPng(view);
    } catch {
      return toolOutput.content([
        toolOutputPart.text(summary),
        toolOutputPart.text("The radar image could not be loaded from the hub, so only the metadata is available."),
      ]);
    }
    return toolOutput.content([
      toolOutputPart.text(summary),
      toolOutputPart.file(Buffer.from(png).toString("base64"), { mediaType: "image/png" }),
    ]);
  },
});
