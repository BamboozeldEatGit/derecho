// Deterministic visual timeline and script checks for the pre-recorded
// forecast. Pure ESM (no network, no filesystem) so tests and the CLI share
// the same scheduling rules:
//   - every line is re-checked by the live voice guard and number/place trace
//   - scheduled speech intervals never overlap
//   - visual changes happen at least every 30 s, map moves are at most one
//     every 6 s and hold for at least 4 s
//   - the video is a fixed 30 fps timeline (integer frame boundaries)

import { guardLine } from "../voice/guard.mjs";
import { validateTextTrace } from "./trace.mjs";

export const FORECAST_FPS = 30;
export const FORECAST_WIDTH = 1920;
export const FORECAST_HEIGHT = 1080;
export const FRAME_MS = 1000 / FORECAST_FPS;

export const PREROLL_FRAMES = 12; // 0.4 s title before the first word
export const GAP_SAME_FRAMES = 9; // 0.3 s between lines in one section
export const GAP_SECTION_FRAMES = 27; // 0.9 s at section changes
export const TAIL_FRAMES = 54; // 1.8 s hold after the sign-off
export const MAX_VISUAL_SHOT_MS = 30_000;

const SECTION_TITLES = {
  cold_open: "Cold open",
  severe_outlook: "Severe outlook",
  big_picture: "Big picture",
  city_forecasts: "City forecasts",
  wrap: "Wrap / sign-off",
};

const HEADING_TO_SECTION = {
  "Cold open": "cold_open",
  "Severe outlook": "severe_outlook",
  "Big picture": "big_picture",
  "City forecasts": "city_forecasts",
  "Wrap / sign-off": "wrap",
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Parse the ## Script headings and **Speaker:** lines from script.md. */
export function parseScriptMarkdown(markdown) {
  const lines = [];
  let section = null;
  let inScript = false;
  for (const raw of String(markdown ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "## Script") {
      inScript = true;
      section = null;
      continue;
    }
    if (line.startsWith("## ")) {
      inScript = false;
      continue;
    }
    if (!inScript) continue;
    if (line.startsWith("### ")) {
      section = HEADING_TO_SECTION[line.slice(4).trim()] ?? null;
      continue;
    }
    const m = line.match(/^\*\*([^*:]+):\*\*\s+(.+)$/);
    if (m && section) lines.push({ section, speaker: m[1].trim(), text: m[2].trim() });
  }
  return lines;
}

/** Rebuild the trace data shape from committed sources.json + brief.json. */
export function traceDataFromSources({ sources, brief = null }) {
  const numberTokens = new Set();
  for (const n of sources?.numbers ?? []) {
    for (const t of n.tokens ?? []) numberTokens.add(String(t));
  }
  return {
    date: sources?.forecastDate ?? null,
    generatedAt: sources?.scriptGeneratedAt ?? null,
    factRegistry: {
      numbers: sources?.numbers ?? [],
      numberTokens: [...numberTokens],
      places: sources?.places ?? [],
      conditions: sources?.conditions ?? [],
      categories: sources?.categories ?? [],
      times: sources?.times ?? [],
    },
    candidates: Array.isArray(brief?.evidence) ? brief.evidence : [],
    afds: [],
    outlook: sources?.outlook
      ? {
          ...sources.outlook,
          detailText: brief?.outlook?.detailText ?? "",
          cheifRequired: !!brief?.cheifRequired,
        }
      : null,
    dropped: sources?.dropped ?? [],
  };
}

/** Context strings for the live voice guard, rebuilt from sources + brief. */
export function buildGuardContextFromSources({ sources, renderData = null, brief = null }) {
  const chunks = [];
  for (const city of renderData?.cities ?? []) {
    chunks.push(`${city.name} (${city.city}, ${city.stateName}). NWS office ${city.office ?? ""}.`);
    for (const d of city.days ?? []) {
      chunks.push(`${city.name} ${d.dateShort ?? d.dayName ?? ""} ${d.dayName ?? ""}: high ${d.high}\u00b0F, low ${d.low}\u00b0F, precipitation chance ${d.precip}%, ${d.condition}.`);
    }
  }
  for (const p of sources?.places ?? []) {
    if (p.names?.length) chunks.push(p.names.join(", "));
    if (p.source?.quote) chunks.push(p.source.quote);
  }
  if (sources?.outlook) {
    for (const v of [sources.outlook.summary, sources.outlook.headline, sources.outlook.riskAreaExact, sources.outlook.riskArea, sources.outlook.timing]) {
      if (v) chunks.push(v);
    }
  }
  for (const c of sources?.conditions ?? []) if (c.value) chunks.push(c.value);
  for (const e of brief?.evidence ?? []) if (e.quote) chunks.push(e.quote);
  if (brief?.outlook?.detailText) chunks.push(brief.outlook.detailText);
  return [...new Set(chunks.filter(Boolean))];
}

/**
 * Run the voice guard AND the number/place trace on every line. Never
 * silently accepts an invented value: any block/error is returned and the
 * caller must stop before synthesizing audio.
 */
export function checkScriptLines({ lines, sources, renderData = null, brief = null, guardContext = null, nowMs = Date.now() }) {
  const data = traceDataFromSources({ sources, brief });
  const context =
    Array.isArray(guardContext) && guardContext.length
      ? guardContext
      : Array.isArray(renderData?.guardContext) && renderData.guardContext.length
        ? renderData.guardContext
        : buildGuardContextFromSources({ sources, renderData, brief });
  const errors = [];
  const results = [];
  if (!Array.isArray(lines) || !lines.length) {
    return { ok: false, errors: ["script has no lines"], results: [], context };
  }
  lines.forEach((line, i) => {
    const tag = `line ${i + 1}`;
    const trace = validateTextTrace(line.text, data, { label: tag });
    const guard = guardLine({
      text: line.text,
      speaker: String(line.speaker ?? "Gale").toLowerCase(),
      context,
      nowMs,
    });
    if (!trace.ok) errors.push(...trace.errors);
    if (!guard.ok) for (const b of guard.blocks) errors.push(`${tag}: guard blocked (${b.rule}): ${b.detail}`);
    results.push({ index: i + 1, trace, guard });
  });
  return { ok: errors.length === 0, errors, results, context };
}

function balancedPartition(ids, starts, ends, n) {
  const count = Math.max(1, Math.min(ids.length, n));
  if (count === 1) return [ids];
  const totalStart = starts[ids[0]];
  const totalEnd = ends[ids[ids.length - 1]];
  const total = Math.max(1, totalEnd - totalStart);
  const cuts = [];
  for (let k = 1; k < count; k++) {
    const target = totalStart + (total * k) / count;
    let best = null;
    let bestDist = Infinity;
    const minIndex = (cuts[cuts.length - 1] ?? 0) + 1;
    for (let i = minIndex; i <= ids.length - (count - k); i++) {
      const dist = Math.abs(starts[ids[i]] - target);
      if (dist < bestDist) {
        best = i;
        bestDist = dist;
      }
    }
    if (best != null) cuts.push(best);
  }
  const uniqueCuts = [...new Set(cuts)].sort((a, b) => a - b);
  const chunks = [];
  let from = 0;
  for (const cut of uniqueCuts) {
    if (cut > from) chunks.push(ids.slice(from, cut));
    from = cut;
  }
  if (from < ids.length) chunks.push(ids.slice(from));
  return chunks;
}

function splitBySpan(ids, starts, ends, maxSpanMs = MAX_VISUAL_SHOT_MS) {
  const chunks = [];
  let cur = [];
  for (const id of ids) {
    if (cur.length) {
      const span = ends[id] - starts[cur[0]];
      if (span > maxSpanMs) {
        chunks.push(cur);
        cur = [];
      }
    }
    cur.push(id);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/**
 * Decide the visual group for each line. Returned groups are in script order;
 * every line belongs to exactly one group.
 */
export function planVisualGroups({ lines, lineStartMs, lineEndMs, renderData, radar = null }) {
  const groups = [];
  const droppedVisuals = [];
  const bySection = (section) => lines.map((l, i) => (l.section === section ? i : -1)).filter((i) => i >= 0);
  const spanOf = (ids) => (ids.length ? lineEndMs[ids[ids.length - 1]] - lineStartMs[ids[0]] : 0);

  const cold = bySection("cold_open");
  if (cold.length) groups.push({ kind: "title-card", lineIndexes: cold, mapKind: null, mapKey: null, focus: null, cityId: null });

  const severe = bySection("severe_outlook");
  if (severe.length) {
    const n = Math.max(1, Math.min(severe.length, Math.ceil(spanOf(severe) / MAX_VISUAL_SHOT_MS)));
    const parts = balancedPartition(severe, lineStartMs, lineEndMs, n);
    parts.forEach((ids, idx) => {
      const focus = idx === 0 ? null : "risk";
      groups.push({
        kind: "outlook",
        lineIndexes: ids,
        focus,
        mapKind: "outlook",
        mapKey: focus ? "outlook:risk" : "outlook:conus",
        cityId: null,
      });
    });
  }

  const big = bySection("big_picture");
  if (big.length) {
    const radarOk = !!radar?.ok;
    if (!radarOk) {
      droppedVisuals.push({
        section: "big_picture",
        scope: "radar",
        reason: radar?.error ? `NOAA MRMS unavailable at render time: ${radar.error}` : "NOAA MRMS unavailable at render time",
      });
    }
    const span = spanOf(big);
    let count;
    let states;
    if (radarOk) {
      count = span >= 32_000 ? 3 : span >= 16_000 ? 2 : 1;
      states = ["radar-wide", "split-view", "quiet"].slice(0, Math.max(1, Math.min(count, big.length)));
    } else {
      count = span > MAX_VISUAL_SHOT_MS ? 2 : 1;
      states = Array.from({ length: Math.min(count, big.length) }, () => "big-picture-fallback");
    }
    const parts = balancedPartition(big, lineStartMs, lineEndMs, states.length);
    parts.forEach((ids, idx) => {
      const kind = states[Math.min(idx, states.length - 1)] ?? states[states.length - 1];
      const hasRadar = kind !== "big-picture-fallback";
      groups.push({
        kind,
        lineIndexes: ids,
        focus: null,
        mapKind: hasRadar ? "radar" : null,
        mapKey: hasRadar ? "radar:conus" : null,
        cityId: null,
      });
    });
  }

  const cityLines = bySection("city_forecasts");
  if (cityLines.length) {
    const cities = renderData?.cities ?? [];
    let current = null;
    for (const idx of cityLines) {
      const text = lines[idx].text;
      const hit = cities.find((c) => new RegExp(`^\\s*${escapeRegExp(c.city)}\\b`, "i").test(text));
      if (hit && (!current || current.cityId !== hit.id)) {
        current = { kind: "city-card", lineIndexes: [idx], focus: null, mapKind: null, mapKey: null, cityId: hit.id };
        groups.push(current);
      } else if (current) {
        current.lineIndexes.push(idx);
      } else {
        current = { kind: "city-card", lineIndexes: [idx], focus: null, mapKind: null, mapKey: null, cityId: cities[0]?.id ?? null };
        groups.push(current);
      }
    }
    // If each line starts with a city name (the usual script shape), the
    // loop above creates one group per city. If one city's block is unusually
    // long, split it on line boundaries to keep visual shots <= 30 s.
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      if (g.kind !== "city-card" || g.lineIndexes.length < 2) continue;
      if (spanOf(g.lineIndexes) <= MAX_VISUAL_SHOT_MS) continue;
      const chunks = splitBySpan(g.lineIndexes, lineStartMs, lineEndMs);
      groups.splice(i, 1, ...chunks.map((ids) => ({ ...g, lineIndexes: ids })));
    }
  }

  const wrap = bySection("wrap");
  if (wrap.length) {
    for (const ids of splitBySpan(wrap, lineStartMs, lineEndMs)) {
      groups.push({ kind: "end-card", lineIndexes: ids, focus: null, mapKind: null, mapKey: null, cityId: null });
    }
  }

  // Any unknown section (future script) gets a safe title card rather than
  // silently disappearing from the timeline.
  const accounted = new Set(groups.flatMap((g) => g.lineIndexes));
  const leftovers = lines.map((_, i) => i).filter((i) => !accounted.has(i));
  if (leftovers.length) groups.push({ kind: "title-card", lineIndexes: leftovers, focus: null, mapKind: null, mapKey: null, cityId: null });

  groups.sort((a, b) => a.lineIndexes[0] - b.lineIndexes[0]);

  // Keep every shot at or below 30 s including the short pause before the
  // next section. A shot's real duration runs until the next shot's first
  // line, so a two-line group that "looks" 29 s can still occupy 30.2 s.
  let splitSomething = true;
  while (splitSomething) {
    splitSomething = false;
    groups.sort((a, b) => a.lineIndexes[0] - b.lineIndexes[0]);
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.lineIndexes.length < 2) continue;
      const start = lineStartMs[g.lineIndexes[0]];
      const end = i + 1 < groups.length
        ? lineStartMs[groups[i + 1].lineIndexes[0]]
        : lineEndMs[g.lineIndexes[g.lineIndexes.length - 1]] + TAIL_FRAMES * FRAME_MS;
      if (end - start <= MAX_VISUAL_SHOT_MS + 1e-6) continue;
      let cut = 1;
      for (let k = 1; k < g.lineIndexes.length; k++) {
        if (lineStartMs[g.lineIndexes[k]] - start <= MAX_VISUAL_SHOT_MS + 1e-6) cut = k;
        else break;
      }
      const first = { ...g, lineIndexes: g.lineIndexes.slice(0, cut) };
      const second = { ...g, lineIndexes: g.lineIndexes.slice(cut) };
      if (g.kind === "outlook" && second.focus == null) {
        second.focus = "risk";
        second.mapKey = "outlook:risk";
      }
      groups.splice(i, 1, first, second);
      splitSomething = true;
      break;
    }
  }
  return { groups, droppedVisuals };
}

/**
 * Build the complete frame-accurate timeline from validated lines and their
 * measured WAV durations. `audioDurationsMs[i]` is the exact speech duration.
 */
export function buildTimeline({ lines, renderData = null, radar = null, audioDurationsMs }) {
  if (!Array.isArray(lines) || !lines.length) throw new Error("Cannot build a timeline without script lines");
  if (!Array.isArray(audioDurationsMs) || audioDurationsMs.length !== lines.length) {
    throw new Error("audioDurationsMs must match script lines one-to-one");
  }

  const scheduled = [];
  let cursorFrame = PREROLL_FRAMES;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const durationMs = Number(audioDurationsMs[i]);
    if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error(`Line ${i + 1} has an invalid audio duration`);
    const startFrame = cursorFrame;
    const startMs = (startFrame * 1000) / FORECAST_FPS;
    const endMs = startMs + durationMs;
    const next = lines[i + 1];
    const gapFrames = next ? (next.section === line.section ? GAP_SAME_FRAMES : GAP_SECTION_FRAMES) : 0;
    if (next) cursorFrame = Math.ceil(endMs / FRAME_MS - 1e-9) + gapFrames;
    scheduled.push({
      index: i + 1,
      section: line.section,
      speaker: line.speaker,
      text: line.text,
      startFrame,
      startMs,
      durationMs,
      endMs,
      endsAtFrame: Math.ceil(endMs / FRAME_MS - 1e-9),
    });
  }
  const last = scheduled[scheduled.length - 1];
  const durationFrames = Math.ceil((last.endMs + (TAIL_FRAMES * 1000) / FORECAST_FPS) / FRAME_MS - 1e-9);
  const durationMs = (durationFrames * 1000) / FORECAST_FPS;

  const lineStartMs = scheduled.map((l) => l.startMs);
  const lineEndMs = scheduled.map((l) => l.endMs);
  const { groups, droppedVisuals } = planVisualGroups({ lines: scheduled, lineStartMs, lineEndMs, renderData, radar });

  const shots = groups.map((g, idx) => {
    const next = groups[idx + 1];
    const startFrame = idx === 0 ? 0 : scheduled[g.lineIndexes[0]].startFrame;
    const endFrame = next ? scheduled[next.lineIndexes[0]].startFrame : durationFrames;
    const frames = endFrame - startFrame;
    if (frames <= 0) throw new Error(`Shot ${idx + 1} has no frames`);
    return {
      id: `shot-${String(idx + 1).padStart(3, "0")}`,
      index: idx + 1,
      kind: g.kind,
      cityId: g.cityId ?? null,
      focus: g.focus ?? null,
      mapKind: g.mapKind ?? null,
      mapKey: g.mapKey ?? null,
      lineIndexes: [...g.lineIndexes],
      startFrame,
      endFrame,
      frames,
      startMs: (startFrame * 1000) / FORECAST_FPS,
      endMs: (endFrame * 1000) / FORECAST_FPS,
      durationMs: (frames * 1000) / FORECAST_FPS,
      speaking: g.lineIndexes.length > 0,
      dropRadar: g.kind === "big-picture-fallback" && !!radar,
    };
  });

  for (const shot of shots) {
    for (const idx of shot.lineIndexes) scheduled[idx].shotId = shot.id;
  }

  // Map moves: same map, changed bounds (wide -> risk). A cut to another
  // scene with the same national map is not a map move.
  const mapMoves = [];
  let prevMap = null;
  for (const shot of shots) {
    if (!shot.mapKind) {
      prevMap = null;
      continue;
    }
    if (prevMap && prevMap.mapKind === shot.mapKind && prevMap.mapKey !== shot.mapKey) {
      mapMoves.push({
        atMs: shot.startMs,
        atFrame: shot.startFrame,
        mapKind: shot.mapKind,
        from: prevMap.mapKey,
        to: shot.mapKey,
        holdMs: shot.durationMs,
      });
    }
    prevMap = shot;
  }

  return {
    version: 1,
    fps: FORECAST_FPS,
    width: FORECAST_WIDTH,
    height: FORECAST_HEIGHT,
    date: renderData?.date ?? null,
    durationFrames,
    durationMs,
    durationSeconds: durationFrames / FORECAST_FPS,
    lines: scheduled,
    shots,
    mapMoves,
    radar: radar?.ok
      ? {
          ok: true,
          observed: true,
          sourceUrl: radar.sourceUrl ?? null,
          field: radar.field ?? "idp_validtime",
          validTime: radar.validTime ?? null,
          fetchedAt: radar.fetchedAt ?? null,
          label: radar.label ?? null,
        }
      : {
          ok: false,
          sourceUrl: radar?.sourceUrl ?? null,
          fetchedAt: radar?.fetchedAt ?? null,
          error: radar?.error ?? "NOAA MRMS unavailable at render time",
        },
    droppedVisuals,
    maxShotMs: Math.max(...shots.map((s) => s.durationMs)),
  };
}

export function formatChapterTime(ms) {
  const totalSec = Math.max(0, Math.floor(Number(ms) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Build the plain-text YouTube title/description/chapters file. */
export function buildYoutubeTxt({ renderData, sources, timeline, stillDateLabel = null }) {
  const dateLong = renderData?.dateLong ?? sources?.dateLong ?? timeline?.date ?? "";
  const title = `Derecho Forecast | ${dateLong}`;
  const out = [];
  out.push(title);
  out.push("");
  out.push(`Forecast for ${dateLong}.`);
  if (renderData?.headline) out.push(renderData.headline);
  out.push("");
  out.push("Chapters:");
  const chapterOrder = ["cold_open", "severe_outlook", "big_picture", "city_forecasts", "wrap"];
  let first = true;
  for (const section of chapterOrder) {
    const sectionLines = (timeline?.lines ?? []).filter((l) => l.section === section);
    if (!sectionLines.length) continue;
    const at = first ? 0 : sectionLines[0].startMs;
    out.push(`${formatChapterTime(at)} ${SECTION_TITLES[section] ?? section}`);
    first = false;
  }
  out.push("");
  out.push("Sources and attribution:");
  out.push("NWS point forecasts and Area Forecast Discussions (forecast.weather.gov)");
  const o = sources?.outlook;
  if (o?.sources?.discussionUrl) out.push(`SPC Day ${o.day} Convective Outlook: ${o.sources.discussionUrl}`);
  else if (o?.sources?.geojsonUrl) out.push(`SPC Day ${o.day} Convective Outlook: ${o.sources.geojsonUrl}`);
  out.push("NOAA MRMS base reflectivity (mapservices.weather.noaa.gov)");
  if (timeline?.radar?.ok && timeline.radar.label) out.push(`Radar frame: ${timeline.radar.label} (observed ${timeline.radar.validTime ?? ""})`);
  else out.push("Radar: unavailable at render time (no forecast radar is shown)");
  out.push(`Attribution: ${sources?.attribution ?? "NWS / SPC / NOAA MRMS / US Census Bureau"}`);
  out.push("All numbers, places, categories and timings are traced in sources.json.");
  if (timeline?.droppedVisuals?.length) {
    out.push("");
    out.push("Notes:");
    for (const d of timeline.droppedVisuals) out.push(`- ${d.scope}: ${d.reason}`);
  }
  if (stillDateLabel) out.push(`Render date: ${stillDateLabel}`);
  return `${out.join("\n")}\n`;
}
