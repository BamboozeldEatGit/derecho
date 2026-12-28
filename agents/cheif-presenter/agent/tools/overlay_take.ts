import { defineTool } from "eve/tools";
import { z } from "zod";
import { overlayTake } from "@/lib/show-runner/overlays.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Take a preview tab live (Agent Mode tab.go): the editorial overlays it turns on or off change; everything else live stays. Refused when the tab would change a data overlay. One take every 2 seconds. Only the presenter on air may call it.",
  inputSchema: z.object({
    tab: z.string().min(1).describe("Preview tab id from overlay_list"),
    animate: z.boolean().optional().describe("Default true; false cuts instantly"),
    idempotencyKey: z.string().min(1).max(200).optional().describe("One new key per intended take; reuse only to retry that same take"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await overlayTake({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
