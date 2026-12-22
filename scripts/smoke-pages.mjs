#!/usr/bin/env node
// test:pages — open every operator and output page in a real browser and fail
// on any page error or console error (React error #310 and the like). Needs a
// running app (npm run build && npm start, or npm run dev) and Playwright,
// which is not a project dependency: `npm i -D playwright && npx playwright
// install chromium` once, or point PLAYWRIGHT_MODULE at an install.
//
// Usage: npm run test:pages [-- --base http://localhost:3001] [--hub-port 3002]
//        [--strict] (failed network loads fail the page too)
//        [--shots dir]   (also saves a 1920x1080 screenshot of each page)
//
// --hub-port: the hub's port when it is not 3002 (the pages talk to
// localhost:3002; the browser is pointed at the other port instead).

import { mkdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const BASE = opt("base", process.env.PAGES_BASE ?? "http://localhost:3001");
const HUB_PORT = Number(opt("hub-port", process.env.HUB_PORT ?? 3002));
const SHOTS = opt("shots", null);
const STRICT = args.includes("--strict");
const SETTLE_MS = Number(opt("settle", 6000));

const PAGES = ["/", "/controls", "/streamout", "/previewout", "/inputs", "/settings", "/voice", "/1", "/2", "/3", "/4", "/5", "/6", "/7"];

// Browser noise that is not the app's: file:// security errors from the
// sandboxed browser, stylesheet parse warnings, and WebGL/GPU messages from
// headless Chromium (the radar falls back to its 2D canvas there).
const NOISE = [/Security ?Error.*file:\/\//i, /Not allowed to load local resource/i, /\bcss\b.*(warning|parse)/i, /WebGL|GPU stall|GroupMarkerNotSet|swiftshader/i, /Download the React DevTools/i];

let chromium;
try {
  ({ chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright"));
} catch {
  console.log("test:pages needs Playwright (npm i -D playwright && npx playwright install chromium). Skipped.");
  process.exit(2);
}

const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
if (HUB_PORT !== 3002) {
  await ctx.addInitScript((port) => {
    const W = window.WebSocket;
    window.WebSocket = function (url, p) {
      return new W(String(url).replace(/localhost:3002|127\.0\.0\.1:3002/, `localhost:${port}`), p);
    };
    window.WebSocket.prototype = W.prototype;
    Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  }, HUB_PORT);
  await ctx.route(/^http:\/\/(localhost|127\.0\.0\.1):3002\//, async (route) => {
    const url = route.request().url().replace(/:3002\//, `:${HUB_PORT}/`);
    try {
      const res = await route.fetch({ url });
      await route.fulfill({ response: res });
    } catch {
      await route.abort();
    }
  });
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let bad = 0;
for (const path of PAGES) {
  const page = await ctx.newPage();
  const errors = [];
  const noise = [];
  const network = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.split("\n")[0]}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    const where = m.location()?.url ?? "";
    if (NOISE.some((re) => re.test(t))) noise.push(t);
    // A resource that failed to load (radar ingester down, map tiles blocked) is the
    // environment, not the page: listed, and it fails the run only with --strict.
    else if (/Failed to load resource|blocked by CORS policy|net::ERR_/.test(t)) network.push(`${t.split("\n")[0].slice(0, 120)} ${where}`.trim());
    else errors.push(t.split("\n")[0].slice(0, 300));
  });
  let status = 0;
  try {
    const res = await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 60_000 });
    status = res?.status() ?? 0;
    await page.waitForTimeout(SETTLE_MS);
  } catch (e) {
    errors.push(`load: ${e.message.split("\n")[0]}`);
  }
  // Hub unreachable is an environment problem, not a page bug: say it, don't fail on it.
  const real = errors;
  const ok = status > 0 && status < 400 && real.length === 0 && (!STRICT || network.length === 0);
  if (!ok) bad++;
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${path} (${status})${real.length ? "\n      " + real.slice(0, 6).join("\n      ") : ""}${network.length ? `\n      network (${network.length}): ${[...new Set(network)].slice(0, 4).join(" | ")}` : ""}${noise.length ? `  [browser noise: ${noise.length}]` : ""}`);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${path === "/" ? "home" : path.slice(1).replace(/\//g, "-")}.png`) }).catch(() => {});
  await page.close();
}
await browser.close();
console.log(`\n${PAGES.length - bad} of ${PAGES.length} pages without errors`);
process.exit(bad ? 1 : 0);
