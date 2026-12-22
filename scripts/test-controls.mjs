#!/usr/bin/env node
// test:controls — the operator page (/controls) and everything it renders.
//
// 1. Rules of Hooks on every UI file /controls pulls in (the page, its
//    components, the preview tabs, every registered overlay and their shared
//    parts): a hook after an early return or inside a condition is what threw
//    "Minified React error #310" on /controls on Dec 22 2026 (StagingPanel
//    returned null before its useCallback hooks while the hub had no tabs yet).
// 2. A server render of the preview tabs through state changes (no tabs yet ->
//    tabs), so a crash in render shows here without a browser.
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
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
