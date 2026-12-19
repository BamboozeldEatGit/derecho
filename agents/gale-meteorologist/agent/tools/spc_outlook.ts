import { defineTool } from "eve/tools";
import { z } from "zod";
import { spcOutlook } from "@/lib/weather/index.mjs";
import { latLon } from "@/lib/weather/schemas";

export default defineTool({
  description:
    "The current SPC convective outlook (Day 1-3) from SPC's official GeoJSON: issue, valid and expiry times, forecaster, and each feature's label (categories TSTM-HIGH, probabilities, and the 2026 Conditional Intensity Groups CIG1-3). Day 3 has one combined severe probability. Optional point returns the category, probability and intensity level at that spot.",
  inputSchema: z.object({
    day: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    kind: z.enum(["categorical", "tornado", "wind", "hail"]),
    point: z.object(latLon).optional(),
  }),
  async execute(input) {
    return spcOutlook(input);
  },
});
