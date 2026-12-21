#!/usr/bin/env python3
"""Build MapLibre SDF glyph ranges (.pbf) for the radar basemap from Geist.

The radar map's place labels are drawn by MapLibre, which needs fonts as
signed-distance-field glyph ranges (`<fontstack>/<start>-<end>.pbf`, 256 code
points each), not as TTF/WOFF. This script makes them from the Geist TTFs
(SIL Open Font License 1.1) so the labels use the show's typeface, served by
Next.js from `public/radar/glyphs/` with no third-party font host.

    pip install freetype-py numpy scipy
    python scripts/radar-glyphs.py --font Geist-Regular.ttf --name "Geist Regular" \\
                                   --font Geist-SemiBold.ttf --name "Geist SemiBold"

Get the TTFs from https://github.com/vercel/geist-font (or Google Fonts,
"Geist"). Output: public/radar/glyphs/<name>/<start>-<end>.pbf for every range
0-255 ... 65280-65535 (ranges the font has no glyphs in are written empty, so
MapLibre never gets a 404).

Format (MapLibre / Mapbox glyphs.proto), the same metrics as node-fontnik:
24 px em, 3 px buffer, SDF radius 8, cutoff 0.25, `top` = bitmap top - 26
(26 = the 24 px ascender MapLibre's label placement is tuned to; checked against
OpenFreeMap's Noto Sans ranges: "A" has top -9 with a 17 px bitmap).
The SDF is computed on a 4x supersampled render and sampled back at 24 px.
"""

from __future__ import annotations

import argparse
import math
from pathlib import Path

import freetype
import numpy as np
from scipy.ndimage import distance_transform_edt

SIZE = 24
BUFFER = 3
RADIUS = 8.0
CUTOFF = 0.25
TOP_OFFSET = 26
SS = 4  # supersampling factor


# --- protobuf (hand-rolled; three tiny messages) ---------------------------

def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _zigzag(n: int) -> int:
    return (n << 1) ^ (n >> 63)


def _key(field: int, wire: int) -> bytes:
    return _varint((field << 3) | wire)


def _bytes_field(field: int, data: bytes) -> bytes:
    return _key(field, 2) + _varint(len(data)) + data


def _uint_field(field: int, n: int) -> bytes:
    return _key(field, 0) + _varint(n)


def _sint_field(field: int, n: int) -> bytes:
    return _key(field, 0) + _varint(_zigzag(n))


def glyph_message(g: dict) -> bytes:
    msg = _uint_field(1, g["id"])
    if g["bitmap"]:
        msg += _bytes_field(2, g["bitmap"])
    msg += _uint_field(3, g["width"]) + _uint_field(4, g["height"])
    msg += _sint_field(5, g["left"]) + _sint_field(6, g["top"]) + _uint_field(7, g["advance"])
    return msg


def range_pbf(name: str, start: int, glyphs: list[dict]) -> bytes:
    stack = _bytes_field(1, name.encode()) + _bytes_field(2, f"{start}-{start + 255}".encode())
    for g in glyphs:
        stack += _bytes_field(3, glyph_message(g))
    return _bytes_field(1, stack)


# --- SDF ---------------------------------------------------------------------

def render_glyph(face: freetype.Face, cp: int) -> dict | None:
    if face.get_char_index(cp) == 0:
        return None
    face.load_char(chr(cp), freetype.FT_LOAD_RENDER | freetype.FT_LOAD_NO_HINTING)
    slot = face.glyph
    bmp = slot.bitmap
    advance = int(round(slot.advance.x / 64 / SS))
    w96, h96 = bmp.width, bmp.rows
    if w96 == 0 or h96 == 0:
        return {"id": cp, "bitmap": b"", "width": 0, "height": 0, "left": 0, "top": -TOP_OFFSET, "advance": advance}

    L, T = slot.bitmap_left, slot.bitmap_top
    img = np.array(bmp.buffer, dtype=np.uint8).reshape(h96, bmp.pitch)[:, :w96]

    # glyph box in 24 px units (y up)
    left = math.floor(L / SS)
    right = math.ceil((L + w96) / SS)
    top = math.ceil(T / SS)
    bottom = math.floor((T - h96) / SS)
    w, h = right - left, top - bottom

    # padded supersampled canvas covering the 24 px box plus the buffer
    pad = (BUFFER + 2) * SS
    cw = (w + 2 * BUFFER) * SS + 2 * pad
    ch = (h + 2 * BUFFER) * SS + 2 * pad
    canvas = np.zeros((ch, cw), dtype=np.uint8)
    # canvas origin (0,0) sits at 24 px coord (left - BUFFER, top + BUFFER) minus pad
    ox = (L - (left - BUFFER) * SS) + pad
    oy = ((top + BUFFER) * SS - T) + pad
    canvas[oy:oy + h96, ox:ox + w96] = img

    inside = canvas >= 128
    d_out = distance_transform_edt(~inside)
    d_in = distance_transform_edt(inside)
    signed = (d_out - d_in) / SS  # px at 24 px, positive outside

    bw, bh = w + 2 * BUFFER, h + 2 * BUFFER
    out = np.zeros((bh, bw), dtype=np.uint8)
    for j in range(bh):
        sy = pad + j * SS + SS // 2
        row = signed[sy, pad + SS // 2: pad + bw * SS: SS]
        vals = 255 - 255 * (row / RADIUS + CUTOFF)
        out[j, :] = np.clip(np.round(vals), 0, 255).astype(np.uint8)

    return {"id": cp, "bitmap": out.tobytes(), "width": w, "height": h, "left": left, "top": top - TOP_OFFSET, "advance": advance}


def build(font: Path, name: str, out_root: Path) -> int:
    face = freetype.Face(str(font))
    face.set_pixel_sizes(0, SIZE * SS)
    cps = sorted({cp for cp, _ in face.get_chars() if cp < 65536})
    by_range: dict[int, list[int]] = {}
    for cp in cps:
        by_range.setdefault(cp // 256 * 256, []).append(cp)
    out_dir = out_root / name
    out_dir.mkdir(parents=True, exist_ok=True)
    count = 0
    for start in range(0, 65536, 256):
        glyphs = [g for cp in by_range.get(start, []) if (g := render_glyph(face, cp))]
        count += len(glyphs)
        (out_dir / f"{start}-{start + 255}.pbf").write_bytes(range_pbf(name, start, glyphs))
    return count


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--font", action="append", required=True)
    ap.add_argument("--name", action="append", required=True)
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "public" / "radar" / "glyphs"))
    a = ap.parse_args()
    if len(a.font) != len(a.name):
        raise SystemExit("one --name per --font")
    for font, name in zip(a.font, a.name):
        n = build(Path(font), name, Path(a.out))
        print(f"{name}: {n} glyphs -> {a.out}/{name}/")


if __name__ == "__main__":
    main()
