"""Fine terrain for drawing (not for physics): USGS 3DEP 1 m DEM around the airport, as a correction to the 1" tile.

Source: USGS 3DEP 1 meter DEM (The National Map, StagedProducts/Elevation/1m), projects NY_FEMAR2_Central_2018_D19
(lidar flown 2019, published 2024-01-04) and CT_Statewide_C16 (2016, published 2021-11-17) where New York has no
data; Cloud-Optimised GeoTIFFs in NAD83 / UTM 18N, NAVD88 heights; public domain (U.S. Government work). Read by HTTP
range request (rasterio /vsicurl), averaged onto the tile's own latitude-longitude grid at 1/12 of its node spacing
(0.083", 2.57 m north-south by 1.94 m east-west), and converted to ellipsoidal heights with the tile's own GEOID18
lattice (bake.py), so that the two products differ only in what the finer survey resolves.

Product: <out>/finedem-<sha12>.webp, one grey channel (R = G = B): the fine height minus the tile's bilinear height
(core/src/terrain.rs) at each sample, in 0.1 m steps around 128 (so +-12.7 m; the clipped fraction is recorded),
lossy WebP (quality 95; its error is measured against the unquantised residual and recorded). The physics surface is
the tile; this only shapes what is drawn outside the cells the wheels can reach (layers/terrain.js).
Run: python3 -I bake/terrain_fine.py web/world
"""
import hashlib, io, json, math, os, struct, sys
import numpy as np

BASE = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects"
SOURCES = [  # first wins where both have data
    ("NY_FEMAR2_Central_2018_D19", ["x60y455", "x60y456", "x61y455", "x61y456"]),
    ("CT_Statewide_C16", ["x60y455", "x60y456", "x61y455", "x61y456"]),
]
K = 12                                    # fine samples per node spacing
REGION = {"i0": 325, "i1": 517, "j0": 415, "j1": 607}   # tile nodes, 192 x 192: 5.9 km north-south by 4.5 km east-west, airport-centred
# (192 = 1.5 x 2^7: the drawn quadtree's root, layers/terrain.js)
STEP_M = 0.1
QUALITY = 95

def read_tile(path):
    data = open(path, "rb").read()
    rows, cols = struct.unpack_from("<II", data, 8)
    south, west, step, scale, offset = struct.unpack_from("<ddddd", data, 16)
    gr, gc = struct.unpack_from("<II", data, 56)
    geoid = np.frombuffer(data, "<f4", gr * gc, 64).reshape(gr, gc).astype(np.float64)
    h = np.frombuffer(data, "<u2", rows * cols, 64 + gr * gc * 4).reshape(rows, cols).astype(np.float64) * scale + offset
    return {"rows": rows, "cols": cols, "south": south, "west": west, "step": step, "geoid": geoid, "h": h}

def bilinear(grid, fy, fx):
    y0 = np.clip(np.floor(fy).astype(int), 0, grid.shape[0] - 2); x0 = np.clip(np.floor(fx).astype(int), 0, grid.shape[1] - 2)
    ty = np.clip(fy - y0, 0, 1); tx = np.clip(fx - x0, 0, 1)
    return (grid[y0, x0] * (1 - ty) * (1 - tx) + grid[y0, x0 + 1] * (1 - ty) * tx + grid[y0 + 1, x0] * ty * (1 - tx) + grid[y0 + 1, x0 + 1] * ty * tx)

def bake(out, world):
    import rasterio
    from rasterio.warp import reproject, Resampling
    from rasterio.transform import from_origin
    t = read_tile(os.path.join(out, world["terrain"]["file"]))
    R = REGION
    n_i, n_j = (R["i1"] - R["i0"]) * K + 1, (R["j1"] - R["j0"]) * K + 1
    d = t["step"] / K
    south = t["south"] + R["i0"] * t["step"]; west = t["west"] + R["j0"] * t["step"]
    north = south + (n_i - 1) * d
    target = from_origin(west - d / 2, north + d / 2, d, d)          # row 0 north, pixel centres on the samples
    H = np.full((n_i, n_j), np.nan)
    used = []
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="2"):
        for project, tiles in SOURCES:
            for name in tiles:
                url = f"{BASE}/{project}/TIFF/USGS_1M_18_{name}_{project}.tif"
                try:
                    src = rasterio.open("/vsicurl/" + url)
                except Exception as err:
                    print("skip", url, err, file=sys.stderr); continue
                with src:
                    part = np.full((n_i, n_j), np.nan)
                    reproject(rasterio.band(src, 1), part, src_nodata=src.nodata, dst_transform=target, dst_crs="EPSG:4269",
                              dst_nodata=np.nan, resampling=Resampling.average)
                    fill = np.isnan(H) & ~np.isnan(part)
                    if fill.any():
                        H[fill] = part[fill]
                        used.append({"project": project, "tile": name, "url": url, "samples": int(fill.sum())})
                print(project, name, "filled", int(fill.sum()), file=sys.stderr, flush=True)
    # Sample positions in tile node units (row from the south).
    fi = (R["i0"] + np.arange(n_i)[::-1] / K)[:, None] * np.ones((1, n_j))
    fj = (R["j0"] + np.arange(n_j) / K)[None, :] * np.ones((n_i, 1))
    gr, gc = t["geoid"].shape
    geoid = bilinear(t["geoid"], fi / (t["rows"] - 1) * (gr - 1), fj / (t["cols"] - 1) * (gc - 1))
    base = bilinear(t["h"], fi, fj)
    residual = H + geoid - base
    missing = np.isnan(residual)
    residual[missing] = 0
    q = np.clip(np.round(residual / STEP_M), -127, 127)
    clipped = float((np.abs(residual / STEP_M) > 127).mean())
    img = (q + 128).astype(np.uint8)                                   # row 0 north
    from PIL import Image
    buf = io.BytesIO(); Image.fromarray(np.stack([img] * 3, -1), "RGB").save(buf, "WEBP", quality=QUALITY, method=6)
    data = buf.getvalue()
    back = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))[..., 1].astype(float)
    err = (back - 128) * STEP_M - np.clip(residual, -12.7, 12.7)
    sha = hashlib.sha256(data).hexdigest(); name = f"finedem-{sha[:12]}.webp"
    for old in os.listdir(out):
        if old.startswith("finedem-"): os.remove(os.path.join(out, old))
    open(os.path.join(out, name), "wb").write(data)
    # An independent fact: the 1 m DEM at FAA NASR's runway 16 threshold against NASR's published elevation (439 ft).
    apt = world["airports"][0]
    e16 = next(e for r in apt["runways"] for e in r["ends"] if e["id"] == "16")
    r16 = (north - e16["lat"]) / d; c16 = (e16["lon"] - west) / d
    h16 = float(bilinear(H, np.array([r16]), np.array([c16]))[0])
    entry = {"file": name, "sha256": sha, "bytes": len(data), "region_nodes": R, "per_node": K, "rows": n_i, "cols": n_j,
             "step_deg": d, "south": south, "west": west, "north": north, "east": west + (n_j - 1) * d,
             "encoding": f"grey = 128 + round((fine - tile bilinear) / {STEP_M} m), row 0 north; lossy WebP quality {QUALITY}",
             "residual_m": {"mean": round(float(residual[~missing].mean()), 3), "std": round(float(residual[~missing].std()), 3),
                            "p01": round(float(np.percentile(residual[~missing], 1)), 2), "p99": round(float(np.percentile(residual[~missing], 99)), 2)},
             "clipped_fraction": round(clipped, 5), "missing_fraction": round(float(missing.mean()), 5),
             "encoding_error_m": {"rms": round(float(np.sqrt((err ** 2).mean())), 3), "max": round(float(np.abs(err).max()), 2)},
             "runway16_threshold_navd88_m": round(h16, 2)}
    source = {"product": "USGS 3DEP 1 meter DEM", "vertical_datum": "NAVD88 (to ellipsoidal with the tile's GEOID18 lattice)",
              "files": used, "licence": "Public domain (U.S. Government work, USGS)",
              "use": "drawing only, outside the cells the wheels can reach; physics keeps the 1\" tile"}
    return entry, source

if __name__ == "__main__":
    out = sys.argv[1]
    world = json.load(open(os.path.join(out, "world.json")))
    entry, source = bake(out, world)
    world["fine_terrain"] = entry; world["sources"]["fine_terrain"] = source
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    print(json.dumps(entry))
