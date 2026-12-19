import { defineTool } from "eve/tools";
import { z } from "zod";
import { nwsProduct } from "@/lib/weather/index.mjs";

export default defineTool({
  description:
    "The latest NWS text product of a type from an office (e.g. AFD from FWD, SPS, LSR, PNS, HWO), with its issuance time and full text.",
  inputSchema: z.object({
    type: z.string().regex(/^[A-Za-z0-9]{3}$/).describe("Product type, e.g. AFD, SPS, LSR, PNS, HWO"),
    office: z.string().regex(/^[A-Za-z]{3,4}$/).describe("Office id, e.g. FWD"),
  }),
  async execute(input) {
    return nwsProduct(input);
  },
});
