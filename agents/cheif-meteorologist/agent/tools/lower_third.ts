import { defineTool } from "eve/tools";
import { z } from "zod";
import { lowerThird } from "@/lib/show-runner/lower-third.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

// The meteorologist is fixed by which agent has this tool.
const MET = "cheif" as const;

export default defineTool({
  description:
    'Run the lower third (the one-line story bar on air). action "set" puts it on air or updates it; "clear" takes it down. The headline is a short present-tense summary of what is happening right now, at most 48 characters, from your tools (for example "Damaging winds pushing into Lubbock"); never only an alert name. An alert name in it is the exact NWS name with nothing added, and needs that alert in alertIds. Numbers only if they are in a cited alert. The place goes in details. alertType colours the tile (a warning or watch from the list, else "none"). Warnings and emergencies are Cheif\'s meteorologist\'s; otherwise the meteorologist whose presenter is on air runs it. One change per 20 seconds unless it is a new warning; an identical update is skipped. Presenters never change it.',
  inputSchema: z.object({
    action: z.enum(["set", "clear"]).describe('"set" to put it on air or update it, "clear" to take it down'),
    headline: z.string().max(80).optional().describe("Short present-tense summary of what is happening now, <= 48 characters, one line"),
    details: z.string().max(60).optional().describe('The place, e.g. "Lubbock County, TX" (<= 40 characters)'),
    alertType: z.string().optional().describe('Tile colour and icon: an NWS warning or watch name exactly as the lower third lists it, or "none"'),
    alertIds: z.array(z.string()).max(10).optional().describe("NWS alert ids (from nws_active_alerts) the headline is about; required when it names an alert or sets alertType"),
    showTime: z.boolean().optional().describe("Show the local time chip (default true)"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-meteorologist", await lowerThird({ met: MET, command: agentHubCommand }, input));
  },
});
