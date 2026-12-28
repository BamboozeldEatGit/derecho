import { defineTool } from "eve/tools";
import { z } from "zod";
import { onAirFor } from "@/lib/broadcast/onair-client.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

// Read-only. The agent is fixed by which agent has this tool.
const AGENT = "cheif-meteorologist" as const;

export default defineTool({
  description:
    "Read-only: exactly what is on screen now, as the hub applied it and the program page reported drawing it (never what was asked for): the program scene and how long it has been up, every overlay on or off with its live props (lower third text, the alert in the alert box, the counter chips, the bug), the graphics in each slot with their content, the crew (expressions, who is pointing at what), the radar view and warning focus, the Outlook layer, the camera if any, who is speaking, whether the program page matches (rendered.matchesHub), what changed since your last look, and any of your cues that were refused since your last turn (refusedCues) with the reason. Check it before you describe anything on screen.",
  inputSchema: z.object({}),
  async execute() {
    return onAirFor(agentHubCommand, AGENT);
  },
});
