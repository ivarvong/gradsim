"""The far field of a region: terrain and water out past the true horizon, coarse, for an eye high above the ground.

From an eye h metres up, the sea horizon is sqrt(2 k R h) away (about 67-72 km at 353 m, k the refraction factor:
1 geometric, 1.15 with standard refraction) and land of height H stays in view out to sqrt(2kRh) + sqrt(2kRH). The
region's own terrain tile ends 10-30 km out, so this product carries the rest at 15 arc-seconds (about 460 x 350 m)
over a box reaching about 100 km from the region in every direction. The scene draws it on the curved Earth (every
node is placed by its geodetic coordinates, so the Earth's curvature and the dip of the horizon are in the geometry).

Sources (U.S. Government works, public domain):
  - USGS 3DEP 1 arc-second DEM (NAVD88), the 1-degree COGs on The National Map's S3 staging bucket, read by range
    request from their internal overviews (4 arc-seconds) and averaged to the 15-second grid. Open sea has no data:
    it is set to 0 m NAVD88 (mean sea level within a decimetre or two; no tides).
  - NOAA GEOID18 (the same grid file as the terrain tile) to make the heights ellipsoidal.
  - MRLC Annual NLCD Collection 1.2 (product year 2025), WCS resampled by the server to 120 m, then the nearest
    class at each node: Open Water (11) marks water; the other classes colour the land.

Products (content-addressed, listed in the region's world.json under "horizon"):
  horizon-<sha12>.simtile.bin  SIMTILE1 (the terrain tile's format, web/world.js parseTile), rows x cols nodes
  horizoncover-<sha12>.simgrid.bin  SIMGRID1, one NLCD class per node (0 where NLCD has no data: open sea)

Run: python3 -I bake/horizon.py <region dir> --south 39.95 --west -75.05 --north 41.75 --east -72.55 [--step 15]
"""
import argparse, hashlib, importlib.util, json, math, os, struct, sys, urllib.parse
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod
bake = _load("bake")
surroundings = _load("surroundings")
INPUTS = os.path.join(HERE, "inputs")
DEM1_URL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/{t}/USGS_1_{t}.tif"
OVERVIEW = 1          # 3DEP COG internal overview index 1: 4 x the posting (4 arc-seconds)

def bake_dem(south, west, north, east, step):
    import rasterio
    from rasterio.warp import reproject, Resampling
    from rasterio.transform import from_origin
    rows = round((north - south) / step) + 1
    cols = round((east - west) / step) + 1
    north = south + (rows - 1) * step; east = west + (cols - 1) * step
    target = from_origin(west - step / 2, north + step / 2, step, step)
    out = np.full((rows, cols), np.nan)
    files = []
    for name in bake.dem_tiles(south, west, north, east):
        url = DEM1_URL.format(t=name)
        try:
            files.append(bake.head(url))
        except Exception as e:                       # a 1-degree cell of open sea has no tile
            files.append({"url": url, "missing": str(e)[:80]})
            continue
        with rasterio.open("/vsicurl/" + url, overview_level=OVERVIEW) as src:
            part = np.full((rows, cols), np.nan)
            reproject(rasterio.band(src, 1), part, dst_transform=target, dst_crs=src.crs, dst_nodata=np.nan,
                      src_nodata=src.nodata, resampling=Resampling.average)
            files[-1]["crs"] = str(src.crs); files[-1]["overview_level"] = OVERVIEW
        out = np.where(np.isnan(out), part, out)
        print(name, "done", int(np.isnan(out).sum()), "empty", flush=True)
    sea = np.isnan(out) | (out < -50)
    out[sea] = 0.0
    return out[::-1], rows, cols, north, east, files, int(sea.sum())      # row 0 south

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--south", type=float, required=True); ap.add_argument("--west", type=float, required=True)
    ap.add_argument("--north", type=float, required=True); ap.add_argument("--east", type=float, required=True)
    ap.add_argument("--step", type=float, default=15.0, help="arc-seconds")
    ap.add_argument("--nlcd-year", type=int, default=2025)
    a = ap.parse_args()
    step = a.step / 3600.0
    ortho, rows, cols, north, east, files, sea = bake_dem(a.south, a.west, a.north, a.east, step)
    # GEOID18 on a 12 x 12 lattice (smooth at this scale: it varies by about 3 m over the box), bilinear to the nodes.
    import rasterio
    gpath = bake.fetch(bake.GEOID_URL, "us_noaa_g2018u0.tif")
    L = 12
    lats, lons = np.linspace(a.south, north, L), np.linspace(a.west, east, L)
    with rasterio.open(gpath) as g:
        lattice = np.array([[next(g.sample([(lon + 360 if lon < g.bounds.left else lon, lat)]))[0] for lon in lons] for lat in lats], float)
    fy, fx = np.linspace(0, L - 1, rows), np.linspace(0, L - 1, cols)
    y0 = np.clip(np.floor(fy).astype(int), 0, L - 2); x0 = np.clip(np.floor(fx).astype(int), 0, L - 2)
    ty, tx = (fy - y0)[:, None], (fx - x0)[None, :]
    und = (lattice[y0][:, x0] * (1 - ty) * (1 - tx) + lattice[y0][:, x0 + 1] * (1 - ty) * tx
           + lattice[y0 + 1][:, x0] * ty * (1 - tx) + lattice[y0 + 1][:, x0 + 1] * ty * tx)
    ell = ortho + und
    raw = np.round((ell - bake.HEIGHT_OFFSET) / bake.HEIGHT_SCALE)
    body = (bake.MAGIC + struct.pack("<II", rows, cols) + struct.pack("<ddd", a.south, a.west, step)
            + struct.pack("<dd", bake.HEIGHT_SCALE, bake.HEIGHT_OFFSET) + struct.pack("<II", L, L)
            + lattice.astype("<f4").tobytes() + raw.astype("<u2").tobytes())
    tile = body + struct.pack("<Q", bake.fnv1a64(body))
    # Land cover: NLCD at 120 m from the WCS (server-side nearest), then the nearest cell at each node.
    info = {"south": a.south, "west": a.west, "step_arcsec": a.step, "rows": rows, "cols": cols}
    cover = nlcd(info, a.nlcd_year)
    grid = surroundings.encode_grid(cover, a.south, a.west, step)
    world_path = os.path.join(a.out, "world.json")
    world = json.load(open(world_path))
    def write(kind, ext, data):
        sha = hashlib.sha256(data).hexdigest()
        name = f"{kind}-{sha[:12]}.{ext}.bin"
        for old in os.listdir(a.out):
            if old.startswith(kind + "-") and old.endswith(f".{ext}.bin"): os.remove(os.path.join(a.out, old))
        open(os.path.join(a.out, name), "wb").write(data)
        return {"file": name, "sha256": sha, "bytes": len(data)}
    bounds = {"south": a.south, "west": a.west, "north": north, "east": east}
    water = int((cover == 11).sum() + (cover == 0).sum())
    world["horizon"] = {**write("horizon", "simtile", tile), "bounds": bounds, "rows": rows, "cols": cols, "step_arcsec": a.step,
                        "fingerprint": f"{bake.fnv1a64(body):016x}",
                        "orthometric": {"min_m": float(ortho.min()), "max_m": float(ortho.max())},
                        "sea_nodes_set_to_0m": sea, "geoid": {"model": "GEOID18", "lattice": L}}
    world["horizon_cover"] = {**write("horizoncover", "simgrid", grid), "bounds": bounds, "rows": rows, "cols": cols,
                              "encoding": "u8 NLCD class per node, row 0 south, zlib; 0 = no NLCD data (open sea)",
                              "water_nodes": water}
    world.setdefault("sources", {})["horizon"] = {
        "product": "USGS 3DEP 1 arc-second DEM (NAVD88), COG overview 1 (4 arc-seconds) averaged to the grid",
        "licence": "Public domain (U.S. Government work)", "files": files,
        "geoid": {"url": bake.GEOID_URL, "sha256": bake.sha256_file(gpath)},
        "landcover": cover_source}
    json.dump(world, open(world_path, "w"), indent=1)
    print("horizon", world["horizon"]["file"], rows, "x", cols, world["horizon"]["bytes"], "bytes; cover", world["horizon_cover"]["bytes"], "bytes; water nodes", water)

cover_source = None
def nlcd(info, year):
    global cover_source
    import rasterio
    from rasterio.crs import CRS
    from rasterio.warp import reproject, transform, Resampling
    from rasterio.transform import from_origin
    s, w, step, rows, cols = info["south"], info["west"], info["step_arcsec"] / 3600.0, info["rows"], info["cols"]
    n, e = s + (rows - 1) * step, w + (cols - 1) * step
    xs, ys = transform(CRS.from_epsg(4269), CRS.from_epsg(5070), [w, e, w, e], [s, s, n, n])
    snap = lambda v, o, f: o + 120 * f((v - o) / 120)
    x0, x1 = snap(min(xs) - 1000, -2415585, math.floor), snap(max(xs) + 1000, -2415585, math.ceil)
    y0, y1 = snap(min(ys) - 1000, 3314805, math.floor), snap(max(ys) + 1000, 3314805, math.ceil)
    q = {"service": "WCS", "version": "1.0.0", "request": "GetCoverage", "coverage": surroundings.NLCD_COVERAGE, "crs": "EPSG:5070",
         "bbox": f"{x0},{y0},{x1},{y1}", "resx": "120", "resy": "120", "format": "GeoTIFF", "time": f"{year}-01-01T00:00:00.000Z"}
    url = surroundings.NLCD_WCS + "?" + urllib.parse.urlencode(q)
    path = surroundings.cached(INPUTS, f"nlcd120-{year}-{x0}-{y0}-{x1}-{y1}.tif", url)
    target = from_origin(w - step / 2, n + step / 2, step, step)
    grid = np.zeros((rows, cols), dtype=np.uint8)
    with rasterio.open(path) as src:
        reproject(rasterio.band(src, 1), grid, dst_transform=target, dst_crs=CRS.from_epsg(4269), resampling=Resampling.nearest,
                  src_nodata=250, dst_nodata=0)
    grid[grid == 250] = 0
    cover_source = {"product": f"MRLC Annual NLCD Collection 1.2, Land Cover, product year {year}, WCS at 120 m", "url": url,
                    "sha256": surroundings.sha256(path), "licence": "Public domain (U.S. Government work)"}
    return grid[::-1]

if __name__ == "__main__":
    main()
