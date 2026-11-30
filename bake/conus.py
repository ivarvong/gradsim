"""The continental base world: ground, water, satellite colour and night lights everywhere in the conterminous US and
570 km beyond (the horizon from 85,000 ft), as one tile pyramid in the geographic quadtree of bake/tiles.py.

Stages (each a pure function of cached inputs, bake/cache.py stage(); run through bake/pipeline.py conus):
  water30    MODIS/SRTM water mask (MOD44W via NASA GIBS, 250 m) -> water fraction on ETOPO's 30" cells
  levels30   lake and river surface levels: the ocean (water connected to the extent's open sea through cells whose
             ETOPO 2022 bed is below sea level) at 0 m; every other water cell at the 20th percentile of the land heights
             on its nearest shore within 7 cells (ETOPO's lakes carry bathymetry, e.g. Lake Superior's bed at -230 m);
             checked against NOAA GLERL's published Great Lakes levels by bake/verify.py
  height30   ETOPO 2022 surface heights with water flattened to its level, plus the EGM2008 geoid: ellipsoidal heights
  terrain    65 x 65 posts per tile, box-averaged at each level's post spacing, lossless WebP (the 24-bit code below)
  color/MM   Blue Marble: Next Generation (2004) month MM, 256-pixel tiles (240 + 8 gutter), Lanczos-resampled, WebP
  night      night radiance (VIIRS DNB, Black Marble VNP46A2 gap-filled, BRDF-corrected: median of five weekly dates),
             128-pixel grey tiles (120 + 4 gutter), lossy WebP
  (water)    the colour tiles' alpha: the water fraction from the mask (stage wateralpha, shared by every month)
  physics    the coarse physics tile (SIMTILE1, the format core/src/terrain.rs reads) over CONUS
Encodings (web/world/conus.js decodes them):
  terrain RGB: v = R * 65536 + G * 256 + B, height above the WGS-84 ellipsoid = v / 4 - 1000 m (1/4 m steps; the
          DEM's own accuracy is metres). B is the fine byte, so the lossless coder sees two smooth planes and one noisy one.
  night   grey: night radiance code n = round(254 * ln(1 + L / 0.5) / ln(1 + 38.2 / 0.5)), L in nW cm-2 sr-1, 255 where
          GIBS's colour map saturates (L >= 38.2).
  colour  RGB: Blue Marble (sRGB as published); A: 255 where the water mask's fraction over the pixel is over one half.
"""
import hashlib, importlib.util, io, json, math, os, re, struct, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod
cache = _load("cache")
tiles = _load("tiles")
fetch = _load("conus_fetch")
etopo = _load("conus_etopo")

EXT = fetch.EXTENT
VERSION = 5
HEIGHT_CODE = {"scale": 4.0, "offset": -1000.0}           # v / scale + offset
NIGHT_CODE = {"L0": 0.5, "Lsat": 38.2, "max": 254}
AUX = {"size": 128, "gutter": 4}
CONUS_BOX = {"south": 24.0, "west": -125.0, "north": 50.0, "east": -66.0}    # the physics tile's extent

# ---------------------------------------------------------------------------------------------------------------
# Rasters on the 30" grid of the ETOPO window

_G30 = None
def grid30():
    global _G30
    if _G30 is None:
        _G30 = etopo.window("surface30", fetch.etopo_urls()["surface30"], EXT)
    return _G30


def lonlat_of(info, rows, cols):
    """Cell-centre latitude (per row) and longitude (per column) of an ETOPO-style raster."""
    lats = info["north"] - (np.arange(rows) + 0.5) * info["dy"]
    lons = info["west"] + (np.arange(cols) + 0.5) * info["dx"]
    return lats, lons


def water_mosaic():
    """The MODIS water mask's GIBS tiles (level 8, 1.125 degrees, 512 px) over the extent as one boolean raster."""
    cmap, paths = fetch.water()
    rows = sorted({r for r, _ in paths}); cols = sorted({c for _, c in paths})
    from PIL import Image
    H, W = len(rows) * 512, len(cols) * 512
    m = np.zeros((H, W), dtype=np.uint8)
    for (r, c), p in paths.items():
        a = np.array(Image.open(p))
        m[(r - rows[0]) * 512:(r - rows[0] + 1) * 512, (c - cols[0]) * 512:(c - cols[0] + 1) * 512] = (a == 1)
    info = {"west": -180 + cols[0] * 1.125, "north": 90 - rows[0] * 1.125, "dx": 1.125 / 512, "dy": 1.125 / 512}
    return m, info, sorted(cache.source(p)["sha256"][:16] for p in paths.values())


def box_mean(src, sinfo, dinfo, drows, dcols):
    """Area mean of `src` (row 0 north, cells dx x dy from west, north) over the destination's cells, by integral image.
    Cells are matched by their edges rounded to the source grid: exact when the ratio is an integer, else within half a
    source cell."""
    r_edges = np.clip(np.round((sinfo["north"] - (dinfo["north"] - np.arange(drows + 1) * dinfo["dy"])) / sinfo["dy"]).astype(int), 0, src.shape[0])
    c_edges = np.clip(np.round(((dinfo["west"] + np.arange(dcols + 1) * dinfo["dx"]) - sinfo["west"]) / sinfo["dx"]).astype(int), 0, src.shape[1])
    r0, r1 = r_edges[:-1], np.maximum(r_edges[1:], r_edges[:-1] + 1)
    c0, c1 = c_edges[:-1], np.maximum(c_edges[1:], c_edges[:-1] + 1)
    r1 = np.minimum(r1, src.shape[0]); c1 = np.minimum(c1, src.shape[1]); r0 = np.minimum(r0, r1 - 1); c0 = np.minimum(c0, c1 - 1)
    # In strips of destination rows, so the integral image is never larger than a strip (a full one of the 250 m water
    # mask would be 5 GB).
    out = np.empty((drows, dcols), dtype=np.float64)
    # Only the columns the destination covers.
    cl, ch = int(c0.min()), int(c1.max())
    C0, C1 = c0 - cl, c1 - cl
    width = ch - cl
    step = max(1, int(2e7 // max(1, width * max(1, (r1[-1] - r0[0]) / max(drows, 1)))))
    for a in range(0, drows, step):
        b = min(drows, a + step)
        lo, hi = int(r0[a:b].min()), int(r1[a:b].max())
        S = np.zeros((hi - lo + 1, width + 1), dtype=np.float64)
        S[1:, 1:] = np.cumsum(np.cumsum(src[lo:hi, cl:ch], axis=0, dtype=np.float64), axis=1)
        R0, R1 = r0[a:b] - lo, r1[a:b] - lo
        tot = S[R1][:, C1] - S[R0][:, C1] - S[R1][:, C0] + S[R0][:, C0]
        out[a:b] = tot / ((R1 - R0)[:, None] * (C1 - C0)[None, :])
    return out


def stage_water30():
    a, info, ekey = grid30()
    m, minfo, mkeys = water_mosaic()
    def build(path):
        frac = box_mean(m, minfo, info, a.shape[0], a.shape[1]).astype(np.float32)
        # The mask has one-pixel gaps of "no data" in open sea (along some of GIBS's tile seams): any cell whose ETOPO
        # 2022 bed is more than 100 m below sea level is water (the lowest dry land in the extent, Death Valley, is -86 m).
        frac = np.where(np.nan_to_num(a, nan=0.0) < -100.0, 1.0, frac).astype(np.float32)
        np.savez_compressed(path, frac=frac)
    path, key = cache.stage("water30", VERSION, {"etopo": ekey, "mask": hashlib.sha256("".join(mkeys).encode()).hexdigest()}, build)
    return np.load(path)["frac"], key


def stage_levels30():
    a, info, ekey = grid30()
    frac, wkey = stage_water30()
    def build(path):
        from scipy import ndimage
        water = frac > 0.5
        # The ocean: water cells joined to the extent's edge through cells whose bed is below sea level.
        sea = water & (np.nan_to_num(a, nan=-1.0) < 0.0)
        lab, n = ndimage.label(sea, structure=np.ones((3, 3)))
        edge = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
        # ...and any component larger than 20,000 cells (about 13,000 km2: the Gulf of California's head, Hudson Bay):
        # open sea reaching the edge through a strait narrower than the mask resolves.
        sizes = ndimage.sum(np.ones_like(lab), lab, index=np.arange(n + 1))
        ocean_ids = set(edge.tolist()) | set(np.nonzero(sizes > 20000)[0].tolist())
        ocean_ids.discard(0)
        ocean = np.isin(lab, list(ocean_ids))
        # Inland water: the 20th percentile of the shore's land heights near each cell.
        land = ~water
        shore = land & ndimage.binary_dilation(water, structure=np.ones((3, 3)))
        h = np.where(shore, a, np.nan)
        # Nearest shore cell for every cell, then a percentile over a 15 x 15 window of those nearest-shore heights.
        idx = ndimage.distance_transform_edt(~shore, return_distances=False, return_indices=True)
        nearest = h[idx[0], idx[1]]
        lvl = ndimage.percentile_filter(np.nan_to_num(nearest, nan=0.0), 20, size=15)
        del idx, nearest
        # Lakes are level: water eroded by 3 cells (about 2 km; rivers narrower than 4 km vanish) leaves each lake's core.
        # Every water cell within 4 cells of a core takes the core's level, the 10th percentile of the land heights on
        # the shore of that water (so Lakes Michigan and Huron, joined at Mackinac, share one level, as they do).
        inland = water & ~ocean
        cores = ndimage.binary_erosion(inland, iterations=3)
        clab, cn = ndimage.label(cores, structure=np.ones((3, 3)))
        dist, cidx = ndimage.distance_transform_edt(clab == 0, return_distances=True, return_indices=True)
        near_lab = clab[cidx[0], cidx[1]]
        del cidx
        lake_cell = inland & (dist <= 4)
        lake_shore = shore & (dist <= 6)
        labs = near_lab[lake_shore]; hs = a[lake_shore]
        ok = np.isfinite(hs)
        labs, hs = labs[ok], hs[ok]
        order = np.lexsort((hs, labs)); labs, hs = labs[order], hs[order]
        starts = np.searchsorted(labs, np.arange(cn + 1)); ends = np.searchsorted(labs, np.arange(cn + 1), side="right")
        lake_level = np.full(cn + 1, np.nan)
        for k in range(1, cn + 1):
            if ends[k] > starts[k]:
                lake_level[k] = hs[starts[k] + int(0.1 * (ends[k] - starts[k] - 1))]
        lakes = lake_level[near_lab]
        lvl = np.where(lake_cell & np.isfinite(lakes), lakes, lvl)
        level = np.where(ocean, 0.0, np.where(water, lvl, np.nan)).astype(np.float32)
        np.savez_compressed(path, level=level, ocean=ocean)
    path, key = cache.stage("levels30", VERSION, {"etopo": ekey, "water": wkey}, build)
    z = np.load(path)
    return z["level"], z["ocean"], key


_GEOID = None
def geoid_at(lats, lons):
    """EGM2008 geoid height (m) at the points (bilinear on ETOPO 2022's geoid grid: 5' in the extent, 8' elsewhere)."""
    global _GEOID
    if _GEOID is None:
        g, gi, _ = etopo.window("geoid30", fetch.etopo_urls()["geoid30"], EXT, decimate=10)
        G, Gi, _ = etopo.window("geoid60", fetch.etopo_urls()["surface60"].replace("surface_elev", "geoid").replace("_surface.tif", "_geoid.tif"),
                                {"south": -89.75, "west": -179.75, "north": 89.75, "east": 179.75}, decimate=8)
        _GEOID = (g, gi, G, Gi)
    g, gi, G, Gi = _GEOID
    def bil(a, info, la, lo):
        y = (info["north"] - la) / info["dy"] - 0.5; x = (lo - info["west"]) / info["dx"] - 0.5
        y = np.clip(y, 0, a.shape[0] - 1.001); x = np.clip(x, 0, a.shape[1] - 1.001)
        y0 = np.floor(y).astype(int); x0 = np.floor(x).astype(int); ty = y - y0; tx = x - x0
        return (a[y0, x0] * (1 - tx) + a[y0, x0 + 1] * tx) * (1 - ty) + (a[y0 + 1, x0] * (1 - tx) + a[y0 + 1, x0 + 1] * tx) * ty
    la, lo = np.broadcast_arrays(np.asarray(lats, dtype=np.float64), np.asarray(lons, dtype=np.float64))
    inside = (la > EXT["south"]) & (la < EXT["north"]) & (lo > EXT["west"]) & (lo < EXT["east"])
    return np.where(inside, bil(g, gi, la, lo), bil(G, Gi, la, lo))


def stage_height30():
    """Heights above the geoid (m) on the 30" grid with water at its level."""
    a, info, ekey = grid30()
    level, ocean, lkey = stage_levels30()
    frac, wkey = stage_water30()
    def build(path):
        h = np.nan_to_num(a, nan=0.0).astype(np.float32)
        water = frac > 0.5
        h = np.where(water, level, h)
        # Shore cells keep the land's height but never below the water's level; open sea is 0.
        h = np.where(~water & (frac > 0.0) & ocean, np.maximum(h, 0.0), h)
        np.savez_compressed(path, h=h.astype(np.float32))
    path, key = cache.stage("height30", VERSION, {"levels": lkey, "water": wkey}, build)
    return np.load(path)["h"], info, key


def global_height():
    """4' global heights above the geoid (ETOPO 2022 60" averaged 4 x 4), sea flattened at 0, for levels 0-3."""
    a, info, key = global_height_raw()
    return np.maximum(a, 0.0).astype(np.float32), info, key

# ---------------------------------------------------------------------------------------------------------------
# Tiles

def level_tiles(z):
    if z <= 2:
        return [(x, y) for y in range(1 << z) for x in range(1 << (z + 1))]
    return list(tiles.tiles_in(z, EXT["south"], EXT["west"], EXT["north"], EXT["east"]))


def sample_bilinear(a, info, lats, lons):
    y = (info["north"] - lats[:, None]) / info["dy"] - 0.5; x = (lons[None, :] - info["west"]) / info["dx"] - 0.5
    y = np.clip(y, 0, a.shape[0] - 1.001); x = np.clip(x, 0, a.shape[1] - 1.001)
    y0 = np.floor(y).astype(int); x0 = np.floor(x).astype(int); ty = y - y0; tx = x - x0
    return (a[y0, x0] * (1 - tx) + a[y0, x0 + 1] * tx) * (1 - ty) + (a[y0 + 1, x0] * (1 - tx) + a[y0 + 1, x0 + 1] * tx) * ty


def encode_webp(arr, lossless, quality=80):
    """WebP of an RGB, RGBA (lossy colour, lossless alpha) or single-channel (grey) array; libwebp is deterministic for
    fixed settings (the version is recorded in the manifest)."""
    from PIL import Image
    buf = io.BytesIO()
    mode = "L" if arr.ndim == 2 else {3: "RGB", 4: "RGBA"}[arr.shape[2]]
    img = Image.fromarray(np.ascontiguousarray(arr), mode)
    if lossless:
        img.save(buf, "WEBP", lossless=True, quality=100, method=6, exact=True)
    else:
        img.save(buf, "WEBP", quality=quality, method=6, alpha_quality=100, exact=mode == "RGBA")
    return buf.getvalue()


def terrain_tile(z, x, y, h30, info30, hg, infog):
    """65 x 65 ellipsoidal heights for tile (z, x, y): the box mean at the post spacing of the 30" raster inside the
    extent (bilinear where the box is under one cell), the 4' global raster outside it."""
    lats, lons = tiles.post_grid(z, x, y)
    lats = np.array(lats); lons = np.array(lons)
    d = tiles.size(z) / (tiles.POSTS - 1)
    src, sinfo = (h30, info30) if z >= 3 else (hg, infog)
    ratio = d / sinfo["dx"]
    if ratio > 1.5:
        dinfo = {"north": lats[0] + d / 2, "west": lons[0] - d / 2, "dx": d, "dy": d}
        H = box_mean(src, sinfo, dinfo, len(lats), len(lons))
    else:
        H = sample_bilinear(src, sinfo, lats, lons)
    if z >= 3:
        # Outside the 30" window (tiles at the extent's edge reach beyond it by the gutter of posts): the global raster.
        out = (lats[:, None] < info30["north"] - (h30.shape[0]) * info30["dy"]) | (lats[:, None] > info30["north"]) \
            | (lons[None, :] < info30["west"]) | (lons[None, :] > info30["west"] + h30.shape[1] * info30["dx"])
        if out.any():
            H = np.where(out, sample_bilinear(hg, infog, lats, lons), H)
    N = geoid_at(lats[:, None], lons[None, :])
    return (H + N).astype(np.float64)


def encode_heights(e):
    v = np.clip(np.round((e - HEIGHT_CODE["offset"]) * HEIGHT_CODE["scale"]), 0, 2 ** 24 - 1).astype(np.uint32)
    rgb = np.stack([(v >> 16) & 255, (v >> 8) & 255, v & 255], axis=-1).astype(np.uint8)
    return rgb


def decode_heights(rgb):
    v = rgb[..., 0].astype(np.uint32) * 65536 + rgb[..., 1].astype(np.uint32) * 256 + rgb[..., 2]
    return v / HEIGHT_CODE["scale"] + HEIGHT_CODE["offset"]


def write_tile(out_dir, layer, z, x, y, data, record):
    sha = hashlib.sha256(data).hexdigest()
    rel = f"{layer}/{z}/{x}/{y}.{sha[:12]}.webp"
    path = os.path.join(out_dir, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    record[f"{x}/{y}"] = {"sha": sha[:16], "bytes": len(data)}
    return record[f"{x}/{y}"]


def bake_terrain(tree, depth):
    h30, info30, hkey = stage_height30()
    hg, infog, gkey = global_height()
    levels = {}
    for z in range(depth + 1):
        rec = {}
        t0 = time.time()
        for x, y in level_tiles(z):
            e = terrain_tile(z, x, y, h30, info30, hg, infog)
            rgb = encode_heights(e)
            assert np.allclose(decode_heights(rgb), e, atol=0.13)
            r = write_tile(tree, "terrain", z, x, y, encode_webp(rgb, True), rec)
            r["min"] = round(float(e.min()), 1); r["max"] = round(float(e.max()), 1)
        levels[z] = rec
        print(f"terrain level {z}: {len(rec)} tiles, {sum(r['bytes'] for r in rec.values())} bytes, {time.time() - t0:.0f} s", flush=True)
    return levels, {"height30": hkey, "global": gkey}

# ---- Blue Marble ----

def bmng_mosaic(mm):
    """The month's 500 m A1 + B1 tiles cropped to the extent (uint8 RGB, row 0 at 56.25 N, column 0 at 135 W)."""
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    paths = fetch.bmng([mm])
    px = 1 / 240.0
    r0, r1 = int(round((90 - EXT["north"]) / px)), int(round((90 - EXT["south"]) / px))
    out = np.zeros((r1 - r0, int(round((EXT["east"] - EXT["west"]) / px)), 3), dtype=np.uint8)
    a1 = Image.open(paths[(mm, "A1")]); a1.load()
    ca = int(round((EXT["west"] + 180) / px))
    out[:, :21600 - ca] = np.asarray(a1.crop((ca, r0, 21600, r1)))
    del a1
    b1 = Image.open(paths[(mm, "B1")]); b1.load()
    cb = int(round((EXT["east"] + 90) / px))
    out[:, 21600 - ca:] = np.asarray(b1.crop((0, r0, cb, r1)))
    del b1
    g = np.asarray(Image.open(paths[(mm, "global8km")]).convert("RGB"))
    return out, g, [cache.source(p)["sha256"][:16] for p in paths.values()]


def resize(arr, w, h):
    from PIL import Image
    return np.asarray(Image.fromarray(arr).resize((w, h), Image.Resampling.LANCZOS))


def level_raster_rgb(z, mosaic, glob):
    """The level-z raster (pixel size = tile / 240) over the extent plus a gutter, from the 500 m mosaic where it has
    data and the 8 km global image elsewhere. Returns (array, west, north, px)."""
    px = tiles.size(z) / tiles.CONTENT
    g = tiles.GUTTER * px
    west, north, east, south = EXT["west"] - g, EXT["north"] + g, EXT["east"] + g, EXT["south"] - g
    W, H = int(round((east - west) / px)), int(round((north - south) / px))
    # The global image (8 km, 5400 x 2700, from 180 W, 90 N) resized to the level and cut to the box.
    gpx = 360.0 / glob.shape[1]
    gx0, gy0 = int(math.floor((west + 180) / gpx)) - 2, int(math.floor((90 - north) / gpx)) - 2
    gx1, gy1 = int(math.ceil((east + 180) / gpx)) + 2, int(math.ceil((90 - south) / gpx)) + 2
    gcrop = glob[max(gy0, 0):gy1, gx0:gx1]
    scale = gpx / px
    gbig = resize(gcrop, int(round(gcrop.shape[1] * scale)), int(round(gcrop.shape[0] * scale)))
    ox, oy = int(round(((west + 180) - gx0 * gpx) / px)), int(round(((90 - north) - max(gy0, 0) * gpx) / px))
    out = gbig[oy:oy + H, ox:ox + W].copy()
    # The 500 m mosaic over the extent itself.
    mw, mh = int(round((EXT["east"] - EXT["west"]) / px)), int(round((EXT["north"] - EXT["south"]) / px))
    m = resize(mosaic, mw, mh)
    gi = tiles.GUTTER
    out[gi:gi + mh, gi:gi + mw] = m
    return out, west, north, px


def cut_tiles(raster, west, north, px, z, size=tiles.IMG, gutter=tiles.GUTTER, step=1):
    """Each tile of level z inside the raster: size x size with its gutter, as arrays keyed by (x, y)."""
    content = size - 2 * gutter
    out = {}
    for x, y in level_tiles(z):
        s, w, n, e = tiles.bounds(z, x, y)
        c0 = int(round((w - west) / px)) - gutter * step
        r0 = int(round((north - n) / px)) - gutter * step
        H, W = raster.shape[:2]
        rows = np.clip(np.arange(r0, r0 + size * step, step), 0, H - 1)
        cols = np.clip(np.arange(c0, c0 + size * step, step), 0, W - 1)
        out[(x, y)] = raster[rows][:, cols]
    return out


def global_tiles_rgb(z, glob, size=tiles.IMG, gutter=tiles.GUTTER):
    """Levels 0-2 from the 8 km global image (wrapping in longitude, clamped at the poles)."""
    out = {}
    gpx = 360.0 / glob.shape[1]
    from PIL import Image
    for x, y in level_tiles(z):
        s, w, n, e = tiles.bounds(z, x, y)
        px = (e - w) / (size - 2 * gutter)
        lons = w + (np.arange(size) - gutter + 0.5) * px
        lats = n - (np.arange(size) - gutter + 0.5) * px
        cols = np.floor(((lons + 180) % 360) / gpx).astype(int) % glob.shape[1]
        rows = np.clip(np.floor((90 - lats) / gpx).astype(int), 0, glob.shape[0] - 1)
        if px > gpx * 1.5:
            # Average over the pixel's footprint: 3 x 3 subsamples.
            acc = np.zeros((size, size, 3))
            for a in (-1 / 3, 0, 1 / 3):
                for b in (-1 / 3, 0, 1 / 3):
                    cc = np.floor((((lons + a * px) + 180) % 360) / gpx).astype(int) % glob.shape[1]
                    rr = np.clip(np.floor((90 - (lats + b * px)) / gpx).astype(int), 0, glob.shape[0] - 1)
                    acc += glob[rr][:, cc].astype(np.float64)
            out[(x, y)] = np.round(acc / 9).astype(np.uint8)
        else:
            out[(x, y)] = glob[rows][:, cols]
    return out


def stage_water_alpha(depth):
    """The water fraction on every colour tile's pixels (gutter included) to `depth`: box means of the MODIS mask (and, outside
    the extent, ETOPO 2022's 4' heights at or below sea level). One stage for every month's tiles."""
    m, minfo, mkeys = water_mosaic()
    def build(path):
        hg, infog, _ = global_height_raw()
        out = {}
        for z in range(depth + 1):
            for x, y in level_tiles(z):
                s_, w, n, e = tiles.bounds(z, x, y)
                px = (e - w) / tiles.CONTENT
                dinfo = {"north": n + tiles.GUTTER * px, "west": w - tiles.GUTTER * px, "dx": px, "dy": px}
                W = box_mean(m, minfo, dinfo, tiles.IMG, tiles.IMG)
                lats = n - (np.arange(tiles.IMG) - tiles.GUTTER + 0.5) * px; lons = w + (np.arange(tiles.IMG) - tiles.GUTTER + 0.5) * px
                outside = (lats[:, None] > EXT["north"]) | (lats[:, None] < EXT["south"]) | (lons[None, :] < EXT["west"]) | (lons[None, :] > EXT["east"])
                if outside.any():
                    W = np.where(outside, (sample_bilinear(hg, infog, lats, lons) <= 0).astype(np.float64), W)
                out[f"{z}_{x}_{y}"] = np.round(np.clip(W, 0, 1) * 255).astype(np.uint8)
        np.savez_compressed(path, **out)
    path, key = cache.stage("wateralpha", VERSION, {"mask": hashlib.sha256("".join(mkeys).encode()).hexdigest(), "depth": depth}, build)
    return np.load(path), key


def bake_color(tree, mm, depth, quality):
    mosaic, glob, keys = bmng_mosaic(mm)
    water, wkey = stage_water_alpha(depth)
    layer = f"color/{mm:02d}"
    levels = {}
    lin_sum = {}
    for z in range(depth + 1):
        rec = {}
        t0 = time.time()
        if z <= 2:
            tl = global_tiles_rgb(z, glob)
        else:
            r, w, n, px = level_raster_rgb(z, mosaic, glob)
            tl = cut_tiles(r, w, n, px, z)
            del r
        for (x, y), rgb in tl.items():
            # RGB: the month's colour (lossy); A: water where the mask's fraction passes one half (lossless; binary costs 14 %
            # of the colour's bytes, a graded fraction as much again as the colour). Bilinear filtering of the binary mask
            # gives the shader a shoreline smooth at the texel's scale.
            rgba = np.dstack([rgb, np.where(water[f"{z}_{x}_{y}"] > 127, 255, 0).astype(np.uint8)])
            write_tile(tree, layer, z, x, y, encode_webp(rgba, False, quality), rec)
        levels[z] = rec
        print(f"{layer} level {z}: {len(rec)} tiles, {sum(r['bytes'] for r in rec.values())} bytes, {time.time() - t0:.0f} s", flush=True)
    return levels, keys + [wkey[:16]]


def srgb_to_linear(c):
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def bmng_mean_linear(mm, south, west, north, east):
    """Mean linear (sRGB-decoded) Rec. 709 luminance of the month's mosaic over a box: the imagery's albedo calibration."""
    mosaic, _, _ = bmng_mosaic(mm)
    px = 1 / 240.0
    r0, r1 = int((EXT["north"] - north) / px), int((EXT["north"] - south) / px)
    c0, c1 = int((west - EXT["west"]) / px), int((east - EXT["west"]) / px)
    lin = srgb_to_linear(mosaic[r0:r1, c0:c1].astype(np.float64))
    lum = lin[..., 0] * 0.2126 + lin[..., 1] * 0.7152 + lin[..., 2] * 0.0722
    return float(lum.mean()), [float(v) for v in lin.reshape(-1, 3).mean(axis=0)]

# ---- Night lights and water ----

def night_mosaic():
    """The median over the dates of the DNB radiance (nW cm-2 sr-1) on GIBS's level-7 500 m grid (15.8") over the
    extent; NaN where every date has no data. Saturated values (GIBS's last class, >= 38.2) are kept at 38.2 and
    flagged."""
    cmap_path, by_date = fetch.night()
    x = open(cmap_path).read()
    lut = np.full(256, np.nan)
    for rgb_r, rgb_g, rgb_b, sv, ref in re.findall(r'rgb="(\d+),(\d+),(\d+)"[^>]*sourceValue="([^"]*)"[^>]*ref="(\d+)"', x):
        lo, hi = [float(v) for v in sv.strip("[]()").split(",")]
        if lo < -900: continue
        lut[int(ref)] = NIGHT_CODE["Lsat"] if hi > 1000 else (lo + hi) / 2
    from PIL import Image
    import warnings
    dates = sorted(by_date)
    rc = sorted(by_date[dates[0]])
    rows = sorted({r for r, _ in rc}); cols = sorted({c for _, c in rc})
    med = np.zeros((len(rows) * 512, len(cols) * 512), dtype=np.float32)
    # Tile by tile (the five dates of one 512 x 512 tile at a time): the whole stack would be 3 GB.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for (r, c) in rc:
            stack = np.stack([lut[np.array(Image.open(by_date[d][(r, c)]))] for d in dates])
            med[(r - rows[0]) * 512:(r - rows[0] + 1) * 512, (c - cols[0]) * 512:(c - cols[0] + 1) * 512] = np.nan_to_num(np.nanmedian(stack, axis=0), nan=0.0)
    info = {"west": -180 + cols[0] * 2.25, "north": 90 - rows[0] * 2.25, "dx": 2.25 / 512, "dy": 2.25 / 512}
    keys = sorted(cache.source(p)["sha256"][:16] for paths in by_date.values() for p in paths.values())
    return med, info, keys


def night_code(L):
    L = np.nan_to_num(L, nan=0.0)
    n = np.round(NIGHT_CODE["max"] * np.log1p(L / NIGHT_CODE["L0"]) / math.log1p(NIGHT_CODE["Lsat"] / NIGHT_CODE["L0"]))
    return np.where(L >= NIGHT_CODE["Lsat"] - 1e-6, 255, np.clip(n, 0, 254)).astype(np.uint8)


def bake_night(tree, depth, quality=75):
    """Night radiance tiles (VIIRS DNB, the code below), grey, lossy (a mean error of about 2 codes, 2 % in radiance)."""
    night, ninfo, nkeys = night_mosaic()
    size, gutter = AUX["size"], AUX["gutter"]
    levels = {}
    for z in range(depth + 1):
        rec = {}
        t0 = time.time()
        for x, y in level_tiles(z):
            s_, w, n, e = tiles.bounds(z, x, y)
            px = (e - w) / (size - 2 * gutter)
            dinfo = {"north": n + gutter * px, "west": w - gutter * px, "dx": px, "dy": px}
            L = box_mean(night, ninfo, dinfo, size, size)
            lats = n - (np.arange(size) - gutter + 0.5) * px; lons = w + (np.arange(size) - gutter + 0.5) * px
            outside = (lats[:, None] > ninfo["north"]) | (lats[:, None] < EXT["south"]) | (lons[None, :] < EXT["west"]) | (lons[None, :] > EXT["east"])
            L = np.where(outside, 0.0, L)
            write_tile(tree, "night", z, x, y, encode_webp(night_code(L), False, quality), rec)
        levels[z] = rec
        print(f"night level {z}: {len(rec)} tiles, {sum(r['bytes'] for r in rec.values())} bytes, {time.time() - t0:.0f} s", flush=True)
    return levels, {"night": hashlib.sha256("".join(nkeys).encode()).hexdigest()[:16]}


def bake_aux(tree, depth):
    night, ninfo, nkeys = night_mosaic()
    m, minfo, mkeys = water_mosaic()
    night = np.nan_to_num(night, nan=0.0)
    size, gutter = AUX["size"], AUX["gutter"]
    levels = {}
    for z in range(depth + 1):
        rec = {}
        t0 = time.time()
        for x, y in level_tiles(z):
            s, w, n, e = tiles.bounds(z, x, y)
            px = (e - w) / (size - 2 * gutter)
            dinfo = {"north": n + gutter * px, "west": w - gutter * px, "dx": px, "dy": px}
            L = box_mean(night, ninfo, dinfo, size, size)
            W = box_mean(m, minfo, dinfo, size, size)
            # Outside the data (levels 0-2 reach round the globe): no lights; water where ETOPO is below sea level.
            lats = n - (np.arange(size) - gutter + 0.5) * px; lons = w + (np.arange(size) - gutter + 0.5) * px
            outside = (lats[:, None] > ninfo["north"]) | (lats[:, None] < EXT["south"]) | (lons[None, :] < EXT["west"]) | (lons[None, :] > EXT["east"])
            if outside.any():
                L = np.where(outside, 0.0, L)
                hg, infog, _ = global_height_raw()
                W = np.where(outside, (sample_bilinear(hg, infog, lats, lons) <= 0).astype(np.float64), W)
            rgb = np.stack([night_code(L), np.round(np.clip(W, 0, 1) * 255).astype(np.uint8), np.zeros((size, size), np.uint8)], axis=-1)
            write_tile(tree, "aux", z, x, y, encode_webp(rgb, True), rec)
        levels[z] = rec
        print(f"aux level {z}: {len(rec)} tiles, {sum(r['bytes'] for r in rec.values())} bytes, {time.time() - t0:.0f} s", flush=True)
    return levels, {"night": hashlib.sha256("".join(nkeys).encode()).hexdigest()[:16], "water": hashlib.sha256("".join(mkeys).encode()).hexdigest()[:16]}


_GH = None
def global_height_raw():
    global _GH
    if _GH is None:
        a, info, key = etopo.window("surface60", fetch.etopo_urls()["surface60"], {"south": -89.75, "west": -179.75, "north": 89.75, "east": 179.75}, decimate=4)
        _GH = (np.nan_to_num(a, nan=0.0), info, key)
    return _GH

# ---- The coarse physics tile ----

def fnv1a64(data):
    h = 0xcbf29ce484222325
    arr = np.frombuffer(data, dtype=np.uint8)
    for b in arr.tolist():
        h = ((h ^ b) * 0x100000001b3) & 0xFFFFFFFFFFFFFFFF
    return h


def bake_physics(out_dir, step_arcsec=30):
    """SIMTILE1 over CONUS_BOX at `step_arcsec` (posts on ETOPO's own 30" cell centres when the step is 30"; box means
    of them otherwise), heights above the ellipsoid as the core reads them (u16, 0.1 m from -500 m), and a 0.25-degree
    lattice of the EGM2008 geoid."""
    h30, info30, hkey = stage_height30()
    step = step_arcsec / 3600.0
    b = CONUS_BOX
    # Post latitudes and longitudes: ETOPO's cell centres (15" off the whole minutes) at 30".
    south = b["south"] + 0.5 / 120; west = b["west"] + 0.5 / 120
    rows = int(round((b["north"] - b["south"]) / step)); cols = int(round((b["east"] - b["west"]) / step))
    if step_arcsec != 30:
        south = b["south"] + step / 2; west = b["west"] + step / 2
    lats = south + np.arange(rows) * step                  # row 0 south (SIMTILE1)
    lons = west + np.arange(cols) * step
    if step_arcsec == 30:
        r = np.round((info30["north"] - lats) / info30["dy"] - 0.5).astype(int); c = np.round((lons - info30["west"]) / info30["dx"] - 0.5).astype(int)
        H = h30[r][:, c].astype(np.float64)
    else:
        dinfo = {"north": lats[-1] + step / 2, "west": lons[0] - step / 2, "dx": step, "dy": step}
        H = box_mean(h30, info30, dinfo, rows, cols)[::-1]
    GL = 0.25
    glat = np.arange(rows and int(round((lats[-1] - lats[0]) / GL)) + 2) * 0 + 0   # placeholder replaced below
    g_rows = int(math.ceil((lats[-1] - lats[0]) / GL)) + 1; g_cols = int(math.ceil((lons[-1] - lons[0]) / GL)) + 1
    glats = np.linspace(lats[0], lats[-1], g_rows); glons = np.linspace(lons[0], lons[-1], g_cols)
    lattice = geoid_at(glats[:, None], glons[None, :]).astype(np.float64)
    # Ellipsoidal height at each post with the lattice's own bilinear interpolation (as the core reads it).
    fy = (lats - lats[0]) / (lats[-1] - lats[0]) * (g_rows - 1); fx = (lons - lons[0]) / (lons[-1] - lons[0]) * (g_cols - 1)
    y0 = np.clip(np.floor(fy).astype(int), 0, g_rows - 2); x0 = np.clip(np.floor(fx).astype(int), 0, g_cols - 2)
    ty = (fy - y0)[:, None]; tx = (fx - x0)[None, :]
    und = (lattice[y0][:, x0] * (1 - ty) * (1 - tx) + lattice[y0][:, x0 + 1] * (1 - ty) * tx + lattice[y0 + 1][:, x0] * ty * (1 - tx) + lattice[y0 + 1][:, x0 + 1] * ty * tx)
    E = H + und
    raw = np.round((E - (-500.0)) / 0.1)
    assert raw.min() >= 0 and raw.max() <= 65535
    body = (b"SIMTILE1" + struct.pack("<II", rows, cols) + struct.pack("<ddd", south, west, step) + struct.pack("<dd", 0.1, -500.0)
            + struct.pack("<II", g_rows, g_cols) + lattice.astype("<f4").tobytes() + raw.astype("<u2").tobytes())
    fp = fnv1a64(body)
    tile = body + struct.pack("<Q", fp)
    sha = hashlib.sha256(tile).hexdigest()
    name = f"conus-{step_arcsec:g}s-{sha[:12]}.simtile.bin"
    os.makedirs(out_dir, exist_ok=True)
    open(os.path.join(out_dir, name), "wb").write(tile)
    info = {"file": name, "sha256": sha, "bytes": len(tile), "rows": rows, "cols": cols, "south": south, "west": west, "step_arcsec": step_arcsec,
            "north": float(lats[-1]), "east": float(lons[-1]), "fingerprint": f"{fp:016x}", "geoid_lattice": [g_rows, g_cols, GL],
            "height": {"reference": "ellipsoid", "min_m": float(E.min()), "max_m": float(E.max())}, "inputs": hkey}
    return info


# ---------------------------------------------------------------------------------------------------------------
# What the manifest carries besides the tiles

SOURCES = {
    "etopo2022": {"product": "ETOPO 2022 15 Arc-Second Global Relief Model, v1 (30 and 60 arc-second versions, surface elevation; EGM2008 geoid grid)",
                  "publisher": "NOAA National Centers for Environmental Information", "doi": "10.25921/fd45-gt74", "released": "2022-10",
                  "urls": ["https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/"],
                  "terms": "ISO metadata gov.noaa.ngdc.mgg.dem:etopo_2022, Other Constraints, verbatim: \"These data were produced by NOAA and are not subject to copyright protection in the United States. NOAA waives any potential copyright and related rights in these data worldwide through the Creative Commons Zero 1.0 Universal Public Domain Dedication (CC0-1.0).\""},
    "bmng": {"product": "Blue Marble: Next Generation, base map (no topography or bathymetry shading), monthly composites of 2004, 500 m",
             "publisher": "NASA Earth Observatory (R. Stockli, E. Vermote, N. Saleous, R. Simmon, D. Herring)", "reference": "Stockli et al. 2005, The Earth Observer 17(4)",
             "urls": ["https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/"],
             "terms": "NASA Images and Media Usage Guidelines, verbatim: \"NASA content - images, audio, video, and media files used in the rendition of 3-dimensional models, such as texture maps and polygon data in any format - generally are not subject to copyright in the United States. You may use this material for educational or informational purposes, including photo collections, textbooks, public exhibits, computer graphical simulations ...\"; Earth Observatory: \"Anyone using or republishing Blue Marble: Next Generation please credit 'NASA Earth Observatory.'\""},
    "black_marble": {"product": "VIIRS/NPP Gap-Filled Lunar BRDF-Adjusted Nighttime Lights (VNP46A2), as NASA GIBS layer VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance with GIBS's colour map VIIRS_DayNightBand_At_Sensor_Radiance (nW cm-2 sr-1, saturating at 38.2)",
                     "publisher": "NASA Black Marble (Roman et al. 2018, Remote Sensing of Environment 210), served by NASA GIBS", "dates": None,
                     "urls": ["https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/"],
                     "terms": "NASA GIBS, Data Use Guidance and Acknowledgements, verbatim: \"NASA promotes full and open sharing of data. We ask that users who make use of GIBS in their clients or when referencing it in written or oral presentations to add the following acknowledgment: We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).\""},
    "water_mask": {"product": "MODIS/SRTM water mask (MOD44W), NASA GIBS layer MODIS_Water_Mask, 250 m",
                   "publisher": "NASA (Carroll et al. 2009, MODIS 250 m land-water mask), served by NASA GIBS",
                   "urls": ["https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/MODIS_Water_Mask/"],
                   "terms": "NASA GIBS, Data Use Guidance and Acknowledgements, verbatim: \"NASA promotes full and open sharing of data. We ask that users who make use of GIBS in their clients or when referencing it in written or oral presentations to add the following acknowledgment: We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).\""},
}


def geoid_grid(step=1.0):
    """EGM2008 geoid heights (m) on a `step`-degree grid over the extent and a degree beyond, for the page."""
    south, west = EXT["south"] - 1, EXT["west"] - 1
    rows = int(round((EXT["north"] + 1 - south) / step)) + 1; cols = int(round((EXT["east"] + 1 - west) / step)) + 1
    lats = south + np.arange(rows) * step; lons = west + np.arange(cols) * step
    g = geoid_at(lats[:, None], lons[None, :])
    return {"model": "EGM2008 (ETOPO 2022's geoid grid)", "south": south, "west": west, "step": step, "rows": rows, "cols": cols,
            "values": [round(float(v), 2) for v in g.reshape(-1)]}


def albedo_calibration(regions):
    """The satellite colour's gain to albedo: NAIP's mean albedo in the shader (gfx/imagery.js IMAGERY_ALBEDO, 0.10) over
    each region's extent against the Blue Marble August mean (linear) there: August, the season the NAIP photos were
    flown. The gain is the mean of the regions' ratios."""
    out = []
    for r in regions:
        mean, rgb = bmng_mean_linear(8, r["south"], r["west"], r["north"], r["east"])
        out.append({"region": r["id"], "bmng_august_mean_linear_luminance": mean, "ratio": 0.10 / mean})
    gain = float(np.mean([o["ratio"] for o in out]))
    return {"gain": gain, "regions": out, "basis": "gfx/imagery.js IMAGERY_ALBEDO 0.10 (NAIP's albedo scale) / Blue Marble August mean"}


def bmng_albedo(lin):
    """Blue Marble's linear values to visible albedo, CHOSEN (layers/globe.js has the same): 2 c / (1 + c). Anchors: August
    deciduous forest round Westchester, Blue Marble 0.020, becomes 0.039 (MODIS visible albedo of such forest 0.04-0.05);
    dry California grass 0.098 becomes 0.18 (0.15-0.2); snow 0.7 becomes 0.82 (fresh snow 0.8-0.9). Blue Marble's own
    display stretch is not published as a function, so this is a calibration, not an inversion."""
    return 2 * lin / (1 + lin)


def seam_correction(region_dir, band_km=6.0):
    """The low-frequency colour match at a region's edge (README "The hand-off"): per channel, the region's NAIP albedo
    (its level-4 tiles, linear, times the shader's scale IMAGERY_ALBEDO / mean_linear_luminance) over its outer band of
    `band_km`, against Blue Marble August (the photos' season) linear over the same band. The globe multiplies its colour
    by this ratio at the region's edge, fading to 1 over 40 km (layers/globe.js): no step where the photo ends, and no
    change to the photo itself."""
    from PIL import Image
    w = json.load(open(os.path.join(region_dir, "world.json")))
    e = w.get("imagery")
    if not e: return None
    idx = json.load(open(os.path.join(region_dir, e["file"])))
    b = idx["bounds"]; k = 4; n = 16
    scale = 0.10 / idx["mean_linear_luminance"]
    acc_n = np.zeros(3); acc_b = np.zeros(3); cnt = 0
    mosaic, _, _ = bmng_mosaic(8)
    px = 1 / 240.0
    mlat = 111000.0; mlon = 111000.0 * math.cos(math.radians((b["south"] + b["north"]) / 2))
    for y in range(n):
        for x in range(n):
            img = np.asarray(Image.open(os.path.join(region_dir, e["dir"], f"{k}-{x}-{y}.webp")).convert("RGB"))[8:-8, 8:-8].astype(np.float64)
            lin = srgb_to_linear(img) * scale
            rows = (np.arange(240) + 0.5) / 240; cols = (np.arange(240) + 0.5) / 240
            lat = b["south"] + (b["north"] - b["south"]) * (y + 1 - rows) / n
            lon = b["west"] + (b["east"] - b["west"]) * (x + cols) / n
            d = np.minimum.outer((np.minimum(lat - b["south"], b["north"] - lat)) * mlat, (np.minimum(lon - b["west"], b["east"] - lon)) * mlon)
            band = d < band_km * 1000
            if not band.any(): continue
            r = ((EXT["north"] - lat) / px).astype(int); c = ((lon - EXT["west"]) / px).astype(int)
            bm = bmng_albedo(srgb_to_linear(mosaic[r][:, c].astype(np.float64)))
            acc_n += lin[band].sum(axis=0); acc_b += bm[band].sum(axis=0); cnt += int(band.sum())
    ratio = acc_n / np.maximum(acc_b, 1e-9)
    Y = np.array([0.2126, 0.7152, 0.0722])
    lum = float(acc_n @ Y / max(acc_b @ Y, 1e-9))
    # The match: the luminance ratio, and half of each channel's departure from it (the photos' summer haze is bluer than
    # Blue Marble's, whose blue is low: a full per-channel match would tint the satellite colour round the region). Split
    # between the two sides: the satellite colour is multiplied by its square root at the edge (fading to 1 over fade_km
    # outside), the photo by its inverse square root at the edge (fading to 1 band_km inside): they meet at the edge.
    match = lum * np.sqrt(ratio / lum)
    t = w["terrain"]
    return {"bounds": {"south": t["south"], "west": t["west"], "north": t["north"], "east": t["east"]}, "band_km": band_km,
            "naip_albedo_rgb": [round(float(v) / cnt, 5) for v in acc_n], "bmng_august_albedo_rgb": [round(float(v) / cnt, 5) for v in acc_b],
            "ratio_rgb": [round(float(v), 4) for v in ratio], "ratio_luminance": round(lum, 4), "match_rgb": [round(float(v), 4) for v in match],
            "fade_km": 60.0}
