import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcView } from "@/lib/show-runner/view-tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Show SPC products on the Outlook scene (it switches to Outlook for you through the normal scene rules). action layer: day1 (Day 1 categorical with active MDs and watches), day2, day3, mds (the mesoscale discussions in effect, outlined with their numbers), watches (Tornado / Severe Thunderstorm Watches in their NWS colours). action focus: md:<number> or watch:<number> flies the map to it and opens a card with SPC's exact wording (concerning line, probability of watch issuance, valid until in the area's own time zone). action clear: back to Day 1. Only MDs and watches in effect (in a replay, at the replay time) are accepted. Read SPC's numbers and words exactly; then point with crew_point target md:<number> or watch:<number>. On refusal keep talking and do not retry.",
  inputSchema: z.object({
    action: z.enum(["layer", "focus", "clear"]).default("layer"),
    layer: z.enum(["day1", "day2", "day3", "mds", "watches"]).optional().describe("For action layer"),
    focus: z.string().min(1).max(20).optional().describe("For action focus: md:<number> or watch:<number>"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await spcView({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
