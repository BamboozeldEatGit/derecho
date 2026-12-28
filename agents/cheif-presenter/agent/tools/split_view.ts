import { defineTool } from "eve/tools";
import { z } from "zod";
import { splitView } from "@/lib/show-runner/view-tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Choose what Split View shows. action set: put a target in panel a or b: warning:<alert id>, place:<town>, county:<name, ST>, state:<name>, md:<number>, watch:<number>, outlook:day1|day2|day3, camera:<id from the approved live camera queue>, or auto. layout: two-panel (A and B side by side), radar-cam (one big radar in A and the camera in B in the right column, off the map), or auto (radar-cam when one warning has a live camera, else two-panel). action swap: swap A and B. action reset: everything back to auto. Expired warnings, unknown places, cameras not approved or not live, MDs or watches not in effect, and anything live in a replay are refused. A panel that goes stale goes back to auto by itself. Your choice holds about 20 s against the runner. Switch to Split View with obs_scene if it is not on air; point at a panel with crew_point target panel:a or panel:b. On refusal keep talking and do not retry.",
  inputSchema: z.object({
    action: z.enum(["set", "swap", "reset"]).default("set"),
    panel: z.enum(["a", "b"]).optional().describe("Which panel the target goes in (set)"),
    target: z.string().min(1).max(120).optional().describe("warning:<id> | place:<town> | county:<name, ST> | state:<name> | md:<n> | watch:<n> | outlook:day1|day2|day3 | camera:<id> | auto"),
    layout: z.enum(["two-panel", "radar-cam", "auto"]).optional().describe("two-panel | radar-cam | auto"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await splitView({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
