import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Serves MapLibre GL JS's web worker (maplibre-gl/dist/maplibre-gl-worker.mjs)
 * from node_modules, same origin, so the radar map needs no CDN and no copy of
 * the file in public/. The radar overlay points MapLibre at it with
 * setWorkerUrl("/api/radar/maplibre-worker").
 */

export const runtime = "nodejs";

let cached: string | null = null;

export async function GET() {
  try {
    cached ??= await readFile(join(process.cwd(), "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs"), "utf8");
    return new Response(cached, {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600" },
    });
  } catch {
    return new Response("// maplibre-gl worker not found: run npm install", { status: 404, headers: { "content-type": "text/javascript" } });
  }
}
