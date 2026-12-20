import { defineTool } from "eve/tools";
import { z } from "zod";
import { listCameras, guarded } from "@/lib/cameras/index.mjs";
import { feedSchema } from "@/lib/cameras/schemas";

export default defineTool({
  description:
    "Try a camera list feed and see what it returns, before recording a source: the number of cameras parsed and a sample (id, name, lat, lon, image URL, image time). Use it to get the feed type and field paths right. Probing does not make anything usable.",
  inputSchema: z.object({
    feed: feedSchema,
    lat: z.number().optional().describe("Optional: only cameras near this point (arcgis is queried by distance)"),
    lon: z.number().optional(),
    radiusMi: z.number().min(1).max(150).optional(),
  }),
  async execute({ feed, lat, lon, radiusMi }) {
    return guarded(async () => {
      const near = typeof lat === "number" && typeof lon === "number" ? { lat, lon, radiusMi: radiusMi ?? 25 } : undefined;
      const r = await listCameras(feed, { near, noCache: true });
      return { ok: true, listUrl: r.listUrl, fetchedAt: r.fetchedAt, cameraCount: r.cameras.length, sample: r.cameras.slice(0, 5) };
    });
  },
});
