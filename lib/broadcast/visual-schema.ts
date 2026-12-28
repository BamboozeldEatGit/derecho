// The `visual` field's tool schema (speak, brief_presenter). Structure only;
// lib/broadcast/visual.mjs checks the cue again and the hub applies it when the
// line starts. Required on every line: a missing visual is a schema error.
import { z } from "zod";
import { CUE_SCENES, SPC_LAYERS } from "./visual.mjs";

const onOff = z.enum(["on", "off"]);

export const visualObject = z
  .object({
    same: z.literal(true).optional().describe("The picture already fits what you say: change nothing. Nothing else with it."),
    scene: z.enum(CUE_SCENES as [string, ...string[]]).optional().describe("Program scene for this line (scene hold and allowed scenes still apply)"),
    overlays: z.record(z.string(), onOff).optional().describe('Overlays on or off, e.g. {"alert-counter":"on","crew":"on"}'),
    props: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .optional()
      .describe('Live props merged into an overlay, keys exactly as on_air_state / overlay_list give them, e.g. {"alert-box":{"alertId":"<id>"}} or {"bug":{"variant":"white"}} or {"crew":{"cheifExpression":"determined"}}'),
    lowerThird: z
      .union([
        z.literal("clear"),
        z.string().max(48),
        z.object({ headline: z.string().max(48), details: z.string().max(40).optional(), alertType: z.string().optional(), alertIds: z.array(z.string()).max(10).optional(), showTime: z.boolean().optional() }),
      ])
      .optional()
      .describe("Meteorologists only: the one-line story bar (exact NWS names, <= 48 characters, cite alertIds), or \"clear\""),
    graphic: z
      .union([z.literal("clear"), z.object({ clear: z.literal(true), slot: z.enum(["right", "left", "full", "band", "all"]).optional() }), z.object({ spec: z.record(z.string(), z.unknown()), sources: z.array(z.string()).max(8), alertIds: z.array(z.string()).max(10).optional(), action: z.enum(["set", "update"]).optional() })])
      .optional()
      .describe("Meteorologists only: a graphic (same spec, sources and alertIds as the graphic tool), or clear"),
    radar: z.string().max(120).optional().describe("Radar view: warning:<id> | place:<town> | county:<name, ST> | state:<name> | md:<n> | watch:<n> | <preset> | auto"),
    spc: z.string().max(20).optional().describe(`Outlook view: ${SPC_LAYERS.join(" | ")} | md:<n> | watch:<n> | clear`),
    brief: z.string().max(40).optional().describe("Presenters: the cue ref from your meteorologist's briefing, to show what they set up for it"),
    note: z.string().max(120).optional().describe("A few words for the log (never on screen)"),
  })
  .strict();

export const visualSchema = z
  .union([z.literal("same"), visualObject])
  .describe('Required on every line: what the viewer sees while this is said. {"same":true} only when the picture already fits; otherwise any of scene, overlays, props, radar, spc (and lowerThird, graphic for meteorologists; brief for a briefing\'s cue). Applied when the line starts airing.');
