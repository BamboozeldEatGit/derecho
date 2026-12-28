import { defineTool } from "eve/tools";
import { graphicTool } from "@/lib/graphics/tool.mjs";
import { graphicInput } from "@/lib/graphics/tool-schema";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

// The meteorologist is fixed by which agent has this tool.
const MET = "cheif" as const;

export default defineTool({
  description:
    'Put an on-air graphic on screen, built only from Derecho design-system blocks (skill briefing-writing, "On-air graphics"). action "set" puts a new one in an empty slot, "update" replaces the one in a slot, "clear" takes a slot (or all of yours) down, "list" shows what is on air and whose turn it is. Slots: right card (default), left card, full panel (only on Quiet Weather or Outlook, or with no warning in effect), band (one row above the lower third). Blocks: stat, list, table, bars, kv, legend, chips, alert, timeline, map. Every number, place and time must be in a result from the tools you name in sources, from this session; times carry the place\'s zone; alert names are exact NWS names with their alert in alertIds; source and asOf are required. Warnings in effect: Cheif\'s meteorologist owns graphics; otherwise Gale\'s. One change per 20 s per slot; it clears itself after durationSeconds (default 90, max 600) and when a cited alert ends. A refusal says why: fix the spec, keep briefing, do not resend the same one.',
  inputSchema: graphicInput,
  async execute(input, ctx) {
    return withOnAir(agentHubCommand, "cheif-meteorologist", await graphicTool({ met: MET, command: agentHubCommand, messages: ctx?.messages ?? [] }, input));
  },
});
