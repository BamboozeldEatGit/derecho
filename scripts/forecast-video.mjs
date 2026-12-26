#!/usr/bin/env node
// Pre-recorded Derecho forecast video generator.
//
//   npm run forecast:video -- --date 2026-12-27
//   npm run forecast:video -- --date 2026-12-27 --until script
//   npm run forecast:video -- --date 2026-12-27 --until stills
//
// Default (--until video):
//   1. fetches the forecast data, Gale meteorologist brief and Gale presenter
//      script, writes script.md, sources.json, render-data.json, brief.json
//   2. re-runs the live voice guard and number/place trace on every line
//   3. synthesizes each line with Kokoro (Gale am_puck; Cheif only when the
//      outlook requires it), places them on a non-overlapping fixed 30 fps
//      timeline, and mixes one continuous voice track
//   4. fetches the latest real observed MRMS frame at render time and records
//      its valid time (never a forecast radar frame)
//   5. captures every visual shot at 1920x1080 with headless Chrome + GPU,
//      renders a 1280x720 thumbnail, encodes forecast.mp4 with ffmpeg (plus an
//      optional assets/ music bed at -24 dB) and writes youtube.txt
//
// --until stills keeps the STEP 1 four-still renderer for quick visual checks.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isIsoDate } from "../lib/forecast/dates.mjs";
import { generateForecastOutputs } from "../lib/forecast/script.mjs";
import {
  buildTimeline,
  buildYoutubeTxt,
  checkScriptLines,
  parseScriptMarkdown,
} from "../lib/forecast/timeline.mjs";
import { fetchLatestMrms } from "../lib/forecast/radar.mjs";
import { mixScheduledWavs, parsePcm16Wav } from "../lib/forecast/audio.mjs";
import { normalizeForSpeech } from "../lib/voice/normalize.mjs";
import { health as kokoroHealth, synthesize as kokoroSynthesize } from "../lib/voice/kokoro.mjs";
import { kokoroUrl } from "../lib/voice/voices.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function usage() {
  return [
    "Usage: npm run forecast:video -- --date YYYY-MM-DD [options]",
    "",
    "Options:",
    "  --date YYYY-MM-DD   forecast date (required)",
    "  --until script|stills|video  stop after files, stills or the full video (default: video)",
    "  --city ID           city card id for --until stills (default: city with highest first-day precip chance)",
    "  --reuse             reuse existing script.md / sources.json / render-data.json",
    "  --out DIR           output directory (default: out/forecast-<date>)",
    "  --port N            isolated Next dev server port (default: free port)",
  ].join("\n");
}

function parseArgs(argv) {
  const args = { until: "video", reuse: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { args.help = true; continue; }
    if (a === "--reuse") { args.reuse = true; continue; }
    const take = () => {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new Error(`Missing value for ${a}`);
      i += 1;
      return v;
    };
    if (a === "--date") { args.date = take(); continue; }
    if (a.startsWith("--date=")) { args.date = a.slice("--date=".length); continue; }
    if (a === "--until") { args.until = take(); continue; }
    if (a.startsWith("--until=")) { args.until = a.slice("--until=".length); continue; }
    if (a === "--city") { args.city = take(); continue; }
    if (a.startsWith("--city=")) { args.city = a.slice("--city=".length); continue; }
    if (a === "--out") { args.out = take(); continue; }
    if (a.startsWith("--out=")) { args.out = a.slice("--out=".length); continue; }
    if (a === "--port") { args.port = Number(take()); continue; }
    if (a.startsWith("--port=")) { args.port = Number(a.slice("--port=".length)); continue; }
    throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error("Chrome/Chromium not found. Set CHROME_PATH to the browser executable.");
}

function killTree(child) {
  if (!child || child.exitCode != null) return;
  try {
    if (process.platform === "win32" && child.pid) {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    try { child.kill(); } catch { /* already gone */ }
  }
}

function runBinary(bin, args, { maxBuffer = 32 * 1024 * 1024 } = {}) {
  try {
    return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer });
  } catch (e) {
    const detail = String(e?.stderr || e?.stdout || e?.message || e).trim();
    throw new Error(`${bin} ${args.slice(0, 6).join(" ")} failed: ${detail.slice(-3000)}`);
  }
}

async function startIsolatedNext(port, date) {
  const nextBin = require.resolve("next/dist/bin/next");
  const env = {
    ...process.env,
    NEXT_DIST_DIR: ".next-forecast",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(port),
  };
  const child = spawn(process.execPath, [nextBin, "dev", "-p", String(port)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let log = "";
  const capture = (chunk) => {
    const s = chunk.toString();
    log += s;
    if (log.length > 40000) log = log.slice(-30000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);

  // Use localhost (not 127.0.0.1): Next 16 dev blocks cross-origin dev
  // resources such as HMR for a mismatched host, and without HMR the client
  // components (the MapLibre outlook map) do not hydrate.
  const url = `http://localhost:${port}/forecast/${date}/title-card`;
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`Isolated Next server exited early.\n${log.slice(-4000)}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (res.ok) return { child, log: () => log };
      const text = await res.text();
      throw new Error(`Isolated Next server returned HTTP ${res.status} for ${url}: ${text.slice(0, 1000)}\n${log.slice(-3000)}`);
    } catch (e) {
      if (e instanceof Error && /returned HTTP/.test(e.message)) throw e;
      await sleep(700);
    }
  }
  killTree(child);
  throw new Error(`Isolated Next server did not become ready in time.\n${log.slice(-5000)}`);
}

async function launchChromeWithGpu() {
  const chrome = findChrome();
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--enable-gpu",
      "--ignore-gpu-blocklist",
      "--enable-webgl",
      "--use-angle=d3d11",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=1920,1080",
    ],
    defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  const gpu = await page.evaluate(() => {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") || c.getContext("webgl");
    if (!gl) return { ok: false, vendor: null, renderer: null };
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      ok: true,
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  });
  console.log(`[forecast] headless Chrome WebGL: ${gpu.ok ? `${gpu.vendor} / ${gpu.renderer}` : "unavailable"}`);
  if (!gpu.ok) {
    await browser.close().catch(() => {});
    throw new Error("Headless Chrome has no WebGL context for the map render.");
  }
  return { browser, page, gpu };
}

async function waitForMaps(page, kind, log) {
  if (kind === "outlook") {
    try {
      await page.waitForSelector("[data-outlook-idle='true']", { timeout: 30_000 });
    } catch {
      log("outlook map did not reach idle in 30 s; capturing the current frame");
    }
    await sleep(1200);
    const mapState = await page.evaluate(() => {
      const map = document.querySelector("[data-outlook-map]");
      const status = document.querySelector("[data-map-status]");
      return { map: map?.getAttribute("data-outlook-map") ?? null, status: status?.getAttribute("data-map-status") ?? null };
    });
    log(`outlook map state: ${JSON.stringify(mapState)}`);
    return mapState;
  }
  if (kind === "radar-wide" || kind === "split-view" || kind === "quiet") {
    const hasOutlook = kind === "split-view";
    try {
      await page.waitForSelector("[data-radar-idle='true']", { timeout: 35_000 });
    } catch {
      const radarAttr = await page.evaluate(() => document.querySelector("[data-radar-idle]")?.getAttribute("data-radar-idle") ?? null);
      throw new Error(`MRMS radar map did not load (idle=${JSON.stringify(radarAttr)})`);
    }
    if (hasOutlook) {
      try {
        await page.waitForSelector("[data-outlook-idle='true']", { timeout: 30_000 });
      } catch {
        log("split-view outlook map did not reach idle in 30 s; capturing the current frame");
      }
    }
    await sleep(900);
    const mapState = await page.evaluate(() => {
      const radar = document.querySelector("[data-radar-map]");
      const radarIdle = document.querySelector("[data-radar-idle]");
      const outlook = document.querySelector("[data-outlook-map]");
      const status = document.querySelector("[data-map-status]");
      return {
        radar: radar?.getAttribute("data-radar-map") ?? null,
        radarIdle: radarIdle?.getAttribute("data-radar-idle") ?? null,
        outlook: outlook?.getAttribute("data-outlook-map") ?? null,
        status: status?.getAttribute("data-map-status") ?? null,
      };
    });
    if (mapState.radar === "error" || mapState.radarIdle === "error") {
      throw new Error(`MRMS radar map reported an error: ${JSON.stringify(mapState)}`);
    }
    log(`radar map state: ${JSON.stringify(mapState)}`);
    return mapState;
  }
  await sleep(350);
  return null;
}

async function renderStills({ date, outDir, renderData, cityId, port }) {
  const stillsDir = path.join(outDir, "stills");
  await fsp.mkdir(stillsDir, { recursive: true });
  const chosenCity = renderData.cities.find((c) => c.id === cityId) ?? renderData.cities[0];
  if (!chosenCity) throw new Error("render-data.json has no cities to draw a city card.");
  const chosenId = chosenCity.id;

  const serverPort = port || (await getFreePort());
  let server = null;
  let browser = null;
  try {
    console.log(`[forecast] starting isolated Next dev server on localhost:${serverPort} (dist .next-forecast)`);
    server = await startIsolatedNext(serverPort, date);
    const base = `http://localhost:${serverPort}`;
    const launched = await launchChromeWithGpu();
    browser = launched.browser;
    const page = launched.page;

    const shots = [
      { name: "title-card", query: "" },
      { name: "outlook", query: "" },
      { name: "city-card", query: `?city=${encodeURIComponent(chosenId)}` },
      { name: "end-card", query: "" },
    ];
    const written = [];
    for (const shot of shots) {
      const target = `${base}/forecast/${date}/${shot.name}${shot.query}`;
      console.log(`[forecast] rendering ${shot.name}${shot.name === "city-card" ? ` (${chosenCity.name})` : ""}`);
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await page.waitForSelector("[data-forecast-ready='true']", { timeout: 120_000 });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await waitForMaps(page, shot.name, (m) => console.warn(`[forecast] ${m}`));
      const viewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      if (viewport.w !== 1920 || viewport.h !== 1080) throw new Error(`Unexpected viewport ${viewport.w}x${viewport.h}`);
      const file = path.join(stillsDir, `${shot.name}.png`);
      await page.screenshot({ path: file, type: "png", clip: { x: 0, y: 0, width: 1920, height: 1080 } });
      written.push(file);
      console.log(`[forecast] wrote ${path.relative(ROOT, file)}`);
    }
    return { stillsDir, written, chosenCity, gpu: launched.gpu };
  } finally {
    if (browser) await browser.close().catch(() => {});
    killTree(server?.child);
  }
}

async function ensureKokoro(log = () => {}) {
  try {
    const h = await kokoroHealth({ timeoutMs: 2500 });
    if (h?.ok) {
      log(`Kokoro service ready at ${kokoroUrl()} (${h.model ?? "loaded"})`);
      return { child: null };
    }
  } catch {
    /* not running: try the local ignored venv */
  }
  const pyCandidates = [
    path.join(ROOT, "voice", "kokoro", ".venv", "Scripts", "python.exe"),
    path.join(ROOT, "voice", "kokoro", ".venv", "bin", "python"),
  ];
  const py = pyCandidates.find((p) => fs.existsSync(p));
  const server = path.join(ROOT, "voice", "kokoro", "server.py");
  const model = path.join(ROOT, "voice", "kokoro", "models", "kokoro-v1.0.onnx");
  const voices = path.join(ROOT, "voice", "kokoro", "models", "voices-v1.0.bin");
  if (!py || !fs.existsSync(server) || !fs.existsSync(model) || !fs.existsSync(voices)) {
    throw new Error(
      `Kokoro service is not running at ${kokoroUrl()}. Start it (docker compose up -d kokoro, or install voice/kokoro/.venv + models and rerun).`,
    );
  }
  const target = new URL(kokoroUrl());
  const port = target.port || "8880";
  log(`Kokoro service not running; starting local voice/kokoro/server.py on 127.0.0.1:${port}`);
  const env = {
    ...process.env,
    KOKORO_HOST: "127.0.0.1",
    KOKORO_PORT: port,
    KOKORO_MODEL: process.env.KOKORO_MODEL || model,
    KOKORO_VOICES: process.env.KOKORO_VOICES || voices,
  };
  const child = spawn(py, [server], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  const capture = (chunk) => { output = (output + chunk.toString()).slice(-5000); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      throw new Error(`Kokoro server exited early (${child.exitCode}).\n${output.slice(-3000)}`);
    }
    try {
      const h = await kokoroHealth({ timeoutMs: 1800 });
      if (h?.ok) {
        log(`Kokoro service ready at ${kokoroUrl()} (${h.model ?? "loaded"})`);
        return { child };
      }
    } catch {
      await sleep(600);
    }
  }
  killTree(child);
  throw new Error(`Kokoro server did not become ready in time.\n${output.slice(-3000)}`);
}

async function synthesizeLines({ outDir, lines, log }) {
  const cacheDir = path.join(outDir, "audio", "cache");
  await fsp.mkdir(cacheDir, { recursive: true });
  const clips = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const speaker = String(line.speaker ?? "").toLowerCase();
    if (!["gale", "cheif"].includes(speaker)) throw new Error(`Line ${i + 1} has unknown speaker ${JSON.stringify(line.speaker)}`);
    const { spoken } = normalizeForSpeech(line.text);
    const key = createHash("sha1").update(`${speaker}\n${spoken}`).digest("hex");
    const cacheFile = path.join(cacheDir, `${key}.wav`);
    let audio = null;
    let parsed = null;
    if (fs.existsSync(cacheFile)) {
      try {
        audio = await fsp.readFile(cacheFile);
        parsed = parsePcm16Wav(audio);
      } catch {
        audio = null;
        parsed = null;
      }
    }
    if (!audio || !parsed) {
      log(`TTS ${i + 1}/${lines.length} (${line.speaker})`);
      const result = await kokoroSynthesize({ speaker, text: spoken, env: process.env });
      audio = result.audio;
      parsed = parsePcm16Wav(audio);
      await fsp.writeFile(cacheFile, audio);
    }
    clips.push({ audio, durationMs: parsed.durationMs, speaker });
  }
  const totalMs = clips.reduce((sum, c) => sum + c.durationMs, 0);
  log(`synthesized ${clips.length} lines (${(totalMs / 1000).toFixed(1)} s of speech)`);
  return clips;
}

async function writeVoiceTrack({ outDir, timeline, clips }) {
  const scheduled = clips.map((clip, i) => ({ wav: clip.audio, startMs: timeline.lines[i].startMs }));
  const mixed = mixScheduledWavs({ clips: scheduled, totalDurationMs: timeline.durationMs });
  const file = path.join(outDir, "audio", "voice-track.wav");
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, mixed.wav);
  return { file, durationMs: mixed.durationMs };
}

function findAudioAssets(dir) {
  const out = [];
  const exts = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);
  const walk = (cur, rel) => {
    if (!fs.existsSync(cur)) return;
    const entries = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, r);
      else if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) out.push({ full, rel: r });
    }
  };
  walk(dir, "");
  return out;
}

async function renderVideoShots({ date, outDir, renderData, timeline, port, log = () => {} }) {
  const shotsDir = path.join(outDir, "shots");
  await fsp.rm(shotsDir, { recursive: true, force: true });
  await fsp.mkdir(shotsDir, { recursive: true });
  const serverPort = port || (await getFreePort());
  let server = null;
  let browser = null;
  const captures = [];
  try {
    console.log(`[forecast] starting isolated Next dev server on localhost:${serverPort} (dist .next-forecast)`);
    server = await startIsolatedNext(serverPort, date);
    const base = `http://localhost:${serverPort}`;
    const launched = await launchChromeWithGpu();
    browser = launched.browser;
    const page = launched.page;

    for (const shot of timeline.shots) {
      const params = new URLSearchParams();
      if (shot.cityId) params.set("city", shot.cityId);
      if (shot.focus) params.set("focus", shot.focus);
      if (!shot.speaking) params.set("speaking", "0");
      const query = params.toString();
      const target = `${base}/forecast/${encodeURIComponent(date)}/${shot.kind}${query ? `?${query}` : ""}`;
      log(`capture ${shot.id} ${shot.kind}${shot.cityId ? ` (${shot.cityId})` : ""}${shot.focus ? ` [${shot.focus}]` : ""} ${shot.durationMs.toFixed(0)} ms`);
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await page.waitForSelector("[data-forecast-ready='true']", { timeout: 120_000 });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const mapState = await waitForMaps(page, shot.kind, log);
      const viewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      if (viewport.w !== 1920 || viewport.h !== 1080) throw new Error(`Unexpected viewport ${viewport.w}x${viewport.h}`);
      const file = path.join(shotsDir, `${shot.id}.png`);
      await page.screenshot({ path: file, type: "png", clip: { x: 0, y: 0, width: 1920, height: 1080 } });
      captures.push({
        shotId: shot.id,
        kind: shot.kind,
        cityId: shot.cityId,
        focus: shot.focus,
        frames: shot.frames,
        durationMs: shot.durationMs,
        file: path.relative(ROOT, file).replace(/\\/g, "/"),
        mapState,
      });
    }

    // Thumbnail: the real title card scaled to YouTube's 1280x720 via Stage1080.
    log("capture thumbnail (title-card 1280x720)");
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.goto(`${base}/forecast/${encodeURIComponent(date)}/title-card`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForSelector("[data-forecast-ready='true']", { timeout: 120_000 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await sleep(300);
    const thumbViewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    if (thumbViewport.w !== 1280 || thumbViewport.h !== 720) throw new Error(`Unexpected thumbnail viewport ${thumbViewport.w}x${thumbViewport.h}`);
    const thumbFile = path.join(outDir, "thumbnail.png");
    await page.screenshot({ path: thumbFile, type: "png", clip: { x: 0, y: 0, width: 1280, height: 720 } });
    log(`wrote ${path.relative(ROOT, thumbFile)}`);
    return { shotsDir, captures, thumbnail: thumbFile, gpu: launched.gpu };
  } finally {
    if (browser) await browser.close().catch(() => {});
    killTree(server?.child);
  }
}

function probeVideo(file) {
  const out = runBinary(process.env.FFPROBE_PATH || "ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration,size:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration,sample_rate,channels",
    "-of", "json",
    file,
  ]);
  return JSON.parse(out);
}

async function encodeVideo({ outDir, timeline, shotsDir, voiceTrack }) {
  const concatFile = path.join(outDir, "capture", "shots.ffconcat");
  await fsp.mkdir(path.dirname(concatFile), { recursive: true });
  const lines = ["ffconcat version 1.0"];
  const quote = (p) => p.replace(/\\/g, "/").replace(/'/g, "'\\''");
  for (let i = 0; i < timeline.shots.length; i++) {
    const shot = timeline.shots[i];
    const file = path.join(shotsDir, `${shot.id}.png`);
    if (!fs.existsSync(file)) throw new Error(`Missing captured shot ${file}`);
    lines.push(`file '${quote(file)}'`);
    lines.push(`duration ${(shot.frames / timeline.fps).toFixed(6)}`);
  }
  // The concat demuxer needs the last file listed again so its duration is used.
  if (timeline.shots.length) {
    lines.push(`file '${quote(path.join(shotsDir, `${timeline.shots[timeline.shots.length - 1].id}.png`))}'`);
  }
  await fsp.writeFile(concatFile, `${lines.join("\n")}\n`, "utf8");

  const music = findAudioAssets(path.join(ROOT, "assets"))[0] ?? null;
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const outFile = path.join(outDir, "forecast.mp4");
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-f", "concat",
    "-safe", "0",
    "-i", concatFile,
    "-i", voiceTrack,
  ];
  if (music) {
    console.log(`[forecast] music bed: ${music.rel} at -24 dB`);
    args.push("-stream_loop", "-1", "-i", music.full);
    args.push(
      "-filter_complex",
      "[1:a]aresample=48000,aformat=channel_layouts=stereo[a1];[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=-24dB[m];[a1][m]amix=inputs=2:duration=first:normalize=0[aout]",
      "-map", "0:v:0",
      "-map", "[aout]",
    );
  } else {
    console.log("[forecast] no music bed in assets/ (music track skipped)");
    args.push(
      "-filter_complex",
      "[1:a]aresample=48000,aformat=channel_layouts=stereo[aout]",
      "-map", "0:v:0",
      "-map", "[aout]",
    );
  }
  args.push(
    "-vf", "fps=30,format=yuv420p",
    "-r", "30",
    "-frames:v", String(timeline.durationFrames),
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "18",
    "-pix_fmt", "yuv420p",
    "-g", "60",
    "-c:a", "aac",
    "-b:a", "192k",
    "-ar", "48000",
    "-ac", "2",
    "-t", timeline.durationSeconds.toFixed(6),
    "-movflags", "+faststart",
    outFile,
  );
  console.log("[forecast] encoding forecast.mp4 (1920x1080, 30 fps)...");
  runBinary(ffmpeg, args);
  const probe = probeVideo(outFile);
  const v = (probe.streams ?? []).find((s) => s.codec_type === "video");
  const a = (probe.streams ?? []).find((s) => s.codec_type === "audio");
  if (!v || v.width !== 1920 || v.height !== 1080) throw new Error(`Unexpected video size: ${JSON.stringify(v)}`);
  if (v.r_frame_rate !== "30/1") throw new Error(`Unexpected video frame rate: ${v.r_frame_rate}`);
  const duration = Number(probe.format?.duration ?? v.duration ?? 0);
  if (!(duration >= 180 && duration <= 300)) throw new Error(`Forecast video duration ${duration.toFixed(1)} s is outside the 3-5 minute requirement`);
  if (!a) throw new Error("forecast.mp4 has no audio stream");
  return { outFile, probe, duration, video: v, audio: a, music: music?.rel ?? null };
}

async function updateSourcesWithRadar({ outDir, radar, timeline }) {
  const file = path.join(outDir, "sources.json");
  let sources;
  try {
    sources = JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return;
  }
  const visualRadar = radar?.ok
    ? {
        ok: true,
        observed: true,
        forecast: false,
        provider: "NOAA/NWS MRMS",
        product: radar.product ?? "MRMS Base Reflectivity",
        sourceUrl: radar.sourceUrl,
        queryUrl: radar.queryUrl,
        field: radar.field ?? "idp_validtime",
        validTime: radar.validTime,
        validMs: radar.validMs ?? null,
        fetchedAt: radar.fetchedAt,
        label: radar.label,
        file: radar.file ?? "radar/latest.png",
      }
    : {
        ok: false,
        observed: true,
        forecast: false,
        provider: "NOAA/NWS MRMS",
        sourceUrl: radar?.sourceUrl,
        field: "idp_validtime",
        validTime: radar?.validTime ?? null,
        fetchedAt: radar?.fetchedAt ?? null,
        error: radar?.error ?? "NOAA MRMS unavailable at render time",
      };
  sources.visuals = {
    ...(sources.visuals ?? {}),
    radar: visualRadar,
    video: {
      fps: timeline.fps,
      width: timeline.width,
      height: timeline.height,
      durationFrames: timeline.durationFrames,
      durationMs: timeline.durationMs,
      droppedVisuals: timeline.droppedVisuals,
    },
  };
  await fsp.writeFile(file, `${JSON.stringify(sources, null, 2)}\n`, "utf8");
}

async function runVideo({ date, outDir, renderData, sources, brief, logs }) {
  const scriptFile = path.join(outDir, "script.md");
  const scriptMarkdown = await fsp.readFile(scriptFile, "utf8");
  const lines = Array.isArray(renderData.lines) && renderData.lines.length
    ? renderData.lines
    : parseScriptMarkdown(scriptMarkdown);
  if (!lines.length) throw new Error("No script lines found for the forecast video");

  const guard = checkScriptLines({
    lines,
    sources,
    renderData,
    brief,
    guardContext: Array.isArray(renderData.guardContext) && renderData.guardContext.length ? renderData.guardContext : null,
  });
  if (!guard.ok) {
    throw new Error(`Script failed the live voice guard / trace check (no audio was synthesized):\n${guard.errors.map((e) => `- ${e}`).join("\n")}`);
  }
  console.log(`[forecast] guard + trace: ${lines.length}/${lines.length} lines passed`);

  const kokoro = await ensureKokoro((m) => console.log(`[forecast] ${m}`));
  try {
    const clips = await synthesizeLines({ outDir, lines, log: (m) => console.log(`[forecast] ${m}`) });

    // Fetch at render time, after TTS, so the radar frame is as fresh as possible.
    console.log("[forecast] fetching latest observed MRMS frame at render time");
    const radar = await fetchLatestMrms({
      outDir,
      date,
      log: (m) => console.log(`[forecast] ${m}`),
    });

    const timeline = buildTimeline({
      lines,
      renderData,
      radar,
      audioDurationsMs: clips.map((c) => c.durationMs),
    });
    const voice = await writeVoiceTrack({ outDir, timeline, clips });
    await fsp.writeFile(path.join(outDir, "timeline.json"), `${JSON.stringify(timeline, null, 2)}\n`, "utf8");
    await updateSourcesWithRadar({ outDir, radar, timeline });
    const youtube = buildYoutubeTxt({ renderData, sources, timeline });
    await fsp.writeFile(path.join(outDir, "youtube.txt"), youtube, "utf8");
    console.log(`[forecast] timeline: ${timeline.durationSeconds.toFixed(1)} s, ${timeline.shots.length} shots, max shot ${(timeline.maxShotMs / 1000).toFixed(1)} s`);
    for (const d of timeline.droppedVisuals) console.warn(`[forecast] dropped visual: ${d.section} (${d.scope}): ${d.reason}`);

    const capture = await renderVideoShots({
      date,
      outDir,
      renderData,
      timeline,
      port: logs.port,
      log: (m) => console.log(`[forecast] ${m}`),
    });
    const encoded = await encodeVideo({ outDir, timeline, shotsDir: capture.shotsDir, voiceTrack: voice.file });
    await fsp.writeFile(
      path.join(outDir, "capture", "manifest.json"),
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          date,
          gpu: capture.gpu,
          captures: capture.captures,
          thumbnail: path.relative(ROOT, capture.thumbnail).replace(/\\/g, "/"),
          video: {
            file: path.relative(ROOT, encoded.outFile).replace(/\\/g, "/"),
            durationSeconds: encoded.duration,
            frames: timeline.durationFrames,
            fps: timeline.fps,
            width: timeline.width,
            height: timeline.height,
            musicBed: encoded.music,
            probe: encoded.probe,
          },
          droppedVisuals: timeline.droppedVisuals,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    console.log(`[forecast] video ready: ${path.relative(ROOT, encoded.outFile)} (${encoded.duration.toFixed(1)} s, 1920x1080, 30 fps)`);
    console.log(`[forecast] thumbnail: ${path.relative(ROOT, capture.thumbnail)}`);
    console.log(`[forecast] youtube text: ${path.relative(ROOT, path.join(outDir, "youtube.txt"))}`);
    console.log(`[forecast] dropped sections/sources: ${JSON.stringify(renderData.dropped ?? [])}`);
    console.log(`[forecast] dropped visuals: ${JSON.stringify(timeline.droppedVisuals)}`);
    return { timeline, encoded, capture };
  } finally {
    if (kokoro.child) killTree(kokoro.child);
  }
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
  if (args.help) { console.log(usage()); return; }
  if (!args.date || !isIsoDate(args.date)) {
    console.error(`[forecast] Missing or invalid --date (expected YYYY-MM-DD).\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  if (!["script", "stills", "video"].includes(args.until)) {
    console.error(`[forecast] Unknown --until "${args.until}" (expected script, stills or video).`);
    process.exitCode = 2;
    return;
  }
  const outDir = path.resolve(ROOT, args.out ?? path.join("out", `forecast-${args.date}`));
  await fsp.mkdir(outDir, { recursive: true });

  const renderDataFile = path.join(outDir, "render-data.json");
  const filesExist = ["script.md", "sources.json", "render-data.json"].every((f) => fs.existsSync(path.join(outDir, f)));
  if (args.reuse && filesExist) {
    console.log(`[forecast] reusing existing script/sources/render-data in ${path.relative(ROOT, outDir)}`);
  } else {
    await generateForecastOutputs({
      date: args.date,
      outDir,
      log: (m) => console.log(`[forecast] ${m}`),
    });
  }

  if (args.until === "script") {
    console.log(`[forecast] script outputs in ${path.relative(ROOT, outDir)}`);
    return;
  }

  const renderData = JSON.parse(await fsp.readFile(renderDataFile, "utf8"));
  if (args.until === "video") {
    const sources = JSON.parse(await fsp.readFile(path.join(outDir, "sources.json"), "utf8"));
    let brief = null;
    try {
      brief = JSON.parse(await fsp.readFile(path.join(outDir, "brief.json"), "utf8"));
    } catch {
      brief = null;
    }
    await runVideo({ date: args.date, outDir, renderData, sources, brief, logs: { port: args.port } });
    return;
  }

  let cityId = args.city;
  if (!cityId) {
    const byPrecip = [...renderData.cities].sort((a, b) => (b.days?.[0]?.precip ?? 0) - (a.days?.[0]?.precip ?? 0));
    cityId = byPrecip[0]?.id ?? renderData.cities[0]?.id;
  }
  if (!renderData.cities.some((c) => c.id === cityId)) {
    throw new Error(`Unknown city id "${cityId}". Available: ${renderData.cities.map((c) => c.id).join(", ")}`);
  }

  const result = await renderStills({ date: args.date, outDir, renderData, cityId, port: args.port });
  console.log(`[forecast] stills ready (city card: ${result.chosenCity.name})`);
  for (const f of result.written) console.log(`[forecast] ${path.relative(ROOT, f)}`);
  console.log(`[forecast] GPU check: ${result.gpu.renderer ?? result.gpu.vendor ?? "unknown"}`);
}

main().catch((e) => {
  console.error(`[forecast] FAILED: ${e?.message ?? e}`);
  process.exitCode = 1;
});
