"""NOAA MRMS on the public S3 bucket noaa-mrms-pds: list, download, decode.

Shared by the live ingester (ingest.py) and the replay fetcher
(fetch_replay.py), so a replay frame is made exactly like a live one: the same
product, the same decode, the GRIB's own valid time, the same palette.

The bucket is NOAA Open Data Dissemination (NODD) on the AWS Registry of Open
Data: anonymous HTTPS, no key, and it keeps the archive (years of files).
"""

import gzip
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import requests

from radar_core import valid_time_from_coords, normalise_grid

MRMS_BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com"
MRMS_PRODUCT = "MergedReflectivityQCComposite_00.50"
MRMS_PRODUCT_PREFIX = f"CONUS/{MRMS_PRODUCT}"
KEY_TIME_RE = re.compile(r"_(\d{8}-\d{6})\.grib2\.gz$")


class NoValidTime(Exception):
    """The GRIB carries no valid time, so the frame is skipped."""


def key_for(dt: datetime, product: str = MRMS_PRODUCT) -> str:
    day = dt.strftime("%Y%m%d")
    return f"CONUS/{product}/{day}/MRMS_{product}_{dt.strftime('%Y%m%d-%H%M%S')}.grib2.gz"


def key_time(key: str):
    """The time in an MRMS key's file name (UTC), or None."""
    m = KEY_TIME_RE.search(key)
    if not m:
        return None
    return datetime.strptime(m.group(1), "%Y%m%d-%H%M%S").replace(tzinfo=timezone.utc)


def list_mrms_keys(start: datetime, end: datetime, product: str = MRMS_PRODUCT) -> list:
    """List MRMS keys whose file time is in [start, end], oldest first.

    Lists each UTC day folder the window touches, starting after the window's
    start key, so only that window comes back (the bucket holds years of data).
    """
    keys = []
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    while day <= end:
        d = day.strftime("%Y%m%d")
        params = {"list-type": "2", "prefix": f"CONUS/{product}/{d}/"}
        if d == start.strftime("%Y%m%d"):
            params["start-after"] = key_for(start - timedelta(seconds=1), product)
        token = None
        for _ in range(20):
            if token:
                params["continuation-token"] = token
            resp = requests.get(MRMS_BUCKET + "/", params=params, timeout=30)
            resp.raise_for_status()
            keys += [k for k in re.findall(r"<Key>([^<]+)</Key>", resp.text) if k.endswith(".grib2.gz")]
            m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", resp.text)
            if not m:
                break
            token = m.group(1)
        day += timedelta(days=1)
    out = []
    for k in sorted(set(keys)):
        t = key_time(k)
        if t is not None and start <= t <= end:
            out.append(k)
    return out


def download_grib2(key: str) -> bytes:
    resp = requests.get(f"{MRMS_BUCKET}/{key}", timeout=120)
    resp.raise_for_status()
    return gzip.decompress(resp.content)


def decode_grib2(raw: bytes, tmp_dir: Path) -> dict:
    """Decode GRIB2 bytes into a north-up dBZ grid plus metadata.

    Raises NoValidTime if the GRIB has no valid time (the frame is skipped;
    the wall clock is never used in its place).
    """
    import cfgrib  # imported here so radar_core stays testable without eccodes

    tmp_path = Path(tmp_dir) / "_tmp.grib2"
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


def write_frame(out_dir: Path, key: str, decoded: dict, url_prefix: str, extra: dict | None = None) -> dict:
    """Quantize to the shared palette, write <id>.png + <id>.meta.json, return the index entry."""
    from radar_core import quantize_dbz, render_png
    import json

    out_dir = Path(out_dir)
    frame_id = key.split("/")[-1].replace(".grib2.gz", "")
    (out_dir / f"{frame_id}.png").write_bytes(render_png(quantize_dbz(decoded["dbz"])))
    meta = {
        "product": MRMS_PRODUCT,
        "validTimeUtc": decoded["validTimeUtc"],
        "sourceKey": key,
        "bounds": decoded["bounds"],
        "projection": decoded["projection"],
        "width": decoded["width"],
        "height": decoded["height"],
        "encoding": "png",
        **(extra or {}),
    }
    (out_dir / f"{frame_id}.meta.json").write_text(json.dumps(meta, indent=2))
    return frame_entry(frame_id, meta, url_prefix)


def frame_entry(frame_id: str, meta: dict, url_prefix: str) -> dict:
    return {
        "id": frame_id,
        "validTimeUtc": meta["validTimeUtc"],
        "sourceKey": meta["sourceKey"],
        "textureUrl": f"{url_prefix}/{frame_id}.png",
        "metaUrl": f"{url_prefix}/{frame_id}.meta.json",
        "width": meta["width"],
        "height": meta["height"],
        "bounds": meta["bounds"],
    }
