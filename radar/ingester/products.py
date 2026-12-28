"""Derecho weather products: the radar views beyond the MRMS composite.

Free, official, open-licence data only (lib/radar/products.json names each
source and its licence; the app puts the credit on screen):

  nexrad-*   single-site NEXRAD Level III (unidata-nexrad-level3): N0B, N0G, N0S, N0C
  mrms-*     MRMS extras (noaa-mrms-pds): rotation tracks, MESH, echo tops, VIL,
             NLDN lightning density, multi-sensor QPE
  goes-*     GOES-East / West ABI CONUS imagery (noaa-goes19 / noaa-goes18): bands 13, 2, 9
  hrrr-* / gfs-* / ecmwf-*  model forecasts (noaa-hrrr-bdp-pds, noaa-gfs-bdp-pds,
             ECMWF open data on AWS, ecmwf-forecasts), by forecast hour

Every frame is drawn on a regular lat/lon grid (north up, cell-edge bounds)
in the product's colour scale, exactly like the composite's frames, so the
radar overlay places it the same way (Mercator rows, nearest neighbour).
Values come only from the files; the valid time only from the file's own
metadata (never the wall clock). A product that cannot be made returns an
error and the overlay keeps the composite (and says so to the crew).

The pure parts (colour scales, the grids, the site / satellite / run picks)
are tested by scripts/test-wx-products.mjs without network access.
"""

import io
import json
import math
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image

import level3
from radar_core import quantize_dbz, indices_to_rgba, normalise_grid, parse_utc

# ---------------------------------------------------------------------------
# Catalogue (shared with the app)
# ---------------------------------------------------------------------------


def _find(name: str, env: str) -> Path:
    cands = []
    if os.environ.get(env):
        cands.append(Path(os.environ[env]))
    here = Path(__file__).resolve().parent
    cands += [here / name, here.parent.parent / "lib" / "radar" / name]
    for c in cands:
        if c.is_file():
            return c
    raise FileNotFoundError(f"{name} not found (looked in {', '.join(map(str, cands))})")


CATALOGUE = json.loads(_find("products.json", "RADAR_PRODUCTS_PATH").read_text(encoding="utf-8"))
PRODUCTS = CATALOGUE["products"]
SCALES = CATALOGUE["scales"]
SITES = {s[0]: {"id": s[0], "name": s[1], "state": s[2], "lat": s[3], "lon": s[4]} for s in json.loads(_find("nexrad-sites.json", "RADAR_SITES_PATH").read_text(encoding="utf-8"))["sites"]}

HTTP_TIMEOUT = 60
UA = {"User-Agent": "Derecho radar ingester (open data; github.com/BamboozeldEatGit/derecho)"}


class ProductError(Exception):
    """The product could not be made (no data, source down, night for visible...)."""


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------------
# Colour
# ---------------------------------------------------------------------------


def _rgb(hex_str: str):
    h = hex_str.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


CONVERT = {
    None: lambda v: v,
    "ms_to_kt": lambda v: v * 1.943844,
    "mm_to_in": lambda v: v / 25.4,
    "kgm2_to_in": lambda v: v / 25.4,  # 1 kg/m² of water is 1 mm
    "m_to_in": lambda v: v * 39.37008,
    "km_to_kft": lambda v: v * 3.28084,
    "K_to_C": lambda v: v - 273.15,
    "K_to_F": lambda v: (v - 273.15) * 9 / 5 + 32,
    "Pa_to_hPa": lambda v: v / 100.0,
    "per_s_to_milli": lambda v: v * 1000.0,
}


def convert(values: np.ndarray, how) -> np.ndarray:
    if how not in CONVERT:
        raise ProductError(f"unknown unit conversion {how}")
    return CONVERT[how](np.asarray(values, dtype=np.float32))


def colourize(values: np.ndarray, scale_name: str, folded: np.ndarray | None = None) -> np.ndarray:
    """Values in the scale's display unit -> RGBA (no data and below the first step: transparent)."""
    v = np.asarray(values, dtype=np.float32)
    rgba = np.zeros(v.shape + (4,), dtype=np.uint8)
    finite = np.isfinite(v)
    sc = SCALES[scale_name]
    if scale_name == "reflectivity":
        idx = quantize_dbz(np.where(finite, v, np.nan))
        return indices_to_rgba(idx)
    if scale_name == "isobars":
        step = float(sc["intervalHPa"])
        q = np.where(finite, np.floor(v / step), np.nan)
        line = np.zeros(v.shape, dtype=bool)
        line[:, :-1] |= (q[:, :-1] != q[:, 1:]) & np.isfinite(q[:, :-1]) & np.isfinite(q[:, 1:])
        line[:-1, :] |= (q[:-1, :] != q[1:, :]) & np.isfinite(q[:-1, :]) & np.isfinite(q[1:, :])
        rgba[line] = (*_rgb(sc["line"]), 230)
        return rgba
    alpha = int(round(255 * float(sc.get("alpha", 1.0))))
    if "grey" in sc:
        (v0, c0), (v1, c1) = sc["grey"]
        t = np.nan_to_num(np.clip((v - v0) / (v1 - v0), 0, 1))
        if sc.get("gamma"):
            t = np.power(t, float(sc["gamma"]))
        a, b = np.array(_rgb(c0), dtype=np.float32), np.array(_rgb(c1), dtype=np.float32)
        g = (a[None, None, :] * (1 - t[..., None]) + b[None, None, :] * t[..., None]).astype(np.uint8)
        rgba[..., :3][finite] = g[finite]
        rgba[..., 3][finite] = alpha
    steps = sc.get("steps") or []
    if steps:
        bounds = np.array([s[0] for s in steps], dtype=np.float32)
        cols = np.array([_rgb(s[1]) for s in steps], dtype=np.uint8)
        if sc.get("descending"):
            # colder = further up the scale: value <= bound takes that colour (the last match wins)
            if "grey" not in sc:
                m = finite
                rgba[m, :3] = cols[0]
                rgba[m, 3] = alpha
            for b, c in zip(bounds, cols):
                m = finite & (v <= b)
                rgba[m, :3] = c
                rgba[m, 3] = alpha
        else:
            i = np.searchsorted(bounds, np.where(finite, v, -np.inf), side="right") - 1
            m = finite & (i >= 0)
            rgba[m, :3] = cols[i[m]]
            rgba[m, 3] = alpha
    if folded is not None and sc.get("rangeFolded"):
        rgba[folded] = (*_rgb(sc["rangeFolded"]), 255)
    return rgba


def png_bytes(rgba: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=False)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Picks: which radar, which satellite, which model run
# ---------------------------------------------------------------------------


def _km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371.0 * 2 * math.asin(min(1.0, math.sqrt(a)))


def nearest_site(lat: float, lon: float):
    """The WSR-88D closest to a point, with its distance (km)."""
    best = min(SITES.values(), key=lambda s: _km(lat, lon, s["lat"], s["lon"]))
    return best, _km(lat, lon, best["lat"], best["lon"])


def level3_id(site_id: str) -> str:
    """The Level III archive names sites by their last three letters (KTLX -> TLX, TJUA -> JUA)."""
    return site_id.upper()[-3:]


def goes_for(lon: float | None) -> dict:
    """GOES-East (GOES-19) for most of the US; GOES-West (GOES-18) west of 105 W."""
    if lon is not None and lon < -105.0:
        return {"bucket": "noaa-goes18", "name": "GOES-West", "sat": "G18", "box": [-135.0, 22.0, -96.0, 52.0]}
    return {"bucket": "noaa-goes19", "name": "GOES-East", "sat": "G19", "box": [-114.0, 20.0, -62.0, 52.0]}


def model_runs(model: str, now: datetime, back_hours: int = 30):
    """Candidate runs newest first (checked for data by the caller)."""
    now = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    out = []
    step = {"HRRR": 1, "GFS": 6, "ECMWF": 12}[model]
    t = now - timedelta(hours=now.hour % step)
    while now - t <= timedelta(hours=back_hours):
        out.append(t)
        t -= timedelta(hours=step)
    return out


def solar_elevation(lat: float, lon: float, when: datetime) -> float:
    """Approximate solar elevation (degrees), NOAA's simple formula: good to a degree."""
    d = when.astimezone(timezone.utc)
    doy = d.timetuple().tm_yday
    g = 2 * math.pi / 365 * (doy - 1 + (d.hour - 12) / 24)
    decl = 0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g)
    eqt = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    tst = d.hour * 60 + d.minute + eqt + 4 * lon
    ha = math.radians(tst / 4 - 180)
    la = math.radians(lat)
    cz = math.sin(la) * math.sin(decl) + math.cos(la) * math.cos(decl) * math.cos(ha)
    return 90 - math.degrees(math.acos(max(-1, min(1, cz))))


# ---------------------------------------------------------------------------
# Grids
# ---------------------------------------------------------------------------


def lcc_regrid(values: np.ndarray, attrs: dict, box, res: float) -> dict:
    """A Lambert conformal grid (HRRR) onto a lat/lon grid over `box`, nearest neighbour.

    Uses the GRIB's own projection keys (sphere R = 6371229 m, the HRRR's).
    """
    R = 6371229.0
    lat1 = math.radians(attrs["GRIB_Latin1InDegrees"])
    lat2 = math.radians(attrs.get("GRIB_Latin2InDegrees", attrs["GRIB_Latin1InDegrees"]))
    lov = math.radians(attrs["GRIB_LoVInDegrees"])
    la0 = math.radians(attrs.get("GRIB_LaDInDegrees", attrs["GRIB_Latin1InDegrees"]))
    if abs(lat1 - lat2) < 1e-9:
        n = math.sin(lat1)
    else:
        n = math.log(math.cos(lat1) / math.cos(lat2)) / math.log(math.tan(math.pi / 4 + lat2 / 2) / math.tan(math.pi / 4 + lat1 / 2))
    F = math.cos(lat1) * math.tan(math.pi / 4 + lat1 / 2) ** n / n
    rho0 = R * F / math.tan(math.pi / 4 + la0 / 2) ** n

    def fwd(lat, lon):
        rho = R * F / np.tan(np.pi / 4 + np.radians(lat) / 2) ** n
        dl = np.radians(lon) - lov
        dl = (dl + np.pi) % (2 * np.pi) - np.pi
        return rho * np.sin(n * dl), rho0 - rho * np.cos(n * dl)

    x0, y0 = fwd(np.array(attrs["GRIB_latitudeOfFirstGridPointInDegrees"]), np.array(attrs["GRIB_longitudeOfFirstGridPointInDegrees"]))
    dx, dy = attrs["GRIB_DxInMetres"], attrs["GRIB_DyInMetres"]
    w, s, e, nn = box
    ny, nx = int(round((nn - s) / res)), int(round((e - w) / res))
    lats = nn - (np.arange(ny) + 0.5) * res
    lons = w + (np.arange(nx) + 0.5) * res
    X, Y = fwd(lats[:, None], lons[None, :])
    i = np.rint((X - x0) / dx).astype(np.int64)
    j = np.rint((Y - y0) / dy).astype(np.int64)
    H, W = values.shape
    ok = (i >= 0) & (i < W) & (j >= 0) & (j < H)
    out = np.full((ny, nx), np.nan, dtype=np.float32)
    out[ok] = values[j[ok], i[ok]]
    return {"values": out, "bounds": [w, s, e, nn], "width": nx, "height": ny}


def crop_latlon(values: np.ndarray, lats, lons, box) -> dict:
    """A regular lat/lon grid (GFS, ECMWF: 0-360 or -180-180) cropped to `box`, north up."""
    lats = np.asarray(lats, dtype=np.float64).reshape(-1)
    lons = np.asarray(lons, dtype=np.float64).reshape(-1)
    lons180 = np.where(lons > 180, lons - 360, lons)
    order = np.argsort(lons180)
    values = values[:, order]
    lons180 = lons180[order]
    w, s, e, n = box
    ci = np.where((lons180 >= w) & (lons180 <= e))[0]
    ri = np.where((lats >= s) & (lats <= n))[0]
    if not ci.size or not ri.size:
        raise ProductError("the model grid does not cover the US")
    sub = values[np.ix_(ri, ci)]
    data, bounds = normalise_grid(sub, lats[ri], lons180[ci])
    return {"values": data.astype(np.float32), "bounds": bounds, "width": int(data.shape[1]), "height": int(data.shape[0])}


def bilinear(grid: dict, factor: int) -> dict:
    """Bilinear upsample, for isobars only: drawing a contour line between grid points interpolates anyway."""
    v = grid["values"]
    h, w = v.shape
    yi = (np.arange(h * factor) + 0.5) / factor - 0.5
    xi = (np.arange(w * factor) + 0.5) / factor - 0.5
    y0 = np.clip(np.floor(yi).astype(int), 0, h - 1)
    x0 = np.clip(np.floor(xi).astype(int), 0, w - 1)
    y1, x1 = np.clip(y0 + 1, 0, h - 1), np.clip(x0 + 1, 0, w - 1)
    fy = np.clip(yi - y0, 0, 1)[:, None]
    fx = np.clip(xi - x0, 0, 1)[None, :]
    out = (v[np.ix_(y0, x0)] * (1 - fy) * (1 - fx) + v[np.ix_(y0, x1)] * (1 - fy) * fx + v[np.ix_(y1, x0)] * fy * (1 - fx) + v[np.ix_(y1, x1)] * fy * fx).astype(np.float32)
    return {**grid, "values": out, "width": int(out.shape[1]), "height": int(out.shape[0])}


def upsample(grid: dict, factor: int) -> dict:
    """Nearest-neighbour upsample (a 0.25 degree model looks blocky on a zoomed map; no new values are made)."""
    if factor <= 1:
        return grid
    v = np.repeat(np.repeat(grid["values"], factor, axis=0), factor, axis=1)
    return {**grid, "values": v, "width": int(v.shape[1]), "height": int(v.shape[0])}


def maxpool2(v: np.ndarray) -> np.ndarray:
    """Halve a grid, keeping the highest real value of each 2x2 block (never a made-up one)."""
    h, w = (v.shape[0] // 2) * 2, (v.shape[1] // 2) * 2
    b = v[:h, :w].reshape(h // 2, 2, w // 2, 2)
    with np.errstate(all="ignore"):
        import warnings

        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            return np.nanmax(np.nanmax(b, axis=3), axis=1).astype(np.float32)


def goes_regrid(cmi: np.ndarray, x: np.ndarray, y: np.ndarray, proj: dict, box, res: float) -> dict:
    """GOES ABI fixed grid (scan angles, radians) onto lat/lon over `box` (GOES-R PUG vol. 3, 4.2.8)."""
    a = float(proj["semi_major_axis"])
    b = float(proj["semi_minor_axis"])
    H = float(proj["perspective_point_height"]) + a
    lon0 = math.radians(float(proj["longitude_of_projection_origin"]))
    e2 = (a * a - b * b) / (a * a)
    w, s, e, n = box
    ny, nx = int(round((n - s) / res)), int(round((e - w) / res))
    lat = np.radians(n - (np.arange(ny) + 0.5) * res)[:, None]
    lon = np.radians(w + (np.arange(nx) + 0.5) * res)[None, :]
    phic = np.arctan((b * b) / (a * a) * np.tan(lat))
    rc = b / np.sqrt(1 - e2 * np.cos(phic) ** 2)
    sx = H - rc * np.cos(phic) * np.cos(lon - lon0)
    sy = -rc * np.cos(phic) * np.sin(lon - lon0)
    sz = rc * np.sin(phic)
    visible = H * (H - sx) >= sy * sy + (a * a) / (b * b) * sz * sz
    ys = np.arctan(sz / sx)
    xs = np.arcsin(-sy / np.sqrt(sx * sx + sy * sy + sz * sz))
    dx = (x[-1] - x[0]) / (len(x) - 1)
    dy = (y[-1] - y[0]) / (len(y) - 1)
    ci = np.rint((xs - x[0]) / dx).astype(np.int64)
    ri = np.rint((ys - y[0]) / dy).astype(np.int64)
    ok = visible & (ci >= 0) & (ci < len(x)) & (ri >= 0) & (ri < len(y))
    out = np.full((ny, nx), np.nan, dtype=np.float32)
    out[ok] = cmi[ri[ok], ci[ok]]
    return {"values": out, "bounds": [w, s, e, n], "width": nx, "height": ny}


# ---------------------------------------------------------------------------
# Network
# ---------------------------------------------------------------------------


def _get(url: str, headers: dict | None = None, timeout: int = HTTP_TIMEOUT, tries: int = 3) -> bytes:
    import requests

    for k in range(tries):
        r = requests.get(url, headers={**UA, **(headers or {})}, timeout=timeout)
        if r.status_code == 404:
            raise ProductError(f"not found: {url}")
        if r.status_code in (429, 500, 502, 503, 504) and k + 1 < tries:
            time.sleep(1.5 * (k + 1))
            continue
        r.raise_for_status()
        return r.content
    raise ProductError(f"no answer from {url}")


def _exists(url: str) -> bool:
    import requests

    try:
        r = requests.head(url, headers=UA, timeout=20)
        return r.status_code == 200
    except Exception:
        return False


def s3_list(bucket: str, prefix: str, start_after: str | None = None, pages: int = 10) -> list:
    keys = []
    token = None
    for _ in range(pages):
        params = {"list-type": "2", "prefix": prefix}
        if start_after:
            params["start-after"] = start_after
        if token:
            params["continuation-token"] = token
        import requests

        r = requests.get(f"https://{bucket}.s3.amazonaws.com/", params=params, headers=UA, timeout=HTTP_TIMEOUT)
        r.raise_for_status()
        keys += re.findall(r"<Key>([^<]+)</Key>", r.text)
        m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", r.text)
        if not m:
            break
        token = m.group(1)
    return keys


def ranges_from_idx(idx_text: str, want) -> list:
    """Byte ranges of the GRIB messages whose NCEP .idx line matches `want(line)`: [(start, end|None, line)]."""
    lines = [l for l in idx_text.splitlines() if l.strip()]
    out = []
    for k, line in enumerate(lines):
        if not want(line):
            continue
        start = int(line.split(":")[1])
        end = int(lines[k + 1].split(":")[1]) - 1 if k + 1 < len(lines) else None
        out.append((start, end, line))
    return out


def open_grib(raw: bytes, tmp_dir: Path) -> dict:
    """The first field of a GRIB2 message: values, lat/lon, valid time and GRIB keys."""
    import cfgrib

    tmp = Path(tmp_dir) / f"_tmp_{threading.get_ident()}.grib2"
    tmp.write_bytes(raw)
    try:
        dss = cfgrib.open_datasets(str(tmp), backend_kwargs={"indexpath": ""})
        if not dss:
            raise ProductError("GRIB has no fields")
        ds = dss[0]
        try:
            var = ds[list(ds.data_vars)[0]]
            vt = ds.coords["valid_time"].values if "valid_time" in ds.coords else None
            rt = ds.coords["time"].values if "time" in ds.coords else None
            out = {
                "values": np.asarray(var.values, dtype=np.float32),
                "lats": ds.coords["latitude"].values,
                "lons": ds.coords["longitude"].values,
                "validTime": _np_time(vt),
                "runTime": _np_time(rt),
                "attrs": dict(var.attrs),
            }
        finally:
            for d in dss:
                d.close()
    finally:
        try:
            tmp.unlink()
        except FileNotFoundError:
            pass
    if out["validTime"] is None:
        raise ProductError("GRIB has no valid time")
    return out


def _np_time(v):
    if v is None:
        return None
    arr = np.asarray(v).reshape(-1)
    if not arr.size or np.isnat(arr[0]):
        return None
    return datetime.fromtimestamp(arr[0].astype("datetime64[s]").astype(np.int64), tz=timezone.utc)


# ---------------------------------------------------------------------------
# Sources -> frames ({values, folded?, bounds, validTime, extra})
# ---------------------------------------------------------------------------


def nexrad_frames(pid: str, site_id: str, at: datetime, n: int) -> list:
    p = PRODUCTS[pid]
    if site_id not in SITES:
        raise ProductError(f"{site_id} is not a WSR-88D site")
    sid = level3_id(site_id)
    keys = []
    for d in (at - timedelta(days=1), at):
        keys += s3_list("unidata-nexrad-level3", f"{sid}_{p['l3']}_{d.strftime('%Y_%m_%d')}_")
    timed = []
    for k in keys:
        m = re.search(r"_(\d{4})_(\d\d)_(\d\d)_(\d\d)_(\d\d)_(\d\d)$", k)
        if not m:
            continue
        t = datetime(*map(int, m.groups()), tzinfo=timezone.utc)
        if at - timedelta(minutes=45) < t <= at:
            timed.append((t, k))
    timed.sort()
    if not timed:
        raise ProductError(f"no {p['l3']} from {site_id} in the last 45 minutes (radar down or not sending)")
    out = []
    for _t, k in timed[-n:]:
        dec = level3.decode(_get(f"https://unidata-nexrad-level3.s3.amazonaws.com/{k}"))
        if dec["code"] != p["code"]:
            raise ProductError(f"{k} is product {dec['code']}, expected {p['code']}")
        g = level3.to_grid(dec, p.get("rangeKm"))
        out.append({**g, "validTime": parse_utc(dec["volumeTimeUtc"]), "sourceKey": k,
                    "extra": {"site": site_id, "siteName": SITES[site_id]["name"], "siteState": SITES[site_id]["state"], "elevationDeg": dec["elevationDeg"], "radarLat": dec["site"]["lat"], "radarLon": dec["site"]["lon"]}})
    return out


def mrms_frames(pid: str, at: datetime, n: int, tmp: Path) -> list:
    import gzip
    from mrms import list_mrms_keys

    p = PRODUCTS[pid]
    window = int(p.get("windowMin", 40))
    keys = list_mrms_keys(at - timedelta(minutes=window), at, p["mrms"])
    if not keys:
        raise ProductError(f"no MRMS {p['mrms']} in the last {window} minutes")
    out = []
    for k in keys[-n:]:
        g = open_grib(gzip.decompress(_get(f"https://noaa-mrms-pds.s3.amazonaws.com/{k}")), tmp)
        v = g["values"]
        v = np.where(v <= -99.0, np.nan, v)  # -999 no coverage, -99 no data
        data, bounds = normalise_grid(v, g["lats"], g["lons"])
        if data.shape[1] > 8000:
            data = maxpool2(data)  # 0.005 degree swaths (rotation tracks): keep each 2x2 block's peak
        out.append({"values": data, "bounds": bounds, "width": int(data.shape[1]), "height": int(data.shape[0]), "validTime": g["validTime"], "sourceKey": k, "extra": {}})
    return out


def goes_frames(pid: str, lon_hint: float | None, at: datetime, n: int) -> list:
    import h5py

    p = PRODUCTS[pid]
    sat = goes_for(lon_hint)
    band = f"M6C{p['band']:02d}_{sat['sat']}"
    keys = []
    for h in (at - timedelta(hours=1), at):
        keys += [k for k in s3_list(sat["bucket"], f"ABI-L2-CMIPC/{h.strftime('%Y/%j/%H')}/") if band in k]
    timed = []
    for k in keys:
        m = re.search(r"_s(\d{4})(\d{3})(\d\d)(\d\d)(\d\d)", k)
        if not m:
            continue
        y, doy, hh, mm, ss = map(int, m.groups())
        t = datetime(y, 1, 1, hh, mm, ss, tzinfo=timezone.utc) + timedelta(days=doy - 1)
        if at - timedelta(minutes=60) < t <= at:
            timed.append((t, k))
    timed.sort()
    if not timed:
        raise ProductError(f"no {sat['name']} band {p['band']} imagery in the last hour")
    if p.get("daytimeOnly"):
        cx = (sat["box"][0] + sat["box"][2]) / 2 if lon_hint is None else lon_hint
        if solar_elevation(37.0, cx, timed[-1][0]) < 8:
            raise ProductError("visible satellite needs daylight (the sun is down over the view); use goes-ir")
    res = 0.012 if p["band"] == 2 else 0.02
    out = []
    for t, k in timed[-n:]:
        with h5py.File(io.BytesIO(_get(f"https://{sat['bucket']}.s3.amazonaws.com/{k}", timeout=120)), "r") as f:
            cmi_v = f["CMI"]
            raw = cmi_v[()]
            fill = cmi_v.attrs.get("_FillValue")
            sf = float(np.asarray(cmi_v.attrs.get("scale_factor", 1.0)).reshape(-1)[0])
            ao = float(np.asarray(cmi_v.attrs.get("add_offset", 0.0)).reshape(-1)[0])
            cmi = raw.astype(np.float32) * sf + ao
            if fill is not None:
                cmi[raw == np.asarray(fill).reshape(-1)[0]] = np.nan
            xv, yv = f["x"], f["y"]
            x = xv[()].astype(np.float64) * float(np.asarray(xv.attrs["scale_factor"]).reshape(-1)[0]) + float(np.asarray(xv.attrs["add_offset"]).reshape(-1)[0])
            y = yv[()].astype(np.float64) * float(np.asarray(yv.attrs["scale_factor"]).reshape(-1)[0]) + float(np.asarray(yv.attrs["add_offset"]).reshape(-1)[0])
            pj = f["goes_imager_projection"].attrs
            proj = {k2: float(np.asarray(pj[k2]).reshape(-1)[0]) for k2 in ("semi_major_axis", "semi_minor_axis", "perspective_point_height", "longitude_of_projection_origin")}
        g = goes_regrid(cmi, x, y, proj, sat["box"], res)
        out.append({**g, "validTime": t, "sourceKey": k, "extra": {"satellite": sat["name"], "band": p["band"]}})
    return out


def _model_urls(model: str, run: datetime, fh: int, base: str | None = None):
    d, hh = run.strftime("%Y%m%d"), run.strftime("%H")
    if model == "HRRR":
        u = f"https://noaa-hrrr-bdp-pds.s3.amazonaws.com/hrrr.{d}/conus/hrrr.t{hh}z.wrfsfcf{fh:02d}.grib2"
        return u, u + ".idx"
    if model == "GFS":
        u = f"https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.{d}/{hh}/atmos/gfs.t{hh}z.pgrb2.0p25.f{fh:03d}"
        return u, u + ".idx"
    u = f"{base or ECMWF_BASES[0]}/{d}/{hh}z/ifs/0p25/oper/{d}{hh}0000-{fh}h-oper-fc.grib2"
    return u, u.replace(".grib2", ".index")


# ECMWF open data: ECMWF's own server first, then its AWS mirror (the mirror answered 503 for
# some files in testing, 2026-12-27). RADAR_ECMWF_BASE puts another base first.
ECMWF_BASES = [b.rstrip("/") for b in [os.environ.get("RADAR_ECMWF_BASE"), "https://data.ecmwf.int/forecasts", "https://ecmwf-forecasts.s3.amazonaws.com"] if b]


def pick_run(model: str, hours: list, at: datetime):
    """The newest run whose last wanted forecast hour is published (checked, never assumed)."""
    for run in model_runs(model, at):
        if run > at:
            continue
        _u, idx = _model_urls(model, run, max(hours))
        if _exists(idx):
            return run
    raise ProductError(f"no {model} run with forecast hour {max(hours)} published in the last day")


def model_frames(pid: str, at: datetime, tmp: Path, run: datetime | None = None) -> list:
    p = PRODUCTS[pid]
    model, field = p["model"], p["field"]
    hours = p["hours"]
    run = run or pick_run(model, hours, at)
    out = []
    bases = ECMWF_BASES if model == "ECMWF" else [None]
    for fh in hours:
        err = None
        for base in bases:
            url, idx_url = _model_urls(model, run, fh, base)
            try:
                idx = _get(idx_url).decode("utf-8", "replace")
                err = None
                break
            except Exception as e:  # noqa: BLE001 - try the mirror
                err = e
        if err is not None:
            raise err
        if model == "ECMWF":
            rng = []
            for line in idx.splitlines():
                try:
                    j = json.loads(line)
                except ValueError:
                    continue
                if j.get("param") == field and j.get("levtype") == "sfc":
                    rng.append((int(j["_offset"]), int(j["_offset"]) + int(j["_length"]) - 1, line))
        elif field == "APCP":
            # the total from the run start ("0-<fh> hour acc"), not the last hour's bucket
            rng = ranges_from_idx(idx, lambda l: ":APCP:surface:0-" in l and "acc" in l)
        else:
            name, _, level = field.partition(":")
            rng = ranges_from_idx(idx, lambda l, name=name, level=level: f":{name}:" in l and (not level or f":{level}:" in l))
        if not rng:
            if field == "APCP" and fh == 0:
                continue
            raise ProductError(f"{model} f{fh:02d} has no {field}")
        start, end, _line = rng[0]
        raw = _get(url, headers={"Range": f"bytes={start}-{'' if end is None else end}"})
        g = open_grib(raw, tmp)
        conus = [-128.0, 21.0, -63.0, 52.0]
        if model == "HRRR":
            grid = lcc_regrid(g["values"], g["attrs"], [-134.0, 21.5, -61.0, 52.5], 0.03)
        else:
            base = crop_latlon(g["values"], g["lats"], g["lons"], conus)
            grid = bilinear(base, 6) if p["scale"] == "isobars" else upsample(base, 4)
        vt = g["validTime"]
        if run is not None and vt is not None and abs((vt - run).total_seconds() - fh * 3600) > 60:
            raise ProductError(f"{model} f{fh} valid time {iso(vt)} does not match run {iso(run)} + {fh} h")
        out.append({**grid, "validTime": vt, "sourceKey": url, "extra": {"model": model, "runUtc": iso(run), "forecastHour": fh}})
    return out


# ---------------------------------------------------------------------------
# The service: made on demand, cached, served by ingest.py
# ---------------------------------------------------------------------------

TTL = {"nexrad": 90, "mrms": 150, "goes": 300, "model": 1200}
ERROR_RETRY_S = 90


class ProductService:
    def __init__(self, out_dir: Path, url_prefix: str = "/radar/products/frames", workers: int = 2, log=print):
        self.dir = Path(out_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.prefix = url_prefix
        self.lock = threading.Lock()
        self.jobs = {}  # key -> {status, at, entries, meta, error}
        self.sem = threading.Semaphore(workers)
        self.log = log

    def key(self, pid, site=None, lon=None, at=None):
        p = PRODUCTS[pid]
        part = site if p["kind"] == "nexrad" else (goes_for(lon)["sat"] if p["kind"] == "goes" else "")
        return f"{pid}|{part}|{at.strftime('%Y%m%d%H%M') if at else 'live'}"

    def request(self, pid: str, site: str | None = None, lon: float | None = None, at: datetime | None = None) -> dict:
        if pid not in PRODUCTS or PRODUCTS[pid].get("builtin"):
            return {"status": "error", "error": f"unknown product {pid}", "code": 400}
        p = PRODUCTS[pid]
        if p["kind"] == "nexrad" and not site:
            return {"status": "error", "error": "nexrad products need a site (KTLX)", "code": 400}
        if at is not None:
            at = at.replace(second=0, microsecond=0) - timedelta(minutes=at.minute % 5)
        k = self.key(pid, site, lon, at)
        now = time.time()
        with self.lock:
            j = self.jobs.get(k)
            if j and j["status"] == "loading":
                return {"status": "loading", "since": j["at"]}
            if j and j["status"] == "ok" and (at is not None or now - j["at"] < TTL[p["kind"]]):
                return {"status": "ok", **j["result"]}
            if j and j["status"] == "error" and now - j["at"] < ERROR_RETRY_S:
                return {"status": "error", "error": j["error"], "code": 502}
            stale = j["result"] if j and j.get("result") else None
            self.jobs[k] = {"status": "loading", "at": now, "result": stale}
        threading.Thread(target=self._run, args=(k, pid, site, lon, at), daemon=True).start()
        if stale:
            return {"status": "ok", **stale, "refreshing": True}
        return {"status": "loading", "since": now}

    def _run(self, k, pid, site, lon, at):
        with self.sem:
            t0 = time.time()
            try:
                result = self.build(pid, site=site, lon=lon, at=at or datetime.now(timezone.utc))
                with self.lock:
                    self.jobs[k] = {"status": "ok", "at": time.time(), "result": result}
                self.log(f"[products] {k}: {len(result['frames'])} frames in {time.time() - t0:.1f} s")
            except Exception as e:  # noqa: BLE001 - every failure is reported to the overlay
                msg = str(e) if isinstance(e, ProductError) else f"{type(e).__name__}: {e}"
                with self.lock:
                    self.jobs[k] = {"status": "error", "at": time.time(), "error": msg[:300]}
                self.log(f"[products] {k} failed: {msg[:300]}")
            self.purge()

    def build(self, pid: str, site=None, lon=None, at: datetime | None = None) -> dict:
        p = PRODUCTS[pid]
        at = at or datetime.now(timezone.utc)
        tmp = self.dir
        kind = p["kind"]
        if kind == "nexrad":
            frames = nexrad_frames(pid, site, at, p.get("frames", 8))
        elif kind == "mrms":
            frames = mrms_frames(pid, at, p.get("frames", 1), tmp)
        elif kind == "goes":
            frames = goes_frames(pid, lon, at, p.get("frames", 6))
        elif kind == "model":
            frames = model_frames(pid, at, tmp)
        else:
            raise ProductError(f"unknown product kind {kind}")
        return self.write(pid, frames, at)

    def write(self, pid: str, frames: list, at: datetime) -> dict:
        p = PRODUCTS[pid]
        entries = []
        for fr in frames:
            vt = fr["validTime"]
            if vt is None:
                continue
            vals = convert(fr["values"], p.get("convert"))
            rgba = colourize(vals, p["scale"], fr.get("folded"))
            fid = re.sub(r"[^A-Za-z0-9_.-]", "_", f"{pid}_{fr['extra'].get('site') or fr['extra'].get('satellite') or fr['extra'].get('model') or 'mrms'}_{vt.strftime('%Y%m%d-%H%M%S')}_{abs(hash(fr['sourceKey'])) % 10**8}")
            (self.dir / f"{fid}.png").write_bytes(png_bytes(rgba))
            finite = np.isfinite(vals)
            meta = {"product": pid, "validTimeUtc": iso(vt), "sourceKey": fr["sourceKey"], "bounds": fr["bounds"], "projection": "latlon",
                    "width": fr["width"], "height": fr["height"], "encoding": "png",
                    "max": float(np.nanmax(vals)) if finite.any() else None, **fr["extra"]}
            (self.dir / f"{fid}.meta.json").write_text(json.dumps(meta))
            entries.append({"id": fid, "validTimeUtc": meta["validTimeUtc"], "sourceKey": fr["sourceKey"], "textureUrl": f"{self.prefix}/{fid}.png",
                            "metaUrl": f"{self.prefix}/{fid}.meta.json", "width": fr["width"], "height": fr["height"], "bounds": fr["bounds"],
                            **{k2: v for k2, v in fr["extra"].items() if k2 in ("forecastHour", "runUtc", "site", "elevationDeg", "satellite", "band", "model")}})
        if not entries:
            raise ProductError("no frame had a valid time")
        entries.sort(key=lambda e: (e["validTimeUtc"], e.get("forecastHour", 0)))
        ex = frames[-1]["extra"]
        meta = {"product": pid, "kind": p["kind"], "label": p["label"], "scale": p["scale"],
                "credit": p.get("credit") or CATALOGUE["sources"][p["source"]]["credit"],
                "licence": CATALOGUE["sources"][p["source"]]["licence"], "madeAtUtc": iso(datetime.now(timezone.utc)), **ex}
        return {"meta": meta, "frames": entries}

    def purge(self, keep_s: int = 3 * 3600):
        with self.lock:
            live = {e["id"] for j in self.jobs.values() if j.get("result") for e in j["result"]["frames"]}
        # files of a build still running are not in a job yet: only older ones go
        cutoff = time.time() - min(keep_s, 600)
        for f in self.dir.iterdir():
            fid = f.name.removesuffix(".meta.json").removesuffix(".png")
            if fid in live or f.name.startswith("_tmp"):
                continue
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink()
            except Exception:
                pass

    def status(self):
        with self.lock:
            return {k: {"status": j["status"], "at": j["at"], **({"error": j["error"]} if j.get("error") else {})} for k, j in self.jobs.items()}
