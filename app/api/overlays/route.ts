import { readdir } from "fs/promises";
import path from "path";
import { overlayMap } from "@/user/overlays/registry";

export async function GET() {
  const dir = path.join(process.cwd(), "user", "overlays");
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return Response.json([]);
  }

  const overlays = files
    .filter((f) => f.endsWith(".tsx") && f !== "registry.ts")
    .map((f) => {
      const id = f.replace(/\.tsx$/, "");
      const reg = overlayMap[id];
      return {
        id,
        name: reg?.name ?? id.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase()).trim(),
        description: reg?.description ?? "",
        position: reg?.position ?? "center",
        priority: reg?.priority ?? 0,
      };
    });

  return Response.json(overlays);
}
