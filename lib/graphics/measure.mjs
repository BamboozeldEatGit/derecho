// Text measurement for the graphics composer, without a browser: Geist and
// Geist Mono advance widths (per 1000 units of font size), measured once from
// the font files in Chromium (canvas measureText; Geist Light 300, Regular 400,
// Medium 500, Geist Mono 400). Kerning is ignored, so every width gets a small
// safety margin: a line that measures as fitting here fits on air.
//
// The hub and the meteorologists' tool lay a graphic out with this before it
// goes on air; the overlay draws exactly those lines, never re-wrapping them.

import WIDTHS from "./geist-widths.json" with { type: "json" };

/** Extra width on every measured run (kerning, rendering differences). */
export const SAFETY = 1.04;

/** Type styles on air (docs/DESIGN.md §3; 20 px floor on the live stream, 18 px for chip labels). */
export const TYPE = {
  display: { face: "light", size: 96, line: 104, tracking: -0.02 },
  displaySm: { face: "light", size: 88, line: 96, tracking: -0.02 },
  h1: { face: "regular", size: 48, line: 56, tracking: -0.02 },
  h2: { face: "regular", size: 32, line: 40, tracking: -0.01 },
  h3: { face: "medium", size: 20, line: 28, tracking: 0 },
  body: { face: "regular", size: 20, line: 28, tracking: 0 },
  label: { face: "medium", size: 20, line: 24, tracking: 0.04, caps: true },
  chip: { face: "medium", size: 18, line: 24, tracking: 0 },
  data: { face: "mono", size: 20, line: 28, tracking: 0 },
  unit: { face: "regular", size: 32, line: 40, tracking: -0.01 },
};

const FALLBACK = { light: 600, regular: 620, medium: 640, mono: 600 };

/** Width in px of `text` in a TYPE style (one line, no wrapping). */
export function textWidth(text, style) {
  const s = typeof style === "string" ? TYPE[style] : style;
  const table = WIDTHS[s.face] ?? WIDTHS.regular;
  const str = s.caps ? String(text ?? "").toUpperCase() : String(text ?? "");
  let units = 0;
  let n = 0;
  for (const raw of str) {
    const ch = raw === "\u00A0" ? " " : raw;
    units += table[ch] ?? FALLBACK[s.face] ?? 620;
    n++;
  }
  const w = (units / 1000) * s.size + Math.max(0, n - 1) * (s.tracking ?? 0) * s.size;
  return Math.ceil(w * SAFETY);
}

/**
 * Greedy word wrap into lines no wider than `width`. Returns null when one
 * word alone is wider than the line (it would have to be cut).
 * @returns {string[] | null}
 */
export function wrapText(text, style, width) {
  // Split on ordinary spaces only: a no-break space (U+00A0) keeps "7 AM CT" together.
  const words = String(text ?? "").trim().split(/[ \t]+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, style) <= width) {
      cur = next;
      continue;
    }
    if (!cur) return null;
    lines.push(cur);
    if (textWidth(w, style) > width) return null;
    cur = w;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Characters the width table knows (anything else is measured with a wide fallback). */
export function knownChar(ch, face = "regular") {
  return (WIDTHS[face] ?? {})[ch] != null;
}
