#!/usr/bin/env node
// Pre-recorded Derecho forecast video.
//
//   npm run forecast:video -- --date 2026-12-28
//   npm run forecast:video -- --date 2026-12-28 --edition east-coast-flooding
//   npm run forecast:video -- --date 2026-12-28 --until script   (data, script, sources only)
//   npm run forecast:video -- --date 2026-12-28 --until stills   (+ voice, timeline, review stills)
//   npm run forecast:video -- --date 2026-12-28 --until thumbnail --reuse  (thumbnail.png + youtube.txt only)
//
// 1. gathers official NWS / SPC / WPC data and registers every value as a fact
// 2. writes the script (Gale forecasts; Cheif only warnings / severe parts)
// 3. proves every line and every drawn number against the facts and the live
//    voice guard - an invented value fails the run before any audio exists
// 4. voices each line with Kokoro, places them on a 30 fps timeline with no
//    overlap and no gap of 400 ms or more, and mixes the official sting
// 5. renders every frame deterministically in headless Chrome (pre-projected
//    SVG maps, no WebGL) and encodes forecast.mp4, thumbnail.png, youtube.txt

import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isIsoDate } from "../lib/forecast/dates.mjs";
import { EDITIONS, gatherShowData } from "../lib/forecast/show/gather.mjs";
import { writeShow } from "../lib/forecast/show/writer.mjs";
import { checkShow } from "../lib/forecast/show/check.mjs";
import { buildPlan, voiceLevels, FRAME_MS, STING } from "../lib/forecast/show/plan.mjs";
import { buildSourcesJson, buildYoutubeTxt, scriptMarkdown } from "../lib/forecast/show/outputs.mjs";
import { encodePcm16Wav, mixScheduledWavs, parsePcm16Wav } from "../lib/forecast/audio.mjs";
import { normalizeForSpeech } from "../lib/voice/normalize.mjs";
import { health as kokoroHealth, synthesize as kokoroSynthesize } from "../lib/voice/kokoro.mjs";
import { kokoroUrl } from "../lib/voice/voices.mjs";
import { trimSilence, capPauses } from "../lib/forecast/show/pauses.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const log = (m) => console.log(`[forecast] ${m}`);

function usage() {
  return [
    "Usage: npm run forecast:video -- --date YYYY-MM-DD [options]",
    "",
    "  --date YYYY-MM-DD        forecast date (required); days are named in each place's own zone",
    "  --edition NAME           national (default) | east-coast-flooding   (alias: --focus)",
    "  --until script|stills|thumbnail|video   stop after the script, the review stills, the thumbnail, or the full video",
    "  --reuse                  reuse the cached source responses and voice clips in the output dir",
    "  --out DIR                output directory (default out/forecast-<date>[-<edition>])",
    "  --workers N              capture browsers in parallel (default 2)",
    "  --sting FILE             the official Derecho sting (default assets/derecho-sting.wav or DERECHO_STING)",
  ].join("\n");
}

function parseArgs(argv) {
  const a = { until: "video", reuse: false, edition: "national", workers: 2 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const take = () => {
      const v = argv[++i];
      if (v == null || v.startsWith("--")) throw new Error(`Missing value for ${k}`);
      return v;
    };
    const [key, inline] = k.includes("=") ? [k.slice(0, k.indexOf("=")), k.slice(k.indexOf("=") + 1)] : [k, null];
    const val = () => inline ?? take();
    if (key === "--help" || key === "-h") a.help = true;
    else if (key === "--reuse") a.reuse = true;
    else if (key === "--date") a.date = val();
    else if (key === "--until") a.until = val();
    else if (key === "--edition" || key === "--focus") a.edition = val();
    else if (key === "--out") a.out = val();
    else if (key === "--workers") a.workers = Number(val());
    else if (key === "--sting") a.sting = val();
    else throw new Error(`Unknown argument: ${k}`);
  }
  return a;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureKokoro() {
  try {
    const h = await kokoroHealth({ timeoutMs: 2500 });
    if (h?.ok) return { child: null, how: `Kokoro service at ${kokoroUrl()}` };
  } catch {
    /* start the local server below */
  }
  const py = [process.env.KOKORO_PYTHON, path.join(ROOT, "voice/kokoro/.venv/bin/python"), path.join(ROOT, "voice/kokoro/.venv/Scripts/python.exe")].filter(Boolean).find((p) => fs.existsSync(p));
  const model = process.env.KOKORO_MODEL || path.join(ROOT, "voice/kokoro/models/kokoro-v1.0.onnx");
  const voices = process.env.KOKORO_VOICES || path.join(ROOT, "voice/kokoro/models/voices-v1.0.bin");
  if (!py || !fs.existsSync(model) || !fs.existsSync(voices)) {
    throw new Error(`Kokoro is not running at ${kokoroUrl()} and no local install was found. Run "npm run kokoro:up", or set KOKORO_PYTHON / KOKORO_MODEL / KOKORO_VOICES.`);
  }
  const port = new URL(kokoroUrl()).port || "8880";
  const child = spawn(py, [path.join(ROOT, "voice/kokoro/server.py")], { cwd: ROOT, env: { ...process.env, KOKORO_HOST: "127.0.0.1", KOKORO_PORT: port, KOKORO_MODEL: model, KOKORO_VOICES: voices }, stdio: "ignore" });
  for (let i = 0; i < 150; i++) {
    if (child.exitCode != null) throw new Error("local Kokoro server exited early");
    try {
      if ((await kokoroHealth({ timeoutMs: 1500 }))?.ok) return { child, how: `local Kokoro (${path.basename(model)})` };
    } catch {
      /* not yet */
    }
    await sleep(600);
  }
  child.kill();
  throw new Error("local Kokoro server did not become ready");
}

async function voiceLines({ lines, cacheDir }) {
  await fsp.mkdir(cacheDir, { recursive: true });
  const clips = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const { spoken } = normalizeForSpeech(l.text);
    const key = createHash("sha1").update(`${l.speaker}\n${spoken}`).digest("hex");
    const file = path.join(cacheDir, `${key}.wav`);
    let wav;
    if (fs.existsSync(file)) wav = await fsp.readFile(file);
    else {
      log(`voice ${i + 1}/${lines.length} (${l.speaker})`);
      const r = await kokoroSynthesize({ speaker: l.speaker, text: spoken, env: process.env });
      wav = r.audio;
      await fsp.writeFile(file, wav);
    }
    const p = parsePcm16Wav(wav);
    const pcm = capPauses(trimSilence(p.pcm, p.sampleRate), p.sampleRate);
    const trimmed = encodePcm16Wav(pcm, p.sampleRate);
    clips.push({ wav: trimmed, sampleRate: p.sampleRate, samples: new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2), durationMs: (pcm.length / 2 / p.sampleRate) * 1000, spoken });
  }
  return clips;
}

function stingPath(arg) {
  const c = [arg, process.env.DERECHO_STING, path.join(ROOT, "assets/derecho-sting.wav")].filter(Boolean);
  const f = c.find((p) => fs.existsSync(p));
  if (!f) throw new Error(`Official sting not found (tried ${c.join(", ")}). Pass --sting or set DERECHO_STING.`);
  return f;
}

function probeDuration(file) {
  return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" }).trim());
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[forecast] ${e.message}\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) return console.log(usage());
  if (!args.date || !isIsoDate(args.date)) {
    console.error(`[forecast] Missing or invalid --date (YYYY-MM-DD).\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  if (!EDITIONS[args.edition]) {
    console.error(`[forecast] Unknown edition "${args.edition}" (national | east-coast-flooding).`);
    process.exitCode = 2;
    return;
  }
  if (!["script", "stills", "thumbnail", "video"].includes(args.until)) {
    console.error(`[forecast] Unknown --until "${args.until}".`);
    process.exitCode = 2;
    return;
  }
  const outDir = path.resolve(ROOT, args.out ?? path.join("out", `forecast-${args.date}${args.edition === "national" ? "" : `-${args.edition}`}`));
  await fsp.mkdir(outDir, { recursive: true });
  const cacheDir = path.join(outDir, "cache");
  if (!args.reuse) await fsp.rm(cacheDir, { recursive: true, force: true });

  // 1-3: data, script, proof.
  const data = await gatherShowData({ date: args.date, edition: args.edition, cacheDir, log });
  log(`data: ${data.cities.length} cities, highs ${data.highs?.length ?? (args.edition === "national" ? "dropped" : "n/a")}, SPC ${data.outlook ? `Day ${data.outlook.day} ${data.outlook.top?.label2 ?? "no categories"}` : "dropped"}, WPC ${data.wpc ? "ok" : "dropped"}, ERO ${data.ero?.top ?? "dropped"}, alerts ${data.alerts?.items.length ?? "dropped"}`);
  for (const d of data.dropped) log(`dropped ${d.section}${d.scope ? ` (${d.scope})` : ""}: ${d.reason}`);
  if (!data.cities.length && !data.highs && !data.outlook && !data.wpc && !data.alerts?.items?.length) {
    throw new Error("every source failed; there is nothing true to say, so no video was made");
  }
  const segments = writeShow(data);
  const proof = checkShow(segments, data.registry, { nowMs: Date.now() });
  if (!proof.ok) throw new Error(`script failed the trace / voice guard (no audio was made):\n${proof.errors.map((e) => `  - ${e}`).join("\n")}`);
  log(`trace + voice guard: ${proof.lines}/${proof.lines} lines passed, every drawn number registered`);
  const lines = segments.flatMap((s) => s.lines.map((l) => ({ ...l, section: s.id })));
  await fsp.writeFile(path.join(outDir, "script.md"), scriptMarkdown({ data, segments }));
  await fsp.writeFile(path.join(outDir, "sources.json"), JSON.stringify(buildSourcesJson({ data, segments }), null, 2) + "\n");
  if (args.until === "script") return log(`script outputs in ${path.relative(ROOT, outDir)}`);

  // 4: voice + timeline.
  const kokoro = await ensureKokoro();
  log(`voice: ${kokoro.how} (Gale am_puck, Cheif am_michael)`);
  let clips;
  try {
    clips = await voiceLines({ lines, cacheDir: path.join(outDir, "voice-cache") });
  } finally {
    kokoro.child?.kill();
  }
  const plan = buildPlan({ segments, durationsMs: clips.map((c) => c.durationMs), data });
  plan.voice = { engine: "kokoro", how: kokoro.how };
  const voice = mixScheduledWavs({ clips: clips.map((c, i) => ({ wav: c.wav, startMs: plan.lines[i].startMs })), totalDurationMs: plan.durationMs });
  const voiceWav = path.join(outDir, "voice-track.wav");
  await fsp.writeFile(voiceWav, voice.wav);
  const levels = voiceLevels({ plan, clips });
  await fsp.writeFile(path.join(outDir, "timeline.json"), JSON.stringify({ ...plan, basemap: undefined, segments: plan.segments.map((s) => ({ id: s.id, title: s.title, startMs: s.startMs, endMs: s.endMs, speakers: s.speakers })) }, null, 2));
  log(`timeline: ${(plan.durationMs / 1000).toFixed(1)} s, ${plan.lines.length} lines, ${plan.durationFrames} frames`);

  const { stagePage, serveDir, renderStills, renderVideo, muxFinal, renderThumbnail } = await import("../lib/forecast/show/render.mjs");
  const pageDir = await stagePage({ dir: path.join(outDir, "page"), plan, levels });
  const { server, url } = await serveDir(pageDir);
  try {
    // Review stills: every 10 s and at every segment change.
    const marks = [];
    for (let t = 0; t < plan.durationMs; t += 10_000) marks.push({ t, name: `t${String(Math.round(t / 1000)).padStart(3, "0")}` });
    for (const s of plan.segments) marks.push({ t: s.startMs + 1600, name: `seg-${s.id}` });
    for (const t of [1000, 2600, 3400, 4600]) marks.push({ t, name: `intro-${t}` });
    for (const l of plan.lines) if (l.city || l.alert) marks.push({ t: l.startMs + 900, name: `line-${String(l.index).padStart(2, "0")}` });
    const frames = marks.map((m) => ({ frame: Math.min(plan.durationFrames - 1, Math.round(m.t / FRAME_MS)), name: m.name }));
    const thumbFrames = [{ frame: -1, name: "thumbnail-1080" }];
    void thumbFrames;
    if (args.until === "thumbnail") {
      // Thumbnail and youtube.txt only (the video in outDir is left as it is).
      await fsp.writeFile(path.join(outDir, "youtube.txt"), buildYoutubeTxt({ data, plan, segments }));
      return await makeThumbnail({ url, pageDir, plan, data, outDir, renderThumbnail });
    }
    if (args.until === "stills") {
      const files = await renderStills({ url, frames, outDir: path.join(outDir, "stills") });
      return log(`${files.length} review stills in ${path.relative(ROOT, path.join(outDir, "stills"))}`);
    }
    // 5: capture + encode.
    const silent = await renderVideo({ url, totalFrames: plan.durationFrames, outDir: path.join(outDir, "capture"), workers: args.workers, log });
    const out = path.join(outDir, "forecast.mp4");
    muxFinal({ silent, voiceWav, stingWav: stingPath(args.sting), outFile: out, durationSec: plan.durationMs / 1000 });
    const dur = probeDuration(out);
    if (Math.abs(dur - plan.durationMs / 1000) > 0.25) throw new Error(`encoded duration ${dur.toFixed(2)} s does not match the timeline ${(plan.durationMs / 1000).toFixed(2)} s`);
    await makeThumbnail({ url, pageDir, plan, data, outDir, renderThumbnail });
    await fsp.writeFile(path.join(outDir, "youtube.txt"), buildYoutubeTxt({ data, plan, segments }));
    log(`video ready: ${path.relative(ROOT, out)} (${dur.toFixed(1)} s, 1920x1080, 30 fps)`);
  } finally {
    server.close();
  }
}

/** The standard thumbnail: top alert of the story by NWS priority, map from the video. */
async function makeThumbnail({ url, pageDir, plan, data, outDir, renderThumbnail }) {
  const { topAlert } = await import("../lib/forecast/show/thumbnail.mjs");
  const head = plan.segments.find((s) => s.visual.type === "headline");
  const topEvent = topAlert((head?.visual.alertLayers ?? []).map((a) => a.event));
  const { spec } = await renderThumbnail({ url, pageDir, plan, data, topEvent, outFile: path.join(outDir, "thumbnail.png") });
  log(`thumbnail: ${spec.headline.join(" / ")} · ${spec.sub.join(" / ")} on ${spec.topEvent ?? "forest"} (${spec.bg}, text contrast ${spec.contrast}:1), legend ${spec.legend.map((l) => l.event).join(", ") || "none"}`);
}

main().catch((e) => {
  console.error(`[forecast] FAILED: ${e?.stack ?? e}`);
  process.exitCode = 1;
});

void STING;
