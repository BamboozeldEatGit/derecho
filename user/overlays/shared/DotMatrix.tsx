// Dot-matrix texture (Figma Overlays 96:3419 new alert box, 96:3557 lower
// third): square cells in one colour on a fixed pitch with small gaps, each
// cell's brightness from a ramp (strong at the right edge, fading out toward
// the left, diagonally for the alert box) plus soft blotches and per-cell
// jitter. Decorative art inside the overlay, drawn in code: deterministic
// (same seed, same cells, server and client alike) and static.
//
// The caller positions and clips it; this draws an SVG of `width` x `height`.

export type DotMatrixFade = "diagonal" | "left";

export interface DotMatrixProps {
  color: string;
  width: number;
  height: number;
  /** Cell pitch (px). */
  pitch: number;
  /** Square cell size (px); pitch - cell is the gap. */
  cell: number;
  fade: DotMatrixFade;
  seed?: number;
}

export interface DotCell {
  x: number;
  y: number;
  a: number;
}

function hash(i: number, j: number, seed: number): number {
  let h = (i * 374761393 + j * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1 on a grid of `scale` cells. */
function blotch(c: number, r: number, scale: number, seed: number): number {
  const x = c / scale;
  const y = r / scale;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const s = (t: number) => t * t * (3 - 2 * t);
  const fx = s(x - i);
  const fy = s(y - j);
  const a = hash(i, j, seed);
  const b = hash(i + 1, j, seed);
  const d = hash(i, j + 1, seed);
  const e = hash(i + 1, j + 1, seed);
  return a + (b - a) * fx + (d - a) * fy + (a - b - d + e) * fx * fy;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The cells and their opacity (0..1). Cells too faint to see are left out. Pure. */
export function dotMatrixCells({ width, height, pitch, cell, fade, seed = 7 }: Omit<DotMatrixProps, "color">): DotCell[] {
  const cols = Math.ceil(width / pitch);
  const rows = Math.ceil(height / pitch);
  const inset = (pitch - cell) / 2;
  // Anchor the grid to the bottom-right corner so the dense side always lines up.
  const x0 = width - cols * pitch;
  const y0 = height - rows * pitch;
  const out: DotCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = (c + 0.5) / cols; // 0 left .. 1 right
      const v = (r + 0.5) / rows; // 0 top .. 1 bottom
      let ramp: number;
      if (fade === "diagonal") {
        // Edge runs from near the right at the top to near the left at the bottom.
        const edge = 0.7 - 0.72 * v;
        ramp = (u - edge) / 0.5;
      } else {
        ramp = (u - 0.05) / 0.55;
      }
      const soft = blotch(c, r, 3, seed) - 0.5; // blotches a few cells wide
      const jitter = hash(c, r, seed + 101) - 0.5; // per-cell brightness
      const a = clamp01(ramp + soft * 1.1 + jitter * 0.3) * (0.62 + 0.38 * clamp01(ramp));
      if (a < 0.04) continue;
      out.push({ x: x0 + c * pitch + inset, y: y0 + r * pitch + inset, a: Math.round(a * 100) / 100 });
    }
  }
  return out;
}

export default function DotMatrix(props: DotMatrixProps) {
  const { color, width, height, cell } = props;
  const cells = dotMatrixCells(props);
  return (
    <svg data-part="dot-matrix" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden style={{ display: "block" }}>
      <g fill={color} data-color={color}>
        {cells.map((d) => (
          <rect key={`${d.x},${d.y}`} x={d.x} y={d.y} width={cell} height={cell} fillOpacity={d.a} />
        ))}
      </g>
    </svg>
  );
}
