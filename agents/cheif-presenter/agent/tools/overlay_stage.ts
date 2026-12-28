import { defineTool } from "eve/tools";
import { z } from "zod";
import { overlayStage } from "@/lib/show-runner/overlays.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Stage an editorial overlay into a preview tab (Agent Mode tab.stage). Nothing goes on air until overlay_take. Ids, props and values come only from overlay_list. Data overlays are refused. Only the presenter on air may call it.",
  inputSchema: z.object({
    tab: z.string().min(1).describe("Preview tab id from overlay_list, e.g. green or red"),
    overlayId: z.string().min(1).describe("An editorial overlay id from overlay_list"),
    props: z.record(z.string(), z.unknown()).optional().describe("Prop values, keys and types exactly as overlay_list gives them"),
    enabled: z.boolean().optional().describe("false switches this overlay off in the tab; default true"),
    idempotencyKey: z.string().min(1).max(200).optional().describe("One new key per intended change; reuse only to retry that same change"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await overlayStage({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
