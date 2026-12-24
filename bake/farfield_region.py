"""The WebGPU renderer's far field for a region other than Westchester: farfield.json beside the region's world.json.

bake/hero_far.py makes Westchester's from services this one does without. The format, boxes, encodings, albedo gain and
detail tile are its own functions; what differs is where the numbers come from:
  heights  USGS 3DEP 1 arc-second GeoTIFFs (the staged products bake/horizon.py reads), averaged to the tier's posts by
           their own overviews, NAVD88 + EGM2008; ETOPO 2022 from web/world/conus where 3DEP has none (Canada, the sea).
  colour   Blue Marble and the MODIS water fraction from web/world/conus, already in the repository: November's 650 m
           detail in the month's 2.6 to 5 km colour, per channel in linear light (as web/lab/hero/data/fartravel.js does
           for the SR-71's boxes). The month is the one the region's photograph was flown in, so the two meet.
Run: python3 -I bake/farfield_region.py web/world/kbab [more regions]        (needs numpy, pillow, rasterio)
"""
import concurrent.futures, hashlib, importlib.util, io, json, math, os, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod
F = _load("hero_far")

VERSION = 1
DEM1 = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/{t}/USGS_1_{t}.tif"
DETAIL_MONTH = 11                       # the one Blue Marble month web/world/conus keeps at 650 m


def dem_tier(box, geoid, etopo):
    """3DEP at the tier's HSIZE^2 pixels, row 0 south, metres above the ellipsoid; the share ETOPO had to fill; tiles used."""
    import rasterio
    from rasterio.enums import Resampling
    n = F.HSIZE
    lats, lons = F.centres(box, n, n)
    dy, dx = (box["north"] - box["south"]) / n, (box["east"] - box["west"]) / n
    h = np.full((n, n), np.nan)
    def tile(la, lo):                   # the 1 degree cell whose south-west corner is (la, lo)
        name = f"n{la + 1:02d}w{-lo:03d}"
        try:
            with rasterio.open("/vsicurl/" + DEM1.format(t=name)) as d:
                b = d.bounds
                a = d.read(1, out_shape=(int(round((b.top - b.bottom) / dy)) + 1, int(round((b.right - b.left) / dx)) + 1), resampling=Resampling.average, masked=True)
                return name, la, lo, b, np.where(np.ma.getmaskarray(a), np.nan, np.asarray(a, dtype=np.float64))
        except rasterio.errors.RasterioIOError as e:
            if "404" in str(e) or "does not exist" in str(e) or "not recognized" in str(e): return name, la, lo, None, None
            raise
    cells = [(la, lo) for la in range(math.floor(box["south"]), math.ceil(box["north"])) for lo in range(math.floor(box["west"]), math.ceil(box["east"]))]
    used = []
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="5", GDAL_HTTP_RETRY_DELAY="2"), concurrent.futures.ThreadPoolExecutor(12) as ex:
        for name, la, lo, b, a in ex.map(lambda c: tile(*c), cells):
            if a is None: continue
            used.append(name)
            i = np.where((lats >= la) & (lats < la + 1))[0]; j = np.where((lons >= lo) & (lons < lo + 1))[0]
            LA, LO = np.meshgrid(lats[i], lons[j], indexing="ij")
            py, px = (b.top - b.bottom) / a.shape[0], (b.right - b.left) / a.shape[1]
            h[np.ix_(i, j)] = F.bilinear(a, (b.top - LA) / py - 0.5, (LO - b.left) / px - 0.5)
    LA, LO = np.meshgrid(lats, lons, indexing="ij")
    bad = ~np.isfinite(h) | (h < -100) | (h > 5000)
    for _ in range(2): bad = bad | np.roll(bad, 1, 0) | np.roll(bad, -1, 0) | np.roll(bad, 1, 1) | np.roll(bad, -1, 1)
    N = geoid(LA, LO)
    h = np.where(bad, 0.0, h) + N
    if bad.any():                       # feathered into 3DEP's side, as hero_far.dem_tier
        e = etopo(box)(LA, LO); e = np.where(np.isfinite(e), e, N)
        f = np.clip(F.gauss_blur(bad.astype(np.float64), 4.0) * 2.0, 0.0, 1.0); f[bad] = 1.0
        h = h * (1 - f) + e * f
    return np.maximum(h, N - 100), sorted(used), float(bad.mean())


def conus_colour(world, man, month, z, box, shape):
    """A Blue Marble month of web/world/conus at the box's pixels (row 0 south), linear RGB and the water fraction."""
    from PIL import Image
    cb = os.path.join(world, "conus"); layer = man["layers"]["color"]["months"][f"{month:02d}"]
    ix = json.load(open(os.path.join(cb, layer["index"]["file"])))
    G = man["scheme"]["image"]["gutter"]; C = man["scheme"]["image"]["size"] - 2 * G; s = 180 / 2 ** z
    x0, x1 = int((box["west"] + 180) // s), int((box["east"] + 180) // s); y0, y1 = int((90 - box["north"]) // s), int((90 - box["south"]) // s)
    m = np.zeros(((y1 - y0 + 1) * C, (x1 - x0 + 1) * C, 4)); packs = {}
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            e = ix["levels"][str(z)].get(f"{x}/{y}")
            if not e: continue
            name = ix["packs"][e[3]]
            if name not in packs: packs[name] = open(os.path.join(cb, name), "rb").read()
            a = np.asarray(Image.open(io.BytesIO(packs[name][e[4]:e[4] + e[5]])).convert("RGBA"))[G:G + C, G:G + C].astype(np.float64)
            m[(y - y0) * C:(y - y0 + 1) * C, (x - x0) * C:(x - x0 + 1) * C] = np.concatenate([F.srgb_to_linear(a[..., :3]), a[..., 3:] / 255], axis=-1)
    lats, lons = F.centres(box, shape[0], shape[1])
    LA, LO = np.meshgrid(lats, lons, indexing="ij")
    return F.bilinear(m, (90 - y0 * s - LA) / s * C - 0.5, (LO + 180 - x0 * s) / s * C - 0.5)


def colour_tier(world, man, month, box):
    """The month at the detail month's resolution: detail x (month / detail month) at the coarser one's level."""
    M = man["layers"]["color"]["months"]; shape = F.CSIZE
    fine = conus_colour(world, man, DETAIL_MONTH, M[f"{DETAIL_MONTH:02d}"]["depth"], box, shape)
    if month != DETAIL_MONTH:
        z = min(M[f"{month:02d}"]["depth"], M[f"{DETAIL_MONTH:02d}"]["depth"])
        a, b = conus_colour(world, man, month, z, box, shape), conus_colour(world, man, DETAIL_MONTH, z, box, shape)
        fine[..., :3] = np.clip(fine[..., :3] * np.clip((a[..., :3] + 2e-3) / (b[..., :3] + 2e-3), 0.25, 4.0), 0, 1)
    return fine


def photo_match(naip, scale, land, bm):
    """The region's photograph to albedo. NAIP outside New York is as its state's contractor printed it: haze lifts the blacks
    (most in blue) and the colours are pale. Per channel in linear light: the haze is the darkest 0.1 %, taken off, and the gain
    gives the whitest 1 % (concrete, pale roofs) concrete's colour (web/lab/hero/world/baked/ground-classes.json); then one saturation, which leaves neutrals alone, brings the mean
    blue over red half way (in log) from the photograph's to Blue Marble's, but no further than 1.5 (beyond it a pale print
    turns to paint). Dry ground, which such a print shows pink, goes 0.7 of the way to dry grass's hue. The mean luminance is
    the renderer's 0.10 for green country and more for dry (by Blue Marble's red over green), as dry grass is to a wood."""
    Y = np.array([0.2126, 0.7152, 0.0722]); bm = bm[land].mean(axis=0)
    p = naip[land][::7] / scale; p = p[p.sum(axis=1) > 0.004]           # (without the photograph's blank edge)
    haze, white = np.percentile(p, 0.1, axis=0), np.percentile(p, 99, axis=0)
    concrete = np.array([0.30, 0.29, 0.26]); g = float(white @ Y) / (white - haze) * concrete / float(concrete @ Y); c = np.maximum(p - haze, 0) * g; lum = (c @ Y)[:, None]
    want = math.sqrt(c[:, 2].mean() / c[:, 0].mean() * bm[2] / bm[0])
    sat = lambda s: np.maximum(lum + s * (c - lum), 0)
    s = min(np.arange(1.0, 1.51, 0.05), key=lambda s: abs(sat(s)[:, 2].mean() / sat(s)[:, 0].mean() - want))
    k = 0.10 * max(1.0, bm[0] / bm[1] / 0.93) ** 1.6 / float(sat(s).mean(axis=0) @ Y)
    r = lambda a, n: [round(float(v), n) for v in a]
    return {"haze": r(haze, 4), "gain": r(g * k, 4), "saturation": round(float(s), 2), "earth": 0.7}


def matched(naip, scale, m):
    """What web/lab/hero/terrain.js makes of the photograph with photo_match's numbers."""
    c = np.maximum(naip / scale - np.array(m["haze"]), 0) * np.array(m["gain"]); lum = (c @ np.array([0.2126, 0.7152, 0.0722]))[..., None]
    c = np.maximum(lum + m["saturation"] * (c - lum), 0)
    step = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
    hi, lo = np.maximum(c.max(axis=-1), 1e-3), c.min(axis=-1)
    w = m["earth"] * step(0.14, 0.28, (hi - lo) / hi) * (1 - step(-0.12, 0.02, (c[..., 1] - c[..., 0]) / hi))
    lum = (c @ np.array([0.2126, 0.7152, 0.0722]))[..., None]
    return c + w[..., None] * (np.array([1.115, 0.984, 0.525]) * lum - c)


def bake(region, world):
    from PIL import Image
    w = json.load(open(os.path.join(region, "world.json"))); man = json.load(open(os.path.join(world, "conus", "manifest.json")))
    t = w["terrain"]; lat0, lon0 = (t["south"] + t["north"]) / 2, (t["west"] + t["east"]) / 2
    B = F.boxes(lat0, lon0)
    dates = sorted(d for v in w["sources"]["imagery"]["vintage"] for d in v["dates"]); month = int(dates[len(dates) // 2][5:7])
    geoid = F.geoid_fn(man); etopo = F.etopo_fn(world, man); blobs, prov, t0 = {}, {}, time.time()
    lin = {}
    for name in ("inner", "outer"):
        h, used, fill = dem_tier(B[name], geoid, etopo)
        print(f"{name}: {h.min():.0f} .. {h.max():.0f} m, {len(used)} 3DEP tiles, ETOPO {fill * 100:.1f} %, {time.time() - t0:.0f} s", flush=True)
        buf = io.BytesIO(); Image.fromarray(F.encode_heights(h)[::-1]).save(buf, "WEBP", lossless=True, quality=100, method=4); blobs[f"h-{name}.webp"] = buf.getvalue()
        prov[f"h-{name}"] = {"3dep_tiles": used, "etopo_fill_fraction": round(fill, 4)}
        c = lin[name] = colour_tier(world, man, month, B[name])
        rgba = np.concatenate([F.linear_to_srgb(c[..., :3]), np.round(np.clip(c[..., 3:], 0, 1) * 255).astype(np.uint8)], axis=-1)
        buf = io.BytesIO(); Image.fromarray(rgba[::-1]).save(buf, "WEBP", quality=88, alpha_quality=100, method=6, exact=True); blobs[f"c-{name}.webp"] = buf.getvalue()
    # The gain and the detail tile, from the region's own photograph.
    naip, nb, scale = F.region_naip(region, w)
    N = naip.shape[0]; bi, ci = B["inner"], lin["inner"]
    la = nb["north"] - (np.arange(N) + 0.5) * (nb["north"] - nb["south"]) / N; lo = nb["west"] + (np.arange(N) + 0.5) * (nb["east"] - nb["west"]) / N
    LA, LO = np.meshgrid(la, lo, indexing="ij")
    under = F.bilinear(ci, (LA - bi["south"]) / (bi["north"] - bi["south"]) * ci.shape[0] - 0.5, (LO - bi["west"]) / (bi["east"] - bi["west"]) * ci.shape[1] - 0.5)
    match = photo_match(naip, scale, under[..., 3] < 0.05, under[..., :3]); naip = matched(naip, scale, match)
    print("photo", match, flush=True)
    gain = F.albedo_gain(naip, under[..., :3], under[..., 3], LA, LO, nb, lat0)
    print("albedo", gain, flush=True)
    det, blobs["detail.webp"] = F.detail_tile(naip, under[..., 3], nb, lat0)
    print("detail", det, flush=True)
    digest = hashlib.sha256()
    for k in sorted(blobs): digest.update(k.encode()); digest.update(blobs[k])
    tag = digest.hexdigest()[:12]; out = os.path.join(region, f"farfield-{tag}"); os.makedirs(out, exist_ok=True); files = {}
    for k, v in blobs.items():
        open(os.path.join(out, k), "wb").write(v); files[k] = {"bytes": len(v), "sha256": hashlib.sha256(v).hexdigest()}
    json.dump({
        "format": "farfield-1", "version": VERSION, "dir": f"farfield-{tag}", "files": files,
        "tiers": {k: {"box": B[k], "heights": f"h-{k}.webp", "colour": f"c-{k}.webp"} for k in B},
        "heights": {"size": F.HSIZE, "rows": "row 0 north in the file (the loader flips)", "encoding": "rgb v = R * 65536 + G * 256 + B; h = v / 4 - 1000 (m above WGS-84)", **F.HEIGHT_CODE},
        "colour": {"size": list(F.CSIZE), "month": month, "rgb": f"Blue Marble sRGB, month {month} in November's detail", "a": "MODIS water fraction x 255"},
        "detail": {"file": "detail.webp", **det}, "albedo": {**gain, "albedo_scale": scale}, "photo": match,
        "sources": {"3dep": {"product": "USGS 3D Elevation Program, 1 arc-second, NAVD88", "url": DEM1, "terms": "U.S. Government work, public domain"},
                    "etopo2022": "web/world/conus manifest: sources.etopo2022", "geoid": "EGM2008 from web/world/conus manifest geoid grid",
                    "bmng": "web/world/conus manifest: sources.bmng", "detail": "the region's NAIP imagery (" + w["imagery"]["dir"] + ", public domain)"},
        "provenance": prov, "bake": "bake/farfield_region.py",
    }, open(os.path.join(region, "farfield.json"), "w"), indent=1)
    print("wrote", out, {k: v["bytes"] for k, v in files.items()}, f"{time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    for r in sys.argv[1:]: bake(r.rstrip("/"), os.path.join(HERE, "..", "web", "world"))
