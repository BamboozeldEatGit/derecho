import { readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import ForecastShot from "@/components/forecast/ForecastShot";
import type { ForecastRadarData, ForecastRenderData, ForecastShotName } from "@/components/forecast/types";

export const dynamic = "force-dynamic";

const SHOTS = new Set<ForecastShotName>([
  "title-card",
  "outlook",
  "city-card",
  "end-card",
  "radar-wide",
  "split-view",
  "quiet",
  "big-picture-fallback",
]);

export default async function ForecastShotPage({
  params,
  searchParams,
}: {
  params: Promise<{ date: string; shot: string }>;
  searchParams: Promise<{ city?: string | string[]; focus?: string | string[]; speaking?: string | string[] }>;
}) {
  const { date, shot } = await params;
  const query = await searchParams;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !SHOTS.has(shot as ForecastShotName)) notFound();

  const outDir = path.join(process.cwd(), "out", `forecast-${date}`);
  let data: ForecastRenderData;
  try {
    data = JSON.parse(await readFile(path.join(outDir, "render-data.json"), "utf8")) as ForecastRenderData;
  } catch {
    notFound();
  }

  let radar: ForecastRadarData | null = null;
  try {
    const parsed = JSON.parse(await readFile(path.join(outDir, "radar.json"), "utf8")) as ForecastRadarData;
    if (parsed?.ok && parsed.image) {
      radar = { ...parsed, image: `/forecast/${encodeURIComponent(date)}/radar/latest.png` };
    }
  } catch {
    radar = null;
  }

  const cityId = typeof query.city === "string" ? query.city : undefined;
  const focus = typeof query.focus === "string" ? query.focus : null;
  const speaking = typeof query.speaking === "string" ? query.speaking !== "0" : true;
  return <ForecastShot data={data} shot={shot as ForecastShotName} cityId={cityId} focus={focus} radar={radar} speaking={speaking} />;
}
