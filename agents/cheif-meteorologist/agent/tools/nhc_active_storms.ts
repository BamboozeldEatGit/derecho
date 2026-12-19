import { defineTool } from "eve/tools";
import { z } from "zod";
import { nhcActiveStorms } from "@/lib/weather/index.mjs";

export default defineTool({
  description:
    "Active tropical cyclones from NHC's CurrentStorms.json: name, classification, intensity (kt and mph), pressure, position, movement, last update and advisory links.",
  inputSchema: z.object({}),
  async execute() {
    return nhcActiveStorms();
  },
});
