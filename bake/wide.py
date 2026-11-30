"""Canopy and buildings over the whole terrain tile (N40.95-41.20, W73.85-73.60), so 3D forest and buildings do not
end at the 7.4 x 7.5 km window that bake/lidar.py measures tree by tree.

Sources (U.S. Government works, public domain):
  - USGS 3DEP Lidar Point Cloud, Entwine Point Tiles on AWS Open Data (`usgs-lidar-public`), the same two projects as
    bake/lidar.py (NY_FEMAR2_Central_B1_2018, flown January-April 2019; CT_Statewide_B1_2016, March-April 2016; both
    leaf-off), read to a coarser level than the window: EPT depth 9 in New York and 7 in Connecticut (about 0.07 points
    per m2 counted over the tile, i.e. 3.8 m apart). Inside the window one level more, already cached for bake/lidar.py
    (about 0.3 points per m2, 1.9 m apart), so its buildings' roofs get more points.
  - FEMA / Oak Ridge National Laboratory "USA Structures" building footprints (structures over 450 sq ft, from imagery
    by ORNL; FEMA's USA_Structures_View feature service; licence: U.S. Government Works per data.gov), with each
    structure's occupancy class (OCC_CLS). Their HEIGHT attribute is empty here; heights come from the lidar.

Products (content-addressed, listed in world.json, checked by bake/verify.py):
  canopy-<sha12>.simgrid.bin: per 15 m cell over the tile (MEASURED from the points): the canopy height (the highest
    first return above the mean of the ground returns, 0.5 m steps; lone spikes cut), the canopy cover (share of first
    returns that were not ground, 16 steps) and the leaf-off ground share of all returns (16 steps; the window's
    evergreen test, ground share under 12 %, applies).
  buildings-<sha12>.simbld.bin: every USA Structures footprint in the tile, and every lidar building of the objects
    product that no footprint covers, regularised into oriented rectangles (one, or up to four for an L, T or U plan:
    greedy largest-rectangle cover of the outline rasterised at 0.5 m in its dominant orientation, after Sampath and
    Shan 2007's dominant-direction regularisation), or kept as a simplified polygon when rectangles do not cover 80 %.
    Per part: eave and ridge heights and roof form fitted to the lidar points inside it (flat, shed, gable, hip: least
    squares, the simplest form whose RMS error is within 0.25 m or 20 % of the next simpler; Vosselman and Dijkman 2001
    for model-driven roof fitting), or DERIVED from the occupancy class where fewer than 12 points fall inside (houses:
    a gable, 2 storeys; others: flat, 1 storey) or where most points are not single returns (a roof under trees).
    Roof colour: the NAIP tiles' mean inside the footprint (bake/lidar.py's sampler).

Run: python3 -I bake/wide.py web/world [--ro-cache /path/to/another/bake/inputs]   (READ-ONLY cache reused first)
"""
import concurrent.futures as cf, hashlib, io, json, math, os, struct, sys, urllib.parse, urllib.request, zlib
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import lidar  # noqa: E402  (EPT helpers, the imagery sampler)

OWN = os.path.join(HERE, "inputs")
RO = None
CELL = 15.0                      # m, the canopy grid
DEPTH = {"NY_FEMAR2_Central_B1_2018": 9, "CT_Statewide_B1_2016": 7}
FINE_DEPTH = {"NY_FEMAR2_Central_B1_2018": 10, "CT_Statewide_B1_2016": 8}
STRUCTURES = "https://services2.arcgis.com/FiaPA4ga0iQKduv3/ArcGIS/rest/services/USA_Structures_View/FeatureServer/0/query"

def get(url, path=None, tries=4):
    """Read from the read-only cache, then our own, else download into our own (never write the read-only one)."""
    if path:
        rel = os.path.relpath(path, OWN)
        if RO and not rel.startswith("..") and os.path.exists(os.path.join(RO, rel)):
            return open(os.path.join(RO, rel), "rb").read()
        os.makedirs(os.path.dirname(path), exist_ok=True)
    return lidar_get(url, path, tries)

lidar_get = lidar.get
lidar.get = get

# ---- USA Structures --------------------------------------------------------------------------------------------

def structures(bounds):
    """All footprints in the tile: [{ring: [(lat, lon)], occ: str, prim: str}]. Cached per page."""
    s, w, n, e = bounds
    out, offset = [], 0
    while True:
        q = {"where": "1=1", "geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": "4326",
             "spatialRel": "esriSpatialRelIntersects", "outFields": "OCC_CLS,PRIM_OCC", "outSR": "4326", "f": "geojson",
             "orderByFields": "OBJECTID", "resultOffset": str(offset), "resultRecordCount": "2000", "geometryPrecision": "7"}
        path = os.path.join(OWN, "structures", f"page-{offset:06d}.geojson")
        data = json.loads(get(STRUCTURES + "?" + urllib.parse.urlencode(q), path))
        fs = data.get("features", [])
        for f in fs:
            g = f.get("geometry") or {}
            if g.get("type") == "Polygon": rings = [g["coordinates"][0]]
            elif g.get("type") == "MultiPolygon": rings = [p[0] for p in g["coordinates"]]
            else: continue
            for r in rings:
                out.append({"ring": [(float(y), float(x)) for x, y in r[:-1]], "occ": f["properties"].get("OCC_CLS") or "", "prim": f["properties"].get("PRIM_OCC") or ""})
        if len(fs) < 2000: break
        offset += 2000
    return out

# ---- Footprint regularisation --------------------------------------------------------------------------------

def largest_rectangle(mask):
    """The largest all-true axis-aligned rectangle in a boolean grid (histogram stack method). Returns (r0, c0, r1, c1), exclusive ends."""
    R, C = mask.shape
    h = np.zeros(C, int)
    best = (0, None)
    for r in range(R):
        h = np.where(mask[r], h + 1, 0)
        stack = []
        for c in range(C + 1):
            cur = h[c] if c < C else 0
            start = c
            while stack and stack[-1][1] >= cur:
                s0, hh = stack.pop()
                area = hh * (c - s0)
                if area > best[0]: best = (area, (r - hh + 1, s0, r + 1, c))
                start = s0
            stack.append((start, cur))
    return best[1]

def regularise(pts):
    """pts: (n, 2) outline in metres (x east, y north). Returns ("rects", [(cx, cy, length, width, angle)]) or
    ("poly", simplified points). Angle of the length axis from east, counter-clockwise."""
    rect = lidar.min_area_rect(np.asarray(pts, float))
    if rect is None: return None
    area_r, corners, u, v, (a0, a1, b0, b1) = rect
    poly_area = abs(sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))) / 2
    if poly_area < 20: return None
    # Small outlines that fill less of their rectangle are noise around a simple house more often than real wings:
    # they become their rectangle too (under 250 m2, CHOSEN).
    if poly_area / area_r >= 0.85 or (poly_area < 250 and poly_area / area_r >= 0.6):
        c = u * (a0 + a1) / 2 + v * (b0 + b1) / 2
        L, W, ax = (a1 - a0, b1 - b0, u) if a1 - a0 >= b1 - b0 else (b1 - b0, a1 - a0, v)
        return ("rects", [(c[0], c[1], L, W, math.atan2(ax[1], ax[0]))])
    # Rasterise at 0.5 m in the rectangle's frame and cover with up to four largest rectangles.
    from matplotlib.path import Path
    res = 0.5
    nu, nv = max(1, int(math.ceil((a1 - a0) / res))), max(1, int(math.ceil((b1 - b0) / res)))
    gu, gv = np.meshgrid(a0 + (np.arange(nu) + 0.5) * res, b0 + (np.arange(nv) + 0.5) * res)
    P = np.stack([gu.ravel(), gv.ravel()], 1)
    local = np.stack([np.asarray(pts) @ u, np.asarray(pts) @ v], 1)
    mask = Path(local).contains_points(P).reshape(nv, nu)
    total, covered, rects = mask.sum(), np.zeros_like(mask), []
    for _ in range(4):
        r = largest_rectangle(mask & ~covered)
        if r is None: break
        r0, c0, r1, c1 = r
        if (r1 - r0) * (c1 - c0) * res * res < 25: break
        covered[r0:r1, c0:c1] = True
        cu, cv = a0 + (c0 + c1) / 2 * res, b0 + (r0 + r1) / 2 * res
        lu, lv = (c1 - c0) * res, (r1 - r0) * res
        c = u * cu + v * cv
        L, W, ax = (lu, lv, u) if lu >= lv else (lv, lu, v)
        rects.append((c[0], c[1], L, W, math.atan2(ax[1], ax[0])))
        if covered.sum() >= 0.92 * total: break
    if rects and (covered & mask).sum() >= 0.8 * total: return ("rects", rects)
    return ("poly", lidar.simplify([(p[1], p[0]) for p in pts], 2.5))

# ---- Roof fitting --------------------------------------------------------------------------------------------

ROOF = {"flat": 0, "gable": 1, "hip": 2, "shed": 3}

def fit_roof(u, v, z, L, W):
    """Points in the part's frame (u along its length from the centre, v across), z above the ground. Returns
    (kind, eave, ridge, rms). Models: flat z = c; shed z = a + b v; gable z = r - s |v|; hip z = r - s max(|v|, |u| - (L - W) / 2)."""
    n = len(z)
    if n < 12: return None
    # Robust: drop the top and bottom 5 % (chimneys, overhanging trees, walls hit side-on).
    lo, hi = np.percentile(z, [5, 95]); keep = (z >= lo) & (z <= hi)
    u, v, z = u[keep], v[keep], z[keep]
    if len(z) < 10: return None
    fits = {}
    fits["flat"] = (np.full_like(z, z.mean()), None)
    A = np.stack([np.ones_like(v), v], 1); c = np.linalg.lstsq(A, z, rcond=None)[0]; fits["shed"] = (A @ c, c)
    A = np.stack([np.ones_like(v), -np.abs(v)], 1); c = np.linalg.lstsq(A, z, rcond=None)[0]; fits["gable"] = (A @ c, c)
    d = np.maximum(np.abs(v), np.abs(u) - max(0.0, (L - W) / 2))
    A = np.stack([np.ones_like(d), -d], 1); c = np.linalg.lstsq(A, z, rcond=None)[0]; fits["hip"] = (A @ c, c)
    rms = {k: float(np.sqrt(np.mean((z - f[0]) ** 2))) for k, f in fits.items()}
    kind = "flat"
    # Pitched only when the slope is real (rise over half the width above 0.6 m) and the fit is much better than flat.
    for k in ("shed", "gable", "hip"):
        c = fits[k][1]
        slope = abs(c[1])
        rise = slope * W / (1 if k == "shed" else 2)
        if rise > 0.6 and rms[k] < 0.8 * rms[kind] - 0.05 and (kind == "flat" or rms[k] < rms[kind] - max(0.05, 0.2 * rms[kind])):
            kind = k
    if kind == "flat": return ("flat", float(np.percentile(z, 90)), float(np.percentile(z, 90)), rms["flat"])
    c = fits[kind][1]
    if kind == "shed":
        hiZ, loZ = c[0] + abs(c[1]) * W / 2, c[0] - abs(c[1]) * W / 2
        return ("shed", float(loZ), float(hiZ), rms[kind]) if c[1] >= 0 else ("shed-", float(loZ), float(hiZ), rms[kind])
    ridge = float(c[0]); eave = float(c[0] - c[1] * W / 2)
    return (kind, eave, ridge, rms[kind])

# ---- The points ----------------------------------------------------------------------------------------------

class Canopy:
    def __init__(self, bounds):
        s, w, n, e = bounds
        self.b = bounds
        self.mlat, self.mlon = lidar.mlat_mlon((s + n) / 2)
        self.dlat, self.dlon = CELL / self.mlat, CELL / self.mlon
        self.rows, self.cols = int(math.ceil((n - s) / self.dlat)), int(math.ceil((e - w) / self.dlon))
        N = self.rows * self.cols
        self.gsum = np.zeros(N, np.float64); self.gcnt = np.zeros(N, np.uint32)
        self.ucnt = np.zeros(N, np.uint32)
        # Streaming statistics only (the tile has about 50 million first returns): the highest first return, and how
        # many first returns were ground (a gap in the canopy) out of all first returns.
        self.maxz = np.full(N, -np.inf, np.float32)
        self.fcnt = np.zeros(N, np.uint32); self.fground = np.zeros(N, np.uint32)
        self.owner = np.zeros(N, np.uint8)
    def cell(self, lat, lon):
        i = np.floor((lat - self.b[0]) / self.dlat).astype(np.int64); j = np.floor((lon - self.b[1]) / self.dlon).astype(np.int64)
        ok = (i >= 0) & (i < self.rows) & (j >= 0) & (j < self.cols)
        return i * self.cols + j, ok

def read_points(ds, key):
    """One EPT node's points: lat, lon, z, class, return number, number of returns."""
    import laspy
    path = os.path.join(OWN, "lidar", ds, key + ".laz")
    data = get(f"{lidar.EPT}{ds}/ept-data/{key}.laz", path)
    las = laspy.read(io.BytesIO(data))
    x, y = np.asarray(las.x), np.asarray(las.y)
    lon = np.degrees(x / lidar.R); lat = np.degrees(2 * np.arctan(np.exp(y / lidar.R)) - np.pi / 2)
    return lat, lon, np.asarray(las.z, np.float32), np.asarray(las.classification, np.uint8), np.asarray(las.return_number, np.uint8), np.asarray(las.number_of_returns, np.uint8), len(data)

def node_list(ds_name, win, depth):
    ds = next(d for d in lidar.DATASETS if d["name"] == ds_name)
    cache = os.path.join(OWN, "lidar", ds_name)
    os.makedirs(cache, exist_ok=True)
    meta = json.loads(get(lidar.EPT + ds_name + "/ept.json", os.path.join(cache, "ept.json")))
    b, span = meta["bounds"], meta["span"]
    width = b[3] - b[0]
    old = lidar.MIN_SPACING
    try:
        scale = 1 / math.cos(math.radians(0.5 * (win["south"] + win["north"])))
        lidar.MIN_SPACING = width / 2 ** depth / span / scale * 0.999
        _, d, todo = lidar.nodes(ds, cache, win)
    finally:
        lidar.MIN_SPACING = old
    return d, todo

def main(out):
    global RO
    world = json.load(open(os.path.join(out, "world.json")))
    T = world["terrain"]
    bounds = (T["south"], T["west"], T["north"], T["east"])
    tile_win = {"south": T["south"], "west": T["west"], "north": T["north"], "east": T["east"]}
    fine_win = world["objects"]["bounds"]
    # 1. Footprints.
    st = structures(bounds)
    print(f"USA Structures: {len(st)} footprints", file=sys.stderr, flush=True)
    # 2. Node lists: coarse over the tile, fine (cached) over the window.
    jobs = []
    for ds in DEPTH:
        d, todo = node_list(ds, tile_win, DEPTH[ds]); jobs += [(ds, k, n) for k, n in todo]
        print(f"{ds}: depth {d}, {len(todo)} nodes, {sum(n for _, n in todo)} points over the tile", file=sys.stderr, flush=True)
        d2, fine = node_list(ds, fine_win, FINE_DEPTH[ds])
        have = {k for _, k, _ in jobs}
        extra = [(ds, k, n) for k, n in fine if k not in have and int(k.split("-")[0]) > DEPTH[ds]]
        jobs += extra
        print(f"  + {len(extra)} finer nodes in the window ({sum(n for *_, n in extra)} points)", file=sys.stderr, flush=True)
    if os.environ.get("WIDE_PLAN_ONLY"): return
    bake(out, world, bounds, st, jobs)

def bake(out, world, bounds, st, jobs):
    # The pass over the points is cached (by the node list and this file's text up to the pass's end), so the products'
    # encoding can be changed without reading 84 million points again.
    import pickle
    text = open(__file__).read()
    tag = hashlib.sha256((json.dumps(sorted((a, b) for a, b, _ in jobs)) + text[text.index("def points_pass"):text.index("# ---- end of the pass")] + str(len(st))).encode()).hexdigest()[:16]
    memo = os.path.join(OWN, f"wide-pass-{tag}.pickle")
    if not os.path.exists(memo):
        # The pass's own code unchanged since a cache written under the older tag scheme: reuse it.
        older = [p for p in os.listdir(OWN) if p.startswith("wide-pass-") and p.endswith(".pickle")]
        if len(older) == 1 and os.environ.get("WIDE_REUSE_PASS"): os.replace(os.path.join(OWN, older[0]), memo)
    if os.path.exists(memo):
        P = pickle.load(open(memo, "rb"))
    else:
        P = points_pass(out, world, bounds, st, jobs)
        pickle.dump(P, open(memo, "wb"), protocol=4)
    finish(out, world, bounds, P)

def points_pass(out, world, bounds, st, jobs):
    s, w, n, e = bounds
    can = Canopy(bounds)
    mlat, mlon = can.mlat, can.mlon
    lat0, lon0 = (s + n) / 2, (w + e) / 2
    to_m = lambda lat, lon: ((np.asarray(lon) - lon0) * mlon, (np.asarray(lat) - lat0) * mlat)
    # Footprints: USA Structures, then the lidar buildings no footprint covers (rasterised 1 m label grid, sparse).
    fps = []
    for f in st:
        x, y = to_m([p[0] for p in f["ring"]], [p[1] for p in f["ring"]])
        fps.append({"pts": np.stack([x, y], 1), "occ": f["occ"], "prim": f["prim"], "src": "usa"})
    sys.path.insert(0, os.path.join(HERE, "..", "web"))
    objs = parse_objects(open(os.path.join(out, world["objects"]["file"]), "rb").read())
    # Sparse 1 m label raster of USA footprints.
    def raster(pts):
        from matplotlib.path import Path
        x0, y0 = np.floor(pts.min(0)).astype(int); x1, y1 = np.ceil(pts.max(0)).astype(int)
        gx, gy = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        inside = Path(pts).contains_points(np.stack([gx.ravel(), gy.ravel()], 1))
        return np.floor(gx.ravel()[inside]).astype(np.int64), np.floor(gy.ravel()[inside]).astype(np.int64)
    W1 = 40000
    keys, ids = [], []
    for k, f in enumerate(fps):
        cx, cy = raster(f["pts"]); keys.append((cy + 20000) * W1 + (cx + 20000)); ids.append(np.full(len(cx), k, np.int32))
    allk = np.sort(np.concatenate(keys)) if keys else np.zeros(0, np.int64)
    for b in objs:
        x, y = to_m([p[0] for p in b["ring"]], [p[1] for p in b["ring"]])
        pts = np.stack([x, y], 1)
        cx, cy = raster(pts)
        kk = (cy + 20000) * W1 + (cx + 20000)
        if len(kk):
            pos = np.clip(np.searchsorted(allk, kk), 0, len(allk) - 1)
            if (allk[pos] == kk).mean() > 0.3: continue        # a footprint already covers it
        fps.append({"pts": pts, "occ": "", "prim": "", "src": "lidar"})
        keys.append(kk); ids.append(np.full(len(cx), len(fps) - 1, np.int32))
    keys = np.concatenate(keys); ids = np.concatenate(ids)
    order = np.argsort(keys, kind="stable"); keys, ids = keys[order], ids[order]
    print(f"footprints: {len(fps)} ({sum(f['src'] == 'lidar' for f in fps)} from the lidar only), {len(keys)} cells", file=sys.stderr, flush=True)
    # Pass over the points.
    bz, bx, by, bsingle, bid = [], [], [], [], []
    total, nbytes, done = 0, 0, 0
    jobs = sorted(jobs, key=lambda j: (j[0], j[1]))
    with cf.ThreadPoolExecutor(3) as pool:
        for b0 in range(0, len(jobs), 12):
            for (ds, key, _), (lat, lon, z, cls, rn, nr, nb) in zip(jobs[b0:b0 + 12], pool.map(lambda j: read_points(j[0], j[1]), jobs[b0:b0 + 12])):
                total += len(z); nbytes += nb; done += 1
                ok = (cls != 7) & (cls != 18) & (cls != 9) & (cls != 17)
                c, inside = can.cell(lat, lon)
                ok &= inside
                owner = 1 if ds.startswith("NY") else 2
                o = can.owner[c[ok]]
                mine = np.zeros(len(z), bool); mine[np.nonzero(ok)[0]] = (o == 0) | (o == owner)
                can.owner[c[mine]] = owner
                g = mine & (cls == 2)
                np.add.at(can.gsum, c[g], z[g]); np.add.at(can.gcnt, c[g], 1)
                u = mine & (cls == 1)
                np.add.at(can.ucnt, c[u], 1)
                # Buildings: points in a footprint's 1 m cells.
                x, y = to_m(lat, lon)
                kk = (np.floor(y).astype(np.int64) + 20000) * W1 + (np.floor(x).astype(np.int64) + 20000)
                pos = np.searchsorted(keys, kk)
                hit = mine & (pos < len(keys))
                hit[hit] = keys[pos[hit]] == kk[hit]
                if hit.any():
                    bid.append(ids[pos[hit]]); bz.append(z[hit]); bx.append(x[hit].astype(np.float32)); by.append(y[hit].astype(np.float32))
                    bsingle.append((nr[hit] == 1) & (cls[hit] != 2))
                # Canopy: first returns that are not on a building's footprint.
                f1 = mine & (rn == 1) & ~hit      # roofs are not canopy
                np.maximum.at(can.maxz, c[f1], z[f1])
                np.add.at(can.fcnt, c[f1], 1); np.add.at(can.fground, c[f1 & (cls == 2)], 1)
            print(f"  {done}/{len(jobs)} nodes, {total} points, {nbytes / 1e6:.0f} MB", file=sys.stderr, flush=True)
    bid = np.concatenate(bid) if bid else np.zeros(0, np.int32); bz = np.concatenate(bz) if bz else np.zeros(0, np.float32)
    bx = np.concatenate(bx) if bx else np.zeros(0, np.float32); by = np.concatenate(by) if by else np.zeros(0, np.float32)
    bsingle = np.concatenate(bsingle) if bsingle else np.zeros(0, bool)
    return {"can": {k: getattr(can, k) for k in ("b", "mlat", "mlon", "dlat", "dlon", "rows", "cols", "gsum", "gcnt", "ucnt", "maxz", "fcnt", "fground", "owner")},
            "fps": fps, "bid": bid, "bz": bz, "bx": bx, "by": by, "bsingle": bsingle, "total": total, "nbytes": nbytes, "nodes": len(jobs)}

# ---- end of the pass ------------------------------------------------------------------------------------------

def finish(out, world, bounds, P):
    s, w, n, e = bounds
    can = Canopy.__new__(Canopy)
    for k, v in P["can"].items(): setattr(can, k, v)
    fps, bid, bz, bx, by, bsingle, total, nbytes = P["fps"], P["bid"], P["bz"], P["bx"], P["by"], P["bsingle"], P["total"], P["nbytes"]
    jobs_n = P["nodes"]
    mlat, mlon = can.mlat, can.mlon
    lat0, lon0 = (s + n) / 2, (w + e) / 2
    to_m = lambda lat, lon: ((np.asarray(lon) - lon0) * mlon, (np.asarray(lat) - lat0) * mlat)
    # Ground per cell: the mean of ground returns, gaps filled from the nearest, smoothed a little.
    from scipy import ndimage as nd
    R_, C_ = can.rows, can.cols
    gmean = np.where(can.gcnt > 0, can.gsum / np.maximum(can.gcnt, 1), np.nan).reshape(R_, C_)
    valid = np.isfinite(gmean)
    idx = nd.distance_transform_edt(~valid, return_distances=False, return_indices=True)
    ground = nd.gaussian_filter(gmean[tuple(idx)], 0.7)
    # Canopy height: the highest first return above the ground (the cell's tallest crown), with lone spikes (a tower,
    # a bird) cut to 10 m over the median of their neighbours; cover: the share of first returns that were not ground.
    top = np.where(np.isfinite(can.maxz), can.maxz, -1e9).reshape(R_, C_) - ground
    top = np.clip(top, 0, 80)
    med = nd.median_filter(top, size=3)
    top = np.minimum(top, med + 10).ravel()
    cnt = can.fcnt.astype(np.float64)
    metric = np.where(cnt > 0, 1 - can.fground / np.maximum(cnt, 1), 0)
    # Leaf-off, most first returns are off the ground wherever there are trees at all (twigs stop pulses), so that share
    # is not the crowns' cover. It is calibrated to it inside the lidar window, where every crown was measured
    # (bake/lidar.py): per 0.05 of the share, the mean fraction of the 15 m cells that measured crowns cover
    # (sum of pi r^2, capped at the cell), made non-decreasing. The cover stored is that calibration (DERIVED).
    share0 = np.where(can.gcnt + can.ucnt > 0, can.gcnt / np.maximum(can.gcnt + can.ucnt, 1), 1.0)
    calib = calibration(out, world, can, metric.reshape(R_, C_), top.reshape(R_, C_), share0.reshape(R_, C_))
    cover = np.interp(metric, calib["share"], calib["cover"])
    print("calibration", json.dumps(calib), file=sys.stderr)
    # A cell is canopy where its top stands over 3 m and the calibrated cover is at least 10 %.
    chm = np.clip(np.where((cover >= 0.1) & (top > 3), top, 0), 0, 63.5)
    share = np.where(can.gcnt + can.ucnt > 0, can.gcnt / np.maximum(can.gcnt + can.ucnt, 1), 1.0)
    covered = (can.owner > 0)
    # Buildings: per footprint and part, the points above the ground there.
    srt = np.argsort(bid, kind="stable"); bid, bz, bx, by, bsingle = bid[srt], bz[srt], bx[srt], by[srt], bsingle[srt]
    st0 = np.searchsorted(bid, np.arange(len(fps))); st1 = np.searchsorted(bid, np.arange(len(fps)), side="right")
    cell_of = lambda x, y: (np.clip(((y / mlat + lat0) - s) / can.dlat, 0, R_ - 1).astype(int), np.clip(((x / mlon + lon0) - w) / can.dlon, 0, C_ - 1).astype(int))
    sampler = lidar.ImagerySampler(out, world)
    rects, polys, stats = [], [], {"flat": 0, "gable": 0, "hip": 0, "shed": 0, "derived_height": 0, "derived_roof": 0, "measured": 0, "rect_parts": 0, "polygons": 0, "dropped": 0}
    runways = world["airports"][0]["runways"]
    def near_runway(x, y):
        for r in runways:
            (ax, ay), (cx, cy) = [to_m(p["lat"], p["lon"]) for p in r["ends"]]
            ax, ay, cx, cy = float(ax), float(ay), float(cx), float(cy)
            L = math.hypot(cx - ax, cy - ay); ux, uy = (cx - ax) / L, (cy - ay) / L
            t = (x - ax) * ux + (y - ay) * uy; d = abs((x - ax) * uy - (y - ay) * ux)
            if -300 < t < L + 300 and d < 450: return True
        return False
    for k, f in enumerate(fps):
        reg = regularise([tuple(p) for p in f["pts"]])
        if reg is None: stats["dropped"] += 1; continue
        px, py, pz, ps = bx[st0[k]:st1[k]], by[st0[k]:st1[k]], bz[st0[k]:st1[k]], bsingle[st0[k]:st1[k]]
        ci, cj = cell_of(px, py) if len(px) else (np.zeros(0, int), np.zeros(0, int))
        h = pz - ground[ci, cj] if len(px) else pz
        occ = f["occ"]
        cx, cy = f["pts"].mean(0)
        area = abs(np.sum(f["pts"][:, 0] * np.roll(f["pts"][:, 1], -1) - np.roll(f["pts"][:, 0], -1) * f["pts"][:, 1])) / 2
        klass = 0 if occ in ("Residential", "") and area < 600 else 1
        if near_runway(cx, cy) and area > 500: klass = 2
        # Heights are measured where at least 5 points hit the footprint and most were single returns (a roof, not a
        # crown over it); roof forms only from 12 points in a part.
        roofy = len(h) >= 5 and ps.mean() >= 0.5
        latlon = lambda x, y: (y / mlat + lat0, x / mlon + lon0)
        # Roof colour.
        pl = [latlon(x, y) for x, y in f["pts"][:: max(1, len(f["pts"]) // 16)]]
        clat, clon = latlon(cx, cy)
        col = sampler.mean([clat] + [a * 0.3 + clat * 0.7 for a, _ in pl], [clon] + [b * 0.3 + clon * 0.7 for _, b in pl]) or [110, 108, 104]
        if reg[0] == "poly":
            hh = float(np.percentile(h, 90)) if roofy else (3.5 if klass else 7.0)
            stats["polygons"] += 1; stats["derived_height" if not roofy else "measured"] += 1
            polys.append({"ring": [latlon(e_, n_) for n_, e_ in reg[1]], "eave": max(2.5, min(80, hh)), "klass": klass, "colour": col, "derived": not roofy})
            continue
        for (rx, ry, L, Wd, ang) in reg[1]:
            ca, sa = math.cos(ang), math.sin(ang)
            uu = (px - rx) * ca + (py - ry) * sa; vv = -(px - rx) * sa + (py - ry) * ca
            inr = (np.abs(uu) <= L / 2) & (np.abs(vv) <= Wd / 2)
            fit = fit_roof(uu[inr], vv[inr], h[inr], L, Wd) if roofy and inr.sum() >= 12 else None
            top = float(np.percentile(h[inr], 95)) if roofy and inr.sum() >= 5 else None
            if fit is None and top is not None and top >= 2.5:
                # Height measured, form DERIVED: houses a gable of 30 degrees under the measured top, others flat.
                if klass == 0: kind, ridge = "gable", top; eave = max(2.5, top - math.tan(math.radians(30)) * Wd / 2)
                else: kind, eave, ridge = "flat", top, top
                stats["derived_roof"] += 1; stats["measured_height_only"] = stats.get("measured_height_only", 0) + 1
                derived = True
            elif fit is None or fit[2] < 2.0:
                # DERIVED: houses a gable (2 storeys: eave 5.5 m, ridge by a 35 degree pitch), others flat (one 4.5 m storey).
                if klass == 0: kind, eave, ridge = "gable", 5.5, 5.5 + math.tan(math.radians(35)) * Wd / 2
                else: kind, eave, ridge = "flat", 4.5 if klass == 1 else 8.0, 4.5 if klass == 1 else 8.0
                stats["derived_roof"] += 1; stats["derived_height"] += 1
                derived = True
            else:
                kind, eave, ridge, _ = fit; derived = False; stats["measured"] += 1
            if kind == "shed-": kind, ang = "shed", ang + math.pi        # the high side is then +v
            stats[kind] += 1; stats["rect_parts"] += 1
            eave = max(2.5, min(60, eave)); ridge = max(eave, min(70, ridge))
            if kind != "flat" and ridge - eave < 0.6: kind = "flat"; eave = ridge
            rlat, rlon = latlon(rx, ry)
            rects.append({"lat": rlat, "lon": rlon, "L": L, "W": Wd, "angle": ang % (2 * math.pi), "kind": ROOF[kind], "eave": eave, "ridge": ridge, "klass": klass, "colour": col, "derived": derived})
    print(json.dumps(stats), file=sys.stderr)
    # Encode both products.
    S, Wd_, N, E = bounds
    Q = 65535
    qlat = lambda a: min(Q, max(0, int(round((a - S) / (N - S) * Q)))); qlon = lambda a: min(Q, max(0, int(round((a - Wd_) / (E - Wd_) * Q))))
    rb = bytearray()
    for r in sorted(rects, key=lambda r: (qlat(r["lat"]) >> 8, qlon(r["lon"]))):
        flags = r["kind"] | (r["klass"] << 2) | (16 if r["derived"] else 0)
        rb += struct.pack("<HHHHHBBB3B", qlat(r["lat"]), qlon(r["lon"]), min(65535, int(round(r["L"] * 10))), min(65535, int(round(r["W"] * 10))),
                          int(round(r["angle"] / (2 * math.pi) * 65536)) % 65536, flags, min(255, int(round(r["eave"] * 5))), min(255, int(round(r["ridge"] * 5))), *r["colour"])
    pb = bytearray()
    for p in polys:
        ring = p["ring"]
        la0, lo0 = qlat(ring[0][0]), qlon(ring[0][1])
        flags = (p["klass"] << 2) | (16 if p["derived"] else 0)
        pb += struct.pack("<HHBBB3B", la0, lo0, len(ring), flags, min(255, int(round(p["eave"] * 5))), *p["colour"])
        a0 = S + la0 / Q * (N - S); b0 = Wd_ + lo0 / Q * (E - Wd_)
        for la, lo in ring[1:]:
            pb += struct.pack("<hh", int(round((la - a0) * mlat / 0.25)), int(round((lo - b0) * mlon / 0.25)))
    header = {"format": 1, "bounds": {"south": S, "west": Wd_, "north": N, "east": E}, "q": Q, "metres_per_degree": [mlat, mlon],
              "rects": len(rects), "polygons": len(polys), "rect_bytes": len(rb), "polygon_bytes": len(pb), "stats": stats,
              "rect_record": "u16 lat q, u16 lon q (centre), u16 length/0.1 m, u16 width/0.1 m, u16 angle of the length axis from east (counter-clockwise, 2pi/65536), u8 flags (bits 0-1 roof 0 flat 1 gable 2 hip 3 shed (high side +v), bits 2-3 class 0 house 1 other 2 airport, bit 4 derived), u8 eave/0.2 m, u8 ridge/0.2 m, u8 r g b",
              "polygon_record": "u16 lat q, u16 lon q, u8 n, u8 flags, u8 eave/0.2 m, u8 r g b, (n-1) x (i16 north, i16 east)/0.25 m from vertex 0 (flat roofs)"}
    data = encode("SIMBLD1\0", header, bytes(rb) + bytes(pb))
    canopy_header = {"format": 1, "bounds": header["bounds"], "rows": R_, "cols": C_, "cell_m": CELL, "dlat": can.dlat, "dlon": can.dlon,
                     "planes": "u8 canopy height in whole metres (highest first return above the ground, spikes over 10 m above the 3 x 3 median cut); u8 crown cover in bits 2-4 (/7, calibrated, see cover_calibration) and the leaf-off ground share in bits 0-1 (0: under 0.08, 1: 0.08-0.16, 2: 0.16-0.24, 3: more)",
                     "covered_share": round(float(covered.mean()), 4), "cover_calibration": calib}
    hq = np.clip(np.round(chm), 0, 63).astype(np.uint8)
    cover = np.where(chm > 0, cover, 0); share = np.where(chm > 0, share, 0)
    packed = ((np.clip(np.round(cover * 7), 0, 7).astype(np.uint8) << 2) | np.clip(np.floor(share / 0.08), 0, 3).astype(np.uint8)).astype(np.uint8)
    packed[chm <= 0] = 0
    packed[~covered] = 0; hq[~covered] = 0
    cdata = encode("SIMCAN1\0", canopy_header, hq.tobytes() + packed.tobytes())
    entries = {}
    for kind, data_, prefix, ext in (("buildings", data, "buildings", "simbld.bin"), ("canopy", cdata, "canopy", "simgrid.bin")):
        sha = hashlib.sha256(data_).hexdigest()
        name = f"{prefix}-{sha[:12]}.{ext}"
        for old in os.listdir(out):
            if old.startswith(prefix + "-"): os.remove(os.path.join(out, old))
        open(os.path.join(out, name), "wb").write(data_)
        entries[kind] = {"file": name, "sha256": sha, "bytes": len(data_), "bounds": header["bounds"]}
    entries["buildings"].update({"rects": len(rects), "polygons": len(polys), "footprints": len(fps), "stats": stats})
    entries["canopy"].update({"rows": R_, "cols": C_, "cell_m": CELL, "canopy_over_3m": round(float((chm > 3).mean()), 3), "mean_cover": round(float(cover[covered].mean()), 3)})
    report = {"points_read": total, "laz_bytes": nbytes, "nodes": jobs_n, "depths": DEPTH, "window_depths": FINE_DEPTH}
    world["buildings"] = entries["buildings"]; world["canopy"] = entries["canopy"]
    world["sources"]["buildings"] = {"product": "FEMA/ORNL USA Structures (USA_Structures_View feature service) footprints, regularised; heights and roof forms fitted to USGS 3DEP lidar points",
                                     "licence": "U.S. Government Works (data.gov: https://www.usa.gov/government-works); 3DEP public domain",
                                     "url": STRUCTURES, "lidar": report, "method": "bake/wide.py header"}
    world["sources"]["canopy"] = {"product": "USGS 3DEP Lidar Point Cloud (EPT, usgs-lidar-public), coarse levels", "licence": "Public domain (U.S. Government work)",
                                  "lidar": report, "method": "bake/wide.py header: 15 m cells, highest first return above ground returns, cover, leaf-off ground share"}
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "stats"} for k, v in entries.items()}))

def calibration(out, world, can, metric, top, share):
    e = world["objects"]
    d = open(os.path.join(out, e["file"]), "rb").read()
    hl = struct.unpack_from("<I", d, 8)[0]; h = json.loads(d[12:12 + hl])
    t = np.frombuffer(d, dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("h", "u1"), ("r", "u1"), ("rgb", "u1", 3), ("f", "u1")]), count=h["trees"], offset=12 + hl)
    wb, Q, b = h["bounds"], h["q"], can.b
    lat = wb["south"] + t["la"] / Q * (wb["north"] - wb["south"]); lon = wb["west"] + t["lo"] / Q * (wb["east"] - wb["west"])
    i = ((lat - b[0]) / can.dlat).astype(int); j = ((lon - b[1]) / can.dlon).astype(int)
    area = np.zeros(metric.shape); tall = np.zeros(metric.shape)
    np.add.at(area, (i, j), np.pi * (t["r"] * 0.1) ** 2); np.maximum.at(tall, (i, j), t["h"] * 0.25)
    frac = np.minimum(1, area / (CELL * CELL))
    i0, j0 = int((wb["south"] - b[0]) / can.dlat) + 2, int((wb["west"] - b[1]) / can.dlon) + 2
    i1, j1 = int((wb["north"] - b[0]) / can.dlat) - 2, int((wb["east"] - b[1]) / can.dlon) - 2
    m, f = metric[i0:i1, j0:j1].ravel(), frac[i0:i1, j0:j1].ravel()
    share_axis, cover = [0.0], [0.0]
    for k in range(20):
        sel = (m >= k / 20) & (m < (k + 1) / 20 + (1e-9 if k == 19 else 0))
        if sel.sum() >= 50: share_axis.append((k + 0.5) / 20); cover.append(max(cover[-1], float(f[sel].mean())))
    share_axis.append(1.0); cover.append(cover[-1])
    tp, tl = top[i0:i1, j0:j1].ravel(), tall[i0:i1, j0:j1].ravel()
    s = tl > 5
    # Evergreen: per stored level of the cells' leaf-off ground share, the share of the window's measured crowns
    # (in those cells) that the 1 m analysis called evergreen.
    lev = np.clip(np.floor(share / 0.08), 0, 3).astype(int)[i, j]
    ev = [round(float(((t["f"] & 1)[lev == k]).mean()), 3) if (lev == k).sum() > 100 else 0.0 for k in range(4)]
    return {"evergreen_by_share_level": ev, "share": share_axis, "cover": [round(c, 3) for c in cover], "window_cells": int(m.size),
            "top_over_tallest_median": round(float(np.median(tp[s] / tl[s])), 3), "top_tallest_correlation": round(float(np.corrcoef(tp[s], tl[s])[0, 1]), 3)}

def encode(magic, header, body):
    hj = json.dumps(header, separators=(",", ":"), sort_keys=True).encode()
    hj += b" " * ((-len(hj)) % 4)
    z = zlib.compress(body, 9)
    return magic.encode() + struct.pack("<II", len(hj), len(z)) + hj + z

def parse_objects(data):
    """The lidar buildings of the objects product (bake/lidar.py's format): [{ring: [(lat, lon)]}]."""
    hl = struct.unpack_from("<I", data, 8)[0]
    h = json.loads(data[12:12 + hl])
    b, Q = h["bounds"], h["q"]
    mlat, mlon = h["metres_per_degree"]
    at = 12 + hl + h["tree_bytes"]
    out = []
    for _ in range(h["buildings"]):
        la, lo, n = struct.unpack_from("<HHB", data, at)
        lat0 = b["south"] + la / Q * (b["north"] - b["south"]); lon0 = b["west"] + lo / Q * (b["east"] - b["west"])
        at += 14
        ring = [(lat0, lon0)]
        for _ in range(n - 1):
            dn, de = struct.unpack_from("<hh", data, at); at += 4
            ring.append((lat0 + dn * 0.25 / mlat, lon0 + de * 0.25 / mlon))
        out.append({"ring": ring})
    return out

if __name__ == "__main__":
    args = sys.argv[1:]
    if "--ro-cache" in args:
        i = args.index("--ro-cache"); RO = os.path.abspath(args[i + 1]); del args[i:i + 2]
    main(os.path.abspath(args[0]))
