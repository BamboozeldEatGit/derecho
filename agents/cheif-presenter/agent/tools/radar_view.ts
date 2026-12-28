import { defineTool } from "eve/tools";
import { z } from "zod";
import { radarView } from "@/lib/show-runner/view-tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Fly the full-frame radar (Radar Wide, Warning Focus) to what you are talking about: warning:<alert id> (fits its polygon), place:<town> (a town the radar map labels; add the state when two share a name: place:Enterprise, AL), county:<name, ST>, state:<name>, md:<number>, watch:<number>, a preset (national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, austin), or auto (back to the scene's default). Optional product: a weather product on that view (single-radar velocity / storm-relative velocity / correlation coefficient / reflectivity from the nearest radar, MRMS rotation tracks, hail size, echo tops, VIL, lightning, rainfall totals, GOES satellite, HRRR / GFS / ECMWF model forecasts); it goes back to the composite by itself after about 3 minutes, and if its data fails the composite stays and on_air_state radar.product says so. Only real data: an unknown, ended or ambiguous target is refused, never guessed. The map glides there in under a second; your choice holds about 20 s against the runner's automatic moves (a new warning still wins). On Split View use split_view, on Outlook spc_view. Then point with crew_point (the result gives the target). On refusal keep talking and do not retry.",
  inputSchema: z.object({
    target: z.string().min(1).max(120).describe("warning:<id> | place:<town> | county:<name, ST> | state:<name> | md:<n> | watch:<n> | <preset> | auto"),
    product: z
      .string()
      .max(40)
      .optional()
      .describe(
        "Optional weather product instead of the composite radar: velocity | srv (storm-relative) | cc (correlation coefficient) | reflectivity (one radar, nearest the target unless site is given) | rotation | hail (MESH) | echo-tops | vil | lightning | rain-1h | rain-24h | rain-72h | ir | visible (daytime) | water-vapor | hrrr-reflectivity | hrrr-temperature | hrrr-pressure | hrrr-rain | gfs-temperature | gfs-pressure | gfs-rain | ecmwf-temperature | ecmwf-pressure | ecmwf-rain | composite (back to normal). The broadcast skill says when each one fits.",
      ),
    site: z.string().max(8).optional().describe("Only with a single-radar product: a WSR-88D id like KTLX. Leave out to use the radar nearest the target."),
    hour: z.number().int().optional().describe("Only with a model product: one forecast hour to hold; leave out to loop the forecast hours."),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await radarView({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
