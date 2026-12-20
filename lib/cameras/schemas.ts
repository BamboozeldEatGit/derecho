// Zod input schemas for the camera-scout tools.
import { z } from "zod";

export const fieldsSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    lat: z.string().optional(),
    lon: z.string().optional(),
    image: z.string().optional(),
    imageTemplate: z.string().optional().describe('Builds the image URL from fields, e.g. "{smallDir}{camId}_newest.jpg"'),
    video: z.string().optional(),
    time: z.string().optional(),
    status: z.string().optional(),
  })
  .describe("Dot paths into each camera item (GeoJSON: into properties), e.g. views.0.url");

export const feedSchema = z
  .object({
    type: z.enum(["usgs-nims", "arcgis", "geojson", "json", "single"]),
    url: z.string().url().optional().describe("List URL. arcgis: the layer URL ending in /FeatureServer/<n> or /MapServer/<n>. usgs-nims: optional."),
    where: z.string().optional().describe("arcgis only: a where clause, default 1=1"),
    itemsPath: z.string().optional().describe("json only: dot path to the camera array"),
    fields: fieldsSchema.optional(),
    camera: z
      .object({ id: z.string().optional(), name: z.string(), lat: z.number(), lon: z.number(), imageUrl: z.string().url(), videoUrl: z.string().url().optional() })
      .optional()
      .describe("single only: one fixed camera"),
    staleAfterMinutes: z.number().int().min(1).max(1440).optional().describe("Frames older than this are flagged stale (default 30)"),
  })
  .describe("How to list this source's cameras");

export const stormInput = {
  lat: z.number().min(-90).max(90).optional().describe("Storm latitude"),
  lon: z.number().min(-180).max(180).optional().describe("Storm longitude (west is negative)"),
  alertId: z.string().optional().describe("An NWS alert id (urn:oid:...) or api.weather.gov alert URL; its polygon is used"),
};
