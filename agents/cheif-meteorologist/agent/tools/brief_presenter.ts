import { defineTool } from "eve/tools";
import { z } from "zod";
import { sendBrief, agentHubCommand } from "@/lib/show-runner/tool-client";
import { briefPresenter } from "@/lib/broadcast/brief.mjs";
import { visualSchema } from "@/lib/broadcast/visual-schema";

// Sender and presenter are fixed by which agent has this tool.
const FROM = "cheif-meteorologist" as const;
const PRESENTER = "cheif" as const;

export default defineTool({
  description:
    'Send a briefing to the presenters through the show runner. priority "queued": delivered to your presenter when they finish what they are saying (first in, first out; expires after 10 minutes unless the runner is set otherwise). priority "urgent": interrupts the presenter on air at the next safe point. Set warning true when the briefing is about a warning or emergency in effect: it then goes to Cheif, who reads warnings (the runner hands Cheif the air if Gale has it). The text is passed on word for word. visual is required (skill broadcast): what viewers should see while the presenter reads it (scene, overlays, props, radar, spc, lowerThird, graphic built like the graphic tool, or {"same":true}); it goes on screen when the presenter\'s line that reads it starts. The result has onAir: what is on screen now.',
  inputSchema: z.object({
    text: z.string().min(1).max(4000).describe("The briefing, plain text, every fact from your tools"),
    visual: visualSchema,
    priority: z.enum(["urgent", "queued"]).describe('"urgent" interrupts the presenter on air; "queued" waits until your presenter is free'),
    warning: z.boolean().optional().describe("true when this is about a warning or emergency in effect (goes to Cheif)"),
    alertIds: z.array(z.string()).max(20).optional().describe("NWS alert ids the briefing is about, from nws_active_alerts or nws_alert"),
  }),
  async execute({ text, visual, priority, warning, alertIds }, ctx) {
    return briefPresenter(
      { met: PRESENTER, command: agentHubCommand, messages: ctx?.messages ?? [], send: (b: { text: string; priority: "urgent" | "queued"; warning?: boolean; alertIds?: string[]; visual: unknown }) => sendBrief({ from: FROM, presenter: PRESENTER, ...b }) },
      { text, visual, priority, warning, alertIds },
    );
  },
});
