import { defineTool } from "eve/tools";
import { z } from "zod";
import { sendBrief } from "@/lib/show-runner/tool-client";

// Sender and presenter are fixed by which agent has this tool.
const FROM = "cheif-meteorologist" as const;
const PRESENTER = "cheif" as const;

export default defineTool({
  description:
    'Send a briefing to the presenters through the show runner. priority "queued": delivered to your presenter when they finish what they are saying (first in, first out; expires after 10 minutes unless the runner is set otherwise). priority "urgent": interrupts the presenter on air at the next safe point. Set warning true when the briefing is about a warning or emergency in effect: it then goes to Cheif, who reads warnings (the runner hands Cheif the air if Gale has it). The text is passed on word for word.',
  inputSchema: z.object({
    text: z.string().min(1).max(4000).describe("The briefing, plain text, every fact from your tools"),
    priority: z.enum(["urgent", "queued"]).describe('"urgent" interrupts the presenter on air; "queued" waits until your presenter is free'),
    warning: z.boolean().optional().describe("true when this is about a warning or emergency in effect (goes to Cheif)"),
    alertIds: z.array(z.string()).max(20).optional().describe("NWS alert ids the briefing is about, from nws_active_alerts or nws_alert"),
  }),
  async execute({ text, priority, warning, alertIds }) {
    return sendBrief({ from: FROM, presenter: PRESENTER, text, priority, warning, alertIds });
  },
});
