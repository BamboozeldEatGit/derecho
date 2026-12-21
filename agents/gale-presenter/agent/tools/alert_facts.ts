import { defineTool } from "eve/tools";
import { z } from "zod";
import { alertFacts } from "@/lib/presenters/tools.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";

export default defineTool({
  description:
    "Read-only: one NWS alert's current state by id (any id it had), from the alert sync on its clock (the replay clock in a rehearsal). Returns the fact sheet built in code from the NWS message: event, status (new, update, cancel, expire), state (active, cancelled, expired), counties with state, the exact place list in order, expires in the county's local zone, hazard, source, impact, motion, detection (observed or radar indicated, per the current update) and the \"will be near\" times that have not passed yet.",
  inputSchema: z.object({ id: z.string().min(1).describe("The alert id (urn:oid:...) from the show runner message") }),
  async execute({ id }) {
    return alertFacts({ id }, { command: agentHubCommand });
  },
});
