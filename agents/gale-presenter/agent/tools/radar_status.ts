import { defineTool } from "eve/tools";
import { z } from "zod";
import { radarStatus, isHubConfigured } from "@/lib/radar/hub-client";

export default defineTool({
  description:
    "Get the current Derecho radar status for a view. Returns metadata only (no image): view, bounds, newest valid time, age in seconds, staleness, hidden flag, warnings, frame count, and capture time. Use this to check whether radar data is fresh before going on air.",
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
      return "Radar hub is not configured (AGENT_API_KEY not set). Cannot check radar status.";
    }
    let result;
    try {
      result = await radarStatus(view);
    } catch {
      result = null;
    }
    if (!result || !result.ok) {
      return `Radar status for view "${view}": no snapshot yet or it is over 2 minutes old.`;
    }
    const { meta } = result;
    return `Radar status — view: ${meta.view}, product: ${meta.product}, newest valid: ${meta.newestValidTimeUtc ?? "—"}, age: ${meta.ageSeconds != null ? Math.round(meta.ageSeconds / 60) : "—"} min, stale: ${meta.stale}, hidden: ${meta.hidden}, warnings: ${meta.warningsShown}, frames: ${meta.frameCount}, captured: ${meta.capturedAt}.${meta.radarMode === "replay" ? ` REPLAY rehearsal: archived radar for replay time ${meta.replayClockUtc ?? "—"}, not live.` : ""}`;
  },
});
