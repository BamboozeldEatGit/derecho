// Deterministic frame capture and encode for the forecast show.
//
// The page (lib/forecast/show/web) draws frame n on request; headless Chrome
// screenshots it; frames pipe straight into ffmpeg. Work is split into
// contiguous frame ranges, one browser per worker, and the segments are
// joined with a stream copy. Nothing here depends on GPU or WebGL.

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const WEB = path.join(HERE, "web");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".txt": "text/plain" };

/** Stage the page: web assets + plan + levels + crew art + mark paths in one folder. */
export async function stagePage({ dir, plan, levels }) {
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.cp(WEB, dir, { recursive: true });
  await fsp.copyFile(path.join(ROOT, "lib/overlays/crew-art.json"), path.join(dir, "crew-art.json"));
  await fsp.copyFile(path.join(ROOT, "lib/overlays/mark-paths.json"), path.join(dir, "mark-paths.json"));
  await fsp.writeFile(path.join(dir, "plan.json"), JSON.stringify(plan));
  await fsp.writeFile(path.join(dir, "levels.json"), JSON.stringify(levels));
  return dir;
}

export function serveDir(dir) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const u = decodeURIComponent(new URL(req.url, "http://x").pathname);
        const file = path.join(dir, u === "/" ? "show.html" : u);
        if (!file.startsWith(dir)) throw new Error("outside");
        const body = await fsp.readFile(file);
        res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/show.html` }));
  });
}

export function findChrome(env = process.env) {
  const c = [
    env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const p of c) if (fs.existsSync(p)) return p;
  throw new Error("Chrome/Chromium not found. Set CHROME_PATH to a Chrome or chrome-headless-shell executable.");
}

async function openPage(url, chrome) {
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars", "--force-device-scale-factor=1", "--window-size=1920,1080", "--font-render-hinting=none", "--disable-gpu-vsync", "--disable-frame-rate-limit"],
    defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
    protocolTimeout: 600_000,
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e?.message ?? e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url, { waitUntil: "load", timeout: 120_000 });
  try {
    await page.waitForFunction(() => document.body.dataset.ready === "true", { timeout: 120_000 });
  } catch {
    throw new Error(`show page did not become ready: ${errors.join(" | ") || "no error reported"}`);
  }
  const cdp = await page.createCDPSession();
  return { browser, page, cdp, errors };
}

async function grab(page, cdp, f, format = "jpeg") {
  await page.evaluate((n) => window.__frame(n), f);
  const r = await cdp.send("Page.captureScreenshot", { format, quality: format === "jpeg" ? 92 : undefined, clip: { x: 0, y: 0, width: 1920, height: 1080, scale: 1 }, captureBeyondViewport: false, optimizeForSpeed: true });
  return Buffer.from(r.data, "base64");
}

/** Render a list of frames to PNG files (review stills). */
export async function renderStills({ url, frames, outDir, chrome = findChrome() }) {
  await fsp.mkdir(outDir, { recursive: true });
  const { browser, page, cdp, errors } = await openPage(url, chrome);
  try {
    const files = [];
    for (const { frame, name } of frames) {
      const buf = await grab(page, cdp, frame, "png");
      const file = path.join(outDir, `${name}.png`);
      await fsp.writeFile(file, buf);
      files.push(file);
    }
    if (errors.length) throw new Error(`page errors: ${errors.join(" | ")}`);
    return files;
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * The standard thumbnail. Step 1 renders the story's map frame in map-only mode (no cards, labels
 * or crew), with the camera fitted to the top alert, and reads which alert types the crop shows.
 * Step 2 builds the spec (lib/forecast/show/thumbnail.mjs) and screenshots thumb.html at 1280x720.
 * @returns {{ file: string, spec: object }}
 */
export async function renderThumbnail({ url, pageDir, plan, data = null, topEvent, outFile, chrome = findChrome() }) {
  const { thumbnailSpec } = await import("./thumbnail.mjs");
  const head = plan.segments.find((s) => s.visual.type === "headline") ?? plan.segments[1];
  const frame = Math.round(((head.startMs + head.endMs) / 2) / (1000 / plan.fps));
  const q = `?mapOnly=1${topEvent ? `&event=${encodeURIComponent(topEvent)}` : ""}`;
  const { browser, page, cdp, errors } = await openPage(`${url}${q}`, chrome);
  let report;
  try {
    const buf = await grab(page, cdp, frame, "png");
    report = await page.evaluate(() => window.__thumb);
    const full = path.join(pageDir, "thumb-map-1080.png");
    await fsp.writeFile(full, buf);
    const c = report.crop;
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", full, "-vf", `crop=${c.w}:${c.h}:${c.x}:${c.y}`, path.join(pageDir, "thumb-map.png")]);
    const spec = thumbnailSpec({ plan, data, visible: report.events, topEvent });
    await fsp.writeFile(path.join(pageDir, "thumb.json"), JSON.stringify(spec, null, 2));
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.goto(url.replace(/show\.html.*$/, "thumb.html"), { waitUntil: "load", timeout: 60_000 });
    await page.waitForFunction(() => document.body.dataset.ready === "true", { timeout: 60_000 });
    const check = await page.evaluate(() => window.__thumb);
    if (check.problems.length) throw new Error(`thumbnail layout: ${check.problems.join("; ")}`);
    const shot = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: 1280, height: 720 } });
    await fsp.writeFile(outFile, shot);
    if (errors.length) throw new Error(`page errors: ${errors.join(" | ")}`);
    return { file: outFile, spec: { ...spec, headlineSize: check.size } };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Capture frames [a, b) into one H.264 segment. */
async function renderRange({ url, a, b, file, chrome, onProgress }) {
  const { browser, page, cdp, errors } = await openPage(url, chrome);
  const ff = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-framerate", "30", "-c:v", "mjpeg", "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", file], { stdio: ["pipe", "ignore", "pipe"] });
  let ffErr = "";
  ff.stderr.on("data", (d) => { ffErr += d; });
  const done = new Promise((res, rej) => ff.on("close", (code) => (code === 0 ? res() : rej(new Error(`ffmpeg segment failed (${code}): ${ffErr.slice(-2000)}`)))));
  try {
    for (let f = a; f < b; f++) {
      const buf = await grab(page, cdp, f);
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
      onProgress?.(f);
    }
    if (errors.length) throw new Error(`page errors: ${errors.join(" | ")}`);
  } finally {
    ff.stdin.end();
    await browser.close().catch(() => {});
  }
  await done;
  return file;
}

/** Capture the whole timeline with `workers` browsers; returns the silent video path. */
export async function renderVideo({ url, totalFrames, outDir, workers = 2, chrome = findChrome(), log = () => {}, from = 0, to = totalFrames }) {
  const segDir = path.join(outDir, "segments");
  await fsp.mkdir(segDir, { recursive: true });
  const n = to - from;
  const per = Math.ceil(n / workers);
  const ranges = Array.from({ length: workers }, (_, i) => [from + i * per, Math.min(to, from + (i + 1) * per)]).filter(([a, b]) => b > a);
  let doneFrames = 0;
  const t0 = Date.now();
  let lastLog = 0;
  const onProgress = () => {
    doneFrames++;
    const now = Date.now();
    if (now - lastLog > 15_000) {
      lastLog = now;
      const fps = doneFrames / ((now - t0) / 1000);
      log(`captured ${doneFrames}/${n} frames (${fps.toFixed(1)} fps, ~${Math.round((n - doneFrames) / Math.max(fps, 0.01))} s left)`);
    }
  };
  const files = await Promise.all(ranges.map(([a, b], i) => renderRange({ url, a, b, file: path.join(segDir, `part-${String(i).padStart(2, "0")}.mp4`), chrome, onProgress })));
  const list = path.join(segDir, "list.txt");
  await fsp.writeFile(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  const silent = path.join(outDir, "video-silent.mp4");
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", silent]);
  log(`captured ${n} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return silent;
}

/** Mux the silent video with the voice track and the official sting (hit at 2.5 s). */
export function muxFinal({ silent, voiceWav, stingWav, outFile, durationSec }) {
  // +faststart rewrites the file in place at the end; do that on local disk, then copy it over,
  // because network filesystems (the render box's workspace) can fail that trailer rewrite.
  const tmp = path.join(os.tmpdir(), `forecast-mux-${process.pid}-${Date.now()}.mp4`);
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-i", silent,
    "-i", voiceWav,
    "-i", stingWav,
    "-filter_complex",
    "[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.0[v];[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.8[s];[v][s]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000[a]",
    "-map", "0:v:0", "-map", "[a]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-t", durationSec.toFixed(3),
    "-movflags", "+faststart",
    tmp,
  ]);
  fs.copyFileSync(tmp, outFile);
  fs.rmSync(tmp, { force: true });
  return outFile;
}
