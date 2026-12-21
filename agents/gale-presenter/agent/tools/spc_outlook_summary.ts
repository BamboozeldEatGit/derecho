import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcOutlookSummary } from "@/lib/presenters/tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description:
    "Read-only: the SPC Day 1 convective outlook in words: its risk headline and summary exactly as SPC wrote them, and the risk levels drawn (Marginal 1 of 5 to High 5 of 5). In a REPLAY rehearsal it is the outlook that was current at the replay time, never today's.",
  inputSchema: z.object({}),
  async execute() {
    return spcOutlookSummary({}, { command: agentHubCommand, speaker: "gale" });
  },
});
