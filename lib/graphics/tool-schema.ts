// The graphic tool's input schema (both meteorologists). Structure only: the
// design rules, sizes and grounding are checked by lib/graphics/spec.mjs,
// trace.mjs and the hub, which answer with a plain reason when a spec breaks one.
import { z } from "zod";

const text = (max: number, d: string) => z.string().max(max).describe(d);

const block = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stat"),
    value: text(7, 'The one big number, exactly as the source gives it ("72")'),
    unit: text(8, '"mph", "in", "°F"').optional(),
    label: text(60, 'What and where, e.g. "Peak gust at Lubbock, TX at 5:42 PM CT"').optional(),
    backdrop: z.enum(["forest", "neutral", "alert"]).optional().describe("Dot-matrix number backdrop tint; alert only while that alert is in effect"),
    alertEvent: z.string().optional().describe("Exact NWS name for an alert backdrop"),
  }),
  z.object({
    type: z.literal("list"),
    ordered: z.boolean().optional(),
    items: z.array(z.object({ text: text(80, "One line"), icon: z.string().optional().describe("Derecho icon id, e.g. severe/damaging-wind"), alertEvent: z.string().optional().describe("Exact NWS name: adds its colour tab") })).min(1).max(6),
  }),
  z.object({ type: z.literal("table"), columns: z.array(text(24, "Header")).min(1).max(5), rows: z.array(z.array(text(40, "Cell"))).min(1).max(6) }),
  z.object({ type: z.literal("bars"), unit: text(8, '"in"').optional(), items: z.array(z.object({ label: text(40, "Place"), value: text(12, 'Number as text, exactly as the source ("2.41")') })).min(1).max(6).describe("Ranked, highest first") }),
  z.object({ type: z.literal("kv"), rows: z.array(z.object({ label: text(32, "Label"), value: text(24, "Value with unit") })).min(1).max(6) }),
  z.object({ type: z.literal("legend"), items: z.array(z.object({ alertEvent: z.string().optional(), category: z.string().optional().describe("SPC category: Marginal, Slight, Enhanced, Moderate, High, General Thunderstorms"), count: z.string().optional() })).min(1).max(6) }),
  z.object({ type: z.literal("chips"), items: z.array(z.object({ text: text(32, "Short meta chip"), icon: z.string().optional() })).min(1).max(6) }),
  z.object({ type: z.literal("alert"), event: z.string().describe("Exact NWS name"), detail: text(40, '"Until 4:45 PM CT"').optional() }),
  z.object({ type: z.literal("timeline"), items: z.array(z.object({ time: z.string().describe('"5 PM" or "5:30 PM" (zone added)'), text: text(48, "What happens") })).min(2).max(5) }),
  z.object({ type: z.literal("map"), view: z.enum(["radar", "warnings", "outlook"]), region: z.string().optional().describe("A radar view (national, south-plains, southeast, midwest, northeast, northern-plains, west, okc, dfw, austin) or alert:<id>"), day: z.number().int().min(1).max(3).optional() }),
]);

export const graphicSpec = z.object({
  slot: z.enum(["right", "left", "full", "band"]).optional().describe("right card (default), left card, full panel (Quiet Weather / Outlook, or no warning in effect), band (one row above the lower third)"),
  kicker: text(32, 'Label line, e.g. "RAINFALL TOTALS" (the one mint accent)').optional(),
  title: text(60, "Sentence case; H1 48 one line, else H2 32 two lines").optional(),
  blocks: z.array(block).min(1).max(4).describe("Cards: up to 3; full: 4; band: 1 (chips, kv, timeline, alert or legend)"),
  source: text(110, 'Who said it, e.g. "NWS Lubbock storm reports" (shown as "Source: …")'),
  asOf: z.string().describe('Local time of the data with the place\'s zone: "4:15 PM CT"'),
  timeZone: z.string().describe("The place's IANA zone, e.g. America/Chicago"),
  durationSeconds: z.number().int().min(10).max(600).optional().describe("Auto-clear after (default 90)"),
});

export const graphicInput = z.object({
  action: z.enum(["set", "update", "clear", "list"]).describe('"set" a new graphic in an empty slot, "update" the one in a slot, "clear" a slot (or "all"), "list" what is on air'),
  slot: z.enum(["right", "left", "full", "band", "all"]).optional().describe("For clear (default all of yours) or to override spec.slot"),
  spec: graphicSpec.optional().describe("For set and update"),
  sources: z.array(z.string()).max(8).optional().describe('The tools whose results this shows, e.g. ["spc_storm_reports"]; every number, place and time must be in their results this session'),
  alertIds: z.array(z.string()).max(10).optional().describe("NWS alert ids for any alert named or coloured on it (must be in effect)"),
});
