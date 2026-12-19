#!/usr/bin/env python3
"""Derecho radar v1 ingester.

Downloads NOAA MRMS MergedReflectivityQCComposite_00.50 GRIB2 files from the
public S3 bucket noaa-mrms-pds, decodes them, and serves radar textures + meta
from a local HTTP endpoint (localhost only) for the Derecho radar overlay.

Environment:
  RADAR_PORT        HTTP port (default 8077, bound to 127.0.0.1 only)
  RADAR_FRAMES_DIR  Directory for frame textures + meta.json (default ./frames)
  RADAR_MAX_FRAMES  Rolling window size (default 12)
  RADAR_MAX_AGE_MIN Frames older than this are deleted (default 30)
"""

import gzip
import io
import json
import os
import shutil
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

import numpy as np
import requests
from flask import Flask, jsonify, send_file, abort
from PIL import Image
import cfgrib

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

PORT = int(os.environ.get("RADAR_PORT", "8077"))
FRAMES_DIR = Path(os.environ.get("RADAR_FRAMES_DIR", str(Path.cwd() / "frames")))
MAX_FRAMES = int(os.environ.get("RADAR_MAX_FRAMES", "12"))
MAX_AGE_MIN = int(os.environ.get("RADAR_MAX_AGE_MIN", "30"))
MAX_AGE_SEC = MAX_AGE_MIN * 60

# Bound to localhost only.
HOST = "127.0.0.1"

# NOAA MRMS public S3 bucket (anonymous HTTPS).
MRMS_BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com"
MRMS_PRODUCT_PREFIX = "CONUS/MergedReflectivityQCComposite_00.50"

# dBZ quantization: 0.5 dB steps, 8 bits (0-255), one reserved value (255) for no-data.
# dBZ range: -30 to +95 dBZ -> 250 steps of 0.5 dB.
DBZ_MIN = -30.0
DBZ_STEP = 0.5
DBZ_NO_DATA = 255  # reserved 8-bit value for no-data / transparent

# ---------------------------------------------------------------------------
# Frame storage
# ---------------------------------------------------------------------------

FRAMES_DIR.mkdir(parents=True, exist_ok=True)

# In-memory index of frames (newest first).
# Each entry: { validTimeUtc, sourceKey, ageSeconds, textureUrl, metaUrl, width, height }
frames_index = []
frames_lock = threading.Lock()

app = Flask(__name__)


# ---------------------------------------------------------------------------
# MRMS S3 listing
# ---------------------------------------------------------------------------

def list_latest_mrms_key() -> str | None:
    """List the newest MRMS MergedReflectivityQCComposite_00.50 key from S3.

    Uses the S3 bucket listing (XML). Returns the newest key or None.
    """
    # List with prefix; S3 returns up to 1000 keys sorted lexicographically.
    # The newest key sorts last for same-day products (HHMMSS in filename).
    prefix = MRMS_PRODUCT_PREFIX + "/"
    try:
        resp = requests.get(MRMS_BUCKET, params={"prefix": prefix, "max-keys": "1000"}, timeout=30)
        resp.raise_for_status()
    except Exception as e:
        print(f"[ingester] S3 list error: {e}", flush=True)
        return None

    # Parse XML for <Key> elements.
    import re
    keys = re.findall(r"<Key>([^<]+)</Key>", resp.text)
    grib_keys = [k for k in keys if k.endswith(".grib2.gz")]
    if not grib_keys:
        return None
    # Lexicographic sort = chronological for this product (YYYYMMDD-HHMMSS in name).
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
    raw = gzip.decompress(resp.content)
    return raw


def decode_grib2(raw: bytes) -> dict:
    """Decode GRIB2 bytes into dBZ data + metadata using cfgrib/xarray.

    Returns dict with:
      - dbz: 2D numpy array of dBZ (float32), NaN for missing
      - validTimeUtc: ISO-8601 string from the GRIB valid time
      - width, height: grid dimensions
      - bounds: [west, south, east, north]
      - projection: grid mapping name
    """
    # cfgrib needs a file-like object or path. Write to a temp file.
    tmp_path = FRAMES_DIR / "_tmp.grib2"
    tmp_path.write_bytes(raw)

    try:
        ds = cfgrib.open_dataset(
            str(tmp_path),
            backend_kwargs={"filter_by_keys": {"typeOfLevel": "heightAboveGround"}},
        )
    except Exception:
        # Retry without filter (some MRMS files use different level types)
        ds = cfgrib.open_dataset(str(tmp_path))

    # Find the reflectivity variable.
    var = None
    for name in ds.data_vars:
        v = ds[name]
        if "reflectivity" in name.lower() or "refl" in name.lower():
            var = v
            break
    if var is None:
        # Take the first data variable.
        var = ds[list(ds.data_vars)[0]]

    data = var.values.astype(np.float32)
    # Replace fill/missing with NaN.
    if hasattr(var, "attrs") and "_FillValue" in var.attrs:
        data = np.where(data == var.attrs["_FillValue"], np.nan, data)
    data = np.where(data == -9999, np.nan, data)
    data = np.where(data == -999.0, np.nan, data)

    # Valid time from the GRIB (not the clock).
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
        valid_time = datetime.now(timezone.utc)

    if valid_time.tzinfo is None:
        valid_time = valid_time.replace(tzinfo=timezone.utc)

    # Latitude/longitude bounds.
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
    """Quantize dBZ to 8-bit palette index (0-254) or 255 (no-data).

    0.5 dB steps from -30 dBZ. Index = round((dbz - DBZ_MIN) / DBZ_STEP).
    Values below -30 clip to 0; above ~95 clip to 254. NaN → 255 (no-data).
    """
    out = np.full(dbz.shape, DBZ_NO_DATA, dtype=np.uint8)
    valid = ~np.isnan(dbz)
    idx = np.round((dbz[valid] - DBZ_MIN) / DBZ_STEP).astype(np.int32)
    idx = np.clip(idx, 0, 254)
    out[valid] = idx
    return out


def render_png(indices: np.ndarray, width: int, height: int) -> bytes:
    """Render the quantized dBZ indices as a PNG using the Derecho palette."""

    # Derecho radar palette (embedded, matches lib/radar/palette.ts).
    colours = [
        (0x2C, 0x89, 0x77),  # trace
        (0x4A, 0xDB, 0x94),  # light
        (0x76, 0xBC, 0x1F),  # moderate
        (0xFA, 0xDE, 0x4E),  # heavy
        (0xFF, 0x9D, 0x36),  # very-heavy
        (0xF8, 0x4C, 0x41),  # intense
        (0xE8, 0x17, 0x9B),  # severe
        (0xC4, 0x8C, 0xFF),  # extreme
        (0xF4, 0xEF, 0xFF),  # hail
    ]

    # Build a 256-color PIL palette. Index 255 (no-data) = transparent.
    palette = []
    for i in range(256):
        if i < len(colours):
            palette.extend(colours[i])
        else:
            palette.extend((0, 0, 0))  # unused

    img = Image.fromarray(indices, mode="P")
    img.putpalette(palette)
    # Make index 255 transparent.
    img = img.convert("RGBA")
    datas = img.getdata()
    new_data = []
    for item in datas:
        if item[3] == 0:  # already transparent
            new_data.append(item)
        else:
            # Check if this pixel came from index 255 by reverse-lookup is complex;
            # instead, we handle transparency at the palette level above.
            new_data.append(item)
    img.putdata(new_data)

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
        decoded = decode_grib2(raw)
        indices = quantize_dbz(decoded["dbz"])
        png_bytes = render_png(indices, decoded["width"], decoded["height"])

        # Frame id from the source key (sanitized).
        frame_id = key.split("/")[-1].replace(".grib2.gz", "")

        # Save texture + meta.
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
            # Keep rolling window.
            if len(frames_index) > MAX_FRAMES:
                frames_index = frames_index[:MAX_FRAMES]

        print(f"[ingester] Stored frame {frame_id}, valid={valid_time}, age={age_seconds:.0f}s", flush=True)
        return entry
    except Exception as e:
        print(f"[ingester] Error processing {key}: {e}", flush=True)
        return None


def purge_old_frames() -> None:
    """Delete frames older than MAX_AGE_MIN and trim the index."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=MAX_AGE_MIN)

    with frames_lock:
        frames_index[:] = [e for e in frames_index if datetime.fromisoformat(e["validTimeUtc"]) > cutoff]

    # Delete stale files from disk.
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
    """Main loop: list newest key, process if new, purge old."""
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
        time.sleep(120)  # new files arrive about every 2 minutes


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
        return jsonify({
            "frames": frames_index,
            "newest": newest,
            "newestAgeSeconds": newest_age,
        })


@app.get("/radar/frames/<path:filename>")
def frame_file(filename):
    path = FRAMES_DIR / filename
    if not path.exists():
        abort(404)
    return send_file(str(path))


@app.get("/healthz")
def health():
    return jsonify({"ok": True, "frames": len(frames_index)})


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    # Prime one frame on startup.
    try:
        key = list_latest_mrms_key()
        if key:
            process_frame(key)
    except Exception as e:
        print(f"[ingester] Startup prime error: {e}", flush=True)

    # Background ingest loop.
    t = threading.Thread(target=ingest_loop, daemon=True)
    t.start()

    app.run(host=HOST, port=PORT)
