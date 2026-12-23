import { defineTool } from "eve/tools";
import { z } from "zod";
import { crewPoint } from "@/lib/show-runner/crew-point.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { getRadarView } from "@/lib/radar/presets";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Send Cheif or Gale (default: you) from the corner to point at a warning, known town, or active warning on Split View panel A/B while you talk. Works on Radar Wide, Warning Focus and Split View. Targets: alert:<id>, place:<name>, panel:a, panel:b, or <lat>,<lon>. Starts with your line; returns when it ends (holdMs 0), or holds 2000-12000 ms. A new warning sends them home. Only one pointer at a time. On refusal keep talking and do not retry.",
  inputSchema: z.object({
    target: z.string().min(1).max(120).describe("alert:<id> | place:<name> | panel:a | panel:b | <lat>,<lon>"),
    who: z.enum(["cheif", "gale"]).optional().describe("Who points; default: you"),
    holdMs: z.number().int().min(0).max(12000).optional().describe("0 or left out: until your line ends (max 12 s)"),
    tab: z.string().min(1).describe("Preview tab id from overlay_list to stage the point in and take"),
    idempotencyKey: z.string().min(1).max(200).optional().describe("One new key per intended point; reuse only to retry that same point"),
  }),
  async execute(input) {
    return crewPoint({ speaker: SPEAKER, command: agentHubCommand, viewBounds: (id: string) => getRadarView(id)?.bounds ?? null }, input);
  },
});
