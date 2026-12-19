// Zod input schemas shared by the weather tools.
import { z } from "zod";

export const latLon = {
  lat: z.number().min(-90).max(90).describe("Latitude in decimal degrees"),
  lon: z.number().min(-180).max(180).describe("Longitude in decimal degrees (west is negative)"),
};

export const activeAlertsInput = z.object({
  area: z.string().regex(/^[A-Za-z]{2}$/).optional().describe("Two-letter state or marine area code, e.g. TX"),
  point: z.object(latLon).optional().describe("Alerts covering this point"),
  zone: z.string().optional().describe("NWS zone or county code, e.g. TXZ119 or TXC113"),
  event: z.array(z.string()).optional().describe('Official event names, e.g. ["Tornado Warning"]'),
  severity: z.array(z.enum(["Extreme", "Severe", "Moderate", "Minor", "Unknown"])).optional(),
});

export const alertInput = z.object({
  id: z.string().min(1).describe("The alert id (urn:oid:...) or its api.weather.gov URL"),
});
