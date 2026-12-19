#!/usr/bin/env python3
"""Derecho radar v1 ingester.

Downloads NOAA MRMS MergedReflectivityQCComposite_00.50 GRIB2 files from the
public S3 bucket noaa-mrms-pds, decodes them, and serves radar textures + meta
from a small HTTP endpoint (0.0.0.0 inside the container; the host publishes it
on 127.0.0.1 only) for the Derecho radar overlay.

Environment:
  RADAR_PORT          HTTP port (default 8077)
  RADAR_FRAMES_DIR    Directory for frame textures + meta.json (default ./frames)
  RADAR_MAX_FRAMES    Rolling window size (default 12)
  RADAR_MAX_AGE_MIN   Frames older than this are deleted (default 30)
  RADAR_APP_ORIGIN    App origin(s) for CORS, comma-separated
                      (default http://localhost:3001,http://127.0.0.1:3001)
  RADAR_PALETTE_PATH  Override the shared palette file location
"""

import gzip
import json
import os
import re
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

import numpy as np
import requests
from flask import Flask, jsonify, send_file, abort, make_response, request

from radar_core import (
    quantize_dbz,
    render_png,
    valid_time_from_coords,
    normalise_grid,
)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

PORT = int(os.environ.get("RADAR_PORT", "8077"))
FRAMES_DIR = Path(os.environ.get("RADAR_FRAMES_DIR", str(Path.cwd() / "frames")))
MAX_FRAMES = int(os.environ.get("RADAR_MAX_FRAMES", "12"))
MAX_AGE_MIN = int(os.environ.get("RADAR_MAX_AGE_MIN", "30"))
POLL_SECONDS = 60

# 0.0.0.0 inside the container so Docker can forward to it; the host publishes
# it on localhost only with `docker run -p 127.0.0.1:8077:8077`.
HOST = os.environ.get("RADAR_HOST", "0.0.0.0")

MRMS_BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com"
MRMS_PRODUCT = "MergedReflectivityQCComposite_00.50"
MRMS_PRODUCT_PREFIX = f"CONUS/{MRMS_PRODUCT}"
KEY_TIME_RE = re.compile(r"_(\d{8}-\d{6})\.grib2\.gz$")

APP_ORIGINS = [
    o.strip()
    for o in os.environ.get(
        "RADAR_APP_ORIGIN", "http://localhost:3001,http://127.0.0.1:3001"
    ).split(",")
    if o.strip()
]

FRAMES_DIR.mkdir(parents=True, exist_ok=True)

# In-memory index of frames, oldest first (the order they are played).
frames_index: list = []
frames_lock = threading.Lock()

app = Flask(__name__)


@app.after_request
def add_cors(resp):
    origin = request.headers.get("Origin")
    if origin and origin in APP_ORIGINS:
        resp.headers["Access-Control-Allow-Origin"] = origin
    elif APP_ORIGINS:
        resp.headers["Access-Control-Allow-Origin"] = APP_ORIGINS[0]
    resp.headers["Vary"] = "Origin"
    resp.headers["Access-Control-Allow-Methods"] = "GET, OPTIONS"
    resp.headers["Cache-Control"] = "no-store"
    return resp


# ---------------------------------------------------------------------------
# MRMS S3 listing
# ---------------------------------------------------------------------------

def _key_for(dt: datetime) -> str:
    day = dt.strftime("%Y%m%d")
    return f"{MRMS_PRODUCT_PREFIX}/{day}/MRMS_{MRMS_PRODUCT}_{dt.strftime('%Y%m%d-%H%M%S')}.grib2.gz"


def list_recent_mrms_keys(window_min: int = MAX_AGE_MIN) -> list:
    """List MRMS keys from the last `window_min` minutes, oldest first.

    Lists the UTC day folder(s) the window touches, starting after the window's
    start key, so only recent files come back (the bucket holds years of data).
    """
    now = datetime.now(timezone.utc)
    start = now - timedelta(minutes=window_min)
    days = sorted({start.strftime("%Y%m%d"), now.strftime("%Y%m%d")})
    keys = []
    for day in days:
        params = {"list-type": "2", "prefix": f"{MRMS_PRODUCT_PREFIX}/{day}/"}
        if day == start.strftime("%Y%m%d"):
            params["start-after"] = _key_for(start)
        token = None
        for _ in range(10):
            if token:
                params["continuation-token"] = token
            resp = requests.get(MRMS_BUCKET + "/", params=params, timeout=30)
            resp.raise_for_status()
            keys += [k for k in re.findall(r"<Key>([^<]+)</Key>", resp.text) if k.endswith(".grib2.gz")]
            m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", resp.text)
            if not m:
                break
            token = m.group(1)
    return sorted(set(keys))


class NoValidTime(Exception):
    """The GRIB carries no valid time, so the frame is skipped."""


# ---------------------------------------------------------------------------
# Download, decode, quantize
# ---------------------------------------------------------------------------

def download_grib2(key: str) -> bytes:
    resp = requests.get(f"{MRMS_BUCKET}/{key}", timeout=60)
    resp.raise_for_status()
    return gzip.decompress(resp.content)


def decode_grib2(raw: bytes) -> dict:
    """Decode GRIB2 bytes into a north-up dBZ grid plus metadata.

    Raises NoValidTime if the GRIB has no valid time (the frame is skipped;
    the wall clock is never used in its place).
    """
    import cfgrib  # imported here so radar_core stays testable without eccodes

    tmp_path = FRAMES_DIR / "_tmp.grib2"
    tmp_path.write_bytes(raw)
    try:
        ds = cfgrib.open_dataset(str(tmp_path), indexpath="")
        try:
            var = None
            for name in ds.data_vars:
                if "refl" in name.lower():
                    var = ds[name]
                    break
            if var is None:
                var = ds[list(ds.data_vars)[0]]

            coords = {"valid_time": ds.coords["valid_time"].values} if "valid_time" in ds.coords else {}
            valid_time = valid_time_from_coords(coords)
            if valid_time is None:
                raise NoValidTime("GRIB has no valid time; skipping frame")

            data = var.values.astype(np.float32)
            # MRMS uses -999 for no coverage and -99 for no echo.
            data = np.where(data <= -99.0, np.nan, data)

            data, bounds = normalise_grid(
                data, ds.coords["latitude"].values, ds.coords["longitude"].values
            )
        finally:
            ds.close()
    finally:
        try:
            tmp_path.unlink()
        except FileNotFoundError:
            pass

    height, width = data.shape
    return {
        "dbz": data,
        "validTimeUtc": valid_time.isoformat().replace("+00:00", "Z"),
        "width": int(width),
        "height": int(height),
        "bounds": bounds,
        "projection": "latlon",
    }


# ---------------------------------------------------------------------------
# Frame lifecycle
# ---------------------------------------------------------------------------

def _parse_utc(iso: str) -> datetime:
    dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def process_frame(key: str):
    """Download, decode, quantize and store one MRMS frame. Returns its entry or None."""
    print(f"[ingester] Processing {key}", flush=True)
    try:
        decoded = decode_grib2(download_grib2(key))
    except NoValidTime as e:
        print(f"[ingester] Skipping {key}: {e}", flush=True)
        return None
    except Exception as e:
        print(f"[ingester] Error processing {key}: {e}", flush=True)
        return None

    frame_id = key.split("/")[-1].replace(".grib2.gz", "")
    (FRAMES_DIR / f"{frame_id}.png").write_bytes(render_png(quantize_dbz(decoded["dbz"])))

    meta = {
        "product": MRMS_PRODUCT,
        "validTimeUtc": decoded["validTimeUtc"],
        "sourceKey": key,
        "bounds": decoded["bounds"],
        "projection": decoded["projection"],
        "width": decoded["width"],
        "height": decoded["height"],
        "encoding": "png",
    }
    (FRAMES_DIR / f"{frame_id}.meta.json").write_text(json.dumps(meta, indent=2))

    entry = {
        "id": frame_id,
        "validTimeUtc": decoded["validTimeUtc"],
        "sourceKey": key,
        "textureUrl": f"/radar/frames/{frame_id}.png",
        "metaUrl": f"/radar/frames/{frame_id}.meta.json",
        "width": decoded["width"],
        "height": decoded["height"],
        "bounds": decoded["bounds"],
    }

    with frames_lock:
        frames_index[:] = [e for e in frames_index if e["id"] != frame_id] + [entry]
        frames_index.sort(key=lambda e: e["validTimeUtc"])
        del frames_index[:-MAX_FRAMES]

    print(f"[ingester] Stored frame {frame_id}, valid={decoded['validTimeUtc']}", flush=True)
    return entry


def purge_old_frames() -> None:
    """Drop frames older than MAX_AGE_MIN (by GRIB valid time) and their files."""
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=MAX_AGE_MIN)
    with frames_lock:
        frames_index[:] = [e for e in frames_index if _parse_utc(e["validTimeUtc"]) > cutoff]
        keep = {e["id"] for e in frames_index}
    for f in FRAMES_DIR.iterdir():
        frame_id = f.name.removesuffix(".meta.json").removesuffix(".png")
        if f.name.startswith("_tmp") or frame_id in keep:
            continue
        try:
            f.unlink()
        except Exception:
            pass


def ingest_once(seen: set) -> None:
    try:
        keys = list_recent_mrms_keys()
    except Exception as e:
        print(f"[ingester] S3 list error: {e}", flush=True)
        return
    for key in keys[-MAX_FRAMES:]:
        if key in seen:
            continue
        seen.add(key)  # a skipped or failed key is not retried in a loop
        process_frame(key)
    purge_old_frames()


def ingest_loop() -> None:
    seen: set = set()
    while True:
        try:
            ingest_once(seen)
        except Exception as e:
            print(f"[ingester] Loop error: {e}", flush=True)
        if len(seen) > 500:
            seen = set(sorted(seen)[-100:])
        time.sleep(POLL_SECONDS)


# ---------------------------------------------------------------------------
# HTTP endpoints
# ---------------------------------------------------------------------------

def _with_age(entry: dict, now: datetime) -> dict:
    return {**entry, "ageSeconds": (now - _parse_utc(entry["validTimeUtc"])).total_seconds()}


@app.get("/radar/latest.json")
def latest():
    now = datetime.now(timezone.utc)
    with frames_lock:
        frames = [_with_age(e, now) for e in frames_index]
    newest = frames[-1] if frames else None
    return jsonify({
        "frames": frames,  # oldest first, at most RADAR_MAX_FRAMES
        "newest": newest,
        "newestAgeSeconds": newest["ageSeconds"] if newest else None,
    })


@app.get("/radar/frames/<path:filename>")
def frame_file(filename):
    if "/" in filename or ".." in filename:
        abort(404)
    path = FRAMES_DIR / filename
    if not path.is_file():
        abort(404)
    return make_response(send_file(str(path)))


@app.get("/healthz")
def health():
    with frames_lock:
        n = len(frames_index)
    return jsonify({"ok": True, "frames": n})


if __name__ == "__main__":
    t = threading.Thread(target=ingest_loop, daemon=True)
    t.start()
    app.run(host=HOST, port=PORT, threaded=True)
