import { defineTool, toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { cameraSnapshot } from "@/lib/cameras/index.mjs";

export default defineTool({
  description:
    "Fetch a camera's current frame (from a licence-checked source; pass the sourceId and cameraId from cameras_near) and see it as an image, with the frame time, its age, and whether it is byte-for-byte the same as the last fetch (a frozen feed). Describe only what is visible in the frame.",
  inputSchema: z.object({
    sourceId: z.string().min(1),
    cameraId: z.string().min(1),
  }),
  async execute(input) {
    let snap;
    try {
      snap = await cameraSnapshot(input);
    } catch (e) {
      return toolOutput.errorText(`Snapshot unavailable: ${(e as Error).message}`);
    }
    const { base64, mediaType, ...meta } = snap;
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(meta)),
      toolOutputPart.file(base64, { mediaType }),
    ]);
  },
});
