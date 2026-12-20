import { defineTool } from "eve/tools";
import { z } from "zod";
import { loadCache, describeSources, guarded } from "@/lib/cameras/index.mjs";

export default defineTool({
  description:
    "List the camera-sources cache: every source checked so far, its verdict, whether it is usable now, and why not (for example, the 30-day check expired). Read it before searching, so you do not re-check a source that is still current.",
  inputSchema: z.object({}),
  async execute() {
    return guarded(async () => ({ ok: true, sources: describeSources(loadCache()) }));
  },
});
