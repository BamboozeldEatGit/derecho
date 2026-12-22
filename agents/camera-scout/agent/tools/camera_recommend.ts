import { defineTool } from "eve/tools";
import { z } from "zod";
import { cameraRecommend, guarded } from "@/lib/cameras/index.mjs";

export default defineTool({
  description:
    "Send a short ranked list of up to 5 cameras (best first) to the presenter on air through the show runner, as a queued note. Each camera is re-checked against the cache and refused if its source is not usable; the on-screen credit comes from the cache, not from you. This never puts anything on air: the operator decides.",
  inputSchema: z.object({
    cameras: z
      .array(
        z.object({
          sourceId: z.string(),
          cameraId: z.string(),
          why: z.string().min(3).max(240).describe("Why this one: distance and bearing from the storm, and what the frame shows"),
          shows: z.string().max(200).optional().describe("What the last frame actually showed (from camera_snapshot)"),
          frameTime: z.string().optional().describe("The frame time from camera_snapshot"),
        }),
      )
      .min(1)
      .max(5),
    stormNote: z.string().max(200).optional().describe("Which storm, e.g. the alert name and area"),
    alertId: z.string().max(200).optional().describe("The NWS alert id of the warning these cameras are near, when you know it"),
  }),
  async execute(input) {
    return guarded(() => cameraRecommend(input));
  },
});
