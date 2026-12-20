import { defineTool } from "eve/tools";
import { z } from "zod";
import { overlayList } from "@/lib/show-runner/overlays.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

// The caller is fixed by which agent has this tool: it is never an input.
const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Read-only: the overlays you may drive (editorial, with their props and animation times), the data overlays you must never touch, what is live now and what each preview tab holds. Only the presenter on air may call it; off air it refuses.",
  inputSchema: z.object({}),
  async execute() {
    return overlayList({ speaker: SPEAKER, command: agentHubCommand });
  },
});
