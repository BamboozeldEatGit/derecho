#!/usr/bin/env node
// crew-art: turn the Figma exports of the Crew component set (file
// g8XfnnEMf3jwJkGEzMCWJm, node 46:15203, 22 variants) in public/crew/*.svg into
// lib/overlays/crew-art.json, the geometry the crew overlay draws from.
//
// The SVGs are Figma's own export (GET /v1/images?format=svg&svg_include_id=true),
// unedited: Ring (forest disc), Orb (radial gradient) and the Eyes group. The
// overlay draws Ring and Orb itself (so the ring can pulse with the voice) and
// takes the eye elements and the gradient from here, in the export's
// coordinates (ring centre 154,154; the overlay's viewBox is the ring's box).
//
// Re-export after a Figma change, then: node scripts/crew-art.mjs

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "public/crew");
const OUT = join(ROOT, "lib/overlays/crew-art.json");

const attrs = (s) => Object.fromEntries([...s.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (v) => (v != null && /^-?[\d.]+$/.test(v) ? Number(v) : v);

const art = { source: "Figma g8XfnnEMf3jwJkGEzMCWJm 46:15203 (Crew), SVG export", ring: null, orb: null, gradient: null, orbStops: {}, eyes: {} };
for (const f of readdirSync(DIR).filter((x) => x.endsWith(".svg")).sort()) {
  const [character, expression] = f.replace(/\.svg$/, "").split("-");
  const svg = readFileSync(join(DIR, f), "utf8");
  const ring = attrs(svg.match(/<circle id="Ring"([^>]*)\/>/)[1]);
  const orb = attrs(svg.match(/<circle id="Orb"([^>]*)\/>/)[1]);
  art.ring ??= { cx: num(ring.cx), cy: num(ring.cy), r: num(ring.r), fill: ring.fill };
  art.orb ??= { cx: num(orb.cx), cy: num(orb.cy), r: num(orb.r) };
  const grad = attrs(svg.match(/<radialGradient([^>]*)>/)[1]);
  art.gradient ??= { gradientTransform: grad.gradientTransform };
  const stops = [...svg.matchAll(/<stop([^>]*)\/>/g)].map((m) => {
    const a = attrs(m[1]);
    return { offset: Number(a.offset ?? 0), color: a["stop-color"] };
  });
  // Cheif mint, Gale blue; Angry red on both (Figma rule: red is only for Angry).
  const orbKey = expression === "angry" ? "angry" : character;
  art.orbStops[orbKey] ??= stops;
  const eyes = svg.match(/<g id="Eyes">([\s\S]*?)<\/g>/)[1];
  const els = [...eyes.matchAll(/<(ellipse|circle|path)([^>]*)\/>/g)].map((m) => {
    const a = attrs(m[2]);
    delete a.id;
    return { tag: m[1], attrs: Object.fromEntries(Object.entries(a).map(([k, v]) => [k, num(v)])) };
  });
  // Per character: Figma's export rounds a few coordinates differently (0.001 px).
  (art.eyes[character] ??= {})[expression] = els;
}
writeFileSync(OUT, JSON.stringify(art, null, 1) + "\n");
console.log(`wrote ${OUT}: ${Object.keys(art.eyes.cheif).length} expressions x ${Object.keys(art.eyes).length} characters, orbs ${Object.keys(art.orbStops).join(", ")}`);
