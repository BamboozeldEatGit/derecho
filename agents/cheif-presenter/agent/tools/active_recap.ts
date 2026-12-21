import { defineTool } from "eve/tools";
import { z } from "zod";
import { activeRecap } from "@/lib/presenters/tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description:
    "Read-only: what is in effect now and what ended lately, from the alert sync. counts are exactly the on-screen counter's numbers (say only these); active lists each alert's NWS name, counties and local end time; recentlyEnded lists cancellations and expiries.",
  inputSchema: z.object({ endedWithinMinutes: z.number().int().min(0).max(240).optional().describe("How far back recentlyEnded goes, in sync-clock minutes (default 30)") }),
  async execute({ endedWithinMinutes }) {
    return activeRecap({ endedWithinMinutes: endedWithinMinutes ?? 30 }, { command: agentHubCommand });
  },
});
