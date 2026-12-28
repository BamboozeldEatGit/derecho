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
  RADAR_REPLAY_DIR    Archived frames for replay mode, written ahead of time by
                      fetch_replay.py (default ./replay). Served only on
                      /radar/replay.json and /radar/replay/frames/, never mixed
                      with the live frames.
  RADAR_LIVE          "off" stops the live MRMS polling (replay-only runs)
  RADAR_PRODUCTS_DIR  Frames of the weather products (single-site NEXRAD, MRMS
                      extras, GOES, models), made on demand by products.py and
                      served on /radar/product.json (default ./product-frames)
"""

import json
import os
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

from flask import Flask, jsonify, send_file, abort, make_response, request

from radar_core import parse_utc, select_replay_frames
from products import ProductService, PRODUCTS
from mrms import (
    MRMS_BUCKET,
    MRMS_PRODUCT,
    MRMS_PRODUCT_PREFIX,
    NoValidTime,
    decode_grib2,
    download_grib2,
    frame_entry,
    list_mrms_keys,
    write_frame,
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

REPLAY_DIR = Path(os.environ.get("RADAR_REPLAY_DIR", str(Path.cwd() / "replay")))
LIVE_ON = os.environ.get("RADAR_LIVE", "on").strip().lower() not in ("off", "0", "false", "no")

APP_ORIGINS = [
    o.strip()
    for o in os.environ.get(
        "RADAR_APP_ORIGIN", "http://localhost:3001,http://127.0.0.1:3001"
    ).split(",")
    if o.strip()
]

FRAMES_DIR.mkdir(parents=True, exist_ok=True)

PRODUCTS_DIR = Path(os.environ.get("RADAR_PRODUCTS_DIR", str(Path.cwd() / "product-frames")))
product_service = ProductService(PRODUCTS_DIR, "/radar/products/frames", log=lambda m: print(m, flush=True))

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
# MRMS S3 listing (list, download and decode live in mrms.py, shared with
# fetch_replay.py)
# ---------------------------------------------------------------------------

def list_recent_mrms_keys(window_min: int = MAX_AGE_MIN) -> list:
    """List MRMS keys from the last `window_min` minutes, oldest first."""
    now = datetime.now(timezone.utc)
    return list_mrms_keys(now - timedelta(minutes=window_min), now)


# ---------------------------------------------------------------------------
# Frame lifecycle
# ---------------------------------------------------------------------------

def _parse_utc(iso: str) -> datetime:
    return parse_utc(iso)


def process_frame(key: str):
    """Download, decode, quantize and store one MRMS frame. Returns its entry or None."""
    print(f"[ingester] Processing {key}", flush=True)
    try:
        decoded = decode_grib2(download_grib2(key), FRAMES_DIR)
    except NoValidTime as e:
        print(f"[ingester] Skipping {key}: {e}", flush=True)
        return None
    except Exception as e:
        print(f"[ingester] Error processing {key}: {e}", flush=True)
        return None

    entry = write_frame(FRAMES_DIR, key, decoded, "/radar/frames")
    frame_id = entry["id"]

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


# ---------------------------------------------------------------------------
# Replay mode: archived frames for the replay clock
# ---------------------------------------------------------------------------
# The radar overlay, in replay mode, asks for the frames at the alert sync's
# replay time. Only the archived frames in REPLAY_DIR are ever served here;
# the live frames are never read, and nothing is served when no archived
# frame covers that time (404, the overlay shows its unavailable state).

_replay_cache = {"sig": None, "entries": []}
_replay_lock = threading.Lock()


def replay_entries() -> list:
    """Every archived frame in REPLAY_DIR (from its meta.json), oldest first.

    Re-read when the directory changes, so frames fetched while the ingester
    runs show up without a restart.
    """
    if not REPLAY_DIR.is_dir():
        return []
    metas = sorted(REPLAY_DIR.glob("*.meta.json"))
    sig = (len(metas), metas[-1].stat().st_mtime if metas else 0, metas[0].name if metas else "")
    with _replay_lock:
        if _replay_cache["sig"] == sig:
            return _replay_cache["entries"]
        entries = []
        for m in metas:
            frame_id = m.name.removesuffix(".meta.json")
            if not (REPLAY_DIR / f"{frame_id}.png").is_file():
                continue
            try:
                meta = json.loads(m.read_text())
                if parse_utc(meta.get("validTimeUtc")) is None:
                    continue
                entries.append(frame_entry(frame_id, meta, "/radar/replay/frames"))
            except Exception:
                continue
        entries.sort(key=lambda e: parse_utc(e["validTimeUtc"]))
        _replay_cache.update(sig=sig, entries=entries)
        return entries


@app.get("/radar/replay.json")
def replay_frames():
    at = parse_utc(request.args.get("at", ""))
    if at is None:
        return make_response(jsonify({"error": "replay time 'at' (ISO-8601) required"}), 400)
    entries = replay_entries()
    frames = select_replay_frames(entries, at, MAX_FRAMES, MAX_AGE_MIN)
    if not frames:
        return make_response(jsonify({
            "mode": "replay",
            "at": at.isoformat().replace("+00:00", "Z"),
            "error": "no archived radar frame for this replay time",
            "archivedFrames": len(entries),
            "frames": [],
            "newest": None,
            "newestAgeSeconds": None,
        }), 404)
    out = [_with_age(e, at) for e in frames]
    return jsonify({
        "mode": "replay",
        "at": at.isoformat().replace("+00:00", "Z"),
        "frames": out,  # oldest first, at or before `at`, at most RADAR_MAX_FRAMES
        "newest": out[-1],
        "newestAgeSeconds": out[-1]["ageSeconds"],  # against the replay clock, not the wall clock
    })


@app.get("/radar/replay/frames/<path:filename>")
def replay_frame_file(filename):
    if "/" in filename or ".." in filename or "\\" in filename:
        abort(404)
    path = REPLAY_DIR / filename
    if not path.is_file():
        abort(404)
    return make_response(send_file(str(path)))


# ---------------------------------------------------------------------------
# Weather products (products.py): made on demand, cached
# ---------------------------------------------------------------------------
# GET /radar/product.json?product=<id>[&site=KTLX][&lon=-97.5][&at=<ISO, replay>]
#   200 {status: "ok", meta, frames, newest, newestAgeSeconds}
#   202 {status: "loading"}  (asked again a few seconds later)
#   502 {status: "error", error}  the overlay keeps the composite and says why
#   400 unknown product / missing site


@app.get("/radar/product.json")
def product_frames():
    pid = (request.args.get("product") or "").strip()
    site = (request.args.get("site") or "").strip().upper() or None
    try:
        lon = float(request.args["lon"]) if request.args.get("lon") else None
    except ValueError:
        lon = None
    at = parse_utc(request.args.get("at", "")) if request.args.get("at") else None
    r = product_service.request(pid, site=site, lon=lon, at=at)
    if r["status"] == "loading":
        return make_response(jsonify({"status": "loading", "product": pid}), 202)
    if r["status"] == "error":
        return make_response(jsonify({"status": "error", "product": pid, "error": r["error"]}), r.get("code", 502))
    clock = at or datetime.now(timezone.utc)
    frames = [_with_age(e, clock) for e in r["frames"]]
    newest = frames[-1] if frames else None
    return jsonify({"status": "ok", "product": pid, "meta": r["meta"], "frames": frames, "newest": newest,
                    "newestAgeSeconds": newest["ageSeconds"] if newest else None, "refreshing": bool(r.get("refreshing"))})


@app.get("/radar/products/frames/<path:filename>")
def product_frame_file(filename):
    if "/" in filename or ".." in filename or "\\" in filename:
        abort(404)
    path = PRODUCTS_DIR / filename
    if not path.is_file():
        abort(404)
    return make_response(send_file(str(path)))


@app.get("/radar/products.json")
def products_status():
    return jsonify({"products": sorted(k for k, v in PRODUCTS.items() if not v.get("builtin")), "jobs": product_service.status()})


@app.get("/healthz")
def health():
    with frames_lock:
        n = len(frames_index)
    return jsonify({"ok": True, "frames": n, "live": LIVE_ON, "replayFrames": len(replay_entries())})


if __name__ == "__main__":
    if LIVE_ON:
        t = threading.Thread(target=ingest_loop, daemon=True)
        t.start()
    else:
        print("[ingester] RADAR_LIVE=off: live MRMS polling is off (replay frames only)", flush=True)
    print(f"[ingester] replay frames: {len(replay_entries())} in {REPLAY_DIR}", flush=True)
    app.run(host=HOST, port=PORT, threaded=True)
