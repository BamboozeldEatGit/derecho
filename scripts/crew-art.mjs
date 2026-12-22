#!/usr/bin/env node
// crew-art: turn the Figma exports of the crew into lib/overlays/crew-art.json,
// the geometry the crew overlay draws from. Figma file g8XfnnEMf3jwJkGEzMCWJm.
//
// Two sources:
//
// 1. The crew states on the Youtube page (public/crew/states/*.svg, Figma's
//    own SVG export, GET /v1/images?format=svg, with the embedded orb raster
//    replaced by orb-6-19.png beside them):
//      6:21 "Cheif"                      disc + orb (the raster 6:19)
//      6:22 "Cheif w/ pointer collapse"  + the soft rim (blurred ellipse r 101)
//      6:26 "Cheif w/ pointer out"       + rim r 95 + the tail pointer (6:30)
//    These are the frame the overlay draws in: 256 x 256, disc r 128 at
//    (128, 128). Disc, rim and pointer are read from the SVG; the orb is a
//    raster in Figma, so its circle, gradient and the two pill eyes are
//    MEASURED from orb-6-19.png (fit below; RMSE 2.2/255 on the orb colour).
//
// 2. The Crew component set 46:15203 (public/crew/<character>-<expression>.svg,
//    22 variants): the eyes of the other ten faces and the Angry/Gale orbs,
//    rescaled from the component's orb (centre 154, r 92.24) onto the state
//    frame's orb. Neutral takes the pill eyes of 6:21 (the component's Neutral
//    still has round eyes).
//
// Re-export after a Figma change, then: node scripts/crew-art.mjs

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "public/crew");
const STATES = join(DIR, "states");
const OUT = join(ROOT, "lib/overlays/crew-art.json");

const attrs = (s) => Object.fromEntries([...s.matchAll(/([a-zA-Z][a-zA-Z0-9-]*)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (v) => (v != null && /^-?[\d.]+$/.test(v) ? Number(v) : v);
const r3 = (v) => Math.round(v * 1000) / 1000;
const hex = (rgb) => "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0").toUpperCase()).join("");
const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** Gale is Cheif with green and blue swapped (component set: #A8EACC -> #A8C9EA, #4ADB94 -> #4A98DB, #3FC985 -> #3F8AC9). */
const toGale = (h) => {
  const [r, g, b] = rgbOf(h);
  return hex([r, b, g]);
};

// ---------------------------------------------------------------------------
// 1. The state frames (6:21, 6:22, 6:26)
// ---------------------------------------------------------------------------

const svg21 = readFileSync(join(STATES, "6-21-cheif.svg"), "utf8");
const svg22 = readFileSync(join(STATES, "6-22-cheif-pointer-collapse.svg"), "utf8");
const svg26 = readFileSync(join(STATES, "6-26-cheif-pointer-out.svg"), "utf8");

const discEl = attrs(svg21.match(/<rect width="256" height="256"([^>]*)\/>/)[1]);
const disc = { cx: 128, cy: 128, r: 128, fill: discEl.fill };

const img = attrs(svg21.match(/<rect x="11"([^>]*)\/>/)[0]);
// The orb raster 6:19 (512 px) is drawn at (11, 11) 233 x 233.
const IMG = { x: Number(img.x), y: Number(img.y), size: Number(img.width), px: 512 };
const S = IMG.size / IMG.px;
const ix = (v) => r3(IMG.x + v * S);
const iy = (v) => r3(IMG.y + v * S);
// Measured on orb-6-19.png: orb circle (alpha) centre (255.75, 256), r 205;
// radial gradient focus at (-0.52, -0.64) orb radii from the centre, radius
// 1.8097 orb radii, stops #B6EDD4 / #64D9A5 at 0.8 orb radii / #3DCF8D;
// eyes are stadiums (#0A0A0A), centres (206.81, 286.24) and (313.38, 261.70),
// long axis 76.9 deg from +x (top leaning left), radius 18.6, half segment 23.0.
const ORB_PX = { cx: 255.75, cy: 256, r: 205 };
const orb = { cx: ix(ORB_PX.cx), cy: iy(ORB_PX.cy), r: r3(ORB_PX.r * S) };
const gradient = { cx: r3(orb.cx - 0.52 * orb.r), cy: r3(orb.cy - 0.64 * orb.r), r: r3(1.8097 * orb.r) };
const cheifStops = [
  { offset: 0, color: "#B6EDD4" },
  { offset: r3(0.8 / 1.8097), color: "#64D9A5" },
  { offset: 1, color: "#3DCF8D" },
];
const EYE = { r: 18.6 * S, half: 23.0 * S, deg: 76.9 };
const pill = (cxPx, cyPx) => {
  const cx = IMG.x + cxPx * S;
  const cy = IMG.y + cyPx * S;
  const ux = Math.cos((EYE.deg * Math.PI) / 180) * EYE.half;
  const uy = Math.sin((EYE.deg * Math.PI) / 180) * EYE.half;
  return {
    tag: "path",
    attrs: { d: `M${r3(cx - ux)} ${r3(cy - uy)}L${r3(cx + ux)} ${r3(cy + uy)}`, stroke: "#0A0A0A", "stroke-width": r3(2 * EYE.r), "stroke-linecap": "round" },
  };
};
const neutralEyes = [pill(206.81, 286.24), pill(313.38, 261.7)];

// The rim: a blurred ellipse behind the orb, r 101 (pointer coming) and r 95 (pointer out).
const rimOf = (svg) => {
  const c = attrs(svg.match(/<circle cx="128" cy="128"([^>]*)\/>/)[1]);
  const lg = svg.match(/<linearGradient id="paint0[^"]*"([^>]*)>([\s\S]*?)<\/linearGradient>/);
  const stops = [...lg[2].matchAll(/<stop([^>]*)\/>/g)].map((m) => attrs(m[1])["stop-color"]);
  const blur = Number(attrs(svg.match(/<feGaussianBlur([^>]*)\/>/)[1]).stdDeviation);
  return { r: Number(c.r), stops, blur };
};
const rim22 = rimOf(svg22);
const rim26 = rimOf(svg26);

// The tail pointer 6:30 as Figma placed it on 6:26, in frame coordinates.
const ptrPath = svg26.match(/<path id="stroke0[^"]*" d="([^"]+)"/)[1];
const pg = svg26.match(/<linearGradient id="paint1[^"]*"([^>]*)>([\s\S]*?)<\/linearGradient>/);
const pga = attrs(pg[1]);
const pgStops = [...pg[2].matchAll(/<stop([^>]*)\/>/g)].map((m) => attrs(m[1])["stop-color"]);
const strokeEl = attrs(svg26.match(/<path d="[^"]+" stroke-width="[^"]+" stroke="[^"]+" mask/)[0]);
// Its tip: the path's farthest point from the frame centre (sampled along the curves).
const pts = [];
{
  const toks = ptrPath.match(/[MLCZ]|-?[\d.]+/g);
  let i = 0;
  let cur = [0, 0];
  let cmd = "M";
  while (i < toks.length) {
    if (/[MLCZ]/.test(toks[i])) cmd = toks[i++];
    if (cmd === "Z") continue;
    const n = (k) => Number(toks[i + k]);
    if (cmd === "M" || cmd === "L") {
      cur = [n(0), n(1)];
      pts.push(cur);
      i += 2;
    } else if (cmd === "C") {
      const [p0, p1, p2, p3] = [cur, [n(0), n(1)], [n(2), n(3)], [n(4), n(5)]];
      for (let s = 1; s <= 40; s++) {
        const t = s / 40;
        const u = 1 - t;
        pts.push([0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]));
      }
      cur = p3;
      i += 6;
    }
  }
}
const tip = pts.reduce((b, p) => (Math.hypot(p[0] - 128, p[1] - 128) > Math.hypot(b[0] - 128, b[1] - 128) ? p : b));
const baseR = Math.min(...pts.map((p) => Math.hypot(p[0] - 128, p[1] - 128)));
const pointer = {
  d: ptrPath,
  /** Figma's aim: centre (128, 128) to the tip, degrees (screen, +y down) */
  aimDeg: r3((Math.atan2(tip[1] - 128, tip[0] - 128) * 180) / Math.PI),
  tipR: r3(Math.hypot(tip[0] - 128, tip[1] - 128)),
  /** the pointer's nearest point to the centre (it sits outside the orb) */
  baseR: r3(baseR),
  gradient: { x1: num(pga.x1), y1: num(pga.y1), x2: num(pga.x2), y2: num(pga.y2) },
  stops: { cheif: pgStops, gale: pgStops.map(toGale) },
  /** Figma: 4 px white stroke inside (export: 8 px masked to the shape) */
  stroke: { color: strokeEl.stroke === "white" ? "#FFFFFF" : strokeEl.stroke, insideWidth: Number(strokeEl["stroke-width"]) / 2 },
};

// ---------------------------------------------------------------------------
// 2. The component set (other faces, Angry orb)
// ---------------------------------------------------------------------------

const eyes = {};
const compStops = {};
let compOrb = null;
for (const f of readdirSync(DIR).filter((x) => x.endsWith(".svg")).sort()) {
  const [character, expression] = f.replace(/\.svg$/, "").split("-");
  const svg = readFileSync(join(DIR, f), "utf8");
  const o = attrs(svg.match(/<circle id="Orb"([^>]*)\/>/)[1]);
  compOrb ??= { cx: num(o.cx), cy: num(o.cy), r: num(o.r) };
  compStops[expression === "angry" ? "angry" : character] ??= [...svg.matchAll(/<stop([^>]*)\/>/g)].map((m) => attrs(m[1])["stop-color"]);
  const g = svg.match(/<g id="Eyes">([\s\S]*?)<\/g>/)[1];
  // Rescale from the component's orb onto the state frame's orb.
  const k = orb.r / compOrb.r;
  const X = (v) => r3(orb.cx + (v - compOrb.cx) * k);
  const Y = (v) => r3(orb.cy + (v - compOrb.cy) * k);
  const L = (v) => r3(v * k);
  const els = [...g.matchAll(/<(ellipse|circle|path)([^>]*)\/>/g)].map((m) => {
    const a = attrs(m[2]);
    delete a.id;
    const out = {};
    for (const [key, v] of Object.entries(a)) {
      if (key === "cx") out[key] = X(Number(v));
      else if (key === "cy") out[key] = Y(Number(v));
      else if (["r", "rx", "ry", "stroke-width"].includes(key)) out[key] = L(Number(v));
      else if (key === "d") {
        // Absolute path commands only in the export (M L H V C Z): x for H, y for V, pairs otherwise.
        out.d = v.replace(/([MLHVCZ])([^MLHVCZ]*)/g, (_s, c, body) => {
          const ns = (body.match(/-?[\d.]+/g) ?? []).map(Number);
          if (c === "H") return "H" + ns.map(X).join(" ");
          if (c === "V") return "V" + ns.map(Y).join(" ");
          return c + ns.map((n, i) => (i % 2 ? Y(n) : X(n))).join(" ");
        });
      } else out[key] = num(v);
    }
    return { tag: m[1], attrs: out };
  });
  (eyes[character] ??= {})[expression] = expression === "neutral" ? neutralEyes : els;
}

// Angry: the component set's red (#F6B3AC / #E5534B / #C2403A) on the state
// frame's stops (Figma has no red state frame). Its rim: the red's light stop
// greyed the way Cheif's rim top (#93C4AC) is, over the red's middle stop.
const ANGRY = compStops.angry;
const ANGRY_RIM = ["#C9A3A0", ANGRY[1]];

const orbStops = {
  cheif: cheifStops,
  gale: cheifStops.map((s) => ({ offset: s.offset, color: toGale(s.color) })),
  angry: cheifStops.map((s, i) => ({ offset: s.offset, color: ANGRY[i] })),
};

const art = {
  source:
    "Figma g8XfnnEMf3jwJkGEzMCWJm: states 6:21 Cheif, 6:22 Cheif w/ pointer collapse, 6:26 Cheif w/ pointer out (Youtube page; orb raster 6:19 measured); other faces from Crew 46:15203",
  frame: 256,
  disc,
  orb,
  gradient,
  orbStops,
  rim: {
    /** 6:22 pointer coming: r 101; 6:26 pointer out: r 95 */
    coming: rim22.r,
    out: rim26.r,
    blur: rim22.blur,
    stops: { cheif: rim22.stops, gale: rim22.stops.map(toGale), angry: ANGRY_RIM },
  },
  pointer,
  /** the blink squashes the eyes toward this line (between the two pill centres) */
  eyeCy: iy((286.24 + 261.7) / 2),
  eyes,
};
writeFileSync(OUT, JSON.stringify(art, null, 1) + "\n");
console.log(
  `wrote ${OUT}: ${Object.keys(art.eyes.cheif).length} expressions x ${Object.keys(art.eyes).length} characters; orb ${JSON.stringify(orb)}; pointer aim ${pointer.aimDeg} deg, tip r ${pointer.tipR}, base r ${pointer.baseR}`,
);
