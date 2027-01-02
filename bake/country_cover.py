"""What covers the country's ground, one file a 0.25 degree cell (web/lab/hero/data/made.js): how much of every arc second is under
trees and what the rest of it is, counted from ESA WorldCover 2021 v200 (10 m, CC BY 4.0: "(c) ESA WorldCover project / Contains
modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium").

  python3 -I bake/country_cover.py <out dir> --cells cells.json

A byte an arc second, 900 by 900, row 0 south: trees 0..15 in the high half, in the low half the commonest of the rest (KINDS). Packed as
the differences along a row, then gzip.
"""
import argparse, gzip, json, math, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from country import packed_as_one

N, PER = 900, 4
URL = "/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{}{:02d}{}{:03d}_Map.tif"
# WorldCover's classes, in this file's order: grass, crops, built, shrub, bare, water, wetland, snow, moss. Trees (10) and mangroves (95) are the high half.
KINDS = [30, 40, 50, 20, 60, 80, 90, 70, 100]


def pack(cover):
    """uint8 [N, N], row 0 south -> bytes. unpackCover in web/lab/hero/data/made.js undoes it."""
    d = cover.copy(); d[:, 1:] = (cover[:, 1:].astype(int) - cover[:, :-1]) & 255
    b = packed_as_one(d.tobytes())
    assert (np.cumsum(np.frombuffer(gzip.decompress(b), np.uint8).reshape(cover.shape), axis=1, dtype=np.uint8) == cover).all()
    return b


def cell(row, column):
    import rasterio
    from rasterio.windows import from_bounds
    s, w = row / PER, column / PER; la, lo = math.floor(s / 3) * 3, math.floor(w / 3) * 3
    with rasterio.open(URL.format("N" if la >= 0 else "S", abs(la), "E" if lo >= 0 else "W", abs(lo))) as f:
        m = f.read(1, window=from_bounds(w, s, w + 1 / PER, s + 1 / PER, f.transform))      # 3,000 pixels a side: 3.33 to the arc second
    assert m.shape == (3000, 3000), m.shape
    m = m[::-1]
    # Each pixel is a third of a second and a bit: counted on the grid of 9,000, where both are whole.
    tens = lambda b: np.repeat(b, 3, 0).reshape(N, 10, -1).sum(1, dtype=np.uint16)
    share = lambda b: tens(tens(b).T).T
    out = np.zeros((N, N), np.uint8)
    trees = share((m == 10) | (m == 95)); rest = np.stack([share(m == k) if (m == k).any() else np.zeros((N, N), np.uint16) for k in KINDS])
    out[:] = (np.rint(trees * .15).astype(np.uint8) << 4) | rest.argmax(0).astype(np.uint8)
    return out


def _one(job):
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    (row, column), out = job; p = os.path.join(out, f"{row}_{column}.cover.gz")
    if os.path.exists(p): return row, column, os.path.getsize(p), None
    c = cell(row, column); b = pack(c); open(p, "wb").write(b)
    return row, column, len(b), round(float((c >> 4).mean() / 15), 3)


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--cells", required=True); a = p.parse_args()
    from multiprocessing import Pool
    os.makedirs(a.out, exist_ok=True); total = n = 0
    with Pool(6) as pool:
        for r in pool.imap_unordered(_one, [(c, a.out) for c in json.load(open(a.cells))]): print(*r, flush=True); total += r[2]; n += 1
    print(f"{n} cells, {total / 1e6:.2f} MB")
