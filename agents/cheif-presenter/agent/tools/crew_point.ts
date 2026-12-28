import { defineTool } from "eve/tools";
import { z } from "zod";
import { crewPoint } from "@/lib/show-runner/crew-point.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";
import { getRadarView } from "@/lib/radar/presets";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Send Cheif or Gale (default: you) from the corner to point at what you are talking about, while you talk. Targets: alert:<id> (a warning in effect, from your alert tools), place:<town> (a town on the radar map, Radar Wide and Warning Focus), md:<number> or watch:<number> (Outlook, or a Split View panel showing it), panel:a or panel:b (whatever that Split View panel holds), graphic:<slot> (a meteorologist's graphic on screen: graphic:right, graphic:left, graphic:full or graphic:band; overlay_list lists them), or <lat>,<lon>. Works on Radar Wide, Warning Focus, Split View and Outlook; graphic:<slot> works on any scene showing that graphic. Call it right before the line about that place: the character glides out when your line starts and comes home when it ends (holdMs 0), or holds 2000-12000 ms. Point once per story. A new warning sends them home. Only one pointer at a time. Say the place's name, never 'right here'. On refusal keep talking and do not retry.",
  inputSchema: z.object({
    target: z.string().min(1).max(120).describe("alert:<id> | place:<name> | md:<n> | watch:<n> | panel:a | panel:b | graphic:<slot> | <lat>,<lon>"),
    who: z.enum(["cheif", "gale"]).optional().describe("Who points; default: you"),
    holdMs: z.number().int().min(0).max(12000).optional().describe("0 or left out: until your line ends (max 12 s)"),
    tab: z.string().min(1).describe("Preview tab id from overlay_list to stage the point in and take"),
    idempotencyKey: z.string().min(1).max(200).optional().describe("One new key per intended point; reuse only to retry that same point"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await crewPoint({ speaker: SPEAKER, command: agentHubCommand, viewBounds: (id: string) => getRadarView(id)?.bounds ?? null }, input));
  },
});
