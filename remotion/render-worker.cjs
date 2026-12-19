const fs = require("fs");
const path = require("path");

const [, , inputPath, outputPath, format, logPath] = process.argv;

const appendLog = (line) => {
  try {
    fs.appendFileSync(logPath, line + "\n");
  } catch {}
};

const log = (m) => appendLog("LOG: " + m);

async function main() {
  const input = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const timeline = input.timeline;
  const width = input.width ?? 1920;
  const height = input.height ?? 1080;
  const isMov = format === "mov";
  const totalFrames = Math.ceil(timeline.duration * timeline.fps);
  appendLog("FRAMES: " + totalFrames);

  const OVERLAY_IMAGE_DEFAULTS = [
    "/user/1v1%20logo%203.png",
    "/user/1v1%20logo%20bigNAMETAG.png",
  ];
  const FONT_DEFAULTS = [
    "/user/HelveticaNeueLTProBdEx.otf",
    "/user/HelveticaNeueLTProHvEx.otf",
    "/user/HelveticaNeueLTProRoman.otf",
    "/user/HelveticaNeueLTProMd.otf",
    "/user/HelveticaNeueLTProBdCn.otf",
  ];
  const MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".gif": "image/gif",
    ".otf": "font/opentype",
    ".ttf": "font/ttf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };

  async function buildAssets(tl) {
    const urls = new Set([...OVERLAY_IMAGE_DEFAULTS, ...FONT_DEFAULTS]);
    const walk = (o) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === "object") Object.values(o).forEach(walk);
      else if (typeof o === "string" && o.startsWith("/")) urls.add(o);
    };
    walk(tl);
    const out = {};
    for (const url of urls) {
      const rel = decodeURIComponent(url).replace(/^\//, "");
      const filePath = path.join(process.cwd(), "public", rel);
      try {
        const buf = fs.readFileSync(filePath);
        const mime =
          MIME_BY_EXT[path.extname(filePath).toLowerCase()] ??
          "application/octet-stream";
        out[url] = "data:" + mime + ";base64," + buf.toString("base64");
      } catch {}
    }
    return out;
  }

  const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ].filter(Boolean);
  const findChrome = () => CHROME_CANDIDATES.find((p) => fs.existsSync(p)) ?? null;

  log("Starting Remotion render worker");
  const { bundle } = require("@remotion/bundler");
  const { selectComposition, renderMedia } = require("@remotion/renderer");

  const chromePath = findChrome();
  if (chromePath) log("Browser: " + chromePath);

  log("Bundling composition...");
  const serveUrl = await bundle({
    entryPoint: path.join(process.cwd(), "remotion", "index.ts"),
    name: "Replay",
  });
  log("Composition bundled.");

  const assets = await buildAssets(timeline);
  const inputProps = { timeline, width, height, alpha: isMov, assets };

  const renderOpts = {
    serveUrl,
    codec: isMov ? "prores" : "h264",
    inputProps,
    outputLocation: outputPath,
    logLevel: "warn",
    ...(isMov
      ? {
          proResProfile: "4444",
          pixelFormat: "yuva444p10le",
          imageFormat: "png",
        }
      : { pixelFormat: "yuv420p", imageFormat: "jpeg" }),
    onProgress: ({ renderedFrames }) => {
      appendLog("PROGRESS: " + renderedFrames + "/" + totalFrames);
    },
  };

  let composition;
  try {
    composition = await selectComposition({
      serveUrl,
      id: "Replay",
      inputProps,
      ...(chromePath ? { browserExecutable: chromePath } : {}),
    });
  } catch (e) {
    if (chromePath) {
      log("System browser failed (" + (e?.message || e) + ") — using bundled browser.");
      composition = await selectComposition({ serveUrl, id: "Replay", inputProps });
    } else {
      throw e;
    }
  }

  log(
    "Rendering " + width + "x" + height + " @ " + timeline.fps + "fps, " +
      totalFrames + " frame(s), codec " + (isMov ? "prores 4444" : "h264")
  );

  try {
    await renderMedia({
      ...renderOpts,
      composition,
      ...(chromePath ? { browserExecutable: chromePath } : {}),
    });
  } catch (e) {
    if (chromePath) {
      log("Render with system browser failed (" + (e?.message || e) + ") — retrying with bundled browser.");
      await renderMedia({ ...renderOpts, composition });
    } else {
      throw e;
    }
  }

  const size = fs.statSync(outputPath).size;
  appendLog("DONE: " + size + " " + outputPath);
}

main()
  .then(() => {})
  .catch((e) => {
    appendLog("ERROR: " + (e?.message || e));
    process.exit(1);
  });