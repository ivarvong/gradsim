"""The hero renderer's far field: the ground from the edge of the baked region to the horizon (web/lab/hero/globe.js).

Two tiers, both latitude-longitude rasters about the region (row 0 SOUTH, pixel centres half a pixel in from the box):
  inner  4 x 3 degrees (about 336 x 333 km), centred on the region
  outer  16 x 12 degrees (about 1,340 x 1,330 km): the horizon from 45,000 ft is 418 km, and the clipmap's last ring
         reaches 524 km
Per tier:
  heights  2048 x 2048, metres above the WGS-84 ellipsoid: USGS 3DEP (the National Map's 3DEPElevation ImageServer,
           exportImage, bilinear, NAVD88) plus the EGM2008 geoid (ETOPO 2022's grid, as bake/conus.py); where 3DEP has
           no data (the open Atlantic, most of Canada) ETOPO 2022 from the continental base's level-7 terrain tiles
           (web/world/conus, already ellipsoidal). 164 m posts in the inner tier, 655 m in the outer.
           Encoded as conus.py's terrain: RGB v = R 65536 + G 256 + B, h = v / 4 - 1000; lossless WebP.
  colour   1920 x 1440, NASA Blue Marble: Next Generation, October 2004 (the region is drawn in October), its 500 m
           (1/240 degree) B1 tile: inner = the native pixels Lanczos-doubled, outer = 2 x 2 means in linear light.
           Alpha: the MODIS/SRTM water mask (MOD44W, 250 m, NASA GIBS) as a fraction of the pixel (lossless alpha).
Plus:
  detail   a 1024 x 1024 tileable-by-construction-free (the shader hex-tiles it) high-pass of the region's own NAIP
           photograph (level 4, public domain): rgb = photo / its 360 m Gaussian mean, in linear light, stored as
           log2 ratio in [-2, 2]. The shader multiplies the Blue Marble albedo by it: the structure of fields, woods,
           roads and towns finer than Blue Marble's 500 m, taken from the same kind of country as the region.
  albedo   the gain that puts Blue Marble October on the shader's NAIP albedo scale, measured over the region's outer
           6 km band (where both exist): per channel, NAIP albedo (linear x the imagery's albedoScale) / Blue Marble
           linear, as means over the same ground.
Output: web/world/farfield-<sha12>/... and web/world/farfield.json (files with SHA-256, boxes, encodings, sources).
Run: python3 -I bake/hero_far.py [web/world]
"""
import hashlib, importlib.util, io, json, math, os, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod
cache = _load("cache")

VERSION = 1
DEM = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
BMNG_B1 = "https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/october/world.200410.3x21600x21600.B1.jpg"
GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/MODIS_Water_Mask/default/250m/8/{row}/{col}.png"
HEIGHT_CODE = {"scale": 4.0, "offset": -1000.0}
HSIZE = 2048
CSIZE = (1920, 1440)
DETAIL = 1024


def boxes(lat0, lon0):
    """The tiers' boxes about the region's centre, snapped to Blue Marble's 1/240 degree grid (so the colour is whole
    source pixels): inner 4 x 3 degrees, outer 16 x 12."""
    c_lat, c_lon = round(lat0 * 4) / 4, round(lon0 * 4) / 4
    return {"inner": {"south": c_lat - 1.5, "north": c_lat + 1.5, "west": c_lon - 2.0, "east": c_lon + 2.0},
            "outer": {"south": c_lat - 6.0, "north": c_lat + 6.0, "west": c_lon - 8.0, "east": c_lon + 8.0}}


def centres(box, cols, rows):
    """Pixel-centre latitudes (row 0 south) and longitudes."""
    lats = box["south"] + (np.arange(rows) + 0.5) * (box["north"] - box["south"]) / rows
    lons = box["west"] + (np.arange(cols) + 0.5) * (box["east"] - box["west"]) / cols
    return lats, lons


def bilinear(a, fy, fx):
    """Sample 2-D array a at fractional (row, col) arrays (clamped)."""
    h, w = a.shape[:2]
    fy = np.clip(fy, 0, h - 1.0001); fx = np.clip(fx, 0, w - 1.0001)
    i = np.floor(fy).astype(int); j = np.floor(fx).astype(int); ty = fy - i; tx = fx - j
    if a.ndim == 3: ty = ty[..., None]; tx = tx[..., None]
    return (a[i, j] * (1 - tx) + a[i, j + 1] * tx) * (1 - ty) + (a[i + 1, j] * (1 - tx) + a[i + 1, j + 1] * tx) * ty


# ---- geoid (EGM2008 from the continental base's manifest grid, 1 degree) ----
def geoid_fn(conus_manifest):
    g = conus_manifest["geoid"]
    v = np.array(g["values"], dtype=np.float64).reshape(g["rows"], g["cols"])
    def at(lats, lons):
        return bilinear(v, (lats - g["south"]) / g["step"], (lons - g["west"]) / g["step"])
    return at


# ---- ETOPO from the continental base's terrain tiles (ellipsoidal already) ----
def etopo_fn(world_dir, man):
    from PIL import Image
    cb = os.path.join(world_dir, "conus")
    tl = man["layers"]["terrain"]; z = tl["depth"]; s = 180 / 2 ** z
    ix = json.load(open(os.path.join(cb, tl["index"]["file"])))
    P = man["scheme"]["terrain_posts"] - 1
    packs = {}
    enc = man["encodings"]["terrain"]
    def tile(tx, ty):
        e = ix["levels"][str(z)].get(f"{tx}/{ty}")
        if not e: return None
        name = ix["packs"][e[3]]
        if name not in packs: packs[name] = open(os.path.join(cb, name), "rb").read()
        img = np.asarray(Image.open(io.BytesIO(packs[name][e[4]:e[4] + e[5]])).convert("RGB")).astype(np.float64)
        return (img[..., 0] * 65536 + img[..., 1] * 256 + img[..., 2]) / enc["scale"] + enc["offset"]
    def mosaic(box):
        tx0 = int((box["west"] + 180) // s); tx1 = int((box["east"] + 180) // s)
        ty0 = int((90 - box["north"]) // s); ty1 = int((90 - box["south"]) // s)
        w = (tx1 - tx0 + 1) * P + 1; h = (ty1 - ty0 + 1) * P + 1
        out = np.full((h, w), np.nan)
        for ty in range(ty0, ty1 + 1):
            for tx in range(tx0, tx1 + 1):
                t = tile(tx, ty)
                if t is not None: out[(ty - ty0) * P:(ty - ty0) * P + P + 1, (tx - tx0) * P:(tx - tx0) * P + P + 1] = t
        # Post (r, c) sits at latitude 90 - ty0 s - r s / P, longitude tx0 s - 180 + c s / P.
        def at(lats, lons):
            return bilinear(out, (90 - ty0 * s - lats) / s * P, (lons + 180 - tx0 * s) / s * P)
        return at
    return mosaic


def dem_tier(name, box, geoid, etopo):
    """3DEP over the box at HSIZE^2 (NAVD88 -> + EGM2008), ETOPO where 3DEP has nothing."""
    import urllib.parse
    from PIL import Image
    n = 2                       # requests per side (1024 px each: the service answers these quickly)
    # adjustAspectRatio=false: by default the service widens the box to square pixels in degrees (2 x 1.5 degrees at
    # 1024 x 1024 came back as 2 x 2), which misplaces the quadrants.
    lats, lons = centres(box, HSIZE, HSIZE)
    h = np.zeros((HSIZE, HSIZE), dtype=np.float64)
    srcs = []
    for qy in range(n):
        for qx in range(n):
            b = {"west": box["west"] + (box["east"] - box["west"]) * qx / n, "east": box["west"] + (box["east"] - box["west"]) * (qx + 1) / n,
                 "south": box["south"] + (box["north"] - box["south"]) * qy / n, "north": box["south"] + (box["north"] - box["south"]) * (qy + 1) / n}
            q = {"bbox": f"{b['west']},{b['south']},{b['east']},{b['north']}", "bboxSR": 4326, "imageSR": 4326, "size": f"{HSIZE // n},{HSIZE // n}",
                 "format": "tiff", "pixelType": "F32", "interpolation": "RSP_BilinearInterpolation", "adjustAspectRatio": "false", "f": "image"}
            url = DEM + "?" + urllib.parse.urlencode(q)
            p = cache.fetch(url, f"herofar/3dep/{name}-{qy}-{qx}.tif", timeout=600)
            srcs.append(cache.source(p))
            a = np.asarray(Image.open(p), dtype=np.float64)[::-1]          # the image's row 0 is north
            h[qy * (HSIZE // n):(qy + 1) * (HSIZE // n), qx * (HSIZE // n):(qx + 1) * (HSIZE // n)] = a
    LA, LO = np.meshgrid(lats, lons, indexing="ij")
    # The service's no-data is -3.4e38, and its bilinear resampling smears it into the neighbouring pixels: anything
    # outside the box's real range (sea level to Mt Washington, 1,917 m) is no data, and so are its 2-pixel neighbours.
    bad = ~np.isfinite(h) | (h < -100) | (h > 2200)
    for _ in range(2):
        bad = bad | np.roll(bad, 1, 0) | np.roll(bad, -1, 0) | np.roll(bad, 1, 1) | np.roll(bad, -1, 1)
    h = np.where(bad, 0.0, h) + geoid(LA, LO)
    if bad.any():
        # ETOPO where 3DEP has nothing, feathered over ~8 pixels into 3DEP's side so the two meet without a step.
        e = etopo(box)(LA, LO)
        e = np.where(np.isfinite(e), e, geoid(LA, LO))
        f = np.clip(gauss_blur(bad.astype(np.float64), 4.0) * 2.0, 0.0, 1.0); f[bad] = 1.0
        h = h * (1 - f) + e * f
    # Nothing in the box is below sea level: ETOPO's bathymetry under the open sea becomes the sea surface (the geoid).
    h = np.maximum(h, geoid(LA, LO))
    return h, srcs, float(bad.mean())


def encode_heights(h):
    v = np.clip(np.round((h - HEIGHT_CODE["offset"]) * HEIGHT_CODE["scale"]), 0, 2 ** 24 - 1).astype(np.int64)
    return np.stack([(v >> 16) & 255, (v >> 8) & 255, v & 255], axis=-1).astype(np.uint8)


def srgb_to_linear(c):
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.round(255 * np.where(c <= 0.0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - 0.055)).astype(np.uint8)


def bmng_crop(path, box):
    """Blue Marble B1 (90 W - 0, 90 N - 0, 1/240 degree) pixels of the box, row 0 SOUTH, uint8 RGB."""
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    im = Image.open(path)
    px = 1 / 240
    c0 = int(round((box["west"] + 90) / px)); c1 = int(round((box["east"] + 90) / px))
    r0 = int(round((90 - box["north"]) / px)); r1 = int(round((90 - box["south"]) / px))
    a = np.asarray(im.crop((c0, r0, c1, r1)).convert("RGB"))
    return a[::-1].copy()


def water_mosaic(box):
    """MOD44W (GIBS level 8: 1.125 degree, 512 px tiles) over the box: fraction raster (row 0 NORTH) and its origin."""
    from PIL import Image
    deg = 1.125
    r0 = int((90 - box["north"]) // deg); r1 = int(math.ceil((90 - box["south"]) / deg))
    c0 = int((box["west"] + 180) // deg); c1 = int(math.ceil((box["east"] + 180) / deg))
    m = np.zeros(((r1 - r0) * 512, (c1 - c0) * 512), dtype=np.float32)
    srcs = []
    import concurrent.futures
    jobs = {(r, c): GIBS.format(row=r, col=c) for r in range(r0, r1) for c in range(c0, c1)}
    with concurrent.futures.ThreadPoolExecutor(4) as ex:
        futs = {ex.submit(cache.fetch, u, f"conus/gibs/MODIS_Water_Mask/static/8-{r}-{c}.png", quiet=True): (r, c) for (r, c), u in jobs.items()}
        for f in concurrent.futures.as_completed(futs):
            r, c = futs[f]; p = f.result()
            a = np.array(Image.open(p))
            m[(r - r0) * 512:(r - r0 + 1) * 512, (c - c0) * 512:(c - c0 + 1) * 512] = (a == 1)
            srcs.append(cache.source(p)["sha256"][:16])
    return m, {"north": 90 - r0 * deg, "west": c0 * deg - 180, "d": deg / 512}, sorted(srcs)


def box_down(a, k):
    h, w = a.shape[:2]
    return a[:h - h % k, :w - w % k].reshape(h // k, k, w // k, k, *a.shape[2:]).mean(axis=(1, 3))


def water_tier(m, info, box, cols, rows):
    """The water fraction at the tier's colour pixels: the mask box-averaged to about the pixel, then bilinear."""
    px = (box["east"] - box["west"]) / cols
    k = max(1, int(round(px / info["d"])))
    mm = box_down(m, k) if k > 1 else m
    d = info["d"] * k
    lats, lons = centres(box, cols, rows)
    LA, LO = np.meshgrid(lats, lons, indexing="ij")
    return bilinear(mm, (info["north"] - LA) / d - 0.5, (LO - info["west"]) / d - 0.5)


def region_naip(world_dir, w):
    """The region's NAIP photograph at level 4 (linear, x the shader's albedo scale), row 0 NORTH, and its bounds."""
    from PIL import Image
    e = w["imagery"]
    idx = json.load(open(os.path.join(world_dir, e["file"])))
    b = idx["bounds"]; k = 4; n = 16; C = 240; G = idx["gutter"]
    scale = 0.10 / idx["mean_linear_luminance"]
    out = np.zeros((n * C, n * C, 3))
    for y in range(n):
        for x in range(n):
            img = np.asarray(Image.open(os.path.join(world_dir, e["dir"], f"{k}-{x}-{y}.webp")).convert("RGB"))[G:-G, G:-G].astype(np.float64)
            out[(n - 1 - y) * C:(n - y) * C, x * C:(x + 1) * C] = srgb_to_linear(img) * scale
    return out, b, scale


def gauss_blur(a, sigma):
    """Separable Gaussian (numpy only), sigma in pixels, edge-clamped."""
    r = int(3 * sigma)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2); k /= k.sum()
    def conv(x, axis):
        pad = [(0, 0)] * x.ndim; pad[axis] = (r, r)
        xp = np.pad(x, pad, mode="edge")
        out = np.zeros_like(x)
        for i, wv in enumerate(k):
            sl = [slice(None)] * x.ndim; sl[axis] = slice(i, i + x.shape[axis])
            out += wv * xp[tuple(sl)]
        return out
    return conv(conv(a, 0), 1)


def albedo_gain(naip, bm, water, LA, LO, nb, lat0):
    """Blue Marble linear -> the shader's NAIP albedo: means over the land of the region's outer 6 km, per channel."""
    mlat = 111000.0; mlon = 111000.0 * math.cos(math.radians(lat0))
    edge = np.minimum(np.minimum(LA - nb["south"], nb["north"] - LA) * mlat, np.minimum(LO - nb["west"], nb["east"] - LO) * mlon)
    land = (edge < 6000) & (water < 0.05)
    n, b, Y = naip[land].mean(axis=0), bm[land].mean(axis=0), np.array([0.2126, 0.7152, 0.0722])
    return {"basis": "NAIP shader albedo (linear x albedoScale) / Blue Marble linear, mean over land in the region's outer 6 km band",
            "naip_rgb": [round(float(v), 5) for v in n], "bmng_rgb": [round(float(v), 5) for v in b],
            "ratio_rgb": [round(float(v), 4) for v in n / b], "ratio_luminance": round(float(n @ Y / (b @ Y)), 4)}


def detail_tile(naip, water, nb, lat0):
    """High-pass of the photograph (log2 ratio to its 360 m mean): a DETAIL^2 square of square metres. (facts, WebP bytes)"""
    from PIL import Image
    N = naip.shape[0]
    # Level 4 pixels are 7.2 m x 5.5 m at Westchester: resampled to square ones, 1024 px = 7.4 km.
    want = (nb["north"] - nb["south"]) * 111000.0 / N; mpx_x = (nb["east"] - nb["west"]) * 111000.0 * math.cos(math.radians(lat0)) / N
    nw = int(N * mpx_x / want)
    big = np.stack([np.asarray(Image.fromarray(naip[..., c].astype(np.float32), "F").resize((nw, N), Image.Resampling.BOX)) for c in range(3)], axis=-1).astype(np.float64)
    wsq = np.asarray(Image.fromarray((np.clip(water, 0, 1) * 255).astype(np.uint8)).resize((big.shape[1], N), Image.Resampling.BOX)).astype(np.float64) / 255
    # The square with the least water (ponds and reservoirs would repeat), searched on a coarse grid.
    best = None
    for y in range(0, N - DETAIL, 64):
        for x in range(0, big.shape[1] - DETAIL, 64):
            wv = wsq[y:y + DETAIL, x:x + DETAIL].mean()
            if best is None or wv < best[0]: best = (wv, y, x)
    _, y, x = best
    sq = big[y:y + DETAIL, x:x + DETAIL]
    mean = gauss_blur(sq, 360 / want / 2.0)
    d = np.clip(np.log2(np.maximum(sq, 1e-4) / np.maximum(mean, 1e-4)), -2, 2)
    buf = io.BytesIO(); Image.fromarray(np.round((d + 2) / 4 * 255).astype(np.uint8)).save(buf, "WEBP", quality=92, method=6)
    return {"metres_per_pixel": round(want, 3), "size": DETAIL, "origin_px": [int(y), int(x)], "water_fraction": round(float(best[0]), 4),
            "sigma_m": 360, "encoding": "rgb = (log2(photo / gaussian mean) + 2) / 4"}, buf.getvalue()


def main():
    world_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "web", "world")
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    w = json.load(open(os.path.join(world_dir, "world.json")))
    t = w["terrain"]
    lat0, lon0 = (t["south"] + t["north"]) / 2, (t["west"] + t["east"]) / 2
    B = boxes(lat0, lon0)
    man = json.load(open(os.path.join(world_dir, "conus", "manifest.json")))
    geoid = geoid_fn(man); etopo = etopo_fn(world_dir, man)
    files = {}; prov = {}
    blobs = {}
    t0 = time.time()

    # Heights.
    for name in ("inner", "outer"):
        h, srcs, fill = dem_tier(name, B[name], geoid, etopo)
        print(f"heights {name}: {h.min():.1f} .. {h.max():.1f} m, ETOPO fill {fill * 100:.1f} %, {time.time() - t0:.0f} s", flush=True)
        buf = io.BytesIO(); Image.fromarray(encode_heights(h)[::-1]).save(buf, "WEBP", lossless=True, quality=100, method=6)
        blobs[f"h-{name}.webp"] = buf.getvalue()
        prov[f"h-{name}"] = {"3dep_requests": [{"url": s.get("url"), "sha256": s.get("sha256", "")[:16], "fetched": s.get("fetched_utc", s.get("fetched"))} for s in srcs], "etopo_fill_fraction": round(fill, 4)}

    # Colour + water.
    bpath = cache.fetch(BMNG_B1, "conus/bmng/world.200410.3x21600x21600.B1.jpg")
    wm, winfo, wsrc = water_mosaic(B["outer"])
    gains = None
    for name in ("inner", "outer"):
        a = bmng_crop(bpath, B[name])
        if name == "inner":
            col = np.asarray(Image.fromarray(a).resize(CSIZE, Image.Resampling.LANCZOS))
            inner_lin = srgb_to_linear(a.astype(np.float64))
        else:
            col = linear_to_srgb(box_down(srgb_to_linear(a.astype(np.float64)), 2))
        wf = water_tier(wm, winfo, B[name], *CSIZE)
        rgba = np.concatenate([col, np.round(np.clip(wf, 0, 1) * 255).astype(np.uint8)[..., None]], axis=-1)
        buf = io.BytesIO(); Image.fromarray(rgba[::-1]).save(buf, "WEBP", quality=90, alpha_quality=100, method=6, exact=True)
        blobs[f"c-{name}.webp"] = buf.getvalue()
        print(f"colour {name}: water {wf.mean() * 100:.1f} %, {len(buf.getvalue())} bytes", flush=True)

    # Albedo gain at the region's edge, and the detail tile, from the region's own photograph.
    naip, nb, scale = region_naip(world_dir, w)
    N = naip.shape[0]
    rl = nb["north"] - (np.arange(N) + 0.5) * (nb["north"] - nb["south"]) / N
    cl = nb["west"] + (np.arange(N) + 0.5) * (nb["east"] - nb["west"]) / N
    LA, LO = np.meshgrid(rl, cl, indexing="ij")
    bi = B["inner"]; px = 1 / 240
    bm = bilinear(inner_lin, (LA - bi["south"]) / px - 0.5, (LO - bi["west"]) / px - 0.5)
    wreg = water_tier(wm, winfo, {"south": nb["south"], "north": nb["north"], "west": nb["west"], "east": nb["east"]}, N, N)[::-1]
    gain = albedo_gain(naip, bm, wreg, LA, LO, nb, lat0)
    print("albedo:", gain, flush=True)
    det, blobs["detail.webp"] = detail_tile(naip, wreg, nb, lat0)
    print("detail:", det, flush=True)

    h = hashlib.sha256()
    for k in sorted(blobs): h.update(k.encode()); h.update(blobs[k])
    tag = h.hexdigest()[:12]
    out = os.path.join(world_dir, f"farfield-{tag}")
    os.makedirs(out, exist_ok=True)
    for k, v in blobs.items():
        open(os.path.join(out, k), "wb").write(v)
        files[k] = {"bytes": len(v), "sha256": hashlib.sha256(v).hexdigest()}
    manifest = {
        "format": "farfield-1", "version": VERSION, "dir": f"farfield-{tag}", "files": files,
        "tiers": {k: {"box": B[k], "heights": f"h-{k}.webp", "colour": f"c-{k}.webp"} for k in B},
        "heights": {"size": HSIZE, "rows": "row 0 north in the file (the loader flips)", "encoding": "rgb v = R * 65536 + G * 256 + B; h = v / 4 - 1000 (m above WGS-84)", **HEIGHT_CODE},
        "colour": {"size": list(CSIZE), "month": 10, "rgb": "Blue Marble sRGB, October 2004", "a": "MOD44W water fraction x 255"},
        "detail": {"file": "detail.webp", **det},
        "albedo": {**gain, "albedo_scale": scale},
        "sources": {
            "3dep": {"product": "USGS 3D Elevation Program (3DEP), 3DEPElevation ImageServer (bilinear), NAVD88", "publisher": "U.S. Geological Survey, The National Map",
                     "url": DEM, "terms": "U.S. Government work, public domain (USGS: 'USGS-authored or produced data and information are in the public domain')"},
            "etopo2022": "web/world/conus manifest: sources.etopo2022 (public domain, NOAA NCEI)",
            "geoid": "EGM2008 from web/world/conus manifest geoid grid",
            "bmng": {"product": "Blue Marble: Next Generation, October 2004, 500 m, tile B1", "url": BMNG_B1, "sha256": cache.source(bpath).get("sha256", "")[:16],
                     "terms": "NASA content, see web/world/conus manifest sources.bmng"},
            "water": {"product": "MODIS/SRTM water mask MOD44W 250 m via NASA GIBS", "url": GIBS, "tiles_sha16": wsrc},
            "detail": "the region's NAIP imagery (web/world/" + w["imagery"]["dir"] + ", public domain)",
        },
        "provenance": prov, "bake": "bake/hero_far.py",
    }
    json.dump(manifest, open(os.path.join(world_dir, "farfield.json"), "w"), indent=1)
    print("wrote", out, {k: v["bytes"] for k, v in files.items()}, f"{time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
