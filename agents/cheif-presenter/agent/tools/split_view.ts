import { defineTool } from "eve/tools";
import { z } from "zod";
import { splitView } from "@/lib/show-runner/split-view.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
export default defineTool({ description: "Set, swap or reset Split View panels using active alert ids or auto. Works on Split View only; refusals tell you to keep talking.", inputSchema: z.object({ action: z.enum(["set", "swap", "reset"]), panel: z.enum(["a", "b"]).optional(), target: z.string().optional() }), async execute(input) { return splitView({ speaker: "cheif", command: agentHubCommand }, input); } });
