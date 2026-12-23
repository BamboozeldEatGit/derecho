import { defineTool } from "eve/tools";
import { z } from "zod";
import { radarView } from "@/lib/show-runner/radar-view.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description: "Move the full-frame radar to a fixed regional preset or focus an active warning by its exact alert id, key, or NWS event name. Works on Radar Wide, Warning Focus and Split View. Refusals say why; keep talking and do not retry.",
  inputSchema: z.object({ view: z.enum(["national", "south-plains", "southeast", "midwest", "northeast", "northern-plains", "west", "okc", "dfw", "austin"]).default("national"), target: z.string().optional().describe("Exact active warning id, event key or NWS name") }),
  async execute(input) { return radarView({ speaker: "cheif", command: agentHubCommand }, input); },
});
