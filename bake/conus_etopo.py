"""ETOPO 2022 windows (bake/pipeline.py conus, stage "etopo"): NOAA NCEI's GeoTIFFs read by HTTP range request
for the base's extent only, kept as float32 arrays in the stage cache.

ETOPO 2022 v1 (NOAA NCEI 2022, doi:10.25921/fd45-gt74): 15 and 30 arc-second "surface" elevation (top of ice sheets),
heights above the EGM2008 geoid, pixel-is-area cells on a grid aligned with whole arc-seconds; the EGM2008 geoid
height on the same grid. Values are read as published; nothing is filled.
Run: python3 -I bake/conus_etopo.py
"""
import importlib.util, json, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod
cache = _load("cache")
fetch = _load("conus_fetch")
VERSION = 1


def head(url):
    import urllib.request
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=60) as r:
        return {"url": url, "bytes": int(r.headers["Content-Length"]), "etag": r.headers.get("ETag", "").strip('"'),
                "last_modified": r.headers.get("Last-Modified", "")}


def window(name, url, ext, margin_deg=0.25, decimate=1):
    """(array, info) of the GeoTIFF at `url` over the extent `ext` plus a margin; row 0 north. The stage key holds the
    server's ETag and Last-Modified, so a republished file makes a new window."""
    src_info = head(url)
    def build(path):
        import rasterio
        from rasterio.windows import from_bounds
        with rasterio.open("/vsicurl/" + url) as src:
            w = from_bounds(ext["west"] - margin_deg, ext["south"] - margin_deg, ext["east"] + margin_deg, ext["north"] + margin_deg, src.transform)
            w = w.round_offsets().round_lengths()
            shape = (int(w.height) // decimate, int(w.width) // decimate)
            a = src.read(1, window=w, out_shape=shape, resampling=rasterio.enums.Resampling.average if decimate > 1 else rasterio.enums.Resampling.nearest).astype(np.float32)
            t = src.window_transform(w)
            info = {"west": t.c, "north": t.f, "dx": t.a * decimate, "dy": -t.e * decimate, "rows": a.shape[0], "cols": a.shape[1],
                    "nodata": src.nodata, "crs": str(src.crs)[:200], "source": src_info}
            a[a == src.nodata] = np.nan
        np.savez(path, a=a, info=json.dumps(info))
    path, key = cache.stage("etopo-" + name, VERSION, {"url": url, "src": src_info, "ext": ext, "margin": margin_deg, "decimate": decimate}, build)
    z = np.load(path)
    return z["a"], json.loads(str(z["info"])), key


def all_windows():
    urls = fetch.etopo_urls()
    ext = fetch.EXTENT
    out = {}
    out["surface30"] = window("surface30", urls["surface30"], ext)
    out["geoid30"] = window("geoid30", urls["geoid30"], ext, decimate=10)          # the geoid is smooth: 5' is plenty
    world = {"south": -90.0 + 0.25, "west": -180.0 + 0.25, "north": 90.0 - 0.25, "east": 180.0 - 0.25}
    out["surface60"] = window("surface60", urls["surface60"], world, decimate=4)   # 4' global, for levels 0-3
    out["geoid60"] = window("geoid60", urls["geoid60"] if "geoid60" in urls else urls["surface60"].replace("surface_elev", "geoid").replace("_surface.tif", "_geoid.tif"), world, decimate=8)
    return out


if __name__ == "__main__":
    for k, (a, info, key) in all_windows().items():
        print(k, a.shape, float(np.nanmin(a)), float(np.nanmax(a)), info["dx"], key[:12])
