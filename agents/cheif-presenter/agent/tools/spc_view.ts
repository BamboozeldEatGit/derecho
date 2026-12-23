import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcView } from "@/lib/show-runner/spc-view.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
export default defineTool({ description: "On Outlook, show Day 1/2/3 outlook, active SPC mesoscale discussions or watches; clear or focus an exact active MD/watch number. Refusals mean keep talking and do not retry.", inputSchema: z.object({ action: z.enum(["layer", "focus", "clear"]).default("layer"), layer: z.enum(["day1", "day2", "day3", "mds", "watches", "clear"]).default("day1"), focus: z.string().optional() }), async execute(input) { return spcView({ speaker: "cheif", command: agentHubCommand }, input); } });
