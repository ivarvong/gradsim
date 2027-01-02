"""The country's ground picture, one image a 0.25 degree cell (web/lab/hero/data/near.js): what the ground reflects, from
Copernicus Sentinel-2 level 2A (10 m bands, free and open licence: "Contains modified Copernicus Sentinel data").

  python3 -I bake/country_colour.py <out dir> --cells cells.json --scenes <scene id> [<scene id> ...]
  python3 -I bake/country_colour.py <out dir> --cells cells.json --pick 2022 2023 2024

A scene id as the public bucket has it (sentinel-cogs, e.g. S2B_18TXL_20241018_0_L2A); the first that has a place wins. --pick
takes them itself: for every cell the clearest passes of September and October of those years, clear places only (the scene's own
classes say where cloud, its shadow or snow is). What is there already is skipped, so a stopped bake goes on where it was.
Each image is 960 x 720, row 0 north: red, green, blue the surface reflectance in sRGB bytes, alpha the share of open
water (NDWI of the green and near infrared bands). WebP, the alpha lossless.
"""
import argparse, io, json, math, os, re, time, urllib.error, urllib.request
import numpy as np

W, H, PER = 960, 720, 4
URL = "/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/{zone}/{band_}/{sq}/{y}/{m}/{id}/{b}.tif"


def url(scene, band):
    m = re.match(r"S2._(\d+)(\w)(\w\w)_(\d{4})(\d\d)", scene)
    return URL.format(zone=int(m[1]), band_=m[2], sq=m[3], y=m[4], m=int(m[5]), id=scene, b=band)


BUCKET = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/"
MONTHS = [9, 10]
CLOUDY = [0, 1, 3, 8, 9, 10, 11]      # the scene classes that are not the ground: no data, defective, cloud shadow, cloud, cirrus, snow


def squares(row, column):
    """The 100 km squares of the military grid that hold part of a cell: {"18TXL", ...}."""
    from rasterio.warp import transform
    out = set()
    for i in range(5):
        for j in range(5):
            la, lo = (row + .002 + i * .249) / PER, (column + .002 + j * .249) / PER; zone = math.floor((lo + 180) / 6) + 1
            (e,), (n,) = transform("EPSG:4326", f"EPSG:{32600 + zone}", [lo], [la])
            letters = ["ABCDEFGH", "JKLMNPQR", "STUVWXYZ"][(zone - 1) % 3], "ABCDEFGHJKLMNPQRSTUV"
            # (A square across the line between two bands goes by one of them: both are asked for.)
            for band in {math.floor((la + d + 80) / 8) for d in (-1, 0, 1)}:
                out.add(f"{zone}{'CDEFGHJKLMNPQRSTUVWX'[band]}{letters[0][int(e // 1e5) - 1]}{letters[1][(int(n // 1e5) + (0 if zone % 2 else 5)) % 20]}")
    return out


def get(url):
    for tries in range(5):
        try: return urllib.request.urlopen(url, timeout=60).read()
        except urllib.error.HTTPError: raise
        except Exception:
            if tries == 4: raise
            time.sleep(2 ** tries)


def passes(square, years):
    """A square's passes, the clearest first: [(score, scene id)]."""
    m = re.match(r"(\d+)(\w)(\w\w)", square); found = []
    for y in years:
        for month in MONTHS:
            at = f"sentinel-s2-l2a-cogs/{int(m[1])}/{m[2]}/{m[3]}/{y}/{month}/"
            listing = get(f"{BUCKET}?list-type=2&delimiter=/&prefix={at}").decode()
            for name in re.findall(r"/(S2._\w+_L2A)/</Prefix></CommonPrefixes>", listing):
                try: q = json.loads(get(f"{BUCKET}{at}{name}/{name}.json"))["properties"]
                except Exception: continue
                if q.get("eo:cloud_cover", 100) < 30: found.append((q["eo:cloud_cover"] + .25 * q.get("s2:nodata_pixel_percentage", 0), name))
    return sorted(found)


def read(scene, band, row, column, w, h):
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject
    out = np.zeros((h, w), np.float32)
    with rasterio.open(url(scene, band), overview_level=0) as src:      # the 20 m one the file carries: a pixel here is 22 by 39 m
        reproject(rasterio.band(src, 1), out, dst_transform=from_origin(column / PER, (row + 1) / PER, 1 / PER / w, 1 / PER / h), dst_crs="EPSG:4326",
                  src_nodata=0, dst_nodata=0, resampling=Resampling.average)
    return out / 1e4


def clear(scene, row, column, w, h):
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject
    out = np.zeros((h, w), np.uint8)
    with rasterio.open(url(scene, "SCL")) as src:
        reproject(rasterio.band(src, 1), out, dst_transform=from_origin(column / PER, (row + 1) / PER, 1 / PER / w, 1 / PER / h), dst_crs="EPSG:4326", resampling=Resampling.nearest)
    return ~np.isin(out, CLOUDY)


def cell(row, column, scenes, only_clear=False):
    rgb, water, have = np.zeros((H, W, 3), np.float32), np.zeros((H, W), np.float32), np.zeros((H, W), bool)
    # What no pass shows clear by its classes is taken as the clearest pass has it: a salt flat is cloud or snow to them every time.
    for s, strict in [*((s, only_clear) for s in scenes), *((s, False) for s in scenes if only_clear)]:
        ok = clear(s, row, column, W, H) if strict else True
        if strict and not (ok & ~have).any(): continue
        r, g, b, n = (read(s, x, row, column, W, H) for x in ("B04", "B03", "B02", "B08"))
        here = (r > 0) & (n > 0) & ~have & ok
        i = (g - n) / np.maximum(g + n, 1e-4)
        rgb[here] = np.stack([r, g, b], -1)[here]; water[here] = np.clip((i + .05) / .15, 0, 1)[here]; have |= here
        if have.all(): break
    return rgb, water, have


def _one(job):
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    from PIL import Image
    row, column, scenes, out, picked, more = job; name = os.path.join(out, f"{row}_{column}.webp")
    if picked and os.path.exists(name): return row, column, os.path.getsize(name), 1., None
    rgb, water, have = cell(row, column, scenes, picked)
    # The clearest can all be of one orbit, whose strip ends here (Cheyenne: 38 % of the cell in each of ten): then the passes beside it as well.
    if picked and more and have.mean() <= .6: rgb, water, have = cell(row, column, scenes + more, picked)
    if picked and .6 < have.mean() < 1:      # what no pass has is out at sea, or a few places: as around them
        from scipy.ndimage import distance_transform_edt
        near = distance_transform_edt(~have, return_distances=False, return_indices=True); rgb, water, have[:] = rgb[tuple(near)], water[tuple(near)], True
    if not have.all(): return row, column, 0, float(have.mean()), None
    c = np.clip(rgb, 0, 1); s = np.where(c <= .0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - .055)
    buf = io.BytesIO(); Image.fromarray((np.dstack([s, water]) * 255 + .5).astype(np.uint8), "RGBA").save(buf, "WEBP", quality=88, method=6, exact=True)
    open(name, "wb").write(buf.getvalue())
    return row, column, buf.tell(), 1., rgb[water < .5].mean(0).round(4).tolist() if (water < .5).any() else None


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--cells", required=True); p.add_argument("--scenes", nargs="+"); p.add_argument("--pick", nargs="+", type=int); p.add_argument("--jobs", type=int, default=6); a = p.parse_args()
    from multiprocessing import Pool
    os.makedirs(a.out, exist_ok=True); total = 0
    cells, of = json.load(open(a.cells)), {}
    if a.pick:
        from concurrent.futures import ThreadPoolExecutor
        cells = [c for c in cells if not os.path.exists(os.path.join(a.out, f"{c[0]}_{c[1]}.webp"))]
        of = {tuple(c): squares(*c) for c in cells}; every = sorted(set().union(*of.values())); print(len(cells), "cells,", len(every), "squares", flush=True)
        with ThreadPoolExecutor(24) as t: best = dict(zip(every, t.map(lambda q: passes(q, a.pick), every)))
    scenes = lambda c: [name for _, name in sorted(sum((best[q][:10] for q in of[tuple(c)]), []))] if a.pick else a.scenes
    more = lambda c: [name for _, name in sorted(sum((best[q][10:40] for q in of[tuple(c)]), []))] if a.pick else []
    with Pool(a.jobs) as pool:
        for r in pool.imap_unordered(_one, [(*c, scenes(c), a.out, bool(a.pick), more(c)) for c in cells]): print(*r, flush=True); total += r[2]
    print(f"{total / 1e6:.1f} MB")
