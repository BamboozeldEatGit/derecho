#!/usr/bin/env node
// test:controls — the operator page (/controls) and everything it renders.
//
// 1. Rules of Hooks on every UI file /controls pulls in (the page, its
//    components, the preview tabs, every registered overlay and their shared
//    parts): a hook after an early return or inside a condition is what threw
//    "Minified React error #310" on /controls on Dec 22 2026 (StagingPanel
//    returned null before its useCallback hooks while the hub had no tabs yet).
// 2. A server render of the preview tabs through state changes (no tabs yet ->
//    tabs -> a tab with overlays) and of the operator view model, so a crash in
//    render shows here without a browser.
// No network, no browser. The browser check of every page is scripts/smoke-pages.mjs.
//
// Usage: npm run test:controls

import { ESLint } from "eslint";
import { build } from "esbuild";
import { mkdtempSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 800)}` : ""}`);
  }
}

// ---------------------------------------------------------------------------
console.log("1. Rules of Hooks (the cause of React error #310)");
const files = execFileSync("git", ["ls-files", "app", "components", "user/overlays", "lib"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(tsx|ts)$/.test(f) && !f.endsWith(".d.ts"));
const tsParser = (await import("@typescript-eslint/parser")).default;
const hooksPlugin = (await import("eslint-plugin-react-hooks")).default;
const eslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ["**/*.ts", "**/*.tsx"],
      languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module" } },
      plugins: { "react-hooks": hooksPlugin },
      rules: { "react-hooks/rules-of-hooks": "error" },
      linterOptions: { reportUnusedDisableDirectives: "off", noInlineConfig: true },
    },
  ],
});
const results = await eslint.lintFiles(files.map((f) => join(ROOT, f)));
const problems = results.flatMap((r) => r.messages.filter((m) => m.ruleId === "react-hooks/rules-of-hooks" || m.fatal).map((m) => `${relative(ROOT, r.filePath)}:${m.line} ${m.message}`));
check(`${files.length} UI files call hooks unconditionally and before any early return`, problems.length === 0, problems.join("\n    "));
check("the page and the preview tabs are among the files checked", ["app/controls/page.tsx", "components/preview-tabs/StagingPanel.tsx"].every((f) => files.includes(f)));
{
  // The rule itself catches the #310 shape (a hook after `if (!x) return null`).
  const bad = `import { useCallback } from "react";\nexport default function P({ tab }: { tab?: { id: string } }) {\n  if (!tab) return null;\n  const f = useCallback(() => tab.id, [tab]);\n  return <div onClick={f} />;\n}\n`;
  const [r] = await eslint.lintText(bad, { filePath: join(ROOT, "components/__probe.tsx") });
  check("the check flags a hook after an early return", r.messages.some((m) => m.ruleId === "react-hooks/rules-of-hooks"), r.messages);
}

// ---------------------------------------------------------------------------
console.log("2. Server render through state changes");
const tmp = mkdtempSync(join(tmpdir(), "derecho-controls-"));
const entry = join(tmp, "entry.tsx");
writeFileSync(
  entry,
  `export { default as PreviewTabs } from "@/components/preview-tabs";
export { default as StagingPanel } from "@/components/preview-tabs/StagingPanel";
export { store } from "@/lib/store";
export { default as ControlsPage } from "@/app/controls/page";
export * as ops from "@/lib/controls/operator.mjs";
`,
);
// next/link outside a Next app: a plain <a> is all a server render needs.
writeFileSync(join(tmp, "next-link.tsx"), `export default function Link({ href, children, ...rest }: any) { return <a href={href} {...rest}>{children}</a>; }\n`);
const outfile = join(tmp, "bundle.mjs");
await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  jsx: "automatic",
  logLevel: "error",
  alias: { "@": ROOT, "next/link": join(tmp, "next-link.tsx") },
  loader: { ".css": "empty", ".json": "json" },
  external: ["react", "react-dom", "react/jsx-runtime", "framer-motion", "socket.io-client", "lucide-react", "@base-ui/*"],
  nodePaths: [join(ROOT, "node_modules")],
});
writeFileSync(join(tmp, "package.json"), JSON.stringify({ type: "module" }));
symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules"), "dir");
const M = await import(pathToFileURL(outfile).href);
const { createElement: h } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

function renderOk(el) {
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.map(String).join(" "));
  let html = "";
  try {
    html = renderToStaticMarkup(el);
  } catch (e) {
    errors.push(String(e?.message ?? e));
  } finally {
    console.error = origError;
  }
  return { html, errors };
}

{
  // No tab with this id (what the page sees before the hub's state arrives).
  const r = renderOk(h(M.StagingPanel, { tabId: "no-such-tab" }));
  check("StagingPanel renders nothing for a tab that is not there yet", r.errors.length === 0 && r.html === "", r.errors);
  const r2 = renderOk(h(M.PreviewTabs, {}));
  check("the preview tabs render with the store's tabs", r2.errors.length === 0 && r2.html.length > 0, r2.errors);
  const tabs = Object.keys(M.store.getState().previewTabs ?? {});
  check("the store has preview tabs", tabs.length > 0, tabs);
  for (const id of tabs) {
    const r3 = renderOk(h(M.StagingPanel, { tabId: id }));
    if (r3.errors.length) check(`StagingPanel ${id} renders`, false, r3.errors);
  }
  check("StagingPanel renders every tab", true);

  // The operator page itself (server render: no hub, no OBS yet).
  const r4 = renderOk(h(M.ControlsPage, {}));
  check("the /controls page renders without errors", r4.errors.length === 0, r4.errors);
  for (const label of ["TRANSITION", "Cut to Standby", "Stop voice now", "Freeze agents", "Agent Mode", "Alert sync", "Speaking", "Program", "Preview bus", "Overlays on air"]) {
    if (!r4.html.includes(label)) check(`/controls shows "${label}"`, false);
  }
  check("/controls shows the live status, TRANSITION and the emergency controls", ["TRANSITION", "Cut to Standby", "Stop voice now", "Freeze agents", "Agent Mode", "Alert sync"].every((l) => r4.html.includes(l)));
  check("/controls lists every registered overlay as a toggle", M.store && r4.html.split('role="switch"').length - 1 >= 6, r4.html.split('role="switch"').length - 1);
}

// ---------------------------------------------------------------------------
console.log("3. Operator view model (lib/controls/operator.mjs)");
{
  const O = M.ops;
  const scenes = [
    { sceneName: "Standby", sceneUuid: "u1" },
    { sceneName: "Quiet Weather", sceneUuid: "u2" },
    { sceneName: "Outlook", sceneUuid: "u3" },
    { sceneName: "Multi-Cam", sceneUuid: "u4" },
    { sceneName: "Split View", sceneUuid: "u5" },
    { sceneName: "Warning Focus", sceneUuid: "u6" },
    { sceneName: "Radar Wide", sceneUuid: "u7" },
  ];
  const list = O.sceneButtons(scenes, "u7", "u6");
  check("scene buttons in OBS UI order, Radar Wide first, Standby last", list.map((s) => s.name).join(",") === "Radar Wide,Warning Focus,Split View,Multi-Cam,Outlook,Quiet Weather,Standby", list.map((s) => s.name));
  check("scene buttons carry their /N", list[0].number === 7 && list[6].number === 1, list);
  check("program and preview scenes are marked", list[0].program && !list[0].preview && list[1].preview && !list[1].program);
  const missing = O.sceneButtons(scenes.slice(1), null, null);
  check("a scene OBS does not have is shown as missing, not hidden", missing.find((s) => s.name === "Standby")?.missing === true && missing.length === 7);
  const extra = O.sceneButtons([...scenes, { sceneName: "Test", sceneUuid: "x" }], null, null);
  check("an extra OBS scene is listed after the seven", extra.length === 8 && extra[7].name === "Test" && extra[7].extra === true);
  check("standby scene found by name", O.standbyScene(scenes)?.sceneUuid === "u1" && O.standbyScene([]) === null);

  const now = Date.parse("2026-12-22T19:00:00Z");
  check("alert sync: no data yet", O.alertSyncSummary(null, 0, now).state === "waiting");
  const data = { mode: "replay", generatedAt: "2026-12-14T22:00:00Z", status: { state: "ok", stale: false, lastSuccessAt: "2026-12-14T22:00:00Z", consecutiveFailures: 0, error: null, activeCount: 12 }, bug: { rate: 10 } };
  const s1 = O.alertSyncSummary(data, now - 4000, now);
  check("alert sync: replay, ok, 12 active, received 4 s ago", s1.state === "ok" && s1.mode === "replay" && s1.active === 12 && s1.receivedAgoS === 4, s1);
  const s2 = O.alertSyncSummary({ ...data, mode: "live", status: { ...data.status, state: "stale", stale: true, consecutiveFailures: 3, error: "HTTP 503" } }, now - 1000, now);
  check("alert sync: stale with the error", s2.state === "stale" && s2.error === "HTTP 503" && s2.failures === 3, s2);
  const s3 = O.alertSyncSummary(data, now - 5 * 60_000, now);
  check("alert sync: hub has not heard from the sync for 5 min -> stale", s3.state === "stale" && s3.hubSilent === true, s3);

  check("voice: nobody speaking", O.voiceSummary({ mode: "live", current: null, queue: [], onAir: "cheif" }).speaking === null);
  const v = O.voiceSummary({ mode: "dry-run", current: { id: "a", speaker: "cheif", priority: "urgent", sentence: 2, sentences: 4 }, queue: [{ id: "b" }, { id: "c" }], onAir: "cheif" });
  check("voice: who is speaking, queue length, muted flag", v.speaking === "Cheif" && v.queued === 2 && v.muted === false && v.dryRun === true, v);
  check("voice: on air nobody = muted", O.voiceSummary({ mode: "live", current: null, queue: [], onAir: null }).muted === true);
  check("speaker names", O.speakerName("cheif") === "Cheif" && O.speakerName("gale") === "Gale" && O.speakerName(null) === "Nobody");
}

console.log("\nHub restart: the browser keeps its overlays (lib/hub-state.mjs, lib/store.ts)");
{
  const { isEmptyHubState } = await import("../lib/hub-state.mjs");
  const tabs = (n) => Object.fromEntries(["green", "yellow", "blue", "purple", "red"].map((id) => [id, { id, overlays: Array.from({ length: n }, (_, i) => ({ id: `o${i}`, enabled: false })), overlayProps: {} }]));
  check("the hub's fresh default (nothing live, empty tabs) is empty", isEmptyHubState({ live: [], previewTabs: tabs(0) }) && isEmptyHubState(null));
  check("a browser's state (overlays registered, even all off) is not empty", !isEmptyHubState({ live: [{ id: "radar", enabled: false }], previewTabs: tabs(0) }) && !isEmptyHubState({ live: [], previewTabs: tabs(3) }));
  const src = (await import("node:fs")).readFileSync(join(ROOT, "lib/store.ts"), "utf8");
  check("the store pushes its own state to an empty hub instead of adopting it", /isEmptyHubState\(remoteState\) && !isEmptyHubState\(state\)[\s\S]{0,80}s\.emit\("state:update", state\)/.test(src));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
