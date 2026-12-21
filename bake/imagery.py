"""Aerial imagery for the ground: USDA NAIP orthophotos as a pyramid of small WebP tiles.

Source: USDA Farm Production and Conservation Business Center NAIP (National Agriculture Imagery Program), served by
USGS The National Map's `USGSNAIPImagery` ImageServer (`exportImage`, resampled by the server into a geographic grid).
Public domain. Over this tile the service mosaics New York NAIP 2019 (0.6 m, flown 9 and 11 August 2019) and
Connecticut NAIP 2023 (0.3 m, flown 5-6 July and 1 September 2023); the bake records what the catalogue says.

The pyramid is addressed in the terrain tile's own latitude and longitude grid: level k has 2^k x 2^k tiles over
the tile's extent (south..north, west..east, node centre to node centre), tile (k, x, y) counting x east and y north
from the south-west corner. Each tile image is 256 x 256 pixels: 240 cover the tile and an 8-pixel gutter of the
neighbouring ground surrounds them, so bilinear filtering and the first three mip levels never see another tile's
edge (8 / 2^3 = 1 pixel). Pixel size at level k is 0.25 / (240 x 2^k) degrees: 7.2 m north-south x 5.5 m east-west
at level 4, 0.90 x 0.68 m at level 7.

Levels 0 to 4 cover the whole tile. Levels 5, 6 and 7 cover the ground near the airport (see `wanted`). Levels 5 to 7
are cut from rasters the server resamples to each level's grid (bilinear, from its overviews); levels 3 to 0 are 2 x 2
box averages of the level above, in linear light.

Colour: the tiles keep the photograph's sRGB values except one documented correction, applied before tiling: the
Connecticut 2023 mosaic is matched to the New York 2019 one (per-channel mean and standard deviation in linear light
over each state's part of the level-4 raster), because the two flights were processed differently and would otherwise
meet in a visible line along the state border. Lighting corrections (albedo scale, shadow lift) happen in the shader,
from constants recorded here in the manifest.

Output: <out>/imagery-<sha12>/<k>-<x>-<y>.webp and an index <out>/imagery-<sha12>.json listing every tile with the
first 16 hex digits of its SHA-256. WebP, lossy, quality 80, method 6, no metadata: libwebp is deterministic for a
given version and settings, so a rebake from the cached rasters reproduces the bytes (the libwebp version is recorded).
"""
import hashlib, importlib.util, io, json, math, os, sys, urllib.error, urllib.parse, urllib.request
import numpy as np

SERVICE = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer"
TILE, GUTTER = 256, 8
CONTENT = TILE - 2 * GUTTER
CHUNK = 8                        # tiles per side in one server request: 8 x 240 + 16 = 1936 pixels (larger ones time out)
WEBP = {"quality": 80, "method": 6}
LEVELS = 9

def srgb_to_linear(c):
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)

def linear_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.round(255 * np.where(c <= 0.0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - 0.055)).astype(np.uint8)

def metres_per_degree(lat):
    return 110950.0, 111320.0 * math.cos(math.radians(lat))

def wanted(k, x, y, bounds, airport, runways, finals=(("16", "34"),)):
    """Is tile (k, x, y) baked? Whole tile at levels 0-4; near the airport above that (distances CHOSEN to fit the
    download budget): level 5 within 8 km of the airport reference point (Kensico Reservoir and Rye Lake included), level 6 within 3 km or along the
    runway 16 final approach (5 km out, 800 m either side), level 7 within 1 km of a runway's centreline or along
    that final (3.5 km out, 450 m either side)."""
    if k <= 4:
        return True
    n = 2 ** k
    south, west, north, east = bounds["south"], bounds["west"], bounds["north"], bounds["east"]
    lat0, lon0 = airport["lat"], airport["lon"]
    mlat, mlon = metres_per_degree(lat0)
    # The tile's nearest point to each feature, in metres from the airport reference point.
    la0, la1 = south + (north - south) * y / n, south + (north - south) * (y + 1) / n
    lo0, lo1 = west + (east - west) * x / n, west + (east - west) * (x + 1) / n
    box = ((la0 - lat0) * mlat, (la1 - lat0) * mlat, (lo0 - lon0) * mlon, (lo1 - lon0) * mlon)
    def dist_point(pn, pe):
        dn = max(box[0] - pn, 0, pn - box[1]); de = max(box[2] - pe, 0, pe - box[3])
        return math.hypot(dn, de)
    def dist_segment(a, b):
        # Sampled along the segment every 50 m: enough at these tile sizes (>= 160 m).
        L = math.hypot(b[0] - a[0], b[1] - a[1]); steps = max(1, int(L / 50))
        return min(dist_point(a[0] + (b[0] - a[0]) * t / steps, a[1] + (b[1] - a[1]) * t / steps) for t in range(steps + 1))
    ends = {e["id"]: ((e["lat"] - lat0) * mlat, (e["lon"] - lon0) * mlon) for r in runways for e in r["ends"]}
    # The finals photographed finely: (landing end, far end) pairs; Westchester's runway 16 by default (as before), every
    # end of a region baked by bake/region.py.
    def final_of(end, other):
        t, o = ends[end], ends[other]
        L = math.hypot(o[0] - t[0], o[1] - t[1]); u = ((t[0] - o[0]) / L, (t[1] - o[1]) / L)
        return t, lambda d: (t[0] + u[0] * d, t[1] + u[1] * d)
    fins = [final_of(a, b) for a, b in finals]
    if k == 5:
        return dist_point(0, 0) < 8000
    if k == 6:
        return dist_point(0, 0) < 3000 or any(dist_segment(t, final(5000)) < 800 for t, final in fins)
    segs = [(ends[r["ends"][0]["id"]], ends[r["ends"][1]["id"]]) for r in runways]
    if k == 7:
        return any(dist_segment(a, b) < 1000 for a, b in segs) or any(dist_segment(t, final(3500)) < 450 for t, final in fins)
    if k == 8:
        # Slice 8: the runways and their verges at the photo's own resolution (NY 0.6 m), within 110 m of each
        # centreline and 150 m past each end: what the eye sees in the flare and the roll-out.
        def extended(a, b):
            L = math.hypot(b[0] - a[0], b[1] - a[1]); u = ((b[0] - a[0]) / L, (b[1] - a[1]) / L)
            return (a[0] - u[0] * 150, a[1] - u[1] * 150), (b[0] + u[0] * 150, b[1] + u[1] * 150)
        return any(dist_segment(*extended(a, b)) < 110 for a, b in segs)
    return False

def wanted_region(k, x, y, bounds, focus):
    """A region with no airport (an observer's region, world.json "region"): the whole tile to level 4, level 5 within
    6 km of the region's focus (the default eye) and level 6 within 2.5 km (CHOSEN for the download budget: what an eye
    at the focus sees close enough to resolve)."""
    if k <= 4: return True
    n = 2 ** k
    mlat, mlon = metres_per_degree(focus["lat"])
    la0 = bounds["south"] + (bounds["north"] - bounds["south"]) * y / n; la1 = bounds["south"] + (bounds["north"] - bounds["south"]) * (y + 1) / n
    lo0 = bounds["west"] + (bounds["east"] - bounds["west"]) * x / n; lo1 = bounds["west"] + (bounds["east"] - bounds["west"]) * (x + 1) / n
    dn = max((la0 - focus["lat"]) * mlat, 0, (focus["lat"] - la1) * mlat); de = max((lo0 - focus["lon"]) * mlon, 0, (focus["lon"] - lo1) * mlon)
    d = math.hypot(dn, de)
    return (k == 5 and d < 6000) or (k == 6 and d < 2500)

def level_grid(k, bounds):
    """Degrees per pixel at level k (latitude, longitude): the tile's extent over 240 x 2^k."""
    n = CONTENT * 2 ** k
    return (bounds["north"] - bounds["south"]) / n, (bounds["east"] - bounds["west"]) / n

def fetch_region(cache, k, x0, y0, nx, ny, bounds, extra="", urls=None):
    """fetch_raster for any number of tiles, assembled from requests of at most CHUNK x CHUNK tiles."""
    out = np.zeros((ny * CONTENT + 2 * GUTTER, nx * CONTENT + 2 * GUTTER, 3), np.uint8)
    for cy in range(y0, y0 + ny, CHUNK):
        for cx in range(x0, x0 + nx, CHUNK):
            cn, cm = min(CHUNK, x0 + nx - cx), min(CHUNK, y0 + ny - cy)
            part, u = fetch_raster(cache, k, cx, cy, cn, cm, bounds, extra)
            if urls is not None: urls.append(u)
            r0, c0 = (y0 + ny - (cy + cm)) * CONTENT, (cx - x0) * CONTENT
            out[r0:r0 + part.shape[0], c0:c0 + part.shape[1]] = part
    return out

def fetch_raster(cache, k, x0, y0, nx, ny, bounds, extra=""):
    """The level-k raster covering tiles x0..x0+nx-1, y0..y0+ny-1 with their gutters, as uint8 (rows north first, RGB).
    Cached by request URL."""
    dlat, dlon = level_grid(k, bounds)
    w, h = nx * CONTENT + 2 * GUTTER, ny * CONTENT + 2 * GUTTER
    west = bounds["west"] + (x0 * CONTENT - GUTTER) * dlon
    south = bounds["south"] + (y0 * CONTENT - GUTTER) * dlat
    bbox = f"{west:.10f},{south:.10f},{west + w * dlon:.10f},{south + h * dlat:.10f}"
    q = {"bbox": bbox, "bboxSR": 4326, "imageSR": 4326, "size": f"{w},{h}", "format": "tiff", "pixelType": "U8",
         "bandIds": "0,1,2", "interpolation": "RSP_BilinearInterpolation", "noData": "", "f": "image"}
    url = SERVICE + "/exportImage?" + urllib.parse.urlencode(q) + extra
    name = "naip-" + hashlib.sha256(url.encode()).hexdigest()[:16] + ".tif"
    path = os.path.join(cache, name)
    if not os.path.exists(path):
        print("fetching", k, x0, y0, nx, ny, file=sys.stderr, flush=True)
        import time
        for attempt in range(6):            # the service answers 502/503 under load now and then: retry with backoff
            try:
                with urllib.request.urlopen(url, timeout=600) as r:
                    data = r.read()
                break
            except urllib.error.HTTPError as e:
                if e.code < 500 or attempt == 5: raise
                time.sleep(5 * (attempt + 1))
        if not data.startswith((b"II*\0", b"MM\0*")):
            raise SystemExit(f"NAIP service did not return a TIFF for {url}: {data[:300]!r}")
        open(path + ".part", "wb").write(data); os.replace(path + ".part", path)
    import rasterio
    with rasterio.open(path) as src:
        arr = src.read()
    if arr.shape != (3, h, w):
        raise SystemExit(f"unexpected raster shape {arr.shape} for {name}, wanted {(3, h, w)}")
    return np.transpose(arr, (1, 2, 0)), url

def catalogue(bounds):
    """The NAIP images the service mosaics over the tile: state, year, resolution and acquisition dates."""
    q = {"where": "Category=1", "geometry": f"{bounds['west']},{bounds['south']},{bounds['east']},{bounds['north']}",
         "geometryType": "esriGeometryEnvelope", "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
         "outFields": "State,Year,acquisition_date,resolution_value,agency", "returnGeometry": "false", "f": "json"}
    with urllib.request.urlopen(SERVICE + "/query?" + urllib.parse.urlencode(q), timeout=120) as r:
        feats = json.load(r)["features"]
    import datetime
    out = {}
    for f in feats:
        a = f["attributes"]
        e = out.setdefault(f"{a['State']} {a['Year']}", {"state": a["State"], "year": a["Year"], "resolution_m": a["resolution_value"], "agency": a["agency"], "images": 0, "dates": set()})
        e["images"] += 1
        if a["acquisition_date"]:
            e["dates"].add(datetime.datetime.fromtimestamp(a["acquisition_date"] / 1000, datetime.timezone.utc).date().isoformat())
    return [{**e, "dates": sorted(e["dates"])} for _, e in sorted(out.items())]

def ct_mask(cache, k, x0, y0, nx, ny, bounds):
    """Pixels the Connecticut 2023 mosaic covers: the same request restricted to it (zero elsewhere)."""
    rule = json.dumps({"mosaicMethod": "esriMosaicAttribute", "where": "Year=2023 AND State='CT'"}, separators=(",", ":"))
    arr = fetch_region(cache, k, x0, y0, nx, ny, bounds, extra="&mosaicRule=" + urllib.parse.quote(rule))
    return arr.max(axis=2) > 0

def match_stats(lin, mask_src, mask_ref):
    """Per-channel gain and offset (linear light) taking mask_src's mean and standard deviation to mask_ref's."""
    g, o = [], []
    for c in range(3):
        s, r = lin[..., c][mask_src], lin[..., c][mask_ref]
        gain = r.std() / max(s.std(), 1e-6)
        g.append(float(gain)); o.append(float(r.mean() - gain * s.mean()))
    return g, o

def downsample(raster):
    """Level k-1 from level k over the whole extent: 2 x 2 means in linear light, aligned so the gutters line up."""
    lin = srgb_to_linear(raster.astype(np.float64))
    p = np.pad(lin, ((GUTTER, GUTTER), (GUTTER, GUTTER), (0, 0)), mode="edge")
    # Pixel c' of level k-1 is centred between pixels 2c' - 8 and 2c' - 7 of level k (the module header).
    h2, w2 = (raster.shape[0] - 2 * GUTTER) // 2 + 2 * GUTTER, (raster.shape[1] - 2 * GUTTER) // 2 + 2 * GUTTER
    a = p[0:2 * h2:2, 0:2 * w2:2] + p[1:2 * h2:2, 0:2 * w2:2] + p[0:2 * h2:2, 1:2 * w2:2] + p[1:2 * h2:2, 1:2 * w2:2]
    return linear_to_srgb(a / 4)

def pavement_mask(product, runways, k, x0, y0, nx, ny, bounds):
    """Pixels of a level-k region (as fetch_region returns it) on the FAA AIS taxiway, apron and stopway polygons of the
    airport product (bake/airport.py), and not within 3 m of a NASR runway (the runways keep their photographed paint:
    bake/registration.py measures it)."""
    from skimage.draw import polygon as fill
    dlat, dlon = level_grid(k, bounds)
    h, w = ny * CONTENT + 2 * GUTTER, nx * CONTENT + 2 * GUTTER
    west = bounds["west"] + (x0 * CONTENT - GUTTER) * dlon
    north = bounds["south"] + ((y0 + ny) * CONTENT + GUTTER) * dlat
    o, q = product["origin"], product["unit_deg"]
    mask = np.zeros((h, w), bool)
    for p in product["pavements"]:
        if p["kind"] == "runway": continue
        part = np.zeros((h, w), bool)
        for ring in p["rings"]:
            lon = o["lon"] + np.array(ring[0::2]) * q; lat = o["lat"] + np.array(ring[1::2]) * q
            rr, cc = fill((north - lat) / dlat - 0.5, (lon - west) / dlon - 0.5, (h, w))
            part[rr, cc] ^= True
        mask |= part
    for b in product.get("buildings", []):   # never smear a roof the apron polygon happens to include
        for ring in b["rings"][:1]:
            lon = o["lon"] + np.array(ring[0::2]) * q; lat = o["lat"] + np.array(ring[1::2]) * q
            rr, cc = fill((north - lat) / dlat - 0.5, (lon - west) / dlon - 0.5, (h, w))
            mask[rr, cc] = False
    kind = np.zeros((h, w), np.uint8)        # 1 taxiway, 2 apron or stopway
    for p in product["pavements"]:
        if p["kind"] == "runway": continue
        for ring in p["rings"][:1]:
            lon = o["lon"] + np.array(ring[0::2]) * q; lat = o["lat"] + np.array(ring[1::2]) * q
            rr, cc = fill((north - lat) / dlat - 0.5, (lon - west) / dlon - 0.5, (h, w))
            kind[rr, cc] = 1 if p["kind"] == "taxiway" else 2
    rows = (north - (np.arange(h) + 0.5) * dlat); cols = (west + (np.arange(w) + 0.5) * dlon)
    LA, LO = np.meshgrid(rows, cols, indexing="ij")
    for r in runways:
        (la0, lo0), (la1, lo1) = [(e["lat"], e["lon"]) for e in r["ends"]]
        mlat, mlon = 110950.0, 111320.0 * math.cos(math.radians(la0))
        ax, ay = (lo1 - lo0) * mlon, (la1 - la0) * mlat; L = math.hypot(ax, ay); ux, uy = ax / L, ay / L
        px, py = (LO - lo0) * mlon, (LA - la0) * mlat
        s_, c_ = px * ux + py * uy, np.abs(-px * uy + py * ux)
        mask &= ~((s_ > -3) & (s_ < L + 3) & (c_ < r["width_ft"] * 0.3048 / 2 + 3))
    return mask, kind

def clean_pavement(raster, k, x0, y0, nx, ny, bounds, product, runways):
    """Take parked aircraft and vehicles off the taxiways and aprons, and the photographed yellow taxiway lines off the
    taxiways (the scene paints its own, layers/airport.js), by inpainting (Telea 2004, cv2.inpaint). Objects: connected
    pixels more than 24 grey levels from the pavement's median over about 20 m, at least 4 m2, and not paint (thinner
    than 1.5 m and under 40 m2, or yellow). Apron paint stays: it is real and the scene has no other source for it.
    Returns the cleaned raster and the fraction of pavement pixels changed."""
    import cv2
    mask, kind = pavement_mask(product, runways, k, x0, y0, nx, ny, bounds)
    if not mask.any(): return raster, 0.0
    px = level_grid(k, bounds)[0] * 110950
    lum = (raster.astype(np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)).astype(np.uint8)
    ks = max(3, int(20 / px) | 1)
    bg = cv2.medianBlur(lum, min(ks, 255)).astype(np.float32)
    f = raster.astype(np.float32)
    yl = (f[..., 0] + f[..., 1] - 2 * f[..., 2]) / (f.sum(axis=-1) + 30)
    yellow = (yl > 0.08) & (yl - cv2.GaussianBlur(yl, (0, 0), max(1.0, 4 / px)) > 0.05)
    cand = ((np.abs(lum.astype(np.float32) - bg) > 24) & mask & ~yellow).astype(np.uint8)
    nlab, lab, stats, _ = cv2.connectedComponentsWithStats(cand, connectivity=8)
    keep = np.zeros(nlab, bool)
    for i in range(1, nlab):
        x, y, w, h, area = stats[i]
        a_m2 = area * px * px
        keep[i] = a_m2 >= 4 and (min(w, h) * px >= 1.5 or a_m2 >= 40)
    objects = keep[lab] & (cand > 0)
    objects = cv2.dilate(objects.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=max(1, int(round(1.5 / px)))) > 0
    lines = cv2.dilate((yellow & (kind == 1) & mask).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    todo = ((objects | lines) & cv2.dilate(mask.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)).astype(np.uint8)
    if not todo.any(): return raster, 0.0
    out = cv2.inpaint(np.ascontiguousarray(raster), todo, max(3, int(3 / px)), cv2.INPAINT_TELEA)
    return out, float(todo[mask].mean())

def encode(img):
    from PIL import Image
    buf = io.BytesIO()
    Image.fromarray(img, "RGB").save(buf, "WEBP", quality=WEBP["quality"], method=WEBP["method"], exact=False)
    return buf.getvalue()

def bake(out, inputs, world):
    from PIL import features
    cache = os.path.join(inputs, "naip"); os.makedirs(cache, exist_ok=True)
    t = world["terrain"]
    bounds = {"south": t["south"], "west": t["west"], "north": t["north"], "east": t["east"]}
    region = world.get("region")
    airport = None if region else world["airports"][0]; runways = None if region else airport["runways"]
    # Options of a region baked by bake/region.py (absent for Westchester and New York, whose bakes are unchanged):
    # whether to match a Connecticut mosaic to New York's, and which finals to photograph finely.
    opts = world.get("imagery_options", {})
    ct_match = not region and opts.get("colour_match", True)
    finals = tuple(tuple(p) for p in opts.get("finals", [("16", "34")]))
    tiles, urls = {}, []
    # Level 4 over the whole tile (16 x 240 + 16 = 3856 pixels, in four requests), with the CT colour match.
    r4 = fetch_region(cache, 4, 0, 0, 16, 16, bounds, urls=urls)
    # A region without Connecticut in it (New York City) has no colour match to make.
    ct4 = ct_mask(cache, 4, 0, 0, 16, 16, bounds) if ct_match else np.zeros(r4.shape[:2], bool)
    lin4 = srgb_to_linear(r4.astype(np.float64))
    # Compare like with like: each state's land (not NLCD open water) within about 3 km of the border.
    from scipy.ndimage import distance_transform_edt
    land = r4.max(axis=2) > 0
    lc = world.get("landcover")
    if lc:
        import struct, zlib
        data = open(os.path.join(out, lc["file"]), "rb").read()
        rows, cols = struct.unpack_from("<II", data, 8)
        classes = np.frombuffer(zlib.decompress(data[44:]), np.uint8).reshape(rows, cols)
        dlat, dlon = level_grid(4, bounds)
        rr = np.clip(np.round(((r4.shape[0] - GUTTER - 0.5 - np.arange(r4.shape[0])) * dlat) / (dlat * CONTENT * 16 / (rows - 1))), 0, rows - 1).astype(int)
        cc = np.clip(np.round(((np.arange(r4.shape[1]) - GUTTER + 0.5) * dlon) / (dlon * CONTENT * 16 / (cols - 1))), 0, cols - 1).astype(int)
        land &= classes[rr[:, None], cc[None, :]] != 11
    near = 450                                   # level-4 pixels (5.5 to 7.2 m): about 3 km
    gain, offset = match_stats(lin4, ct4 & land & (distance_transform_edt(ct4) < near), ~ct4 & land & (distance_transform_edt(~ct4) < near)) if ct_match else ([1.0] * 3, [0.0] * 3)
    def corrected(raster, ct):
        lin = srgb_to_linear(raster.astype(np.float64))
        fixed = lin * np.array(gain) + np.array(offset)
        return np.where(ct[..., None], linear_to_srgb(fixed), raster)
    r4 = corrected(r4, ct4)
    rasters = {4: r4}
    for k in (3, 2, 1, 0):
        rasters[k] = downsample(rasters[k + 1])
    for k in range(0, 5):
        n = 2 ** k
        for y in range(n):
            for x in range(n):
                tiles[(k, x, y)] = tile_of(rasters[k], x, y, n)
    # Levels 5 to 7: only the tiles wanted, fetched in chunks of up to 15 x 15 tiles. With the airport's surfaces baked
    # (bake/airport.py), parked aircraft, vehicles and the yellow taxiway lines are taken off its pavement.
    product = json.load(open(os.path.join(out, world["airport_surfaces"]["file"]))) if world.get("airport_surfaces") else None
    cleaned = {}
    for k in (5, 6, 7, 8):
        n = 2 ** k
        want = {(x, y) for y in range(n) for x in range(n) if (wanted_region(k, x, y, bounds, region["focus"]) if region else wanted(k, x, y, bounds, airport, runways, finals))}
        for cy in range(0, n, CHUNK):
            for cx in range(0, n, CHUNK):
                inside = [(x, y) for (x, y) in want if cx <= x < cx + CHUNK and cy <= y < cy + CHUNK]
                if not inside:
                    continue
                x0, x1 = min(x for x, _ in inside), max(x for x, _ in inside)
                y0, y1 = min(y for _, y in inside), max(y for _, y in inside)
                r = fetch_region(cache, k, x0, y0, x1 - x0 + 1, y1 - y0 + 1, bounds, urls=urls)
                if ct_match:
                    ct = ct_mask(cache, k, x0, y0, x1 - x0 + 1, y1 - y0 + 1, bounds)
                    r = corrected(r, ct)
                if product is not None:
                    r, frac = clean_pavement(r, k, x0, y0, x1 - x0 + 1, y1 - y0 + 1, bounds, product, runways)
                    cleaned[str(k)] = round(max(cleaned.get(str(k), 0.0), frac), 4)
                for (x, y) in inside:
                    tiles[(k, x, y)] = tile_of(r, x - x0, y - y0, y1 - y0 + 1)
    # Encode, hash, write.
    encoded = {key: encode(img) for key, img in sorted(tiles.items())}
    index = [[k, x, y, hashlib.sha256(b).hexdigest()[:16], len(b)] for (k, x, y), b in sorted(encoded.items())]
    total = sum(len(b) for b in encoded.values())
    lum = float(np.mean(srgb_to_linear(rasters[4][GUTTER:-GUTTER, GUTTER:-GUTTER].astype(np.float64)) @ np.array([0.2126, 0.7152, 0.0722])))
    body = {"format": 1, "tile": TILE, "gutter": GUTTER, "levels": LEVELS, "bounds": bounds, "encoding": {"type": "webp", **WEBP, "libwebp": features.version("webp")},
            "addressing": "level k: 2^k x 2^k tiles over bounds, x east and y north from the south-west corner; 240 px cover a tile, 8 px gutter",
            "mean_linear_luminance": round(lum, 5), "pavement_cleaned": {"source": world["airport_surfaces"]["file"], "largest_fraction_by_level": cleaned} if product is not None else None, "ct_match": {"gain": [round(g, 5) for g in gain], "offset": [round(o, 6) for o in offset]},
            "tiles": index}
    text = json.dumps(body, separators=(",", ":"), sort_keys=True).encode()
    sha = hashlib.sha256(text).hexdigest()
    name = f"imagery-{sha[:12]}"
    for old in os.listdir(out):
        if old.startswith("imagery-"):
            p = os.path.join(out, old)
            if os.path.isdir(p):
                for f in os.listdir(p): os.remove(os.path.join(p, f))
                os.rmdir(p)
            else:
                os.remove(p)
    os.makedirs(os.path.join(out, name))
    for (k, x, y), b in encoded.items():
        open(os.path.join(out, name, f"{k}-{x}-{y}.webp"), "wb").write(b)
    open(os.path.join(out, name + ".json"), "wb").write(text)
    per_level = {}
    for k, x, y, _, size in index:
        e = per_level.setdefault(str(k), {"tiles": 0, "bytes": 0}); e["tiles"] += 1; e["bytes"] += size
    entry = {"file": name + ".json", "dir": name, "sha256": sha, "bytes": len(text), "tiles": len(index), "tile_bytes": total,
             "levels": per_level, "bounds": bounds,
             "pixel_m": {str(k): [round(level_grid(k, bounds)[0] * 110950, 2), round(level_grid(k, bounds)[1] * metres_per_degree(region["focus"]["lat"] if region else 41.07)[1], 2)] for k in range(LEVELS)}}
    # Metadata and raster requests are separate upstream endpoints. Keep a
    # completed mosaic if the catalogue times out, leaving acquisition unknown.
    try:
        vintage = catalogue(bounds)
    except (urllib.error.URLError, TimeoutError) as e:
        print(f"NAIP catalogue unavailable: {e}", flush=True)
        vintage = None
    source = {"product": "USDA NAIP (National Agriculture Imagery Program) orthoimagery, natural colour bands 1-3",
              "service": SERVICE, "requests": len(urls), "licence": "Public domain (U.S. Government work, USDA FPAC-BC)",
              "vintage": vintage, "season": "leaf-on summer (July to September); the simulator's date may be any season" if vintage else None,
              "note": "Connecticut 2023 colour-matched to New York 2019 (gain and offset per channel in linear light, recorded in the index)" if ct_match else "no colour match (one state's flights only, or the region has no Connecticut part)"}
    return entry, source

def tile_of(raster, x, y, ny):
    """Tile (x, y) of a raster whose tile rows count north from its own south edge (raster rows run north first)."""
    r0 = (ny - 1 - y) * CONTENT
    c0 = x * CONTENT
    img = raster[r0:r0 + TILE, c0:c0 + TILE]
    assert img.shape == (TILE, TILE, 3), img.shape
    return np.ascontiguousarray(img)

if __name__ == "__main__":
    out = sys.argv[1]
    world = json.load(open(os.path.join(out, "world.json")))
    entry, source = bake(out, os.path.join(os.path.dirname(os.path.abspath(__file__)), "inputs"), world)
    world["imagery"] = entry; world["sources"]["imagery"] = source
    # Registration of the photo against NASR's runway, measured on the tiles just written (bake/registration.py);
    # an observer's region has no runway to measure against.
    if world.get("region"):
        json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
        print(json.dumps({k: v for k, v in entry.items() if k != "levels"}), json.dumps(entry["levels"])); sys.exit(0)
    spec = importlib.util.spec_from_file_location("registration", os.path.join(os.path.dirname(os.path.abspath(__file__)), "registration.py"))
    reg = importlib.util.module_from_spec(spec); spec.loader.exec_module(reg)
    entry["registration"] = reg.measure(out, world, world.get("imagery_options", {}).get("registration_end", "16"))
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    print(json.dumps({k: v for k, v in entry.items() if k != "levels"}), json.dumps(entry["levels"]))
