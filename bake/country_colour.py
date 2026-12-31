"""The country's ground picture, one image a 0.25 degree cell (web/lab/hero/data/near.js): what the ground reflects, from
Copernicus Sentinel-2 level 2A (10 m bands, free and open licence: "Contains modified Copernicus Sentinel data").

  python3 -I bake/country_colour.py <out dir> --cells cells.json --scenes <scene id> [<scene id> ...]

A scene id as the public bucket has it (sentinel-cogs, e.g. S2B_18TXL_20241018_0_L2A); the first that has a place wins.
Each image is 960 x 720, row 0 north: red, green, blue the surface reflectance in sRGB bytes, alpha the share of open
water (NDWI of the green and near infrared bands). WebP, the alpha lossless.
"""
import argparse, io, json, math, os, re
import numpy as np

W, H, PER = 960, 720, 4
URL = "/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/{zone}/{band_}/{sq}/{y}/{m}/{id}/{b}.tif"


def url(scene, band):
    m = re.match(r"S2._(\d+)(\w)(\w\w)_(\d{4})(\d\d)", scene)
    return URL.format(zone=int(m[1]), band_=m[2], sq=m[3], y=m[4], m=int(m[5]), id=scene, b=band)


def read(scene, band, row, column, w, h):
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject
    out = np.zeros((h, w), np.float32)
    with rasterio.open(url(scene, band)) as src:
        reproject(rasterio.band(src, 1), out, dst_transform=from_origin(column / PER, (row + 1) / PER, 1 / PER / w, 1 / PER / h), dst_crs="EPSG:4326",
                  src_nodata=0, dst_nodata=0, resampling=Resampling.average)
    return out / 1e4


def cell(row, column, scenes):
    rgb, water, have = np.zeros((H, W, 3), np.float32), np.zeros((H, W), np.float32), np.zeros((H, W), bool)
    for s in scenes:
        r, g, b, n = (read(s, x, row, column, W, H) for x in ("B04", "B03", "B02", "B08"))
        here = (r > 0) & (n > 0) & ~have
        i = (g - n) / np.maximum(g + n, 1e-4)
        rgb[here] = np.stack([r, g, b], -1)[here]; water[here] = np.clip((i + .05) / .15, 0, 1)[here]; have |= here
        if have.all(): break
    return rgb, water, have


def _one(job):
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    from PIL import Image
    row, column, scenes, out = job
    rgb, water, have = cell(row, column, scenes)
    if not have.all(): return row, column, 0, float(have.mean()), None
    c = np.clip(rgb, 0, 1); s = np.where(c <= .0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - .055)
    buf = io.BytesIO(); Image.fromarray((np.dstack([s, water]) * 255 + .5).astype(np.uint8), "RGBA").save(buf, "WEBP", quality=88, method=6, exact=True)
    open(os.path.join(out, f"{row}_{column}.webp"), "wb").write(buf.getvalue())
    return row, column, buf.tell(), 1., rgb[water < .5].mean(0).round(4).tolist() if (water < .5).any() else None


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--cells", required=True); p.add_argument("--scenes", nargs="+", required=True); a = p.parse_args()
    from multiprocessing import Pool
    os.makedirs(a.out, exist_ok=True); total = 0
    with Pool(6) as pool:
        for r in pool.imap_unordered(_one, [(*c, a.scenes, a.out) for c in json.load(open(a.cells))]): print(*r, flush=True); total += r[2]
    print(f"{total / 1e6:.1f} MB")
