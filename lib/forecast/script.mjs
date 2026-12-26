// Orchestrates the pre-recorded forecast: fetch -> Gale meteorologist brief
// -> Gale presenter script -> number/place traceability + live voice guard ->
// script.md / sources.json / render-data.json. Every model result is checked;
// a rejected model reply is retried with feedback and, if it still cannot be
// traced, a deterministic fallback built only from the fetched facts is used.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gatherForecastData } from "./data.mjs";
import { fallbackBigPicture, fallbackBigPictureGeneric } from "./big-picture.mjs";
import { NVIDIA_MODELS, runMeteorologist, runPresenter } from "./agents.mjs";
import {
  allowedPlaceNames,
  buildSourcesJson,
  expectedSections,
  guardScript,
  scriptMarkdown,
  validateScript,
  validateTextTrace,
} from "./trace.mjs";

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9°%]+/g, " ").replace(/\s+/g, " ").trim();

function splitSentences(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function validateBriefShape(brief, data) {
  const errors = [];
  if (!brief || typeof brief !== "object") return ["meteorologist brief is not a JSON object"];
  for (const k of ["headline", "outlook", "bigPicture", "wrap"]) {
    if (typeof brief[k] !== "string" || !brief[k].trim()) errors.push(`meteorologist brief.${k} is missing or empty`);
  }
  if (errors.length) return errors;
  const hw = wordCount(brief.headline);
  if (hw < 17) errors.push(`meteorologist headline is ${hw} words; needs at least 17 (aim for 22-30)`);
  if (hw > 36) errors.push(`meteorologist headline is ${hw} words; max about 30`);
  const ow = wordCount(brief.outlook);
  if (data.outlook?.severe) {
    const min = data.outlook.detailText && data.outlook.detailText.length > 200 ? 80 : 45;
    if (ow < min) errors.push(`meteorologist brief.outlook is ${ow} words; needs at least ${min} words for a 45-second severe section (use the SPC discussion details)`);
    if (ow > 150) errors.push(`meteorologist brief.outlook is ${ow} words; max about 140`);
  } else if (data.outlook && (ow < 8 || ow > 60)) {
    errors.push(`meteorologist brief.outlook is ${ow} words; should be 8-60 words for no severe risk`);
  }
  if (data.candidates?.length) {
    const bw = wordCount(brief.bigPicture);
    if (bw < 95) errors.push(`meteorologist brief.bigPicture is ${bw} words; needs at least 95 words for a 45-second big-picture section`);
    if (bw > 155) errors.push(`meteorologist brief.bigPicture is ${bw} words; max about 145`);
  }
  const ww = wordCount(brief.wrap);
  if (ww < 24) errors.push(`meteorologist brief.wrap is ${ww} words; needs at least 24 words (target 25-35)`);
  if (ww > 45) errors.push(`meteorologist brief.wrap is ${ww} words; max about 40`);
  return errors;
}

function validateBriefContent(brief, data) {
  const errors = [];
  const o = data.outlook;
  const out = norm(brief.outlook);
  if (o) {
    if (!out.includes(norm(`Day ${o.day}`))) errors.push(`brief.outlook should name SPC Day ${o.day}`);
    if (o.severe) {
      if (!out.includes(norm(o.category))) errors.push(`brief.outlook should include the exact category "${o.category}"`);
      if (!out.includes(norm(o.timing))) errors.push(`brief.outlook should include the timing "${o.timing}" from SPC's discussion`);
      const areaNorm = norm(o.riskArea);
      const areaShort = norm("coastal Carolinas");
      if (!out.includes(areaNorm) && !(areaNorm.includes(areaShort) && out.includes(areaShort))) {
        errors.push(`brief.outlook should include the highest risk area "${o.riskArea}"`);
      }
    } else if (!/no severe (?:weather )?risk|does not have a severe risk|no severe threat/i.test(brief.outlook)) {
      errors.push("brief.outlook should say there is no severe risk");
    }
  } else if (out) {
    errors.push("brief.outlook should be empty when the outlook source failed");
  }
  if (data.candidates?.length && !/front|system|trough|low|pressure|rain|snow|shower|precip|mix|dry/i.test(brief.bigPicture)) {
    errors.push("brief.bigPicture should describe a front/system/precipitation type");
  }
  if (!/subscribe/i.test(brief.wrap)) errors.push("brief.wrap should include an invitation to subscribe");
  if (!/derecho/i.test(brief.wrap)) errors.push("brief.wrap should name Derecho");
  return errors;
}

function lowerFirst(s) {
  const t = String(s ?? "").trim();
  if (!t) return t;
  // Keep acronyms and proper nouns intact when the first word starts with two caps.
  if (/^[A-Z]{2}/.test(t)) return t;
  return t.charAt(0).toLowerCase() + t.slice(1);
}

function ensurePeriod(s) {
  const t = String(s ?? "").trim();
  if (!t) return t;
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

function deterministicBrief(data) {
  const o = data.outlook;
  let bp = null;
  if (data.candidates?.length) bp = fallbackBigPicture(data.candidates) ?? fallbackBigPictureGeneric(data.candidates);
  const first = bp ? splitSentences(bp)[0] : null;
  const headline = first ? `${data.dateShort}: ${first}` : `${data.dateShort}: here is your national forecast and your city's next few days.`;
  let outlookLine = "";
  if (o) {
    if (o.severe) {
      const parts = [];
      parts.push(`SPC's Day ${o.day} Convective Outlook places a ${o.category} over ${o.riskArea}, with the threat timed for ${o.timing}.`);
      if (o.summary) parts.push(`SPC's summary says ${ensurePeriod(lowerFirst(o.summary))}`);
      const sents = splitSentences(o.detailText ?? "");
      const upper = sents.find((s) => /upper trough/i.test(s));
      const low = sents.find((s) => /coastal low/i.test(s));
      if (upper && low) {
        const upperClause = lowerFirst(String(upper).replace(/[.!?]+$/, ""));
        parts.push(`SPC's discussion says ${upperClause}, while ${lowerFirst(ensurePeriod(low))}`);
      } else if (upper) {
        parts.push(`SPC's discussion says ${lowerFirst(ensurePeriod(upper))}`);
      }
      const potential = sents.find((s) => /greatest/i.test(s) && /(coastal|thunderstorm|potential)/i.test(s));
      if (potential) parts.push(ensurePeriod(potential.replace(/^This potential/i, "That potential")));
      const hazard = sents.find((s) => /(damaging|tornado|hail)/i.test(s));
      if (hazard) parts.push(ensurePeriod(hazard));
      parts.push("This is a forecast outlook of risk.");
      outlookLine = parts.join(" ");
    } else {
      outlookLine = `SPC's Day ${o.day} Convective Outlook shows no severe risk for this forecast period. There is no severe thunderstorm area highlighted in the outlook.`;
    }
  }
  const watch = o?.severe
    ? `Keep an eye on the coastal Carolinas ${o.timing ?? "for the severe weather risk"} for strong to locally severe storms.`
    : "Keep an eye on the next system in the forecast.";
  const wrap = `${watch} Subscribe to Derecho for free, live weather coverage and the latest updates as the forecast evolves.`;
  return {
    headline,
    outlook: outlookLine,
    bigPicture: bp ?? "",
    wrap,
  };
}

function validateMeteorologistAttempt(brief, data) {
  const errors = [...validateBriefShape(brief, data)];
  if (errors.length) return errors;
  for (const k of ["headline", "outlook", "bigPicture", "wrap"]) {
    if (!brief[k].trim()) continue;
    const tr = validateTextTrace(brief[k], data, { label: `brief.${k}` });
    errors.push(...tr.errors);
  }
  errors.push(...validateBriefContent(brief, data));
  return [...new Set(errors)];
}

function wordCount(s) {
  return String(s).trim().split(/\s+/).filter(Boolean).length;
}

function fallbackScript(data, brief) {
  const lines = [];
  const push = (section, text) => {
    const speaker = section === "severe_outlook" && data.outlook?.cheifRequired ? "Cheif" : "Gale";
    for (const part of splitSentences(text)) {
      if (part) lines.push({ section, speaker, text: part });
    }
  };
  // Cold open.
  push("cold_open", brief.headline);
  // Severe outlook.
  if (data.outlook) push("severe_outlook", brief.outlook);
  // Big picture.
  if (data.candidates?.length && brief.bigPicture) push("big_picture", brief.bigPicture);
  // City forecasts: one city/day per line keeps each spoken line short.
  for (const c of data.cities) {
    c.days.forEach((d, i) => {
      const lead = i === 0 ? `${c.city}, ${c.stateName}` : d.dayName;
      const cond = d.condition.toLowerCase();
      const text = `${lead}: ${i === 0 ? `${d.dayName}, ` : ""}${cond}, high ${d.high}°F, low ${d.low}°F, ${d.precip}% chance of precipitation.`;
      lines.push({ section: "city_forecasts", speaker: "Gale", text });
    });
  }
  // Wrap.
  push("wrap", brief.wrap);
  return lines;
}

function splitSpokenText(text, maxWords = 44) {
  const clean = String(text ?? "")
    .replace(/\s+/g, " ")
    .replace(/\b(\d+(?:\.\d+)?)\s*percent\b/gi, "$1%")
    .trim();
  if (!clean) return [];
  const out = [];
  const sentences = clean.split(/(?<=[.!?])\s+(?=[A-Z0-9"']|$)/).map((s) => s.trim()).filter(Boolean);
  for (const sentence of sentences) {
    if (wordCount(sentence) <= maxWords) { out.push(sentence); continue; }
    const pieces = sentence.split(/(?<=[,;:])\s+/).filter(Boolean);
    const chunks = [];
    let cur = "";
    for (const piece of pieces) {
      if (!cur) { cur = piece; continue; }
      if (wordCount(`${cur} ${piece}`) <= maxWords) cur = `${cur} ${piece}`;
      else { chunks.push(cur); cur = piece; }
    }
    if (cur) chunks.push(cur);
    for (const chunk of chunks) {
      if (wordCount(chunk) <= maxWords) { out.push(chunk); continue; }
      const words = chunk.split(/\s+/);
      for (let i = 0; i < words.length; i += maxWords) out.push(words.slice(i, i + maxWords).join(" "));
    }
  }
  return out;
}

function normalizePresenterLines(rawLines) {
  const lines = [];
  for (const raw of rawLines) {
    const section = typeof raw?.section === "string" ? raw.section.trim() : "";
    const speaker = typeof raw?.speaker === "string" ? raw.speaker.trim() : "";
    const parts = splitSpokenText(raw?.text);
    for (const text of parts) lines.push({ section, speaker, text });
  }
  return lines;
}

function validatePresenterAttempt(json, data) {
  const rawLines = Array.isArray(json?.lines) ? json.lines : null;
  if (!rawLines || !rawLines.length) return { errors: ["presenter JSON must contain a non-empty lines array"], lines: [] };
  const lines = normalizePresenterLines(rawLines);
  const base = validateScript(lines, data);
  const errors = [...base.errors];
  const over = lines.filter((l) => wordCount(l.text) > 50);
  if (over.length) errors.push(`presenter lines too long (over 50 words): ${over.map((l) => l.section).join(", ")}`);
  const guards = guardScript(lines, data);
  for (const g of guards) {
    if (g.ok) continue;
    for (const b of g.blocks ?? []) errors.push(`voice guard line ${g.index}: ${b.rule} - ${b.detail}`);
  }
  return { errors: [...new Set(errors)], lines, guards };
}

function metaFrom(attempt, model, fallback = false, notes = null) {
  return {
    model,
    fallback,
    attempts: attempt,
    ...(notes ? { notes } : {}),
  };
}

/**
 * @param {{ date: string, env?: Record<string,string|undefined>, outDir?: string, log?: (msg: string) => void, agentAttempts?: number, useAgents?: boolean, nowMs?: number }} opts
 */
export async function generateForecastOutputs(opts) {
  const { date, env = process.env, outDir, log = () => {}, agentAttempts = 2, useAgents = true, nowMs = Date.now() } = opts;
  const data = await gatherForecastData({ date, env, nowMs });
  log(`Data gathered: ${data.cities.length} cities, SPC outlook ${data.outlook ? `Day ${data.outlook.day} ${data.outlook.category}` : "unavailable"}, ${data.candidates.length} AFD evidence facts, ${data.dropped.length} dropped item(s).`);

  const validationNotes = [];
  let brief;
  let meteorologistMeta;
  const mErrors = [];
  let mSuccess = null;
  if (useAgents) {
    for (let attempt = 1; attempt <= agentAttempts; attempt++) {
      try {
        const res = await runMeteorologist(data, { env, feedback: mErrors.length ? mErrors.join("\n") : undefined });
        const errors = validateMeteorologistAttempt(res.json, data);
        if (!errors.length) {
          mSuccess = { brief: res.json, attempt, model: res.model };
          break;
        }
        mErrors.push(...errors);
        log(`Meteorologist attempt ${attempt} rejected: ${errors.slice(0, 3).join(" | ")}`);
      } catch (e) {
        mErrors.push(`meteorologist call failed: ${e.message}`);
        log(`Meteorologist attempt ${attempt} failed: ${e.message}`);
      }
    }
  }
  if (mSuccess) {
    brief = {
      headline: mSuccess.brief.headline.trim(),
      outlook: mSuccess.brief.outlook.trim(),
      bigPicture: mSuccess.brief.bigPicture.trim(),
      wrap: mSuccess.brief.wrap.trim(),
    };
    meteorologistMeta = metaFrom(mSuccess.attempt, mSuccess.model);
  } else {
    brief = deterministicBrief(data);
    meteorologistMeta = metaFrom(0, NVIDIA_MODELS.meteorologist, true, mErrors.slice(0, 4));
    validationNotes.push("Meteorologist model unavailable or rejected; deterministic brief built directly from fetched NWS/SPC evidence.");
    const errs = validateMeteorologistAttempt(brief, data);
    if (errs.length) validationNotes.push(`Deterministic brief validation: ${errs.join("; ")}`);
  }

  const allowedPlaces = allowedPlaceNames(data);
  let presenterResult = null;
  let lines = null;
  let presenterMeta;
  const pErrors = [];
  if (useAgents) {
    for (let attempt = 1; attempt <= agentAttempts; attempt++) {
      try {
        const res = await runPresenter(data, brief, allowedPlaces, { env, feedback: pErrors.length ? pErrors.join("\n") : undefined });
        const check = validatePresenterAttempt(res.json, data);
        if (!check.errors.length) {
          presenterResult = { lines: check.lines, attempt, model: res.model, guards: check.guards };
          break;
        }
        pErrors.push(...check.errors);
        log(`Presenter attempt ${attempt} rejected (${check.errors.length} issue(s)): ${check.errors.slice(0, 3).join(" | ")}`);
      } catch (e) {
        pErrors.push(`presenter call failed: ${e.message}`);
        log(`Presenter attempt ${attempt} failed: ${e.message}`);
      }
    }
  }
  if (presenterResult) {
    lines = presenterResult.lines;
    presenterMeta = metaFrom(presenterResult.attempt, presenterResult.model);
  } else {
    lines = fallbackScript(data, brief);
    const base = validateScript(lines, data);
    const guards = guardScript(lines, data);
    const guardErrs = guards.filter((g) => !g.ok).map((g) => `line ${g.index}: ${(g.blocks ?? []).map((b) => `${b.rule} ${b.detail}`).join("; ")}`);
    if (base.errors.length || guardErrs.length) {
      throw new Error(`Deterministic fallback script did not validate: ${[...base.errors, ...guardErrs].join("; ")}`);
    }
    presenterMeta = metaFrom(0, NVIDIA_MODELS.presenter, true, pErrors.slice(0, 4));
    validationNotes.push("Presenter model unavailable or rejected; deterministic script built from the brief and structured facts.");
  }

  // Final belt-and-braces validation before writing deliverables.
  const finalCheck = validateScript(lines, data);
  const finalGuards = guardScript(lines, data);
  const guardFailures = finalGuards.filter((g) => !g.ok);
  if (!finalCheck.ok || guardFailures.length) {
    throw new Error(`Final script validation failed: ${[...finalCheck.errors, ...guardFailures.map((g) => `line ${g.index}: ${(g.blocks ?? []).map((b) => b.detail).join(", ")}`)].join("; ")}`);
  }

  const modelMeta = {
    meteorologist: meteorologistMeta,
    presenter: presenterMeta,
    validationNotes,
  };
  const sources = buildSourcesJson({ data, lines, modelMeta, generatedAt: new Date().toISOString() });
  const markdown = scriptMarkdown({ data, lines, dropped: data.dropped, modelMeta });

  const files = {};
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    const renderData = {
      ...data.renderData,
      headline: brief.headline,
      ...(data.outlook ? { outlookBrief: { ...data.renderData.outlookBrief } } : {}),
      attribution: "NWS / SPC / NOAA MRMS / US Census Bureau",
      // The video renderer re-runs the guard/trace on every line and needs the
      // exact mapping between script lines, cities and render-time visuals.
      lines: lines.map(({ section, speaker, text }) => ({ section, speaker, text })),
      guardContext: data.guardContext ?? [],
      dropped: data.dropped ?? [],
    };
    files.script = path.join(outDir, "script.md");
    files.sources = path.join(outDir, "sources.json");
    files.renderData = path.join(outDir, "render-data.json");
    files.brief = path.join(outDir, "brief.json");
    await writeFile(files.script, markdown, "utf8");
    await writeFile(files.sources, JSON.stringify(sources, null, 2) + "\n", "utf8");
    await writeFile(files.renderData, JSON.stringify(renderData, null, 2) + "\n", "utf8");
    await writeFile(
      files.brief,
      JSON.stringify(
        {
          date: data.date,
          dateLong: data.dateLong,
          generatedAt: data.generatedAt,
          cheifRequired: !!data.outlook?.cheifRequired,
          brief,
          dropped: data.dropped,
          agents: modelMeta,
          allowedPlaces,
          evidence: data.candidates,
          outlook: data.outlook,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }
  return { data, brief, lines, sources, markdown, files, modelMeta, guards: finalGuards };
}
