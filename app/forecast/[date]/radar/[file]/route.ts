import { readFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";

/** Serve the real MRMS PNG fetched for this forecast render (out/forecast-<date>/radar). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ date: string; file: string }> },
) {
  const { date, file } = await params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[a-z0-9._-]+\.png$/i.test(file)) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const buf = await readFile(path.join(process.cwd(), "out", `forecast-${date}`, "radar", path.basename(file)));
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": "image/png",
        "cache-control": "no-store",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
