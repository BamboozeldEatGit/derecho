// Calls the two existing Gale agents' NVIDIA models with their existing
// instruction files. The live agents stay untouched: this is the same model
// and prompt, called directly for a pre-recorded briefing. No tools are
// exposed; all weather data is injected from gatherForecastData().

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NVIDIA_ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions";
export const NVIDIA_MODELS = {
  meteorologist: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  presenter: "nvidia/nemotron-3.5-lightning-30b-a3b",
};

function readInstruction(rel) {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
}

export const METEOROLOGIST_INSTRUCTIONS = readInstruction("../../agents/gale-meteorologist/agent/instructions.md");
export const PRESENTER_INSTRUCTIONS = readInstruction("../../agents/gale-presenter/agent/instructions.md");

/** Call NVIDIA's OpenAI-compatible chat endpoint; returns { content, usage, model }. */
export async function callNvidia({ model, system, user, maxTokens = 8192, temperature = 0.2, env = process.env, timeoutMs = 120000, thinking = false }) {
  const key = env.NVIDIA_API_KEY;
  if (!key) throw new Error("NVIDIA_API_KEY is not set");
  const r = await fetch(NVIDIA_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: maxTokens,
      temperature,
      ...(thinking ? {} : { chat_template_kwargs: { enable_thinking: false } }),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body;
  try {
    body = await r.json();
  } catch {
    throw new Error(`NVIDIA endpoint returned HTTP ${r.status} with non-JSON body`);
  }
  if (!r.ok) throw new Error(`NVIDIA endpoint HTTP ${r.status}: ${body?.error?.message ?? body?.message ?? "request failed"}`);
  const msg = body.choices?.[0]?.message;
  const content = typeof msg?.content === "string" ? msg.content : null;
  if (!content) {
    const why = body.choices?.[0]?.finish_reason === "length" ? "reasoning used the whole token budget" : "no message content";
    throw new Error(`NVIDIA model ${model} returned no content (${why})`);
  }
  return { content, usage: body.usage ?? null, model, finishReason: body.choices?.[0]?.finish_reason ?? null };
}

/** Pull the first JSON object out of a model reply, tolerating fences or a short preamble. */
export function extractJsonObject(text) {
  const raw = String(text ?? "").trim();
  const unfenced = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  const start = unfenced.indexOf("{");
  if (start < 0) throw new Error("Model reply did not contain a JSON object");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < unfenced.length; i++) {
    const ch = unfenced[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const textObj = unfenced.slice(start, i + 1);
        try {
          return JSON.parse(textObj);
        } catch (e) {
          throw new Error(`Model JSON did not parse: ${e.message}`);
        }
      }
    }
  }
  throw new Error("Model reply ended before the JSON object closed");
}

function cityFactsForPrompt(data) {
  return data.cities.map((c) => {
    const days = c.days.map((d) => `${d.dayName} ${d.date}: high ${d.high}°F, low ${d.low}°F, precipitation ${d.precip}%, ${d.condition}`).join("; ");
    return `- ${c.name} (NWS ${c.office}, ${c.timeZone}, ${c.updatedLabel ?? "updated time unavailable"}): ${days}`;
  });
}

function outlookForPrompt(data) {
  const o = data.outlook;
  if (!o) return "OUTLOOK: unavailable (section must be dropped; do not mention it).";
  if (!o.severe) {
    return `SPC OUTLOOK Day ${o.day}: no severe risk (highest category: ${o.label === "TSTM" ? "General Thunderstorms" : o.category ?? "none"}). Do not invent a risk area, timing or category.`;
  }
  return [
    `SPC OUTLOOK: SPC Day ${o.day} Convective Outlook (issued ${o.issued}, valid ${o.valid} to ${o.expires}).`,
    `- Highest severe category: ${o.category} (${o.name ?? o.label}).`,
    `- Area exactly as SPC wrote it: ${o.riskAreaExact} (spoken form: ${o.riskArea}).`,
    `- Timing from SPC discussion: ${o.timing}.`,
    `- SPC summary: ${o.summary}`,
    `- SPC headline: ${o.headline}`,
    ...(o.detailText ? [`- SPC discussion details: ${o.detailText}`] : []),
    `- Cheif required for severe section? ${o.cheifRequired ? "yes" : "no"}.`,
  ].join("\n");
}

export function meteorologistPrompt(data) {
  const lines = [
    `FORECAST DATE: ${data.dateLong} (${data.date}).`,
    `DATA GATHERED: ${data.generatedAt}.`,
    "",
    outlookForPrompt(data),
    "",
    "NWS CITY FORECASTS (each day is in that city's own local time zone):",
    ...cityFactsForPrompt(data),
    "",
    "BIG-PICTURE EVIDENCE — verbatim NWS Area Forecast Discussion (AFD) sentences:",
    ...data.candidates.map((c) => `[${c.id}] (NWS ${c.office} AFD) ${c.quote}`),
    "",
    data.dropped?.length ? `DROPPED SECTIONS/SOURCES FROM DATA STEP:\n${data.dropped.map((d) => `- ${d.section}${d.scope ? ` (${d.scope})` : ""}: ${d.reason}`).join("\n")}` : "DROPPED SECTIONS/SOURCES FROM DATA STEP: none",
  ];
  return lines.join("\n");
}

export const METEOROLOGIST_TASK = `
You are producing the structured briefing for a pre-recorded Derecho forecast video. You have no tools in this task: every fact is in the user message. Use only those facts.
Return ONLY one JSON object with exactly these string keys:
{
  "headline": "...",
  "outlook": "...",
  "bigPicture": "...",
  "wrap": "..."
}
Rules:
- headline: one spoken sentence of 22-30 words naming the day/date and the single most important weather story. Use only facts/places/numbers in the evidence.
- outlook: 80-110 words, three or four spoken sentences. For a severe risk, name SPC Day (for example "Day 2"), the exact SPC category (for example "Marginal Risk"), the area and the timing from SPC's text. Expand with two or three details that actually appear in the SPC discussion details (for example the upper trough, the coastal low, where thunderstorm potential is greatest, and the possible hazards). End by making clear this is a forecast outlook of risk. For no severe risk, say so in one or two sentences (15-40 words). No new numbers or places. Do not use the words warning, watch, advisory or alert.
- bigPicture: 105-135 words, four to six spoken sentences covering fronts, systems and precipitation types, assembled only from the verbatim AFD evidence. Keep the weather terms accurate (for example "wintry mix", "rain and snow mix", "wet snow"). You may paraphrase the evidence but do not add any number, time, place, warning, or detail that is not in the evidence. Prefer a national flow over quoting every office; include the Southeast system, the Texas/Oklahoma front, and the northern rain/snow mix.
- wrap: 25-35 words, two spoken sentences: the one thing to watch next and an invitation to subscribe to Derecho for free, live weather coverage. No new numbers or places.
- Do not mention Cheif. Do not use markdown, emojis, hashtags or stage directions.
- Every number (including temperatures and percentages), risk category, place name and time in these strings must already appear in the evidence above. If a value is not present, leave it out.
- Keep each string natural spoken English for Gale (calm, clear, about 170 words a minute). Put the numeric values in the format shown in the city facts (e.g. 58°F, 0%) so they can be traced.
`.trim();

export async function runMeteorologist(data, opts = {}) {
  const { feedback, ...callOpts } = opts;
  let user = meteorologistPrompt(data);
  if (feedback) user += `\n\nYOUR PREVIOUS ATTEMPT WAS REJECTED BY THE TRACE VALIDATOR. Fix every issue and return the complete JSON again:\n${feedback}`;
  const res = await callNvidia({
    model: NVIDIA_MODELS.meteorologist,
    system: `${METEOROLOGIST_INSTRUCTIONS}\n\n---\nPRE-RECORDED FORECAST BRIEF TASK\n${METEOROLOGIST_TASK}`,
    user,
    maxTokens: 16384,
    temperature: 0.2,
    thinking: true,
    timeoutMs: 240000,
    ...callOpts,
  });
  const json = extractJsonObject(res.content);
  return { json, raw: res.content, usage: res.usage, model: res.model };
}

export function presenterPrompt(data, brief, allowedPlaces = []) {
  const cities = data.cities.map((c) => {
    const days = c.days.map((d) => `${d.dayName} (${d.date}): high ${d.high}°F, low ${d.low}°F, precipitation chance ${d.precip}%, condition "${d.condition}"`).join("; ");
    return `- ${c.name} (say "${c.city}, ${c.stateName}"): ${days}`;
  });
  const lines = [
    `FORECAST DATE: ${data.dateLong} (${data.date}).`,
    "",
    "METEOROLOGIST BRIEF (written from the fetched NWS/SPC data):",
    `HEADLINE: ${brief.headline}`,
    `SEVERE OUTLOOK: ${brief.outlook}`,
    `BIG PICTURE: ${brief.bigPicture}`,
    `WRAP: ${brief.wrap}`,
    "",
    "STRUCTURED CITY FORECAST FACTS (use every value for every day):",
    ...cities,
    "",
    "SPC OUTLOOK FACTS:",
    ...(data.outlook
      ? [
          `- Day ${data.outlook.day}; highest severe category: ${data.outlook.severe ? data.outlook.category : data.outlook.label === "TSTM" ? "General Thunderstorms (no severe risk)" : "no severe risk"}.`,
          ...(data.outlook.severe ? [`- Area: ${data.outlook.riskArea}.`, `- Timing: ${data.outlook.timing}.`, `- Summary: ${data.outlook.summary}`, ...(data.outlook.detailText ? [`- SPC discussion details: ${data.outlook.detailText}`] : [])] : []),
        ]
      : ["- unavailable; omit the severe outlook section"]),
    "",
    `ALLOWED PLACE NAMES (do not write any other place name): ${allowedPlaces.join(", ")}.`,
    `CHEIF NEEDED: ${data.outlook?.cheifRequired ? "yes — only the severe_outlook section is spoken by Cheif; all other sections Gale" : "no — every line is Gale; never mention Cheif"}.`,
  ];
  return lines.join("\n");
}

export const PRESENTER_TASK = `
You are writing the complete spoken script for a pre-recorded Derecho forecast video from the brief and structured facts in the user message. You have no tools. Do not research. Write only what the brief supports.
Return ONLY one JSON object:
{
  "lines": [
    { "section": "cold_open" | "severe_outlook" | "big_picture" | "city_forecasts" | "wrap", "speaker": "Gale" | "Cheif", "text": "..." }
  ]
}
Required sections, in this order, all present:
1. cold_open — 1–2 lines, about 20–28 words total. Lead with the brief's headline. Name the forecast day and date naturally ("Sunday, December 27th"). Speaker Gale.
2. severe_outlook — unless the section is unavailable/dropped: about 85–115 words, split across 2–4 lines. Use the brief's outlook plus the SPC facts and SPC discussion details. Name SPC Day 2 and the exact category, risk area and timing; add only details that appear in the SPC discussion details above (upper trough, coastal low, where storms could occur, possible hazards). Present it as a forecast outlook of risk and do not mention warnings or alerts. Speaker is Gale when CHEIF NEEDED is no; if yes, Cheif gives the severe part here.
3. big_picture — about 100–125 words. Use the brief's big picture and stay within its facts. Cover fronts, systems and precipitation types. Speaker Gale.
4. city_forecasts — one or more lines per city, in the exact city order given, each line under 45 words. Do not put two cities in the same line. For EACH city, say the city name, then for each of its three days give the day name, high, low, precipitation chance and exact condition. Write every precipitation chance as a number with the % symbol, including 0% (never write "percent" and never omit a 0% chance). Follow this shape closely: "Dallas, Texas: Sunday sunny, high 58°F, low 34°F, 0% chance of precipitation. Monday sunny, high 60°F, low 36°F, 0% chance of precipitation. Tuesday partly sunny, high 59°F, low 39°F, 0% chance of precipitation." Use the exact numbers and condition wording from the structured city facts. Every city and all three days must be covered. Speaker Gale.
5. wrap — about 25–40 words. Use the brief's wrap: the one thing to watch and an invitation to subscribe to Derecho for free, live weather coverage. Speaker Gale.
Rules:
- Every spoken line must use only the facts in this message. Never invent or round a temperature, percentage, risk category, place, time, warning or forecast condition.
- Write temperatures like 58°F and precipitation chances like 0% exactly as in the facts. Do not use number words (one, two, three, ...) for data values.
- Use ONLY place names from the ALLOWED PLACE NAMES list (plus the day names Sunday, Monday, Tuesday and the word Derecho/SPC/NWS). Do not add a state, region, city or country that is not in that list.
- Do not mention warnings, watches, advisories or alerts. Keep the severe section an outlook of forecast risk.
- Each line is spoken aloud: no markdown, bullets, emojis, hashtags, brackets, stage directions or speaker prefixes inside "text".
- Keep each line under 45 words (about 25–35 words is ideal). Split every long section into multiple lines of one or two sentences; never put a whole 100-word paragraph in one line.
- "speaker" must be "Gale" except for severe_outlook when CHEIF NEEDED is yes.
- Do not add a line for dropped sections.
`.trim();

export async function runPresenter(data, brief, allowedPlaces, opts = {}) {
  const { feedback, ...callOpts } = opts;
  let user = presenterPrompt(data, brief, allowedPlaces);
  if (feedback) user += `\n\nYOUR PREVIOUS ATTEMPT WAS REJECTED BY THE VALIDATOR. Fix every issue and return the complete JSON again:\n${feedback}`;
  const res = await callNvidia({
    model: NVIDIA_MODELS.presenter,
    system: `${PRESENTER_INSTRUCTIONS}\n\n---\nPRE-RECORDED FORECAST SCRIPT TASK\n${PRESENTER_TASK}`,
    user,
    maxTokens: 8192,
    temperature: 0.2,
    ...callOpts,
  });
  const json = extractJsonObject(res.content);
  return { json, raw: res.content, usage: res.usage, model: res.model };
}
