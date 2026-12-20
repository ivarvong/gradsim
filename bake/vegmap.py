"""Region-wide vegetation raster from USDA NAIP 4-band imagery: NDVI, tree-crown likelihood, evergreen likelihood.

  python3 -I bake/vegmap.py [web/world] [--check contact-sheet.jpg] [--register]

Why: per-tree lidar exists only in a 7.4 x 7.5 km window about the airport (bake/lidar.py); region-wide the
renderer has a 15 m lidar canopy grid (bake/wide.py) and 30 m NLCD. This product says, at about 5 m, where the
photograph shows tree crown, so trees can be placed and far forest drawn where no tree was measured.

SOURCES (public domain, US Government)
  USDA NAIP orthoimagery, bands 4 (near infrared), 1 (red), 2 (green), raw 8-bit digital numbers, through USGS The
  National Map's `USGSNAIPImagery` ImageServer (`exportImage`, bandIds=3,0,1, PNG: lossless, checked equal to the
  TIFF), bilinear, geographic grid. New York 2019 (0.6 m) and Connecticut 2023 (0.3 m): the service's default mosaic
  puts Connecticut 2023 on top wherever it exists (its quarter-quads overhang the state line into New York). Which
  pixels came from which flight is read from two single-flight mosaics (`mosaicRule`), fetched at half resolution.
  Calibration and validation truth, both from USGS 3DEP lidar and already baked in web/world/: the tree product
  (`objects`, SIMOBJ1: every measured treetop with its crown radius and an evergreen flag) and the 15 m canopy grid
  (`canopy`, SIMCAN1: top height, cover in sevenths, leaf-off ground share).

GRID
  4096 x 4096 pixels over the region's bounds (world.json terrain: south, west, north, east), pixel centres half a
  pixel in: the water mask's grid (web/lab/hero/data/world.js). 0.25 / 4096 degrees: 5.13 m east-west x 6.78 m
  north-south. The photograph is fetched at twice that (8192 x 8192, 2.56 x 3.39 m) for the texture feature. The image
  file's row 0 is NORTH (as every image in web/world/); the loader (web/lab/hero/veg/vegmap.js) flips it.

FEATURES (per 5 m pixel; NIR, R, G are the 2 x 2 means of the fetched digital numbers)
  ndvi  = (NIR - R) / (NIR + R)
  vis   = (R + G) / 2 / 255                      visible brightness (blue is not fetched)
  nir   = NIR / 255
  tex   = ln(1 + mean over the 2 x 2 of the standard deviation of (R + G) / 2 in the 3 x 3 window at 2.5 m)
  tex5  = ln(1 + standard deviation of (R + G) / 2 over the 5 x 5 pixels at 5 m)   (25 x 34 m: crown-and-shadow mottle)
  gr    = (G - R) / (G + R + 1)
  and ndvi^2, vis^2, ndvi * vis.

CHANNELS
  R  NDVI:  byte = round(255 * (clamp(ndvi, -0.2, 1) + 0.2) / 1.2);  ndvi = byte / 255 * 1.2 - 0.2. RAW bands: the
     two flights are NOT matched (see the manifest's `seam`).
  G  tree-crown likelihood: 255 x the modelled share of the pixel under tree crown. Photo model: a logistic regression
     on the features above, fit separately for each flight (their radiometry differs) to the lidar crowns: the target
     is the fraction of the pixel covered by the measured crown discs (rasterised at a quarter pixel). Fit on half
     of the lidar window (1 km checkerboard), validated on the other half. Then fused with the 15 m canopy grid:
     logit(P) = a + b * logit(P_photo) + c * cover15 + d * [top height is 0], fit the same way (cover15 bilinear between
     cell centres; the zero-height flag is the nearest cell's). The photograph keeps the 5 m detail; the lidar grid
     removes lawns and fields the photograph takes for canopy. Canopy cells with no lidar (5 %) read 0 as well and
     cannot be told from bare ground: there the fused value is pulled down wrongly (the manifest gives the size).
  B  evergreen likelihood GIVEN the pixel is tree crown: a logistic regression (features above plus 3 x 3 means of nir
     and vis) on the lidar trees' evergreen flag over pixels at least 60 % crown. If the held-out area under the ROC
     curve is under MIN_EVERGREEN_AUC the channel is a constant (the evergreen share of crown pixels) and the
     manifest says so. Meaningless off tree crown.
  Values are quantised (QUANT) before lossless WebP so the file stays small; the manifest records the steps.

The numbers of the last bake (calibration weights, precision and recall, the seam) are in the manifest
vegmap-<sha12>.json and summarised in DATA.md; this docstring states only the method, so it cannot go stale.

Output: <out>/vegmap-<sha12>.webp (RGB, lossless WebP of the quantised bytes) and <out>/vegmap-<sha12>.json, sha12 the
first 12 hex of the WebP's SHA-256. `--register` adds a `vegmap` entry (and its source) to <out>/world.json, as the
other products have; without it the loader falls back to the name in web/lab/hero/veg/vegmap.js.
Needs numpy and Pillow only. Downloads: about 150 MB into bake/inputs/vegmap/ (bake/cache.py, with provenance sidecars).
"""
import concurrent.futures as cf, datetime, hashlib, importlib.util, io, json, math, os, struct, sys, urllib.parse, zlib
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SERVICE = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer"
N = 4096                  # product pixels per side
FINE = 2                  # the photograph is fetched at FINE x the product's resolution
CHUNK = 1024              # pixels per side of one request (the service times out on much larger ones)
WORKERS = 3               # concurrent requests
SS = 4                    # crown discs are rasterised at 1 / SS of a product pixel
M_NORTH, M_EAST = 111055.2, 84050.0     # metres per degree at the frame's origin (web/lab/hero/data/frame.js)
NDVI_LO, NDVI_HI = -0.2, 1.0
QUANT = (2, 8, 16)        # byte steps of the three channels before lossless WebP (CHOSEN for file size)
MIN_EVERGREEN_AUC = 0.65  # CHOSEN: below this the evergreen channel is stored as a constant
FLIGHTS = {"NY": "Year=2019 AND State='NY'", "CT": "Year=2023 AND State='CT'"}
TREE_FEATURES = ["ndvi", "vis", "nir", "tex", "tex5", "gr", "ndvi^2", "vis^2", "ndvi*vis"]
EVER_FEATURES = TREE_FEATURES + ["nir3", "vis3"]


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod


# ---- fetching ------------------------------------------------------------------------------------------------------
def export_url(b, r0, c0, h, w, n, where=None):
    """exportImage for rows r0..r0+h (north first), columns c0..c0+w of an n x n grid over bounds b: NIR, R, G."""
    d = (b["north"] - b["south"]) / n, (b["east"] - b["west"]) / n
    bbox = f"{b['west'] + c0 * d[1]:.10f},{b['north'] - (r0 + h) * d[0]:.10f},{b['west'] + (c0 + w) * d[1]:.10f},{b['north'] - r0 * d[0]:.10f}"
    q = {"bbox": bbox, "bboxSR": 4326, "imageSR": 4326, "size": f"{w},{h}", "format": "png", "pixelType": "U8",
         "bandIds": "3,0,1", "interpolation": "RSP_BilinearInterpolation", "noData": "", "f": "image"}
    url = SERVICE + "/exportImage?" + urllib.parse.urlencode(q)
    if where:
        url += "&mosaicRule=" + urllib.parse.quote(json.dumps({"mosaicMethod": "esriMosaicAttribute", "where": where}, separators=(",", ":")))
    return url


def fetch_grid(cache, b, n, where=None, tag="nrg"):
    """The n x n raster (rows north first; NIR, R, G) over bounds b, in CHUNK-pixel requests, at most WORKERS at once."""
    from PIL import Image
    jobs = [(r, c, export_url(b, r, c, min(CHUNK, n - r), min(CHUNK, n - c), n, where)) for r in range(0, n, CHUNK) for c in range(0, n, CHUNK)]
    name = lambda url: f"vegmap/naip-{tag}-{hashlib.sha256(url.encode()).hexdigest()[:16]}.png"
    def get(job):
        return cache.fetch(job[2], name(job[2]), tries=7, timeout=300, quiet=True)
    with cf.ThreadPoolExecutor(WORKERS) as ex:
        paths = list(ex.map(get, jobs))
    out = np.zeros((n, n, 3), np.uint8); records = []
    for (r, c, url), path in zip(jobs, paths):
        im = Image.open(path)
        if im.mode != "RGB":
            raise SystemExit(f"{path}: expected a 3-band PNG, got mode {im.mode} (did the service answer with an error page?)")
        a = np.asarray(im); out[r:r + a.shape[0], c:c + a.shape[1]] = a
        records.append(cache.source(path))
    return out, records


def catalogue(cache, b):
    """The NAIP images the service mosaics over the region: state, year, resolution, acquisition dates."""
    q = {"where": "Category=1", "geometry": f"{b['west']},{b['south']},{b['east']},{b['north']}", "geometryType": "esriGeometryEnvelope",
         "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "outFields": "State,Year,acquisition_date,resolution_value,agency",
         "returnGeometry": "false", "f": "json"}
    url = SERVICE + "/query?" + urllib.parse.urlencode(q)
    path = cache.fetch(url, f"vegmap/naip-catalogue-{hashlib.sha256(url.encode()).hexdigest()[:16]}.json", quiet=True)
    out = {}
    for f in json.load(open(path))["features"]:
        a = f["attributes"]
        e = out.setdefault(f"{a['State']} {a['Year']}", {"state": a["State"], "year": a["Year"], "resolution_m": a["resolution_value"], "agency": a["agency"], "images": 0, "dates": set()})
        e["images"] += 1
        if a["acquisition_date"]:
            e["dates"].add(datetime.datetime.fromtimestamp(a["acquisition_date"] / 1000, datetime.timezone.utc).date().isoformat())
    return [{**e, "dates": sorted(e["dates"])} for _, e in sorted(out.items())]


# ---- features ------------------------------------------------------------------------------------------------------
def box(a, k):
    """Mean over the k x k window (k odd), edges replicated."""
    r = k // 2
    p = np.pad(a.astype(np.float64), r, mode="edge")
    c = np.cumsum(p, 0); v = np.vstack([c[k - 1:k], c[k:] - c[:-k]])
    c = np.cumsum(v, 1); v = np.hstack([c[:, k - 1:k], c[:, k:] - c[:, :-k]])
    return (v / (k * k)).astype(np.float32)


def band_features(img):
    """2 x 2 means of NIR, R, G and of the 3 x 3 standard deviation of (R + G) / 2 at the fetched resolution."""
    n = img.shape[0] // FINE
    nir, red, grn, tex = (np.empty((n, n), np.float32) for _ in range(4))
    strip = 256
    agg = lambda x: x.reshape(x.shape[0] // FINE, FINE, n, FINE).mean(axis=(1, 3))
    for a in range(0, n, strip):
        f0, f1 = FINE * a, FINE * min(a + strip, n)
        lo, hi = max(f0 - 1, 0), min(f1 + 1, img.shape[0])
        blk = img[lo:hi].astype(np.float32)
        vis = 0.5 * (blk[..., 1] + blk[..., 2])
        p = np.pad(vis, ((1 - (f0 - lo), 1 - (hi - f1)), (1, 1)), mode="edge")
        h, w = f1 - f0, vis.shape[1]
        s = np.zeros((h, w), np.float32); s2 = np.zeros((h, w), np.float32)
        for dy in range(3):
            for dx in range(3):
                q = p[dy:dy + h, dx:dx + w]; s += q; s2 += q * q
        sd = np.sqrt(np.maximum(s2 / 9 - (s / 9) ** 2, 0))
        core = blk[f0 - lo:f0 - lo + h]
        sl = slice(a, a + h // FINE)
        nir[sl], red[sl], grn[sl], tex[sl] = agg(core[..., 0]), agg(core[..., 1]), agg(core[..., 2]), agg(sd)
    return nir, red, grn, tex


def feature_planes(nir, red, grn, tex):
    vis = 0.5 * (red + grn)
    ndvi = (nir - red) / np.maximum(nir + red, 1.0)
    sd5 = np.sqrt(np.maximum(box(vis * vis, 5) - box(vis, 5) ** 2, 0))
    f = {"ndvi": ndvi, "vis": vis / 255, "nir": nir / 255, "tex": np.log1p(tex), "tex5": np.log1p(sd5),
         "gr": (grn - red) / (grn + red + 1.0)}
    f["nir3"], f["vis3"] = box(f["nir"], 3), box(f["vis"], 3)
    return f


def design(f, names, sel):
    """Feature matrix (float64) of the pixels `sel` (an index or slice into the planes)."""
    cols = []
    for nm in names:
        if nm == "ndvi^2": cols.append(f["ndvi"][sel] ** 2)
        elif nm == "vis^2": cols.append(f["vis"][sel] ** 2)
        elif nm == "ndvi*vis": cols.append(f["ndvi"][sel] * f["vis"][sel])
        else: cols.append(f[nm][sel])
    return np.stack([c.astype(np.float64).ravel() for c in cols], axis=1)


# ---- logistic regression (Newton's method, soft targets) --------------------------------------------------------------
def sigmoid(z):
    return 1 / (1 + np.exp(-np.clip(z, -40, 40)))


def fit_logistic(X, y, iters=30, ridge=1e-6):
    """Weights (on standardised features), mean, std: minimises cross-entropy against targets y in [0, 1]."""
    mu, sd = X.mean(0), X.std(0) + 1e-9
    Z = np.hstack([(X - mu) / sd, np.ones((len(X), 1))])
    w = np.zeros(Z.shape[1])
    for _ in range(iters):
        p = sigmoid(Z @ w)
        g = Z.T @ (p - y) / len(y) + ridge * w
        H = (Z * (p * (1 - p))[:, None]).T @ Z / len(y) + ridge * np.eye(len(w))
        step = np.linalg.solve(H, g); w -= step
        if np.abs(step).max() < 1e-7: break
    return {"w": w, "mu": mu, "sd": sd}


def predict_logit(m, X):
    return ((X - m["mu"]) / m["sd"]) @ m["w"][:-1] + m["w"][-1]


def model_json(m, names):
    return {"features": names, "weights_on_standardised": [round(float(x), 5) for x in m["w"][:-1]], "bias": round(float(m["w"][-1]), 5),
            "mean": [round(float(x), 6) for x in m["mu"]], "std": [round(float(x), 6) for x in m["sd"]],
            "formula": "P = 1 / (1 + exp(-(bias + sum_k w_k (x_k - mean_k) / std_k)))"}


def auc(score, truth, cap=400000, seed=1):
    """Area under the ROC curve (rank statistic; a random sample of at most `cap`)."""
    score, truth = np.asarray(score).ravel(), np.asarray(truth).ravel().astype(bool)
    if len(score) > cap:
        k = np.random.default_rng(seed).choice(len(score), cap, replace=False); score, truth = score[k], truth[k]
    n1, n0 = int(truth.sum()), int((~truth).sum())
    if n1 == 0 or n0 == 0: return None
    order = np.argsort(score, kind="stable"); s = score[order]
    ranks = np.empty(len(s)); ranks[order] = np.arange(1, len(s) + 1)
    # ties: mean rank of each run of equal scores
    edge = np.flatnonzero(np.r_[True, s[1:] != s[:-1], True])
    mean_rank = (edge[:-1] + 1 + edge[1:]) / 2
    ranks[order] = np.repeat(mean_rank, np.diff(edge))
    return round(float((ranks[truth].sum() - n1 * (n1 + 1) / 2) / (n1 * n0)), 4)


def pr(pred, truth):
    pred, truth = np.asarray(pred).ravel().astype(bool), np.asarray(truth).ravel().astype(bool)
    tp, fp, fn, tn = int((pred & truth).sum()), int((pred & ~truth).sum()), int((~pred & truth).sum()), int((~pred & ~truth).sum())
    r = lambda a, b: round(a / b, 4) if b else None
    return {"n": tp + fp + fn + tn, "truth_share": r(tp + fn, tp + fp + fn + tn), "precision": r(tp, tp + fp), "recall": r(tp, tp + fn),
            "f1": r(2 * tp, 2 * tp + fp + fn), "accuracy": r(tp + tn, tp + fp + fn + tn), "iou": r(tp, tp + fp + fn)}


# ---- truth ---------------------------------------------------------------------------------------------------------
def read_trees(path):
    d = open(path, "rb").read()
    if d[:8] != b"SIMOBJ1\0": raise SystemExit("not a tree product: " + path)
    hl = struct.unpack_from("<I", d, 8)[0]; h = json.loads(d[12:12 + hl])
    t = np.frombuffer(d, dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("h", "u1"), ("r", "u1"), ("rgb", "u1", 3), ("f", "u1")]), count=h["trees"], offset=12 + hl)
    wb, Q = h["bounds"], h["q"]
    return {"lat": wb["south"] + t["la"] / Q * (wb["north"] - wb["south"]), "lon": wb["west"] + t["lo"] / Q * (wb["east"] - wb["west"]),
            "radius": t["r"] * 0.1, "height": t["h"] * 0.25, "evergreen": (t["f"] & 1).astype(bool), "bounds": wb}


def read_canopy(path):
    d = open(path, "rb").read()
    if d[:8] != b"SIMCAN1\0": raise SystemExit("not a canopy product: " + path)
    hl, _ = struct.unpack_from("<II", d, 8); h = json.loads(d[16:16 + hl])
    body = np.frombuffer(zlib.decompress(d[16 + hl:]), np.uint8); n = h["rows"] * h["cols"]
    shape = (h["rows"], h["cols"])
    return {"h": h, "height": body[:n].reshape(shape), "cover": ((body[n:] >> 2) & 7).reshape(shape) / 7.0, "share": (body[n:] & 3).reshape(shape)}


def crown_cover(trees, b):
    """Fraction of each product pixel under a measured crown disc, and under an evergreen one, over the tree product's
    window: (r0, r1, c0, c1) in product pixels (rows north first), cover, evergreen cover."""
    wb = trees["bounds"]; d = (b["north"] - b["south"]) / N, (b["east"] - b["west"]) / N
    r0, r1 = int(math.floor((b["north"] - wb["north"]) / d[0])), int(math.ceil((b["north"] - wb["south"]) / d[0]))
    c0, c1 = int(math.floor((wb["west"] - b["west"]) / d[1])), int(math.ceil((wb["east"] - b["west"]) / d[1]))
    pad = 12
    H, W = (r1 - r0) * SS + 2 * pad, (c1 - c0) * SS + 2 * pad
    my, mx = d[0] * M_NORTH / SS, d[1] * M_EAST / SS                      # metres per supersample
    cy = np.floor((b["north"] - trees["lat"]) / d[0] * SS).astype(np.int64) - r0 * SS + pad
    cx = np.floor((trees["lon"] - b["west"]) / d[1] * SS).astype(np.int64) - c0 * SS + pad
    ok = (cy >= pad) & (cy < H - pad) & (cx >= pad) & (cx < W - pad)
    masks = [np.zeros(H * W, bool), np.zeros(H * W, bool)]
    rq = np.round(trees["radius"] * 10).astype(int)
    for q in np.unique(rq):
        r = q / 10; ry, rx = int(math.ceil(r / my)), int(math.ceil(r / mx))
        if ry > pad or rx > pad: raise SystemExit("crown radius exceeds the padding")
        yy, xx = np.mgrid[-ry:ry + 1, -rx:rx + 1]
        inside = (yy * my / r) ** 2 + (xx * mx / r) ** 2 <= 1
        off = (yy[inside] * W + xx[inside]).ravel()
        for k, sel in enumerate((ok & (rq == q), ok & (rq == q) & trees["evergreen"])):
            if sel.any():
                masks[k][((cy[sel] * W + cx[sel])[:, None] + off[None, :]).ravel()] = True
    out = []
    for m in masks:
        m = m.reshape(H, W)[pad:-pad, pad:-pad]
        out.append(m.reshape(r1 - r0, SS, c1 - c0, SS).mean(axis=(1, 3)).astype(np.float32))
    return (r0, r1, c0, c1), out[0], out[1]


def canopy_at_pixels(can, b):
    """The canopy grid on the product's pixels (rows north first): bilinear cover, nearest cell's zero-height flag,
    nearest cell index."""
    h = can["h"]; d = (b["north"] - b["south"]) / N, (b["east"] - b["west"]) / N
    lat = b["north"] - (np.arange(N) + 0.5) * d[0]; lon = b["west"] + (np.arange(N) + 0.5) * d[1]
    fi = (lat - h["bounds"]["south"]) / h["dlat"] - 0.5; fj = (lon - h["bounds"]["west"]) / h["dlon"] - 0.5
    i0 = np.clip(np.floor(fi).astype(int), 0, h["rows"] - 2); j0 = np.clip(np.floor(fj).astype(int), 0, h["cols"] - 2)
    ti = np.clip(fi - i0, 0, 1)[:, None].astype(np.float32); tj = np.clip(fj - j0, 0, 1)[None, :].astype(np.float32)
    c = can["cover"].astype(np.float32)
    cover = (c[i0][:, j0] * (1 - ti) * (1 - tj) + c[i0][:, j0 + 1] * (1 - ti) * tj + c[i0 + 1][:, j0] * ti * (1 - tj) + c[i0 + 1][:, j0 + 1] * ti * tj)
    ni = np.clip(np.floor(fi + 0.5).astype(int), 0, h["rows"] - 1); nj = np.clip(np.floor(fj + 0.5).astype(int), 0, h["cols"] - 1)
    zero = (can["height"][ni][:, nj] == 0)
    return cover, zero, ni, nj


# ---- the bake ------------------------------------------------------------------------------------------------------
def bake(out, check=None, register=False):
    from PIL import Image, features as pil_features
    cache = _load("cache")
    world = json.load(open(os.path.join(out, "world.json")))
    t = world["terrain"]; b = {k: t[k] for k in ("south", "west", "north", "east")}
    log = lambda *a: print(*a, file=sys.stderr, flush=True)

    # 1. The photograph (default mosaic) at 2.5 m, and each flight alone at 10 m (which flight a pixel came from; the
    #    same ground seen by both where they overlap).
    img, records = fetch_grid(cache, b, N * FINE)
    log("fetched", len(records), "chunks,", sum(r["bytes"] for r in records), "bytes")
    HALF = N // 2
    single, single_records = {}, []
    for name, where in FLIGHTS.items():
        single[name], rec = fetch_grid(cache, b, HALF, where, tag=name.lower()); single_records += rec
    vintage = catalogue(cache, b)
    nir, red, grn, tex = band_features(img)
    nodata = (img.max(axis=2) == 0).reshape(N, FINE, N, FINE).all(axis=(1, 3))
    del img
    # Which flight the default mosaic shows: the single-flight raster (2 x 2 means of the product grid) that matches it.
    half = lambda x: x.reshape(HALF, 2, HALF, 2).mean(axis=(1, 3))
    dflt = np.stack([half(nir), half(red), half(grn)], axis=-1)
    err = {k: np.abs(single[k].astype(np.float32) - dflt).mean(axis=2) for k in FLIGHTS}
    has = {k: single[k].max(axis=2) > 0 for k in FLIGHTS}
    ct_half = has["CT"] & (~has["NY"] | (err["CT"] <= err["NY"]))
    ct = np.repeat(np.repeat(ct_half, 2, axis=0), 2, axis=1)
    mosaic_check = {"mean_abs_dn_where_called_CT": {k: round(float(err[k][ct_half & has[k]].mean()), 2) for k in FLIGHTS},
                    "mean_abs_dn_where_called_NY": {k: round(float(err[k][~ct_half & has[k]].mean()), 2) for k in FLIGHTS if (~ct_half & has[k]).any()},
                    "ct_share_of_pixels": round(float(ct.mean()), 4), "ct_exists_but_ny_shown_share": round(float((has["CT"] & ~ct_half).mean()), 4),
                    "no_data_share": round(float(nodata.mean()), 5)}
    log("mosaic", mosaic_check)

    f = feature_planes(nir, red, grn, tex)
    ndvi = f["ndvi"]

    # 2. Truth: crown discs of the lidar trees; the canopy grid on the pixels.
    trees = read_trees(os.path.join(out, world["objects"]["file"]))
    can = read_canopy(os.path.join(out, world["canopy"]["file"]))
    (r0, r1, c0, c1), cover, ever = crown_cover(trees, b)
    cover15, zero15, ni, nj = canopy_at_pixels(can, b)
    win = (slice(r0, r1), slice(c0, c1))
    d = (b["north"] - b["south"]) / N, (b["east"] - b["west"]) / N
    yy, xx = np.mgrid[r0:r1, c0:c1]
    block = ((yy * d[0] * M_NORTH // 1000) + (xx * d[1] * M_EAST // 1000)).astype(int) % 2      # 1 km checkerboard
    inner = np.zeros(cover.shape, bool); inner[3:-3, 3:-3] = True                             # crowns cut by the window's edge
    inner &= ~nodata[win]
    train, test = inner & (block == 0), inner & (block == 1)
    ctw = ct[win]
    log("window", (r0, r1, c0, c1), "crown cover", float(cover[inner].mean()), "CT share", float(ctw[inner].mean()))

    # 3. Tree-crown model per flight, on the photograph alone.
    fw = {k: v[win] for k, v in f.items()}
    Xw = design(fw, TREE_FEATURES, slice(None)).reshape(cover.shape + (len(TREE_FEATURES),))
    photo_models, logit_w = {}, np.zeros(cover.shape)
    for name, sel in (("NY", ~ctw), ("CT", ctw)):
        m = fit_logistic(Xw[train & sel], cover[train & sel].astype(np.float64))
        photo_models[name] = m
        logit_w[sel] = predict_logit(m, Xw[sel])
    p_photo_w = sigmoid(logit_w)
    truth = cover >= 0.5
    def report(p, mask):
        r = pr(p[mask] >= 0.5, truth[mask]); r["auc"] = auc(p[mask], truth[mask])
        r["mean_abs_error_vs_crown_fraction"] = round(float(np.abs(p[mask] - cover[mask]).mean()), 4)
        r["mean_predicted"], r["mean_crown_fraction"] = round(float(p[mask].mean()), 4), round(float(cover[mask].mean()), 4)
        return r
    val = {"definition": "a pixel is tree when at least half of it lies under measured crown discs; predicted tree when P >= 0.5; "
                         "fit on the even squares of a 1 km checkerboard over the lidar window, figures below on the odd squares (held out)",
           "photo_only": {"held_out": report(p_photo_w, test), "held_out_NY_flight": report(p_photo_w, test & ~ctw), "held_out_CT_flight": report(p_photo_w, test & ctw),
                          "fit_squares": report(p_photo_w, train)}}
    # Baseline for scale: NDVI alone, threshold chosen on the fit squares.
    ths = np.arange(0.0, 0.8, 0.01); nd = ndvi[win]
    best = max(ths, key=lambda th: pr(nd[train] >= th, truth[train])["f1"] or 0)
    val["ndvi_threshold_baseline"] = {"threshold": round(float(best), 2), "held_out": pr(nd[test] >= best, truth[test]), "auc": auc(nd[test], truth[test])}

    # 4. Fusion with the 15 m canopy grid.
    lim = lambda z: np.clip(z, -12, 12)
    Fw = np.stack([lim(logit_w), cover15[win].astype(np.float64), zero15[win].astype(np.float64)], axis=-1)
    fuse = fit_logistic(Fw[train], cover[train].astype(np.float64))
    p_fused_w = sigmoid(predict_logit(fuse, Fw.reshape(-1, 3))).reshape(cover.shape)
    val["fused_with_canopy_grid"] = {"held_out": report(p_fused_w, test), "held_out_NY_flight": report(p_fused_w, test & ~ctw), "held_out_CT_flight": report(p_fused_w, test & ctw),
                                     "note": "the canopy grid comes from the same lidar flights as the truth (coarser levels of the same point clouds): these figures are not an independent test of the grid"}
    val["canopy_grid_alone"] = {"held_out_cover15_ge_half": pr(cover15[win][test] >= 0.5, truth[test]), "auc": auc(cover15[win][test], truth[test])}
    lawn = test & (nd > 0.3) & (cover < 0.05)
    val["vegetated_non_tree"] = {"definition": "held-out pixels with NDVI over 0.3 and under 5 % crown (lawn, fairway, field, shrub)", "n": int(lawn.sum()),
                                 "called_tree_photo_only": round(float((p_photo_w[lawn] >= 0.5).mean()), 4), "called_tree_fused": round(float((p_fused_w[lawn] >= 0.5).mean()), 4),
                                 "mean_P_photo_only": round(float(p_photo_w[lawn].mean()), 4), "mean_P_fused": round(float(p_fused_w[lawn].mean()), 4)}
    log("tree", json.dumps(val, indent=1))

    # 5. Evergreen model per flight, on crown pixels.
    crown = cover >= 0.6
    frac = np.where(crown, ever / np.maximum(cover, 1e-6), 0)
    lab = crown & ((frac >= 0.5) | (frac <= 0.1)); isev = frac >= 0.5
    Ew = design(fw, EVER_FEATURES, slice(None)).reshape(cover.shape + (len(EVER_FEATURES),))
    ever_models, elogit_w = {}, np.zeros(cover.shape)
    for name, sel in (("NY", ~ctw), ("CT", ctw)):
        m = fit_logistic(Ew[train & lab & sel], isev[train & lab & sel].astype(np.float64))
        ever_models[name] = m; elogit_w[sel] = predict_logit(m, Ew[sel])
    p_ever_w = sigmoid(elogit_w)
    def ereport(mask):
        mask = mask & lab
        base = float(isev[mask].mean()) if mask.any() else 0.0
        th = np.quantile(p_ever_w[mask], 1 - base) if mask.any() and 0 < base < 1 else 0.5      # as many called evergreen as there are
        return {"n": int(mask.sum()), "evergreen_share": round(base, 4), "auc": auc(p_ever_w[mask], isev[mask]),
                "at_P_ge_0.5": pr(p_ever_w[mask] >= 0.5, isev[mask]), "at_prevalence_matched_threshold": {"threshold": round(float(th), 3), **pr(p_ever_w[mask] >= th, isev[mask])}}
    eval_ = {"definition": "pixels at least 60 % under crown; evergreen when at least half of that crown area belongs to trees flagged evergreen (leaf-off ground share under 12 %, bake/lidar.py), deciduous when at most 10 %",
             "held_out": ereport(test), "held_out_NY_flight": ereport(test & ~ctw), "held_out_CT_flight": ereport(test & ctw), "fit_squares": ereport(train)}
    ever_auc = eval_["held_out"]["auc"] or 0.5
    ever_skill = ever_auc >= MIN_EVERGREEN_AUC
    log("evergreen", json.dumps(eval_, indent=1))

    # 6. Apply to the region, in strips.
    p_photo = np.empty((N, N), np.float32); p_tree = np.empty((N, N), np.float32); p_ever = np.empty((N, N), np.float32)
    for a in range(0, N, 256):
        sl = slice(a, a + 256)
        fs = {k: v[sl] for k, v in f.items()}
        X = design(fs, TREE_FEATURES, slice(None)); E = design(fs, EVER_FEATURES, slice(None)); c = ct[sl].ravel()
        z = np.where(c, predict_logit(photo_models["CT"], X), predict_logit(photo_models["NY"], X))
        p_photo[sl] = sigmoid(z).reshape(-1, N)
        F = np.stack([lim(z), cover15[sl].ravel().astype(np.float64), zero15[sl].ravel().astype(np.float64)], axis=1)
        p_tree[sl] = sigmoid(predict_logit(fuse, F)).reshape(-1, N)
        e = np.where(c, predict_logit(ever_models["CT"], E), predict_logit(ever_models["NY"], E))
        p_ever[sl] = sigmoid(e).reshape(-1, N)
    p_photo[nodata] = 0; p_tree[nodata] = 0
    ever_constant = float(isev[lab & inner].mean())
    if not ever_skill:
        p_ever[:] = ever_constant

    # 7. Against the canopy grid over the whole region: mean photo-only likelihood per 15 m cell.
    h = can["h"]; cell = (ni[:, None] * h["cols"] + nj[None, :]).ravel(); ncell = h["rows"] * h["cols"]
    cnt = np.bincount(cell, minlength=ncell).astype(np.float64)
    cellmean = lambda v: (np.bincount(cell, weights=v.ravel().astype(np.float64), minlength=ncell) / np.maximum(cnt, 1)).reshape(h["rows"], h["cols"])
    cp, cc, cnd, cev = cellmean(p_photo), cellmean(ct.astype(np.float32)), cellmean(ndvi), cellmean(p_ever * (p_photo >= 0.5)) / np.maximum(cellmean((p_photo >= 0.5).astype(np.float32)), 1e-6)
    lat_c = h["bounds"]["south"] + (np.arange(h["rows"]) + 0.5) * h["dlat"]; lon_c = h["bounds"]["west"] + (np.arange(h["cols"]) + 0.5) * h["dlon"]
    wb = trees["bounds"]
    inbox = ((lat_c > wb["south"]) & (lat_c < wb["north"]))[:, None] & ((lon_c > wb["west"]) & (lon_c < wb["east"]))[None, :]
    seen = (cnt.reshape(h["rows"], h["cols"]) > 0)
    def canopy_report(mask):
        mask = mask & seen
        hz = can["height"][mask] > 0; cv = can["cover"][mask]; p = cp[mask]
        return {"cells": int(mask.sum()), "share_with_canopy": round(float(hz.mean()), 4), "mean_cover15": round(float(cv.mean()), 4), "mean_P": round(float(p.mean()), 4),
                "pearson_r_meanP_vs_cover": round(float(np.corrcoef(p, cv)[0, 1]), 4), "auc_meanP_vs_height_gt_0": auc(p, hz),
                "cell_meanP_ge_half_vs_cover_ge_4_sevenths": pr(p >= 0.5, cv >= 4 / 7 - 1e-6),
                "mean_P_by_cover_sevenths": [round(float(p[np.round(cv * 7) == k].mean()), 3) if (np.round(cv * 7) == k).any() else None for k in range(6)],
                "share_of_zero_height_cells_with_meanP_ge_half": round(float((p[~hz] >= 0.5).mean()), 4),
                "share_of_cover_5_sevenths_cells_with_meanP_lt_half": round(float((p[np.round(cv * 7) == 5] < 0.5).mean()), 4)}
    outside = {"definition": "photo-only tree likelihood averaged into the 15 m canopy cells, against the lidar canopy grid (top height over 0; cover in sevenths, at most 5/7); "
                             "the grid's zero cells include the 5 % with no lidar",
               "inside_lidar_window": canopy_report(inbox), "outside_lidar_window": canopy_report(~inbox),
               "outside_NY_flight": canopy_report(~inbox & (cc < 0.5)), "outside_CT_flight": canopy_report(~inbox & (cc >= 0.5))}
    log("canopy", json.dumps(outside, indent=1))
    dense = seen & (can["cover"] >= 4 / 7 - 1e-6) & (cp >= 0.5)
    ever_canopy = {"definition": "cells with cover of 4/7 or more and photo tree likelihood of 0.5 or more: does the cell's mean evergreen likelihood (over its tree pixels) pick out leaf-off ground share level 0 "
                                 "(the canopy grid's evergreen proxy: 42 % of such crowns are evergreen)?",
                   "auc_inside_window": auc(cev[dense & inbox], can["share"][dense & inbox] == 0), "auc_outside_window": auc(cev[dense & ~inbox], can["share"][dense & ~inbox] == 0),
                   "share_level_0_outside": round(float((can["share"][dense & ~inbox] == 0).mean()), 4)} if ever_skill else None
    eval_["against_canopy_grid"] = ever_canopy
    log("evergreen vs canopy", ever_canopy)

    # 8. The seam between the flights.
    edge = box(ct.astype(np.float32), 61)                    # 61 pixels: within about 150 to 200 m of the flight boundary
    band = (edge > 0.02) & (edge < 0.98) & ~nodata
    forest = band & (cover15 >= 4 / 7 - 1e-6); grass = band & zero15 & (ndvi > 0.3)
    side = lambda v, m: {"NY": round(float(v[m & ~ct].mean()), 4), "CT": round(float(v[m & ct].mean()), 4), "n_NY": int((m & ~ct).sum()), "n_CT": int((m & ct).sum())}
    both = has["NY"] & has["CT"]
    sn = {k: single[k].astype(np.float32) for k in FLIGHTS}
    nd_of = lambda a: (a[..., 0] - a[..., 1]) / np.maximum(a[..., 0] + a[..., 1], 1)
    hc = cover15.reshape(HALF, 2, HALF, 2).mean(axis=(1, 3)) >= 4 / 7 - 1e-6
    ov = both & hc
    A = np.stack([nd_of(sn["CT"])[ov], np.ones(int(ov.sum()))], axis=1); sol = np.linalg.lstsq(A, nd_of(sn["NY"])[ov], rcond=None)[0] if ov.sum() > 100 else [1, 0]
    seam = {"boundary": "the edge of the Connecticut 2023 mosaic (quarter-quad edges overhanging the state line), not the state line itself",
            "within_about_175_m_of_the_boundary": {"ndvi_over_dense_canopy": side(ndvi, forest), "ndvi_over_vegetated_open_ground": side(ndvi, grass),
                                                  "tree_likelihood_photo_only_over_dense_canopy": side(p_photo, forest), "tree_likelihood_fused_over_dense_canopy": side(p_tree, forest),
                                                  "tree_likelihood_photo_only_over_vegetated_open_ground": side(p_photo, grass), "nir_dn_over_dense_canopy": side(nir, forest), "red_dn_over_dense_canopy": side(red, forest)},
            "same_ground_seen_by_both_flights": {"pixels_10m": int(both.sum()), "dense_canopy_pixels": int(ov.sum()),
                                                 "mean_dn_NIR_R_G_over_dense_canopy": {k: [round(float(sn[k][..., c][ov].mean()), 2) for c in range(3)] for k in FLIGHTS},
                                                 "mean_ndvi_over_dense_canopy": {k: round(float(nd_of(sn[k])[ov].mean()), 4) for k in FLIGHTS},
                                                 "ndvi_NY_from_CT_least_squares": {"gain": round(float(sol[0]), 4), "offset": round(float(sol[1]), 4)}},
            "note": "channel R holds each flight's raw NDVI; the two are not matched. Channels G and B are calibrated per flight against the same lidar."}
    log("seam", json.dumps(seam, indent=1))

    # 9. No-lidar cells: where the photograph says forest and the grid says nothing.
    blind = round(float(((p_photo >= 0.5) & zero15).mean()), 4)

    # 10. Encode.
    def quant(v, step):
        q = np.round(np.clip(v, 0, 255) / step) * step
        return np.clip(q, 0, 255).astype(np.uint8)
    R = quant(255 * (np.clip(ndvi, NDVI_LO, NDVI_HI) - NDVI_LO) / (NDVI_HI - NDVI_LO), QUANT[0])
    R[nodata] = quant(np.array(255 * (0 - NDVI_LO) / (NDVI_HI - NDVI_LO)), QUANT[0])
    G = quant(255 * p_tree, QUANT[1]); B = quant(255 * p_ever, QUANT[2])
    rgb = np.ascontiguousarray(np.stack([R, G, B], axis=-1))
    buf = io.BytesIO(); Image.fromarray(rgb, "RGB").save(buf, "WEBP", lossless=True, quality=100, method=6, exact=True)
    webp = buf.getvalue()
    back = np.asarray(Image.open(io.BytesIO(webp)).convert("RGB"))
    if not np.array_equal(back, rgb): raise SystemExit("the WebP does not decode to the bytes written")
    sha = hashlib.sha256(webp).hexdigest(); name = f"vegmap-{sha[:12]}"
    src_bytes = sum(r["bytes"] for r in records + single_records)
    src_hash = hashlib.sha256(json.dumps(sorted(r["sha256"] for r in records + single_records)).encode()).hexdigest()
    manifest = {
        "format": 1, "file": name + ".webp", "sha256": sha, "bytes": len(webp), "bounds": b,
        "grid": {"cols": N, "rows": N, "pixel_deg": [d[1], d[0]], "pixel_m": [round(d[1] * M_EAST, 3), round(d[0] * M_NORTH, 3)],
                 "layout": "image row 0 is NORTH, column 0 west; pixel (r, c) is centred at lat = north - (r + 0.5) * pixel_deg[1], lon = west + (c + 0.5) * pixel_deg[0]; the same grid as the 4096 water mask"},
        "encoding": {"type": "webp", "lossless": True, "channels": "RGB, no alpha", "libwebp": pil_features.version("webp"), "quantisation_steps": list(QUANT)},
        "channels": {
            "r": {"name": "ndvi", "formula": "(NIR - Red) / (NIR + Red) on raw NAIP digital numbers (2 x 2 mean of the 2.5 m fetch)", "decode": "ndvi = byte / 255 * 1.2 - 0.2",
                  "encode": "byte = round(255 * (clamp(ndvi, -0.2, 1) + 0.2) / 1.2), then rounded to a multiple of 2", "scale": 1.2 / 255, "offset": NDVI_LO, "no_data_byte": int(R[nodata][0]) if nodata.any() else None},
            "g": {"name": "tree_crown_likelihood", "decode": "P = byte / 255", "meaning": "modelled share of the pixel under tree crown (photo model fused with the 15 m canopy grid); 'tree' at P >= 0.5",
                  "step": QUANT[1]},
            "b": {"name": "evergreen_likelihood_given_tree", "decode": "P = byte / 255", "step": QUANT[2], "has_skill": bool(ever_skill), "held_out_auc": ever_auc,
                  "constant": None if ever_skill else round(ever_constant, 4), "meaning": "probability that a crown pixel is evergreen; meaningless where G is low"}},
        "features": {"ndvi": "(NIR - R) / (NIR + R)", "vis": "(R + G) / 2 / 255", "nir": "NIR / 255", "tex": "ln(1 + mean over the pixel of the 3 x 3 standard deviation of (R + G) / 2 at 2.5 m)",
                     "tex5": "ln(1 + standard deviation of (R + G) / 2 over 5 x 5 pixels at 5 m)", "gr": "(G - R) / (G + R + 1)", "nir3": "3 x 3 mean of nir", "vis3": "3 x 3 mean of vis"},
        "tree_model": {"photo": {k: model_json(m, TREE_FEATURES) for k, m in photo_models.items()},
                       "fusion": {**model_json(fuse, ["logit(P_photo) clamped to +-12", "cover15 (bilinear, 0..5/7)", "top height of the nearest 15 m cell is 0"]),
                                  "pixels_photo_says_tree_grid_says_zero_share": blind,
                                  "caveat": "canopy cells with no lidar (5.2 % of cells) read zero like bare ground; trees there are suppressed"},
                       "validation": val, "against_canopy_grid": outside},
        "evergreen_model": {"models": {k: model_json(m, EVER_FEATURES) for k, m in ever_models.items()}, "validation": eval_, "min_auc_to_store": MIN_EVERGREEN_AUC,
                            "evergreen_share_of_crown_pixels": round(ever_constant, 4)},
        "truth": {"trees": {"file": world["objects"]["file"], "count": int(len(trees["lat"])), "evergreen": int(trees["evergreen"].sum()), "window": trees["bounds"],
                            "window_pixels": [r0, r1, c0, c1], "crown_cover_of_window": round(float(cover[inner].mean()), 4), "ct_flight_share_of_window": round(float(ctw[inner].mean()), 4),
                            "lidar": "NY_FEMAR2_Central_2018 (New York), CT_Statewide_C16 2016 (Connecticut): 0 to 7 years before the photographs"},
                  "canopy": {"file": world["canopy"]["file"], "covered_share": h.get("covered_share")}},
        "seam": seam, "mosaic": mosaic_check,
        "sources": {"product": "USDA NAIP (National Agriculture Imagery Program) orthoimagery, bands 4 (near infrared), 1 (red), 2 (green), raw 8-bit",
                    "service": SERVICE, "licence": "Public domain (U.S. Government work, USDA FPAC-BC)", "vintage": vintage,
                    "request": export_url(b, 0, 0, CHUNK, CHUNK, N * FINE), "requests": len(records) + len(single_records), "bytes": src_bytes, "inputs_sha256": src_hash,
                    "single_flight_rule": {k: {"mosaicMethod": "esriMosaicAttribute", "where": v} for k, v in FLIGHTS.items()},
                    "truth": "USGS 3DEP lidar through web/world objects (bake/lidar.py) and canopy (bake/wide.py); public domain"},
        "method": "bake/vegmap.py",
    }
    for old in os.listdir(out):
        if old.startswith("vegmap-") and old.split(".")[-1] in ("webp", "json"):
            os.remove(os.path.join(out, old))
    open(os.path.join(out, name + ".webp"), "wb").write(webp)
    text = json.dumps(manifest, indent=1, sort_keys=True).encode()
    open(os.path.join(out, name + ".json"), "wb").write(text)
    if register:
        world["vegmap"] = {"file": name + ".json", "image": name + ".webp", "sha256": sha, "bytes": len(webp), "bounds": b, "cols": N, "rows": N}
        world["sources"]["vegmap"] = {k: manifest["sources"][k] for k in ("product", "service", "licence", "vintage", "requests")}
        json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    if check:
        contact_sheet(check, ndvi, p_tree, p_ever, p_photo, (r0, r1, c0, c1))
    print(json.dumps({"file": name + ".webp", "manifest": name + ".json", "bytes": len(webp), "download_bytes": src_bytes}))
    return manifest


RUNTIME_STEP = 16         # CHOSEN: crown likelihood in 17 levels is all placement uses (it picks the best of 4 spots)
RUNTIME_NDVI_STEP = 8     # CHOSEN: NDVI in 32 levels (0.038 NDVI a step): grass density and vigour near the camera


def runtime(out, manifest_name):
    """The renderer's copy: channel G only (tree-crown likelihood), requantised to RUNTIME_STEP, a greyscale lossless
    WebP. The full RGB product (NDVI, evergreen) is 20 MB and stays out of git; its manifest (committed) names its
    sha256 and this script rebuilds it. Writes <out>/vegcrown-<sha12>.webp and records it in the manifest as `runtime`."""
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    mpath = os.path.join(out, manifest_name); manifest = json.load(open(mpath))
    full = os.path.join(out, manifest["file"])
    if hashlib.sha256(open(full, "rb").read()).hexdigest() != manifest["sha256"]: raise SystemExit(f"{full}: sha256 differs from the manifest")
    g = np.asarray(Image.open(full).convert("RGB"))[:, :, 1]
    q = (np.round(g / RUNTIME_STEP) * RUNTIME_STEP).clip(0, 255).astype(np.uint8)
    buf = io.BytesIO(); Image.fromarray(q, "L").save(buf, "WEBP", lossless=True, quality=100, method=6, exact=True)
    webp = buf.getvalue()
    if not np.array_equal(np.asarray(Image.open(io.BytesIO(webp)).convert("RGB"))[:, :, 0], q): raise SystemExit("runtime WebP does not decode to the bytes written")
    sha = hashlib.sha256(webp).hexdigest(); name = f"vegcrown-{sha[:12]}.webp"
    for old in os.listdir(out):
        if old.startswith("vegcrown-") and old.endswith(".webp"): os.remove(os.path.join(out, old))
    open(os.path.join(out, name), "wb").write(webp)
    manifest["runtime"] = {"file": name, "sha256": sha, "bytes": len(webp), "from": manifest["file"], "channel": "g (tree_crown_likelihood)",
                           "step": RUNTIME_STEP, "encoding": "greyscale lossless WebP (decodes as R = G = B), image row 0 NORTH, same grid",
                           "command": f"python3 -I bake/vegmap.py --runtime {manifest_name}"}
    # NDVI (channel R) the same way: where the ground is green and not crown, grass grows (veg/grass.js).
    r = np.asarray(Image.open(full).convert("RGB"))[:, :, 0]
    qn = (np.round(r / RUNTIME_NDVI_STEP) * RUNTIME_NDVI_STEP).clip(0, 255).astype(np.uint8)
    buf = io.BytesIO(); Image.fromarray(qn, "L").save(buf, "WEBP", lossless=True, quality=100, method=6, exact=True)
    wn = buf.getvalue(); shn = hashlib.sha256(wn).hexdigest(); nn = f"vegndvi-{shn[:12]}.webp"
    for old in os.listdir(out):
        if old.startswith("vegndvi-") and old.endswith(".webp"): os.remove(os.path.join(out, old))
    open(os.path.join(out, nn), "wb").write(wn)
    manifest["runtime_ndvi"] = {"file": nn, "sha256": shn, "bytes": len(wn), "from": manifest["file"], "channel": "r (ndvi)", "step": RUNTIME_NDVI_STEP,
                                "decode": "ndvi = byte / 255 * 1.2 - 0.2", "encoding": "greyscale lossless WebP, image row 0 NORTH, same grid"}
    open(mpath, "wb").write(json.dumps(manifest, indent=1, sort_keys=True).encode())
    print(json.dumps(manifest["runtime"]))


def contact_sheet(path, ndvi, p_tree, p_ever, p_photo, window):
    """NDVI, tree likelihood (fused), evergreen likelihood (shown on tree pixels only), photo-only tree likelihood: the
    region, north up, each 1024 px; the lidar window is outlined."""
    from PIL import Image, ImageDraw
    k = N // 1024
    small = lambda v: v.reshape(1024, k, 1024, k).mean(axis=(1, 3))
    panes = [("NDVI  (-0.2 black .. 1 white)", (small(ndvi) - NDVI_LO) / (NDVI_HI - NDVI_LO)), ("tree likelihood (fused, channel G)", small(p_tree)),
             ("evergreen likelihood x tree (channel B where G >= 0.5)", small(p_ever * (p_tree >= 0.5)) * 2), ("tree likelihood, photo only", small(p_photo))]
    sheet = Image.new("L", (2 * 1024 + 6, 2 * 1024 + 6), 128)
    for i, (title, v) in enumerate(panes):
        im = Image.fromarray(np.clip(v * 255, 0, 255).astype(np.uint8), "L"); dr = ImageDraw.Draw(im)
        r0, r1, c0, c1 = [x // k for x in window]
        dr.rectangle([c0, r0, c1, r1], outline=255)
        dr.rectangle([4, 4, 12 + 7 * len(title), 20], fill=0); dr.text((8, 6), title, fill=255)
        sheet.paste(im, ((i % 2) * 1030, (i // 2) * 1030))
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    for q in (80, 70, 60, 50, 40):
        sheet.save(path, "JPEG", quality=q)
        if os.path.getsize(path) < 1_000_000: break


if __name__ == "__main__":
    args = sys.argv[1:]
    if "--runtime" in args:
        i = args.index("--runtime"); rest = [a for k, a in enumerate(args) if k not in (i, i + 1)]
        runtime(os.path.abspath(rest[0]) if rest else os.path.join(os.path.dirname(HERE), "web", "world"), args[i + 1]); sys.exit(0)
    check = None
    if "--check" in args:
        i = args.index("--check"); check = args[i + 1]; del args[i:i + 2]
    register = "--register" in args
    args = [a for a in args if a != "--register"]
    bake(os.path.abspath(args[0]) if args else os.path.join(os.path.dirname(HERE), "web", "world"), check, register)
