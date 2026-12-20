#!/usr/bin/env python3
"""Fetch archived NOAA MRMS radar frames for a replay window, ahead of time.

Pulls every MergedReflectivityQCComposite_00.50 file whose time is in
[--start, --end] from the public NOAA bucket noaa-mrms-pds (the same product
and decode as the live ingester), and writes one palette PNG + meta.json per
frame into the replay directory. The ingester serves them on
/radar/replay.json when the radar is in replay mode.

Frames already in the directory are skipped, so a stopped run can be resumed.
Nothing is invented: a file that fails to download or decode, or has no GRIB
valid time, is left out (the radar then shows its unavailable state there).

Default window: the bundled alert replay (2026-12-14 21Z to 2026-12-15 03Z),
starting 30 min early so the loop has its history at the replay's first
minute.

  python fetch_replay.py [--start ISO] [--end ISO] [--out DIR]

Environment: RADAR_REPLAY_DIR (default ./replay), RADAR_FETCH_WORKERS (3 parallel downloads).
"""

import argparse
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from radar_core import parse_utc
from mrms import (
    MRMS_BUCKET,
    NoValidTime,
    decode_grib2,
    download_grib2,
    list_mrms_keys,
    write_frame,
)

DEFAULT_START = "2026-12-14T20:30:00Z"
DEFAULT_END = "2026-12-15T03:00:00Z"
SOURCE = "NOAA MRMS (noaa-mrms-pds, NOAA Open Data Dissemination), archived"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--start", default=DEFAULT_START)
    ap.add_argument("--end", default=DEFAULT_END)
    ap.add_argument("--out", default=os.environ.get("RADAR_REPLAY_DIR", str(Path.cwd() / "replay")))
    ap.add_argument("--workers", type=int, default=int(os.environ.get("RADAR_FETCH_WORKERS", "3")))
    args = ap.parse_args(argv)

    start, end = parse_utc(args.start), parse_utc(args.end)
    if start is None or end is None or end <= start:
        print("[fetch-replay] --start and --end must be ISO times with start before end", file=sys.stderr)
        return 2
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    print(f"[fetch-replay] listing {MRMS_BUCKET} for {start.isoformat()} .. {end.isoformat()}", flush=True)
    keys = list_mrms_keys(start, end)
    if not keys:
        print("[fetch-replay] no archived MRMS files in that window; nothing written", flush=True)
        return 1
    todo = [k for k in keys if not (out / (k.split("/")[-1].replace(".grib2.gz", "") + ".meta.json")).is_file()]
    print(f"[fetch-replay] {len(keys)} archived frames, {len(keys) - len(todo)} already here, {len(todo)} to fetch -> {out}", flush=True)

    failed = []
    tmp = out / "_tmp"
    tmp.mkdir(exist_ok=True)

    def get(key):
        try:
            return key, download_grib2(key), None
        except Exception as ex:  # network: left out, never filled in
            return key, None, ex

    # Downloads run in parallel a few at a time; decoding (ecCodes) stays on
    # this thread, one file at a time.
    t0 = time.time()
    n = max(1, args.workers)
    with ThreadPoolExecutor(max_workers=n) as pool:
        for i in range(0, len(todo), n):
            for key, raw, err in pool.map(get, todo[i:i + n]):
                if err is not None:
                    failed.append(key)
                    print(f"[fetch-replay] download failed {key}: {err}", flush=True)
                    continue
                try:
                    e = write_frame(out, key, decode_grib2(raw, tmp), "/radar/replay/frames", {"source": SOURCE, "archived": True})
                    print(f"[fetch-replay] {e['id']} valid {e['validTimeUtc']}", flush=True)
                except NoValidTime as ex:
                    failed.append(key)
                    print(f"[fetch-replay] skipped {key}: {ex}", flush=True)
                except Exception as ex:
                    failed.append(key)
                    print(f"[fetch-replay] decode failed {key}: {ex}", flush=True)
    try:
        tmp.rmdir()
    except OSError:
        pass

    have = sorted(p.name for p in out.glob("*.meta.json"))
    summary = {"window": [start.isoformat(), end.isoformat()], "listed": len(keys), "framesInDir": len(have),
               "failed": failed, "seconds": round(time.time() - t0)}
    print("[fetch-replay] done " + json.dumps(summary), flush=True)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
