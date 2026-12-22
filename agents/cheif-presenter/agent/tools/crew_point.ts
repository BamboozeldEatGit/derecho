import { defineTool } from "eve/tools";
import { z } from "zod";
import { crewPoint } from "@/lib/show-runner/crew-point.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { getRadarView } from "@/lib/radar/presets";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Send Cheif or Gale (default: you) from the corner to point at a warning or a place on the radar map with their pointer, while you talk about it. Works on Radar Wide, Warning Focus and Split View (panel A); refused on other scenes and when the target is not on the map on screen. Targets: alert:<id> (a warning in effect, id or event key from your alert tools; points at its polygon's centre), place:<name> (a town labelled on the radar map), or <lat>,<lon>. Goes live when your latest line starts and holds until that line ends (at least 2 s; or holdMs, 2000-12000). A new warning sends them home at once. One pointer at a time. Only the presenter on air may call it. On a refusal keep talking and do not retry in this turn.",
  inputSchema: z.object({
    target: z.string().min(1).max(120).describe("alert:<id> | place:<name> | <lat>,<lon>"),
    who: z.enum(["cheif", "gale"]).optional().describe("Who points; default: you"),
    holdMs: z.number().int().min(0).max(12000).optional().describe("0 or left out: until your line ends (max 12 s)"),
    tab: z.string().min(1).describe("Preview tab id from overlay_list to stage the point in and take"),
    idempotencyKey: z.string().min(1).max(200).optional().describe("One new key per intended point; reuse only to retry that same point"),
  }),
  async execute(input) {
    return crewPoint({ speaker: SPEAKER, command: agentHubCommand, viewBounds: (id: string) => getRadarView(id)?.bounds ?? null }, input);
  },
});
