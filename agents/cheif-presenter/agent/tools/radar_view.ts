import { defineTool } from "eve/tools";
import { z } from "zod";
import { radarView } from "@/lib/show-runner/view-tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Fly the full-frame radar (Radar Wide, Warning Focus) to what you are talking about: warning:<alert id> (fits its polygon), place:<town> (a town the radar map labels; add the state when two share a name: place:Enterprise, AL), county:<name, ST>, state:<name>, md:<number>, watch:<number>, a preset (national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, austin), or auto (back to the scene's default). Only real data: an unknown, ended or ambiguous target is refused, never guessed. The map glides there in under a second; your choice holds about 20 s against the runner's automatic moves (a new warning still wins). On Split View use split_view, on Outlook spc_view. Then point with crew_point (the result gives the target). On refusal keep talking and do not retry.",
  inputSchema: z.object({
    target: z.string().min(1).max(120).describe("warning:<id> | place:<town> | county:<name, ST> | state:<name> | md:<n> | watch:<n> | <preset> | auto"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await radarView({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
