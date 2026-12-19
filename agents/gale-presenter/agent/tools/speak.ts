import { defineTool } from "eve/tools";
import { z } from "zod";
import { speakOnAir } from "@/lib/voice/hub-client";

// The speaker is fixed by which agent calls this tool: it is never an input.
const SPEAKER = "gale" as const;

export default defineTool({
  description:
    "Say a line on air in your own voice. Text is spoken exactly as written after numbers, times and units are normalised for speech. Only the presenter on air may speak (409 otherwise). Urgent lines are refused for Gale: hand warnings to Cheif.",
  inputSchema: z.object({
    text: z.string().min(1).max(2000).describe("What to say, as plain spoken words"),
    priority: z.enum(["normal", "urgent"]).optional().describe('"urgent" is for warnings (Cheif only)'),
  }),
  async execute({ text, priority }) {
    return speakOnAir(SPEAKER, text, priority ?? "normal");
  },
});
