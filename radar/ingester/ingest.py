#!/usr/bin/env python3
"""Derecho radar v1 ingester.

Downloads NOAA MRMS MergedReflectivityQCComposite_00.50 GRIB2 files from the
public S3 bucket noaa-mrms-pds, decodes them, and serves radar textures + meta
from a local HTTP endpoint (0.0.0.0 inside the container; publish on localhost
only from the host) for the Derecho radar overlay.

Environment:
  RADAR_PORT        HTTP port (default 8077)
  RADAR_FRAMES_DIR  Directory for frame textures + meta.json (default ./frames)
  RADAR_MAX_FRAMES  Rolling window size (default 12)
  RADAR_MAX_AGE_MIN Frames older than this are deleted (default 30)
  RADAR_APP_ORIGIN  App origin for CORS (default http://localhost:3001)
"""

import gzip
import io
import json
import os
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

import numpy as np
import requests
from flask import Flask, jsonify, send_file, abort, make_response
from PIL import Image
import cfgrib

# ---------------------------------------------------------------------------
# Shared palette (lib/radar/palette.json) — colours and dBZ breakpoints
# ---------------------------------------------------------------------------
PALETTE_PATH = Path(__file__).resolve().parent.parent / "palette.json"
with open(PALETTE_PATH, "r") as _f:
    _palette = json.load(_f)

PALETTE_COLOURS = _palette["colours"]           # {level: hex}
PALETTE_BREAKPOINTS = _palette["breakpoints"]   # [[lo, hi|null], ...]
PALETTE_LEVELS = _palette["levels"]             # [level, ...]
PALETTE_NO_DATA_INDEX = _palette["noDataIndex"] # 255

# dBZ quantization: 0.5 dB steps from -30 dBZ, 8-bit indices 0-254,
# PALETTE_NO_DATA_INDEX (255) reserved for no-data / transparent.
DBZ_MIN = -30.0
DBZ_STEP = 0.5

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

PORT = int(os.environ.get("RADAR_PORT", "8077"))
FRAMES_DIR = Path(os.environ.get("RADAR_FRAMES_DIR", str(Path.cwd() / "frames")))
MAX_FRAMES = int(os.environ.get("RADAR_MAX_FRAMES", "12"))
MAX_AGE_MIN = int(os.environ.get("RADAR_MAX_AGE_MIN", "30"))

# Bind to 0.0.0.0 inside the container; the host publishes on localhost only
# via `docker run -p 127.0.0.1:8077:8077`.
HOST = "0.0.0.0"

# NOAA MRMS public S3 bucket (anonymous HTTPS).
MRMS_BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com"
MRMS_PRODUCT_PREFIX = "CONUS/MergedReflectivityQCComposite_00.50"

# App origin for CORS headers on frame/latest endpoints.
APP_ORIGIN = os.environ.get("RADAR_APP_ORIGIN", "http://localhost:3001")

# ---------------------------------------------------------------------------
# Frame storage
# ---------------------------------------------------------------------------

FRAMES_DIR.mkdir(parents=True, exist_ok=True)

# In-memory index of frames (newest first).
frames_index = []
frames_lock = threading.Lock()

app = Flask(__name__)


def _cors_headers() -> dict:
    return {"Access-Control-Allow-Origin": APP_ORIGIN, "Vary": "Origin"}


# ---------------------------------------------------------------------------
# MRMS S3 listing
# ---------------------------------------------------------------------------

def list_latest_mrms_key() -> str | None:
    """List the newest MRMS MergedReflectivityQCComposite_00.50 key from S3."""
    prefix = MRMS_PRODUCT_PREFIX + "/"
    try:
        resp = requests.get(MRMS_BUCKET, params={"prefix": prefix, "max-keys": "1000"}, timeout=30)
        resp.raise_for_status()
    except Exception as e:
        print(f"[ingester] S3 list error: {e}", flush=True)
        return None

    import re
    keys = re.findall(r"<Key>([^<]+)</Key>", resp.text)
    grib_keys = [k for k in keys if k.endswith(".grib2.gz")]
    if not grib_keys:
        return None
    grib_keys.sort()
    return grib_keys[-1]


# ---------------------------------------------------------------------------
# Download, decode, quantize
# ---------------------------------------------------------------------------

def download_grib2(key: str) -> bytes:
    """Download and gunzip a MRMS GRIB2 file from S3."""
    url = f"{MRMS_BUCKET}/{key}"
    resp = requests.get(url, timeout=60)
    resp.raise_for_status()
    return gzip.decompress(resp.content)


def decode_grib2(raw: bytes) -> dict:
    """Decode GRIB2 bytes into dBZ data + metadata using cfgrib/xarray.

    Returns dict with:
      - dbz: 2D numpy array of dBZ (float32), NaN for missing
      - validTimeUtc: ISO-8601 string from the GRIB valid time
      - width, height: grid dimensions
      - bounds: [west, south, east, north]
      - projection: grid mapping name
    Raises ValueError if the GRIB has no valid time (caller must skip the frame).
    """
    tmp_path = FRAMES_DIR / "_tmp.grib2"
    tmp_path.write_bytes(raw)

    try:
        ds = cfgrib.open_dataset(
            str(tmp_path),
            backend_kwargs={"filter_by_keys": {"typeOfLevel": "heightAboveGround"}},
        )
    except Exception:
        ds = cfgrib.open_dataset(str(tmp_path))

    var = None
    for name in ds.data_vars:
        v = ds[name]
        if "reflectivity" in name.lower() or "refl" in name.lower():
            var = v
            break
    if var is None:
        var = ds[list(ds.data_vars)[0]]

    data = var.values.astype(np.float32)
    if hasattr(var, "attrs") and "_FillValue" in var.attrs:
        data = np.where(data == var.attrs["_FillValue"], np.nan, data)
    data = np.where(data == -9999, np.nan, data)
    data = np.where(data == -999.0, np.nan, data)

    # Valid time from the GRIB itself, never the clock. Skip frame if absent.
    valid_time = None
    if "valid_time" in ds.coords:
        vt = ds.coords["valid_time"].values
        if hasattr(vt, "item"):
            valid_time = np.datetime64(vt).astype("datetime64[us]").astype(datetime)
        else:
            valid_time = datetime.fromisoformat(str(vt))
    elif "time" in ds.coords:
        vt = ds.coords["time"].values
        valid_time = np.datetime64(vt).astype("datetime64[us]").astype(datetime)

    if valid_time is None:
        raise ValueError("GRIB has no valid time; skipping frame")

    if valid_time.tzinfo is None:
        valid_time = valid_time.replace(tzinfo=timezone.utc)

    lats = ds.coords["latitude"].values
    lons = ds.coords["longitude"].values
    west = float(np.min(lons))
    east = float(np.max(lons))
    south = float(np.min(lats))
    north = float(np.max(lats))

    height, width = data.shape

    return {
        "dbz": data,
        "validTimeUtc": valid_time.isoformat(),
        "width": int(width),
        "height": int(height),
        "bounds": [round(west, 4), round(south, 4), round(east, 4), round(north, 4)],
        "projection": getattr(ds, "grid_mapping", "latlon") or "latlon",
    }


def quantize_dbz(dbz: np.ndarray) -> np.ndarray:
    """Quantize dBZ to palette level index (0-8) or no-data (255).

    Maps each dBZ value to the shared palette breakpoints:
    below 5 dBZ and no-data are fully transparent (index 255).
    """
    out = np.full(dbz.shape, PALETTE_NO_DATA_INDEX, dtype=np.uint8)
    valid = ~np.isnan(dbz)
    for i, level in enumerate(PALETTE_LEVELS):
        [lo, hi] = PALETTE_BREAKPOINTS[i]
        mask = valid & (dbz >= lo)
        if hi is not None:
            mask &= dbz < hi
        out[mask] = i
        valid &= ~mask
    return out


def hex_to_rgb(hex_str: str) -> tuple[int, int, int]:
    h = hex_str.lstrip("#")
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))


def render_png(indices: np.ndarray, width: int, height: int) -> bytes:
    """Render the quantized dBZ indices as a PNG using the Derecho palette.

    Each palette index maps to its colour. Index 255 (no-data / below 5 dBZ)
    is fully transparent (alpha 0).
    """
    colours = [hex_to_rgb(PALETTE_COLOURS[level]) for level in PALETTE_LEVELS]

    # Build RGBA pixel array directly so index 255 is transparent.
    rgba = np.zeros((indices.shape[0], indices.shape[1], 4), dtype=np.uint8)
    for i, level in enumerate(PALETTE_LEVELS):
        mask = indices == i
        if not np.any(mask):
            continue
        r, g, b = colours[i]
        rgba[mask, 0] = r
        rgba[mask, 1] = g
        rgba[mask, 2] = b
        rgba[mask, 3] = 255  # opaque for data pixels
    # Index 255 stays (0,0,0,0) = fully transparent.

    img = Image.fromarray(rgba, mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Frame lifecycle
# ---------------------------------------------------------------------------

def process_frame(key: str) -> dict | None:
    """Download, decode, quantize, and store one MRMS frame. Returns meta or None."""
    print(f"[ingester] Processing {key}", flush=True)
    try:
        raw = download_grib2(key)
        decoded = decode_grib2(raw)  # raises ValueError if no valid time -> skip
        indices = quantize_dbz(decoded["dbz"])
        png_bytes = render_png(indices, decoded["width"], decoded["height"])

        frame_id = key.split("/")[-1].replace(".grib2.gz", "")

        texture_path = FRAMES_DIR / f"{frame_id}.png"
        meta_path = FRAMES_DIR / f"{frame_id}.meta.json"
        texture_path.write_bytes(png_bytes)

        valid_time = decoded["validTimeUtc"]
        now = datetime.now(timezone.utc)
        valid_dt = datetime.fromisoformat(valid_time)
        if valid_dt.tzinfo is None:
            valid_dt = valid_dt.replace(tzinfo=timezone.utc)
        age_seconds = (now - valid_dt).total_seconds()

        meta = {
            "product": "MergedReflectivityQCComposite_00.50",
            "validTimeUtc": valid_time,
            "sourceKey": key,
            "bounds": decoded["bounds"],
            "projection": decoded["projection"],
            "width": decoded["width"],
            "height": decoded["height"],
            "encoding": "png",
        }
        meta_path.write_text(json.dumps(meta, indent=2))

        entry = {
            "validTimeUtc": valid_time,
            "sourceKey": key,
            "ageSeconds": age_seconds,
            "textureUrl": f"/radar/frames/{frame_id}.png",
            "metaUrl": f"/radar/frames/{frame_id}.meta.json",
            "width": decoded["width"],
            "height": decoded["height"],
        }

        with frames_lock:
            frames_index.insert(0, entry)
            if len(frames_index) > MAX_FRAMES:
                frames_index = frames_index[:MAX_FRAMES]

        print(f"[ingester] Stored frame {frame_id}, valid={valid_time}, age={age_seconds:.0f}s", flush=True)
        return entry
    except ValueError as e:
        # No valid time: skip this frame, do not fall back to the clock.
        print(f"[ingester] Skipping {key}: {e}", flush=True)
        return None
    except Exception as e:
        print(f"[ingester] Error processing {key}: {e}", flush=True)
        return None


def purge_old_frames() -> None:
    """Delete frames older than MAX_AGE_MIN and trim the index."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=MAX_AGE_MIN)

    with frames_lock:
        frames_index[:] = [e for e in frames_index if datetime.fromisoformat(e["validTimeUtc"]) > cutoff]

    for f in FRAMES_DIR.iterdir():
        if f.name == "_tmp.grib2":
            continue
        try:
            mtime = datetime.fromtimestamp(f.stat().st_mtime, tz=timezone.utc)
            if mtime < cutoff:
                f.unlink()
        except Exception:
            pass


def ingest_loop() -> None:
    last_key = None
    while True:
        try:
            key = list_latest_mrms_key()
            if key and key != last_key:
                entry = process_frame(key)
                if entry:
                    last_key = key
            purge_old_frames()
        except Exception as e:
            print(f"[ingester] Loop error: {e}", flush=True)
        time.sleep(120)


# ---------------------------------------------------------------------------
# HTTP endpoints
# ---------------------------------------------------------------------------

@app.get("/radar/latest.json")
def latest():
    with frames_lock:
        newest = frames_index[0] if frames_index else None
        newest_age = None
        if newest:
            vt = datetime.fromisoformat(newest["validTimeUtc"])
            if vt.tzinfo is None:
                vt = vt.replace(tzinfo=timezone.utc)
            newest_age = (datetime.now(timezone.utc) - vt).total_seconds()
        resp = make_response(jsonify({
            "frames": frames_index,
            "newest": newest,
            "newestAgeSeconds": newest_age,
        }))
    resp.headers.extend(_cors_headers())
    return resp


@app.get("/radar/frames/<path:filename>")
def frame_file(filename):
    path = FRAMES_DIR / filename
    if not path.exists():
        abort(404)
    resp = make_response(send_file(str(path)))
    resp.headers.extend(_cors_headers())
    return resp


@app.get("/healthz")
def health():
    resp = make_response(jsonify({"ok": True, "frames": len(frames_index)}))
    resp.headers.extend(_cors_headers())
    return resp


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    try:
        key = list_latest_mrms_key()
        if key:
            process_frame(key)
    except Exception as e:
        print(f"[ingester] Startup prime error: {e}", flush=True)

    t = threading.Thread(target=ingest_loop, daemon=True)
    t.start()

    app.run(host=HOST, port=PORT)
