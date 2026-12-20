"""Derecho radar v1: pure helpers shared by the ingester and its tests.

Only numpy and Pillow are needed here, so scripts/test-radar.mjs can check the
real ingester colour mapping without eccodes, cfgrib or Flask installed.
"""

import io
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image


def _find_palette() -> Path:
    """Locate the one shared palette file (lib/radar/palette.json).

    Order: RADAR_PALETTE_PATH env, next to this file (copied in by the
    Dockerfile), then the repo's lib/radar/palette.json.
    """
    candidates = []
    env = os.environ.get("RADAR_PALETTE_PATH")
    if env:
        candidates.append(Path(env))
    here = Path(__file__).resolve().parent
    candidates.append(here / "palette.json")
    candidates.append(here.parent.parent / "lib" / "radar" / "palette.json")
    for c in candidates:
        if c.is_file():
            return c
    raise FileNotFoundError(
        "Shared radar palette not found (looked in: "
        + ", ".join(str(c) for c in candidates)
        + "). Set RADAR_PALETTE_PATH or build the image from the repo root."
    )


PALETTE_PATH = _find_palette()
with open(PALETTE_PATH, "r", encoding="utf-8") as _f:
    PALETTE = json.load(_f)

PALETTE_COLOURS = PALETTE["colours"]            # {level: hex}
PALETTE_BREAKPOINTS = PALETTE["breakpoints"]    # [[lo, hi|null], ...]
PALETTE_LEVELS = PALETTE["levels"]              # [level, ...]
PALETTE_NO_DATA_INDEX = PALETTE["noDataIndex"]  # 255


def quantize_dbz(dbz: np.ndarray) -> np.ndarray:
    """Map dBZ to a palette level index (0-8), or no-data (255).

    Uses the shared breakpoints 5/15/25/35/45/50/55/60/65+. Below 5 dBZ,
    NaN and missing values all become the no-data index (alpha 0).
    """
    dbz = np.asarray(dbz, dtype=np.float32)
    out = np.full(dbz.shape, PALETTE_NO_DATA_INDEX, dtype=np.uint8)
    valid = np.isfinite(dbz)
    for i, _level in enumerate(PALETTE_LEVELS):
        lo, hi = PALETTE_BREAKPOINTS[i]
        mask = valid & (dbz >= lo)
        if hi is not None:
            mask &= dbz < hi
        out[mask] = i
        valid &= ~mask
    return out


def hex_to_rgb(hex_str: str) -> tuple:
    h = hex_str.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def indices_to_rgba(indices: np.ndarray) -> np.ndarray:
    """Palette indices to RGBA. Data pixels are opaque, no-data is (0,0,0,0)."""
    rgba = np.zeros((indices.shape[0], indices.shape[1], 4), dtype=np.uint8)
    for i, level in enumerate(PALETTE_LEVELS):
        mask = indices == i
        if not np.any(mask):
            continue
        r, g, b = hex_to_rgb(PALETTE_COLOURS[level])
        rgba[mask] = (r, g, b, 255)
    return rgba


def render_png(indices: np.ndarray) -> bytes:
    img = Image.fromarray(indices_to_rgba(indices), mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def valid_time_from_coords(coords: dict):
    """Return the GRIB valid time as an aware UTC datetime, or None.

    Only the GRIB's own valid_time is used. Never the wall clock: the caller
    skips the frame when this returns None.
    """
    vt = coords.get("valid_time")
    if vt is None:
        return None
    try:
        arr = np.asarray(vt).reshape(-1)
        if arr.size == 0:
            return None
        v = np.datetime64(arr[0], "us")
        if np.isnat(v):
            return None
        dt = v.astype(datetime)
    except Exception:
        return None
    if not isinstance(dt, datetime):
        return None
    return dt.replace(tzinfo=timezone.utc)


def normalise_grid(data: np.ndarray, lats: np.ndarray, lons: np.ndarray):
    """Put the grid north-up, west-left, with longitudes in -180..180.

    Returns (data, [west, south, east, north]) where the bounds are the outer
    cell edges, so a renderer can crop the texture to any view exactly.
    """
    lats = np.asarray(lats, dtype=np.float64).reshape(-1)
    lons = np.asarray(lons, dtype=np.float64).reshape(-1)
    lons = np.where(lons > 180.0, lons - 360.0, lons)
    if lats.size > 1 and lats[0] < lats[-1]:
        data = data[::-1, :]
        lats = lats[::-1]
    if lons.size > 1 and lons[0] > lons[-1]:
        data = data[:, ::-1]
        lons = lons[::-1]
    dlat = abs(lats[1] - lats[0]) if lats.size > 1 else 0.0
    dlon = abs(lons[1] - lons[0]) if lons.size > 1 else 0.0
    bounds = [
        round(float(lons[0] - dlon / 2), 4),
        round(float(lats[-1] - dlat / 2), 4),
        round(float(lons[-1] + dlon / 2), 4),
        round(float(lats[0] + dlat / 2), 4),
    ]
    return data, bounds


# ---------------------------------------------------------------------------
# Replay: which archived frames match the replay clock
# ---------------------------------------------------------------------------

def parse_utc(iso: str):
    """ISO-8601 (Z or offset) to an aware UTC datetime, or None."""
    if not iso or not isinstance(iso, str):
        return None
    try:
        dt = datetime.fromisoformat(iso.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def select_replay_frames(entries: list, at: datetime, max_frames: int = 12, max_age_min: int = 30) -> list:
    """The archived frames to show at replay time `at`, oldest first.

    Exactly what live would have had at that moment: frames whose GRIB valid
    time is at or before `at` and no more than `max_age_min` older, the newest
    `max_frames` of them. Nothing after `at` (the future) is ever returned.
    An empty list means no archived frame for that time (the overlay shows its
    unavailable state; it never falls back to live).
    """
    if at is None:
        return []
    lo = at.timestamp() - max_age_min * 60
    keep = []
    for e in entries:
        t = parse_utc(e.get("validTimeUtc")) if isinstance(e, dict) else None
        if t is None:
            continue
        ts = t.timestamp()
        if lo < ts <= at.timestamp():
            keep.append((ts, e))
    keep.sort(key=lambda p: p[0])
    return [e for _, e in keep][-max_frames:] if max_frames > 0 else []
