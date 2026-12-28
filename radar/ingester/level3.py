"""NEXRAD Level III products: decode a single-site radial product.

Pure numpy + the standard library (bz2, struct), so the tests run without
MetPy. Covers the four products Derecho shows (NWS ICD 2620001):

  153 N0B  super-res digital base reflectivity   (0.25 km x 0.5 deg, dBZ)
  154 N0G  super-res digital base velocity       (0.25 km x 0.5 deg, m/s)
  161 N0C  digital correlation coefficient       (0.25 km x 1 deg)
   56 N0S  storm-relative mean radial velocity   (1 km x 1 deg, 16 levels, kt)

Layout: an optional WMO header (two CR CR LF lines), the 18-byte message
header, the 102-byte product description block, then the symbology block
(bzip2-compressed for the digital products). Data packets: 16 (digital radial
array) and 0xAF1F (run-length radial). Values come only from the product's own
thresholds; codes 0 (below threshold) and 1 (range folded) are kept apart.
"""

import bz2
import struct
from datetime import datetime, timedelta, timezone

import numpy as np

# Bin length (km) by product code. 56's bins are 1 km (0.54 nm); the digital
# super-res products are 0.25 km.
BIN_KM = {153: 0.25, 154: 0.25, 161: 0.25, 56: 1.0, 94: 1.0, 99: 0.25}
SUPPORTED = (153, 154, 161, 56)


class Level3Error(Exception):
    pass


def _strip_wmo(raw: bytes) -> bytes:
    """Drop the WMO/AWIPS header when the file has one ("SDUS54 KOUN ...\\r\\r\\nN0BTLX\\r\\r\\n")."""
    if raw[:4].isalpha():
        i = raw.find(b"\r\r\n")
        if 0 <= i < 40:
            j = raw.find(b"\r\r\n", i + 3)
            if 0 <= j < 80:
                return raw[j + 3:]
    return raw


def _mjd_time(days: int, seconds: int) -> datetime:
    """NEXRAD dates: days since 1 Jan 1970 (day 1 = 1 Jan 1970), seconds since midnight UTC."""
    return datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(days=days - 1, seconds=seconds)


def _float_from_halfwords(a: int, b: int) -> float:
    return struct.unpack(">f", struct.pack(">hh", a, b))[0]


def decode(raw: bytes) -> dict:
    """Decode one Level III radial product.

    Returns { code, site: {lat, lon, heightFt}, volumeTimeUtc, elevationDeg,
    azimuths (start, deg), widths (deg), firstBin, binKm, values (float32
    radials x bins, NaN = no data), folded (bool, range folded) }.
    """
    b = _strip_wmo(raw)
    if len(b) < 120:
        raise Level3Error("file too short for a Level III product")
    code, _date, _time, _length, _src, _dst, _nblocks = struct.unpack(">hhiihhh", b[:18])
    pdb = struct.unpack(">hiihhhhhhhihihhhh16hhhhhhhhhiii", b[18:120])
    if pdb[0] != -1:
        raise Level3Error("product description block divider missing")
    pcode = pdb[4]
    if pcode not in SUPPORTED:
        raise Level3Error(f"product code {pcode} is not one Derecho decodes ({SUPPORTED})")
    lat, lon, height = pdb[1] / 1000.0, pdb[2] / 1000.0, pdb[3]
    vol_time = _mjd_time(pdb[9], pdb[10])
    elev = pdb[16] / 10.0
    thr = pdb[17:33]
    p = pdb[33:40]  # halfwords 47-53
    compressed = pcode in (153, 154, 161) and p[4] == 1
    sym_off = pdb[41] * 2
    body = b[sym_off:] if sym_off >= 120 else b[120:]
    if compressed:
        body = bz2.decompress(b[120:])
    if len(body) < 30 or struct.unpack(">h", body[:2])[0] != -1:
        raise Level3Error("symbology block missing")
    # symbology: divider, id, length, layers, layer divider, layer length, packet
    pk = struct.unpack(">H", body[16:18])[0]
    first_bin, nbins, _ic, _jc, _scale, nrad = struct.unpack(">hhhhhh", body[18:30])
    off = 30
    az = np.zeros(nrad, dtype=np.float32)
    wd = np.zeros(nrad, dtype=np.float32)
    codes = np.zeros((nrad, nbins), dtype=np.uint8)
    for r in range(nrad):
        if pk == 16:
            nbytes, start, delta = struct.unpack(">hhh", body[off:off + 6])
            off += 6
            row = np.frombuffer(body, dtype=np.uint8, count=nbytes, offset=off)
            off += nbytes + (nbytes & 1)
            n = min(nbins, row.size)
            codes[r, :n] = row[:n]
        elif pk == 0xAF1F:
            nhw, start, delta = struct.unpack(">hhh", body[off:off + 6])
            off += 6
            rle = np.frombuffer(body, dtype=np.uint8, count=nhw * 2, offset=off)
            off += nhw * 2
            runs = rle >> 4
            cols = rle & 0x0F
            row = np.repeat(cols, runs)
            n = min(nbins, row.size)
            codes[r, :n] = row[:n]
        else:
            raise Level3Error(f"data packet 0x{pk:04X} is not one Derecho decodes")
        az[r] = start / 10.0
        wd[r] = delta / 10.0

    values = np.full(codes.shape, np.nan, dtype=np.float32)
    folded = np.zeros(codes.shape, dtype=bool)
    if pcode in (153, 154):
        vmin, inc = thr[0] / 10.0, thr[1] / 10.0
        ok = codes >= 2
        values[ok] = vmin + (codes[ok].astype(np.float32) - 2) * inc
        folded = codes == 1
    elif pcode == 161:
        scale = _float_from_halfwords(thr[0], thr[1])
        offset = _float_from_halfwords(thr[2], thr[3])
        if not scale:
            raise Level3Error("correlation coefficient scale is zero")
        ok = codes >= 2
        values[ok] = (codes[ok].astype(np.float32) - offset) / scale
        folded = codes == 1
    elif pcode == 56:
        # 16 data levels; each threshold halfword: 0x8000 = special code in the
        # low byte (0 blank, 1 TH, 2 ND, 3 RF); else low byte = value with
        # 0x0100 negative (and 0x1000 / 0x2000 scale 1/10 / 1/20).
        table = np.full(16, np.nan, dtype=np.float32)
        fold_level = -1
        for i, t in enumerate(thr):
            t &= 0xFFFF
            if t & 0x8000:
                if (t & 0xFF) == 3:
                    fold_level = i
                continue
            v = float(t & 0xFF)
            if t & 0x2000:
                v /= 20.0
            elif t & 0x1000:
                v /= 10.0
            if t & 0x0100:
                v = -v
            table[i] = v
        values = table[codes]
        if fold_level >= 0:
            folded = codes == fold_level
    return {
        "code": int(pcode),
        "site": {"lat": lat, "lon": lon, "heightFt": int(height)},
        "volumeTimeUtc": vol_time.isoformat().replace("+00:00", "Z"),
        "elevationDeg": elev,
        "azimuths": az,
        "widths": wd,
        "firstBin": int(first_bin),
        "binKm": BIN_KM.get(int(pcode), 0.25),
        "values": values,
        "folded": folded,
    }


EARTH_KM = 6371.0


def to_grid(dec: dict, range_km: float | None = None, max_px: int = 2000) -> dict:
    """Resample radials onto a regular lat/lon grid around the radar (nearest radial and bin).

    Ground range is taken as the slant range (0.5 deg tilt: under 1% off at
    the edge); azimuthal-equidistant on a sphere. Returns {values, folded,
    bounds [w, s, e, n] (cell edges), width, height}.
    """
    vals = dec["values"]
    nrad, nbins = vals.shape
    bin_km = dec["binKm"]
    max_km = (dec["firstBin"] + nbins) * bin_km
    if range_km:
        max_km = min(max_km, range_km)
    lat0, lon0 = dec["site"]["lat"], dec["site"]["lon"]
    dlat = np.degrees(max_km / EARTH_KM)
    dlon = dlat / max(0.2, np.cos(np.radians(lat0)))
    w, e, s, n = lon0 - dlon, lon0 + dlon, lat0 - dlat, lat0 + dlat
    # same ground size per pixel in both axes
    step = max(2 * dlat, 2 * dlon * np.cos(np.radians(lat0))) / max_px
    ny = int(round(2 * dlat / step))
    nx = int(round(2 * dlon / (step / np.cos(np.radians(lat0)))))
    lats = n - (np.arange(ny) + 0.5) * (2 * dlat / ny)
    lons = w + (np.arange(nx) + 0.5) * (2 * dlon / nx)
    la = np.radians(lats)[:, None]
    lo = np.radians(lons)[None, :]
    la0, lo0 = np.radians(lat0), np.radians(lon0)
    # great-circle distance and bearing from the radar
    dlo = lo - lo0
    cosc = np.sin(la0) * np.sin(la) + np.cos(la0) * np.cos(la) * np.cos(dlo)
    dist = EARTH_KM * np.arccos(np.clip(cosc, -1, 1))
    brg = (np.degrees(np.arctan2(np.sin(dlo) * np.cos(la), np.cos(la0) * np.sin(la) - np.sin(la0) * np.cos(la) * np.cos(dlo))) + 360.0) % 360.0
    # azimuth -> radial index through a 0.1 degree lookup
    lut = np.full(3600, -1, dtype=np.int32)
    for i, (a, wdt) in enumerate(zip(dec["azimuths"], dec["widths"])):
        width = wdt if wdt > 0 else 360.0 / nrad
        k0 = int(round(a * 10))
        k1 = int(round((a + width) * 10))
        idx = np.arange(k0, max(k1, k0 + 1)) % 3600
        lut[idx] = i
    ri = lut[np.clip((brg * 10).astype(np.int32), 0, 3599)]
    bi = np.floor(dist / bin_km).astype(np.int64) - dec["firstBin"]
    inside = (ri >= 0) & (bi >= 0) & (bi < nbins) & (dist <= max_km)
    out = np.full((ny, nx), np.nan, dtype=np.float32)
    fold = np.zeros((ny, nx), dtype=bool)
    out[inside] = vals[ri[inside], bi[inside]]
    fold[inside] = dec["folded"][ri[inside], bi[inside]]
    return {
        "values": out,
        "folded": fold,
        "bounds": [round(float(w), 4), round(float(s), 4), round(float(e), 4), round(float(n), 4)],
        "width": int(nx),
        "height": int(ny),
    }
