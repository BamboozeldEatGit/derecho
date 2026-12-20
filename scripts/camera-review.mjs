#!/usr/bin/env node
// A human's licence review for one cached camera source. camera-scout saves a
// source as "unclear" when its terms page also has restrictive language; after
// you have read the terms yourself, this sets the verdict you chose. It
// re-reads the terms page and refuses a quote that is not on it. The review
// stands for later 30-day re-checks while the terms text is unchanged.
//
// Usage:
//   npm run cameras:review -- --list
//   npm run cameras:review -- <id> --verdict allowed_with_attribution --by "Hussain" [--quote "..."] [--attribution "..."] [--note "..."]

import { loadCache, describeSources, reviewSource } from "../lib/cameras/index.mjs";

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};

if (!args.length || args.includes("--list")) {
  for (const s of describeSources(loadCache())) {
    console.log(`${s.id}  ${s.verdict}${s.usable ? " (usable)" : ""}  ${s.termsUrl}`);
    if (!s.usable) console.log(`    not usable: ${s.notUsableBecause.join("; ")}`);
  }
  process.exit(0);
}

try {
  const r = await reviewSource({ id: args[0], verdict: opt("verdict"), by: opt("by"), quote: opt("quote"), attribution: opt("attribution"), note: opt("note") });
  console.log(`${r.saved.id}: ${r.saved.verdict}, reviewed by ${r.saved.reviewedBy} at ${r.saved.reviewedAt}. Usable: ${r.usable.usable}${r.usable.usable ? "" : ` (${r.usable.reasons.join("; ")})`}`);
  if (r.restrictiveLanguage.length) console.log(`Restrictive language on the page (you accepted it):\n  - ${r.restrictiveLanguage.join("\n  - ")}`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
