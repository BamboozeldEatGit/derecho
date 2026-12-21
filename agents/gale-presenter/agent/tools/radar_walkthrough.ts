import { defineTool } from "eve/tools";
import { z } from "zod";
import { radarWalkthrough } from "@/lib/presenters/tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description:
    "Read-only: what a radar walk-through may say about the view on air: the radar's view, time and mode (replay or live), the alerts in effect, and your meteorologist's latest briefing. Describe only what the briefing and the alerts say.",
  inputSchema: z.object({ view: z.string().optional().describe("Radar view; default: the one on air") }),
  async execute({ view }) {
    return radarWalkthrough({ view }, { command: agentHubCommand, presenter: "gale" });
  },
});
