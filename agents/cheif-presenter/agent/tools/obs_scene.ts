import { defineTool } from "eve/tools";
import { z } from "zod";
import { obsScene, PRESENTER_SCENES } from "@/lib/show-runner/scenes-tool.mjs";
import { agentHubCommand } from "@/lib/show-runner/tool-client";
import { withOnAir } from "@/lib/broadcast/onair-client.mjs";

const SPEAKER = "cheif" as const;

export default defineTool({
  description:
    "Switch the OBS program scene (Agent Mode obs.scene), or leave scene out to read which scene is on program. Scenes: Radar Wide (regional radar), Warning Focus (radar zoomed on the most severe warning), Split View (two warning zooms, or one zoom plus a live public camera near it in panel B), Multi-Cam (2+ live approved cameras near the warning; refused otherwise with the scene to use instead), Outlook (SPC Day 1 map), Quiet Weather (national radar and the next risk day), Standby (only for a real problem: give the reason). The Derecho stinger plays automatically on every change; there is no separate transition. Only the presenter on air may switch. On any refusal (403 not allowed, 409 Multi-Cam with its fallback, 502 OBS refused, 503 OBS not connected) keep talking and do not try again in this turn; for a Multi-Cam refusal you may use the fallback scene once.",
  inputSchema: z.object({
    scene: z.enum(PRESENTER_SCENES as [string, ...string[]]).optional().describe("The scene to put on program; leave out to read the current one"),
    reason: z.string().max(200).optional().describe("Required for Standby: what is broken"),
    idempotencyKey: z.string().min(1).max(200).optional().describe("One new key per intended switch; reuse only to retry that same switch"),
  }),
  async execute(input) {
    return withOnAir(agentHubCommand, "cheif-presenter", await obsScene({ speaker: SPEAKER, command: agentHubCommand }, input));
  },
});
