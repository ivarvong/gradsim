"""The airport as surfaces: pavement outlines, taxiway centrelines and runway holding positions.

Sources (cited where used):
  [AM]  FAA Aeronautical Information Services, Airport Mapping feature services AM_Runway, AM_Taxiway, AM_Apron,
        AM_Stopway, AM_Wind_Indicator, AM_Beacon (ArcGIS Online, owner AeronauticalInformationServices_FAA). The
        polygons the FAA's airport diagrams are drawn from, "captured per the Airport Mapping data capture basic rules
        derived from DO-272D ... utilizing source imagery and verified with data from official sources" (the
        service's own description). Terms, verbatim: "The data provided is for public use. See FAA DATA DISCLAIMER."
  [N]   FAA NASR (already in world.json): runway ends, widths, surface and treatment (GRVD: grooved).
  [M]   FAA AC 150/5340-1M Change 1, Standards for Airport Markings: taxiway centreline 6 in (4.2.1), enhanced
        centreline (4.2.1.3, Figure A-17: dashed lines either side for 150 ft before a runway holding position),
        runway holding position marking (4.2.2, Figure A-18: four yellow lines, two solid and two dashed, 12 in wide
        with 12 in spaces on runways with jet operations; dashes 3 ft with 3 ft gaps).
  [D]   FAA AC 150/5300-13B, Airport Design, Table 3-8: runway holding position 250 ft from the runway centreline
        for approach categories C and D (the fallback when the photograph does not show the marking).

What is derived here (and labelled so in world.json):
  - Taxiway centrelines: the medial axis of the union of the AM taxiway polygons (Blum 1967; skimage medial_axis,
    rasterised at 0.25 m), short spurs pruned, traced to polylines and simplified (Douglas and Peucker 1973) to 0.1 m.
    The FAA publishes no taxiway guidance lines in these services; a painted centreline is laid on the taxiway's
    middle by the same design rule (AC 150/5300-13B 4.3), so the medial axis is where it is, except in fillets.
  - Runway holding positions: where each taxiway centreline that reaches a runway crosses the yellow band of the
    holding position marking in the NAIP photograph (yellowness peak along the centreline, 30 to 110 m from the
    runway centreline), else the AC 150/5300-13B distance.

Output: <out>/airport-<sha12>.json (coordinates as integer 1e-7 degree offsets from the airport reference point).
Run: python3 -I bake/airport.py web/world
"""
import hashlib, importlib.util, io, json, math, os, sys, urllib.parse, urllib.request
import numpy as np

def cross2(a, b):
    """z of the cross product of 2D vectors (numpy 2 dropped 2D np.cross)."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    return a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]

SERVICE = "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services"
LAYERS = ["AM_Runway", "AM_Taxiway", "AM_Apron", "AM_Stopway", "AM_Wind_Indicator", "AM_Beacon", "AM_Building"]
TERMS = "The data provided is for public use. See FAA DATA DISCLAIMER."
Q = 1e-7                       # degrees per unit of the stored integer coordinates
RES = 0.25                     # m, raster for the medial axis
FT = 0.3048

def fetch(cache, layer, airport):
    """The layer's features for one airport, as GeoJSON in WGS84, cached; and the layer's own description."""
    path = os.path.join(cache, f"{layer}.geojson")
    url = f"{SERVICE}/{layer}/FeatureServer/0/query?" + urllib.parse.urlencode({"where": f"FAA_ID='{airport}'", "outFields": "*", "outSR": 4326, "f": "geojson"})
    if not os.path.exists(path):
        with urllib.request.urlopen(url, timeout=120) as r:
            data = r.read()
        json.loads(data)
        open(path + ".part", "wb").write(data); os.replace(path + ".part", path)
    meta = os.path.join(cache, f"{layer}.layer.json")
    if not os.path.exists(meta):
        with urllib.request.urlopen(f"{SERVICE}/{layer}/FeatureServer/0?f=json", timeout=120) as r:
            open(meta, "wb").write(r.read())
    return json.load(open(path)), json.load(open(meta)), url

def rings_of(geom):
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon":
        return geom["coordinates"]
    return []

class Local:
    """Equirectangular metres about the airport reference point (east, north). Over 3 km its error is under 1 cm
    against a tangent plane; the product stores degrees, so nothing downstream inherits it."""
    def __init__(self, lat, lon):
        self.lat, self.lon = lat, lon
        k = math.radians(lat)
        # WGS84 metres per degree at this latitude.
        self.mn = 111132.92 - 559.82 * math.cos(2 * k) + 1.175 * math.cos(4 * k)
        self.me = 111412.84 * math.cos(k) - 93.5 * math.cos(3 * k)
    def to(self, lon, lat):
        return ((lon - self.lon) * self.me, (lat - self.lat) * self.mn)
    def back(self, e, n):
        return (self.lon + e / self.me, self.lat + n / self.mn)

def raster(polys, box, res):
    """Even-odd fill of polygons (lists of rings of (e, n)) on a grid of `res` metres over box (e0, n0, e1, n1);
    row 0 is the south edge. Returns a bool array."""
    from skimage.draw import polygon as fill
    e0, n0, e1, n1 = box
    H, W = int(math.ceil((n1 - n0) / res)), int(math.ceil((e1 - e0) / res))
    out = np.zeros((H, W), bool)
    for rings in polys:
        part = np.zeros((H, W), bool)
        for ring in rings:
            r = np.array([(n - n0) / res - 0.5 for _, n in ring]); c = np.array([(e - e0) / res - 0.5 for e, _ in ring])
            rr, cc = fill(r, c, (H, W))
            part[rr, cc] ^= True
        out |= part
    return out

def trace(skel):
    """Polylines (lists of (row, col)) of a one-pixel skeleton, split at junctions."""
    from scipy.ndimage import convolve
    s = skel.astype(np.uint8)
    nb = convolve(s, np.ones((3, 3), np.uint8), mode="constant") - s
    node = skel & (nb != 2)
    seen = np.zeros_like(skel)
    H, W = skel.shape
    nbrs = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
    lines = []
    def walk(r, c, pr, pc):
        path = [(pr, pc), (r, c)]
        while True:
            if node[r, c]:
                return path
            seen[r, c] = True
            nxt = None
            for dr, dc in nbrs:
                rr, cc = r + dr, c + dc
                if 0 <= rr < H and 0 <= cc < W and skel[rr, cc] and (rr, cc) != path[-2] and not seen[rr, cc]:
                    nxt = (rr, cc)
                    if node[rr, cc]: break
            if nxt is None:
                return path
            r, c = nxt; path.append(nxt)
    for r, c in zip(*np.nonzero(node)):
        for dr, dc in nbrs:
            rr, cc = r + dr, c + dc
            if 0 <= rr < H and 0 <= cc < W and skel[rr, cc] and not seen[rr, cc] and not (node[rr, cc] and (rr, cc) < (r, c)):
                lines.append(walk(rr, cc, r, c))
    # Closed loops with no node.
    for r, c in zip(*np.nonzero(skel & ~seen & ~node)):
        if not seen[r, c]:
            lines.append(walk(r, c, r, c))
    return lines

def douglas_peucker(pts, tol):
    pts = np.asarray(pts, float)
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    d = b - a; L = np.hypot(*d)
    dist = np.abs(cross2(d, pts - a)) / L if L > 0 else np.hypot(*(pts - a).T)
    k = int(np.argmax(dist))
    if dist[k] > tol:
        return np.vstack([douglas_peucker(pts[:k + 1], tol)[:-1], douglas_peucker(pts[k:], tol)])
    return np.vstack([a, b])

def smooth(pts, sigma):
    """Resample a polyline every 0.25 m and smooth it with a Gaussian of `sigma` metres (ends held), so the raster's
    staircase does not show as wiggles."""
    from scipy.ndimage import gaussian_filter1d
    P = np.asarray(pts, float)
    seg = np.hypot(*np.diff(P, axis=0).T); cum = np.concatenate([[0], np.cumsum(seg)])
    if cum[-1] < 1: return P
    t = np.linspace(0, cum[-1], max(2, int(cum[-1] / 0.25) + 1))
    R = np.stack([np.interp(t, cum, P[:, 0]), np.interp(t, cum, P[:, 1])], 1)
    S = gaussian_filter1d(R, sigma / 0.25, axis=0, mode="nearest")
    w = np.clip(np.minimum(t, t[-1] - t) / (2 * sigma), 0, 1)[:, None]    # ends keep their place
    return R * (1 - w) + S * w

def centrelines(taxi_polys, runway_polys, box):
    """Medial axis of the taxiways' union, outside runway pavement. Returns polylines in (e, n) metres with the
    half-width of the pavement at each point."""
    from skimage.morphology import medial_axis, remove_small_holes
    area = raster(taxi_polys, box, RES)
    area = remove_small_holes(area, max_size=int(400 / RES ** 2))     # slivers between adjoining polygons
    skel, dist = medial_axis(area, return_distance=True, rng=0)       # seeded: its tie-breaking is random
    rw = raster(runway_polys, box, RES)
    from scipy.ndimage import binary_dilation
    skel &= ~binary_dilation(rw, iterations=int(1.0 / RES))
    lines = trace(skel)
    # Prune: an end branch shorter than 1.5 times the half-width at its junction is a fillet's or corner's spur.
    # Where a taxiway meets a runway its fillets split the axis into a Y; both arms are dropped and the stem is
    # carried straight on to the runway's edge, where the painted centreline meets it (AC 150/5340-1M 4.2.1).
    e0, n0 = box[0], box[1]
    degree = {}
    for ln in lines:
        for p in (ln[0], ln[-1]):
            degree[p] = degree.get(p, 0) + 1
    near_rw = binary_dilation(rw, iterations=int(2.5 / RES))
    keep, arms = [], {}
    for ln in lines:
        length = sum(math.hypot(ln[k + 1][0] - ln[k][0], ln[k + 1][1] - ln[k][1]) for k in range(len(ln) - 1)) * RES
        hw = max(dist[r, c] for r, c in ln) * RES
        ends_free = [degree[ln[0]] == 1, degree[ln[-1]] == 1]
        at_rw = [bool(near_rw[ln[0]]), bool(near_rw[ln[-1]])]
        if length < 2:
            continue
        if any(f and not r for f, r in zip(ends_free, at_rw)) and length < 1.5 * hw + 3:
            continue
        # A Y arm: one end on the runway, the other a junction, short.
        for e in (0, 1):
            other = ln[-1] if e == 0 else ln[0]
            if at_rw[e] and degree[other] >= 3 and length < 3 * hw + 12:
                arms.setdefault(other, []).append(ln)
                break
        else:
            keep.append(ln)
    out = []
    for ln in keep:
        out.append({"points": smooth([((c + 0.5) * RES + e0, (r + 0.5) * RES + n0) for r, c in ln], 2.0),
                    "half_width": round(float(np.median([dist[r, c] for r, c in ln]) * RES), 2)})
    ends = [(k, e, l["points"][e]) for k, l in enumerate(out) for e in (0, -1)]
    for k, l in enumerate(out):
        pts = l["points"]
        for e in (0, -1):
            tip = pts[e]
            if any(m != k and np.hypot(*(p - tip)) < 1.5 for m, _, p in ends): continue      # joined to another line
            ref = pts[e] - pts[min(len(pts) - 1, 24)] if e == 0 else pts[-1] - pts[max(0, len(pts) - 25)]
            d = ref / max(np.hypot(*ref), 1e-9)
            hit = None
            for t in np.arange(0.25, 30, 0.25):
                q = tip + d * t; r, c = int((q[1] - n0) / RES), int((q[0] - e0) / RES)
                if not (0 <= r < rw.shape[0] and 0 <= c < rw.shape[1]): break
                if not area[r, c] and not rw[r, c]: break                          # left the pavement first
                if rw[r, c]: hit = q; break
            if hit is not None:
                pts = np.vstack([hit[None], pts]) if e == 0 else np.vstack([pts, hit[None]])
        l["points"] = douglas_peucker(pts, 0.08).tolist()
    return out

def yellowness(img):
    """R + G - 2B over the brightness: high for traffic yellow, near zero for grey pavement and green grass."""
    f = img.astype(float)
    return (f[..., 0] + f[..., 1] - 2 * f[..., 2]) / (f.sum(axis=-1) + 30)

def photo_sampler(inputs, world, box_ll, k=7):
    """Sample the NAIP photograph as the imagery bake fetched it (level k, from the cache; not the baked tiles, which
    bake/imagery.py cleans on pavement using this product) at (lon, lat): returns a function giving RGB or None."""
    im = imagery_module()
    t = world["terrain"]; bounds = {"south": t["south"], "west": t["west"], "north": t["north"], "east": t["east"]}
    n = 2 ** k
    tx = lambda lon: int((lon - bounds["west"]) / (bounds["east"] - bounds["west"]) * n)
    ty = lambda lat: int((lat - bounds["south"]) / (bounds["north"] - bounds["south"]) * n)
    (w, s_), (e, n_) = box_ll
    x0, x1, y0, y1 = tx(w), tx(e), ty(s_), ty(n_)
    raster = im.fetch_region(os.path.join(inputs, "naip"), k, x0, y0, x1 - x0 + 1, y1 - y0 + 1, bounds)
    dlat, dlon = im.level_grid(k, bounds)
    west = bounds["west"] + (x0 * im.CONTENT - im.GUTTER) * dlon
    north = bounds["south"] + ((y1 + 1) * im.CONTENT + im.GUTTER) * dlat
    def at(lon, lat):
        c, r = int((lon - west) / dlon), int((north - lat) / dlat)
        if 0 <= r < raster.shape[0] and 0 <= c < raster.shape[1]: return raster[r, c]
        return None
    return at

def chain(lines, start, from_end, length):
    """A path of at least `length` metres from one end of line `start` into the network: at each junction (ends
    within 1.5 m), the continuation that turns least."""
    P = np.array(lines[start]["points"]); path = P if from_end == 0 else P[::-1]
    used = {start}
    while True:
        seg = np.hypot(*np.diff(path, axis=0).T)
        if seg.sum() >= length: return path
        tip, back = path[-1], path[-1] - path[-2]
        back = back / max(np.hypot(*back), 1e-9)
        best = None
        for k, ln in enumerate(lines):
            if k in used: continue
            Q = np.array(ln["points"])
            for q in (Q, Q[::-1]):
                if np.hypot(*(q[0] - tip)) < 1.5 and len(q) > 1:
                    d = q[1] - q[0]; d = d / max(np.hypot(*d), 1e-9)
                    turn = 1 - float(np.dot(d, back))
                    if best is None or turn < best[0]: best = (turn, k, q)
        if best is None or best[0] > 1.0: return path
        used.add(best[1]); path = np.vstack([path, best[2][1:]])

def holds(lines, runways, local, sample):
    """Runway holding positions on taxiway centrelines that reach a runway: the yellow band in the photograph,
    else AC 150/5300-13B's distance."""
    out = []
    for li, ln in enumerate(lines):
        P = np.array(ln["points"])
        for end in (0, -1):
            tip = P[end]
            for rw in runways:
                a, b = rw["a"], rw["b"]
                d = b - a; L = np.hypot(*d); u = d / L
                s = np.dot(tip - a, u); c = cross2(u, tip - a)
                if not (-30 < s < L + 30 and abs(c) < rw["half"] + 6):
                    continue
                path = chain(lines, li, 0 if end == 0 else 1, 130)
                seg = np.hypot(*np.diff(path, axis=0).T); cum = np.concatenate([[0], np.cumsum(seg)])
                def point(t):
                    k = int(min(max(np.searchsorted(cum, t) - 1, 0), len(path) - 2))
                    f = (t - cum[k]) / max(seg[k], 1e-9); q = path[k] + (path[k + 1] - path[k]) * f
                    return q, (path[k + 1] - path[k]) / max(seg[k], 1e-9)
                prof = []
                for t in np.arange(0, min(cum[-1], 130), 0.25):
                    q, dirv = point(t)
                    dist_cl = abs(cross2(u, q - a))
                    across = np.array([-dirv[1], dirv[0]])
                    vals = []
                    for w in np.linspace(-3, 3, 7):
                        rgb = sample(*local.back(*(q + across * w)))
                        if rgb is not None: vals.append(yellowness(np.array(rgb, float)))
                    prof.append((t, dist_cl, float(np.median(vals)) if vals else 0.0))
                band = [p for p in prof if 30 < p[1] < 110]
                if not band: continue
                t, dc, y = max(band, key=lambda p: p[2])
                base = float(np.median([p[2] for p in band]))
                measured = y > base + 0.06
                if not measured:
                    # AC 150/5300-13B Table 3-8: 250 ft for approach categories C and D.
                    hit = next((p for p in prof if p[1] >= 250 * FT), None)
                    if hit is None: continue
                    t, dc = hit[0], 250 * FT
                q, dirv = point(t)
                out.append({"runway": rw["id"], "at": q.tolist(), "dir": (-dirv).tolist(), "half_width": ln["half_width"],
                            "from_centreline_m": round(float(dc), 2), "source": "photo" if measured else "AC 150/5300-13B Table 3-8",
                            "contrast": round(y - base, 3)})
    # The same marking found from two lines (a Y at the runway): keep one per place.
    kept = []
    for h in sorted(out, key=lambda h: -h["contrast"]):
        if all(np.hypot(h["at"][0] - k["at"][0], h["at"][1] - k["at"][1]) > 8 for k in kept): kept.append(h)
    return kept

# ---- The runways' own tone, from the photo, without its paint -------------------------------------------------------
TONE = {"along": 0.5, "across": 0.5, "margin": 2.0, "level": 8, "quality": 90}

def imagery_module():
    spec = importlib.util.spec_from_file_location("imagery", os.path.join(os.path.dirname(os.path.abspath(__file__)), "imagery.py"))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m

def runway_tone(inputs, world, rw, local):
    """The NAIP photo resampled into the runway's frame (s along from its first end, c across to the right), every
    0.5 m, with the paint taken out: pixels brighter than 1.25 times the 30th percentile of their 20 m neighbourhood
    (white paint on asphalt; rubber and patches are darker or close to it), grown by one pixel, are filled from their
    surroundings (Telea 2004, "An image inpainting technique based on the fast marching method", cv2.inpaint). What is
    left is the pavement's own tone: rubber, patches, seams, weathering, as photographed (NAIP NY 2019, 0.6 m)."""
    import cv2
    from scipy.ndimage import percentile_filter
    im = imagery_module()
    cache = os.path.join(inputs, "naip")
    t = world["terrain"]; bounds = {"south": t["south"], "west": t["west"], "north": t["north"], "east": t["east"]}
    k = TONE["level"]; n = 2 ** k
    a, b = rw["a"], rw["b"]; L = float(np.hypot(*(b - a))); u = (b - a) / L; nrm = np.array([u[1], -u[0]])   # right of travel
    half = rw["half"] + TONE["margin"]
    corners = [a - u * TONE["margin"] + nrm * sgn * half for sgn in (-1, 1)] + [b + u * TONE["margin"] + nrm * sgn * half for sgn in (-1, 1)]
    lls = [local.back(*c) for c in corners]
    tx = lambda lon: int((lon - bounds["west"]) / (bounds["east"] - bounds["west"]) * n)
    ty = lambda lat: int((lat - bounds["south"]) / (bounds["north"] - bounds["south"]) * n)
    x0, x1 = min(tx(lo) for lo, _ in lls), max(tx(lo) for lo, _ in lls)
    y0, y1 = min(ty(la) for _, la in lls), max(ty(la) for _, la in lls)
    raster = im.fetch_region(cache, k, x0, y0, x1 - x0 + 1, y1 - y0 + 1, bounds)
    dlat, dlon = im.level_grid(k, bounds)
    west = bounds["west"] + (x0 * im.CONTENT - im.GUTTER) * dlon
    north = bounds["south"] + ((y1 + 1) * im.CONTENT + im.GUTTER) * dlat
    S = np.arange(-TONE["margin"], L + TONE["margin"] + 1e-9, TONE["along"])
    Cc = np.arange(-half, half + 1e-9, TONE["across"])
    ss, cc = np.meshgrid(S, Cc)
    E = a[0] + u[0] * ss + nrm[0] * cc; N = a[1] + u[1] * ss + nrm[1] * cc
    lon = local.lon + E / local.me; lat = local.lat + N / local.mn
    mx = ((lon - west) / dlon - 0.5).astype(np.float32); my = ((north - lat) / dlat - 0.5).astype(np.float32)
    img = cv2.remap(raster, mx, my, cv2.INTER_LINEAR)
    lum = img.astype(float) @ np.array([0.2126, 0.7152, 0.0722])
    # Paint is bright and narrow: narrower than 12.5 m across the runway (stripes, aiming points, numerals) or along
    # it (bars). A grey opening with a 12.5 m line across, and one along, each removes what is narrower than it in its
    # direction; their minimum is the pavement without paint (Serra 1982, morphological top-hat). White paint: more
    # than 22 grey levels and 15 % above that.
    from scipy.ndimage import grey_opening
    bg = np.minimum(grey_opening(lum, size=(25, 1)), grey_opening(lum, size=(1, 25)))
    white = (lum > bg + 22) & (lum > 1.15 * bg)
    # Taxiway lead-on and lead-off lines on the runway: yellower than the (warm grey) asphalt around them.
    yl = yellowness(img); yellow = (yl > 0.08) & (yl - cv2.GaussianBlur(yl.astype(np.float32), (0, 0), 8) > 0.05)
    # Aircraft and vehicles on the runway: compact blobs much darker than the asphalt (and their bright parts are
    # caught as "white"): 30 to 400 m2, at least 45 % of their bounding box filled. Rubber is long streaks, not blobs.
    med = cv2.GaussianBlur(bg.astype(np.float32), (0, 0), 8)
    dark = (lum < 0.62 * med).astype(np.uint8)
    nlab, lab, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
    blobs = np.zeros_like(dark)
    for i in range(1, nlab):
        x, y, w, h, area = stats[i]
        if 120 <= area <= 1600 and area >= 0.45 * w * h and max(w, h) < 4 * min(w, h): blobs[lab == i] = 1
    mask = (white | yellow | blobs.astype(bool)).astype(np.uint8)
    # The photo's paint has a blurred halo (0.6 m pixels resampled): grow the mask by 0.5 m.
    mask = cv2.dilate(mask, np.ones((3, 3), np.uint8))
    paint = white
    clean = cv2.inpaint(img, mask, 8, cv2.INPAINT_TELEA)
    # The pavement's photographed level: the median linear luminance of the cleaned strip inside the runway's edges.
    inner = np.abs(Cc) < rw["half"] - 1.5
    lin = im.srgb_to_linear(clean[inner].astype(float)) @ np.array([0.2126, 0.7152, 0.0722])
    return clean, {"median_linear": round(float(np.median(lin)), 5), "s0": -TONE["margin"], "c0": -half, "ds": TONE["along"], "dc": TONE["across"], "w": len(S), "h": len(Cc), "paint_fraction": round(float(paint.mean()), 4)}

def bake(out, inputs, world):
    cache = os.path.join(inputs, "faa_am"); os.makedirs(cache, exist_ok=True)
    apt = world["airports"][0]
    local = Local(apt["lat"], apt["lon"])
    layers, urls, effective = {}, {}, None
    for name in LAYERS:
        gj, meta, url = fetch(cache, name, apt["id"])
        layers[name] = gj; urls[name] = url
        import re
        m = re.search(r"Current Effective\s+Date:\s*(\d{4}Z \d{1,2} \w{3} \d{4})\s*to\s*(\d{4}Z \d{1,2} \w{3} \d{4})", re.sub(r"\s+", " ", meta.get("description", "")))
        if m: effective = f"{m.group(1).strip()} to {m.group(2).strip()}"
    # Pavement: every hard-surfaced, open polygon.
    pav = []
    for name, kind in (("AM_Runway", "runway"), ("AM_Taxiway", "taxiway"), ("AM_Apron", "apron"), ("AM_Stopway", "stopway")):
        for f in layers[name]["features"]:
            p = f["properties"]
            if p.get("SURFACE") not in ("1", None):
                continue
            for poly in rings_of(f["geometry"]):
                rings = [[local.to(lo, la) for lo, la in ring] for ring in poly]
                pav.append({"kind": kind, "name": p.get("DESIGNATOR") or p.get("RWY_ID") or p.get("RWY_END"), "rings": rings})
    allpts = np.array([pt for p in pav for r in p["rings"] for pt in r])
    box = (allpts[:, 0].min() - 20, allpts[:, 1].min() - 20, allpts[:, 0].max() + 20, allpts[:, 1].max() + 20)
    taxi = [p["rings"] for p in pav if p["kind"] == "taxiway" and "RUN UP" not in (p["name"] or "")]
    rwys = [p["rings"] for p in pav if p["kind"] == "runway"]
    lines = centrelines(taxi, rwys, box)
    # Runways from NASR (the sim's own runway frame) for the holding positions.
    rw_frames = []
    for r in apt["runways"]:
        a = np.array(local.to(r["ends"][0]["lon"], r["ends"][0]["lat"])); b = np.array(local.to(r["ends"][1]["lon"], r["ends"][1]["lat"]))
        rw_frames.append({"id": r["id"], "a": a, "b": b, "half": r["width_ft"] * FT / 2})
    hold = holds(lines, rw_frames, local, photo_sampler(inputs, world, (local.back(box[0], box[1]), local.back(box[2], box[3]))))
    # The paved surface as one outline: NASR's runway rectangles (the frame the markings and lights use; the AM
    # runway polygons agree within 1.6 m) and every AM taxiway, apron and stopway polygon, unioned (shapely), gaps
    # under 0.3 m between adjoining polygons closed, outlines simplified to 5 cm.
    from shapely.geometry import Polygon
    from shapely.ops import unary_union
    shapes = []
    for r in rw_frames:
        d = (r["b"] - r["a"]) / np.hypot(*(r["b"] - r["a"])); nrm = np.array([-d[1], d[0]]) * r["half"]
        shapes.append(Polygon([r["a"] - nrm, r["b"] - nrm, r["b"] + nrm, r["a"] + nrm]))
    for p in pav:
        if p["kind"] != "runway":
            poly = Polygon(p["rings"][0], p["rings"][1:])
            shapes.append(poly if poly.is_valid else poly.buffer(0))
    union = unary_union([g.buffer(0.15, join_style=2) for g in shapes]).buffer(-0.15, join_style=2).simplify(0.05)
    union_polys = list(union.geoms) if hasattr(union, "geoms") else [union]
    union_rings = [[list(g.exterior.coords)[:-1]] + [list(h.coords)[:-1] for h in g.interiors if Polygon(h).area > 4] for g in union_polys if g.area > 50]
    # The runways' tone images, stacked (NASR order) in one lossy WebP.
    tones, layout, row = [], [], 0
    for r in rw_frames:
        img, meta = runway_tone(inputs, world, r, local)
        tones.append(img); layout.append({"runway": r["id"], "row": row, **meta}); row += meta["h"]
    W = max(t.shape[1] for t in tones)
    sheet = np.zeros((row, W, 3), np.uint8)
    for t, m in zip(tones, layout): sheet[m["row"]:m["row"] + m["h"], :t.shape[1]] = t
    from PIL import Image
    buf = io.BytesIO(); Image.fromarray(sheet, "RGB").save(buf, "WEBP", quality=TONE["quality"], method=6)
    tone_bytes = buf.getvalue(); tone_sha = hashlib.sha256(tone_bytes).hexdigest()
    tone_name = f"runwaytone-{tone_sha[:12]}.webp"
    for old in os.listdir(out):
        if old.startswith("runwaytone-"): os.remove(os.path.join(out, old))
    open(os.path.join(out, tone_name), "wb").write(tone_bytes)
    q = lambda e, n: [round((local.back(e, n)[0] - apt["lon"]) / Q), round((local.back(e, n)[1] - apt["lat"]) / Q)]
    flat = lambda pts: [v for e, n in pts for v in q(e, n)]
    body = {
        "format": 1, "airport": apt["id"], "origin": {"lat": apt["lat"], "lon": apt["lon"]}, "unit_deg": Q,
        "coordinates": "integer offsets of longitude and latitude from origin, in unit_deg, flattened lon, lat pairs",
        "pavements": [{"kind": p["kind"], "name": p["name"], "rings": [flat(r) for r in p["rings"]]} for p in pav],
        "outline": [[flat(r) for r in poly] for poly in union_rings],
        "centrelines": [{"points": flat(l["points"]), "half_width": l["half_width"]} for l in lines],
        "holds": [{**h, "at": q(*h["at"]), "dir": [round(h["dir"][0], 5), round(h["dir"][1], 5)]} for h in hold],
        "runway_tone": {"file": tone_name, "sha256": tone_sha, "bytes": len(tone_bytes), "width": W, "height": row, "runways": layout,
                        "frame": "s along from the runway's first NASR end, c to the right of travel; pixel (col, row) at s0 + col ds, c0 + (row - first row) dc"},
        "buildings": [{"name": f["properties"].get("DESIGNATOR"), "rings": [flat([local.to(lo, la) for lo, la in ring]) for ring in poly]}
                      for f in layers["AM_Building"]["features"] for poly in rings_of(f["geometry"])],
        "wind_indicators": [q(*local.to(*f["geometry"]["coordinates"])) + [f["properties"].get("LIGHTING")] for f in layers["AM_Wind_Indicator"]["features"]],
        "beacon": [q(*local.to(*f["geometry"]["coordinates"])) for f in layers["AM_Beacon"]["features"]],
    }
    text = json.dumps(body, separators=(",", ":"), sort_keys=True).encode()
    sha = hashlib.sha256(text).hexdigest()
    name = f"airport-{sha[:12]}.json"
    for old in os.listdir(out):
        if old.startswith("airport-") and old.endswith(".json"):
            os.remove(os.path.join(out, old))
    open(os.path.join(out, name), "wb").write(text)
    entry = {"file": name, "sha256": sha, "bytes": len(text), "pavements": len(pav), "outline_polygons": len(union_rings), "paved_area_m2": round(sum(g.area for g in union_polys)), "centrelines": len(lines), "holds": len(hold),
             "holds_from_photo": sum(h["source"] == "photo" for h in hold),
             "bounds": {k: v for k, v in zip(("west", "south", "east", "north"), (*local.back(box[0], box[1]), *local.back(box[2], box[3])))},
             "derived": "taxiway centrelines (medial axis of the FAA taxiway polygons) and runway holding positions (yellow band in the NAIP photo, else AC 150/5300-13B Table 3-8)"}
    source = {"product": "FAA Aeronautical Information Services Airport Mapping (AM) features: runways, taxiways, aprons, stopways, wind indicators, beacon",
              "services": urls, "effective": effective, "licence": TERMS, "owner": "Federal Aviation Administration, Air Traffic Organization, Mission Support Services, Aeronautical Information Services"}
    return entry, source

if __name__ == "__main__":
    out = sys.argv[1]
    world = json.load(open(os.path.join(out, "world.json")))
    entry, source = bake(out, os.path.join(os.path.dirname(os.path.abspath(__file__)), "inputs"), world)
    world["airport_surfaces"] = entry; world["sources"]["airport_surfaces"] = source
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    print(json.dumps(entry))
