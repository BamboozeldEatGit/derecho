import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcDiscussionsSummary } from "@/lib/presenters/tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description:
    "Read-only: SPC mesoscale discussions in effect (or just ended): number, areas affected, what they concern, the chance of a watch, and SPC's summary, as SPC wrote them. In a REPLAY rehearsal they are the ones around the replay time, never today's.",
  inputSchema: z.object({}),
  async execute() {
    return spcDiscussionsSummary({}, { command: agentHubCommand, speaker: "gale" });
  },
});
