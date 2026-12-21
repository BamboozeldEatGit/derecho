import { defineTool } from "eve/tools";
import { z } from "zod";
import { radarStatus, isHubConfigured } from "@/lib/radar/hub-client";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description:
    "Get the current Derecho radar status for a view. Returns metadata only (no image): view, bounds, newest valid time, age in seconds, staleness, hidden flag, warnings, frame count, and capture time. Use this to check whether radar data is fresh before going on air.",
  inputSchema: z.object({
    view: z
      .string()
      .optional()
      .describe(
        "Radar view: national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, or austin. Defaults to the view on air.",
      ),
  }),
  async execute({ view: asked }) {
    let view = asked;
    if (!view) {
      // The radar view on air (the only one with a fresh snapshot), else national.
      const st = await agentHubCommand("state.get");
      const live = st.ok ? (st.body.liveOverlayProps as Record<string, { view?: string }> | undefined)?.radar?.view : undefined;
      view = typeof live === "string" && live ? live : "national";
    }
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
    return `Radar status — view: ${meta.view}, product: ${meta.product}, newest valid: ${meta.newestValidTimeUtc ?? "—"}, age: ${meta.ageSeconds != null ? Math.round(meta.ageSeconds / 60) : "—"} min, stale: ${meta.stale}, hidden: ${meta.hidden}, warnings layer shown: ${meta.warningsShown} (the alert sync's warning polygons; nws_active_alerts lists which alerts are in effect, so never call the view alert-free from this flag), frames: ${meta.frameCount}, captured: ${meta.capturedAt}.${meta.radarMode === "replay" ? ` REPLAY rehearsal: archived radar for replay time ${meta.replayClockUtc ?? "—"}, not live.` : ""}`;
  },
});
