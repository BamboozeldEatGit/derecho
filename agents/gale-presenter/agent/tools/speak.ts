import { defineTool } from "eve/tools";
import { z } from "zod";
import { speakLine } from "@/lib/presenters/speak.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

// The speaker is fixed by which agent calls this tool: it is never an input.
const SPEAKER = "gale" as const;

export default defineTool({
  description:
    "Say one line on air in your own voice. Only the presenter on air may speak. Every line passes the speak guard first: a line that names a place not in what you were given, uses another zone than the county's local one, calls an active alert over or reads a warning is not aired and you get the reason: say it again once, using only your tool results. Give alertId when the line is about one watch. Ends your turn: write no reply.",
  endsTurn: true,
  inputSchema: z.object({
    text: z.string().min(1).max(2000).describe("What to say, as plain spoken words"),
    priority: z.enum(["normal"]).optional().describe("Always normal: only Cheif reads warnings"),
    alertId: z.string().optional().describe("The NWS alert id this line reads, from the show runner message or alert_facts"),
    takeTab: z.string().optional().describe("A preview tab to take live when this line starts (stage it first with overlay_stage)"),
  }),
  async execute({ text, priority, alertId, takeTab }) {
    return speakLine({ speaker: SPEAKER, command: agentHubCommand }, { text, priority: priority ?? "normal", alertId, takeTab });
  },
});
