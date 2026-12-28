import { defineTool } from "eve/tools";
import { z } from "zod";
import { speakLine } from "@/lib/presenters/speak.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { visualSchema } from "@/lib/broadcast/visual-schema";

// The speaker is fixed by which agent calls this tool: it is never an input.
const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Say one line on air in your own voice. Only the presenter on air may speak. Every line passes the speak guard first: a line that names a place not in the alert, uses another zone than the county's local one, calls an active alert over, gives a passed \"will be near\" time or uses another alert's text is not aired and you get the reason and the fact sheet: say it again once from the fact sheet. Use priority \"urgent\" to read a warning, with its alertId; a line covering several alerts (a wrap-up) passes all their ids in alertIds. Never say there are no alerts while any are in effect. takeTab takes a staged tab live when this line starts. Every line needs visual (what the viewer sees while it is said; skill broadcast), also each lines[] item: it goes on screen when that line starts; a refused part still airs the line and the reason comes back in onAir.refusedCues. The result has onAir: what is on screen now. Ends your turn: write no reply.",
  endsTurn: true,
  inputSchema: z.object({
    text: z.string().min(1).max(2000).describe("What to say, as plain spoken words"),
    visual: visualSchema,
    priority: z.enum(["normal", "urgent"]).optional().describe('"urgent" only to read a warning (Cheif only)'),
    alertId: z.string().optional().describe("The NWS alert id this line reads, from the show runner message or alert_facts"),
    alertIds: z.array(z.string()).max(20).optional().describe("Every NWS alert id a line covers when it is about more than one alert (a wrap-up or recap); its places and times are checked against all their fact sheets"),
    takeTab: z.string().optional().describe("A preview tab to take live when this line starts (stage it first with overlay_stage)"),
    lines: z
      .array(z.object({ text: z.string().min(1).max(600), visual: visualSchema, speaker: z.enum(["cheif", "gale"]).optional(), alertId: z.string().optional(), alertIds: z.array(z.string()).max(20).optional(), priority: z.enum(["normal", "urgent"]).optional() }))
      .max(8)
      .optional()
      .describe("Lines that must air right after text, in order, as one locked sequence (a handoff and its answer, a list, a Q&A, a warning and its safety action). Nothing is inserted between them; only a new warning can cut in. Example: text \"Three things to watch tonight.\", lines [{text:\"One, ...\", visual:{...}},{text:\"Two, ...\", visual:{...}},{text:\"Three, ...\", visual:{\"same\":true}}]"),
    sequenceKind: z.enum(["handoff", "list", "qa", "warning", "recap", "reentry", "custom"]).optional().describe("What the sequence is (with lines)"),
  }),
  async execute({ text, visual, priority, alertId, alertIds, takeTab, lines, sequenceKind }) {
    return speakLine({ speaker: SPEAKER, command: agentHubCommand }, { text, visual, priority: priority ?? "normal", alertId, alertIds, takeTab, lines, sequenceKind });
  },
});
