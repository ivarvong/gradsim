"""Trees and buildings near the airport, measured by airborne lidar (USGS 3DEP), as one compact product.

Sources (public domain, USGS 3DEP Lidar Point Cloud, Entwine Point Tile copies on AWS Open Data, bucket
`usgs-lidar-public`, read over HTTPS):
  - New York: NY_FEMAR2_Central_B1_2018 (FEMA Region 2 Central, USGS project NY_FEMAR2_Central_2018_D19)
  - Connecticut: CT_Statewide_B1_2016 (CT Statewide 2016, project CT_Statewide_C16), used only where New York has no
    points (east of the state line).
Their classification has ground (2), unclassified (1) and noise (7, 18) only: no building class. So:

1. Per 1 m cell (a latitude-longitude grid over WINDOW): the highest return that is not noise, water or a bridge deck
   (digital surface model, DSM); the mean of ground returns; the count of unclassified returns and of those that were
   the only return of their pulse.
2. Bare earth (DTM): ground means, gaps filled from the nearest ground cell, smoothed (Gaussian, sigma 1 m).
   Normalised surface (nDSM, height above ground) = DSM - DTM, gaps filled from the nearest cell.
3. Buildings: cells over 2.5 m whose unclassified returns, over 3 x 3 cells, are at least 75 % single returns (a roof stops the pulse;
   foliage and branches split it: the first-pulse / last-pulse criterion of Alharthy and Bethel 2002, "Heuristic
   filtering and 3D feature extraction from LIDAR data", ISPRS Archives 34(3A)) and whose surface is locally smooth
   (|Laplacian of the nDSM smoothed at sigma 1 m| under 0.5 m per cell^2), closed then opened by one cell, grown back by
   one cell where still over 2 m (the smoothing eats roof edges), and grouped into connected parts. A part is
   kept from 40 m2 up, from 2.5 m tall, and if it fills at least 55 % of its minimum-area rectangle (parked aircraft
   and other cross-shaped things do not). Footprint: that rectangle if the part fills 80 % of it, else the part's
   outline simplified to 1 m (Douglas-Peucker). Height: the 90th percentile of the part's nDSM; a rectangular part
   whose middle third along its long axis stands 1 m above its long edges gets a gable roof (ridge the 95th
   percentile of the middle, eaves the 20th percentile of the edges). Roof colour: the mean of the NAIP tiles' pixels
   inside the footprint.
4. Trees: the nDSM elsewhere over 3 m (the canopy height model, CHM), smoothed (sigma 1 m); treetops are its local
   maxima in a window that widens with height, W = 2.51503 + 0.00901 h^2 metres (deciduous, Popescu and Wynne 2004,
   "Seeing the trees in the forest", Photogramm. Eng. Remote Sens. 70(5)), and each canopy cell belongs to its nearest
   treetop (a Voronoi partition of the canopy mask, standing in for marker-controlled watershed, Meyer and Beucher
   1990). Crown radius: sqrt(area / pi) of its cells, 1.5 to 12 m. Height: the CHM at the top. Evergreen: the share of
   ground returns under the crown below 12 % (CHOSEN), as conifer crowns stop a leaf-off pulse where bare branches do
   not; meaningful only because both flights were leaf-off (their GPS times, recorded below, are in spring).
   Colour: the mean NAIP pixel under the inner 60 % of the crown (summer foliage; the shader applies the season).
Nothing is placed: every tree and building here is one the lidar measured. Within 60 m of a runway's pavement
nothing is kept (the 2018 flight saw parked aircraft and vehicles; no trees or buildings stand there).

Output <out>/objects-<sha12>.simobj.bin:
  "SIMOBJ1\\0", u32 header length, header JSON (bounds, counts, quantisation, layout), then
  trees:      u16 lat q, u16 lon q, u8 height (0.25 m), u8 crown radius (0.1 m), u8 r, g, b (sRGB), u8 flags (1 evergreen)
  buildings:  u16 lat q, u16 lon q (first vertex), u8 vertex count n, u8 roof kind (0 flat, 1 gable), u16 height (0.05 m),
              u16 eave height (0.05 m), u8 r, g, b, u8 ridge vertex (gable: index of the first ridge end), then n - 1 vertex
              offsets as i16 pairs in 0.25 m (north, east) from the first. Little-endian, 2-byte aligned per record.
"""
import concurrent.futures as cf, datetime, hashlib, io, json, math, os, struct, sys, urllib.request
import numpy as np

EPT = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/"
DATASETS = [{"name": "NY_FEMAR2_Central_B1_2018", "project": "NY_FEMAR2_Central_2018_D19", "state": "NY"},
            {"name": "CT_Statewide_B1_2016", "project": "CT_Statewide_C16", "state": "CT"}]
R = 6378137.0
CELL = 1.0                      # metres
MIN_SPACING = 0.6               # finest EPT level read: node point spacing at or above this (ground metres)

def window(airport, runways):
    """The area measured: about 3.7 km around the airport reference point, stretched north-west to cover the runway 16
    final approach (CHOSEN to fit the time to fetch and process the points: about 240 million)."""
    lat0, lon0 = airport["lat"], airport["lon"]
    return {"south": round(lat0 - 0.031, 4), "north": round(lat0 + 0.036, 4), "west": round(lon0 - 0.0445, 4), "east": round(lon0 + 0.0445, 4)}

def mlat_mlon(lat):
    return 110950.0, 111320.0 * math.cos(math.radians(lat))

def merc(lat, lon):
    return math.radians(lon) * R, R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))

def get(url, path=None, tries=4):
    if path and os.path.exists(path):
        return open(path, "rb").read()
    for t in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                data = r.read()
            if path:
                open(path + ".part", "wb").write(data); os.replace(path + ".part", path)
            return data
        except Exception as e:
            if t == tries - 1:
                raise
            print("retry", url, e, file=sys.stderr)

def nodes(ds, cache, win):
    """EPT nodes intersecting the window down to the depth whose point spacing is MIN_SPACING."""
    base = EPT + ds["name"]
    meta = json.loads(get(base + "/ept.json", os.path.join(cache, "ept.json")))
    b, span = meta["bounds"], meta["span"]
    width = b[3] - b[0]
    scale = 1 / math.cos(math.radians(0.5 * (win["south"] + win["north"])))
    depth = max(d for d in range(0, 20) if width / 2 ** d / span / scale >= MIN_SPACING)
    x0, y0 = merc(win["south"], win["west"]); x1, y1 = merc(win["north"], win["east"])
    hier = {}
    def h(key):
        if key not in hier:
            hier[key] = json.loads(get(f"{base}/ept-hierarchy/{key}.json", os.path.join(cache, f"h-{key}.json")))
        return hier[key]
    out = []
    def walk(key, table):
        d, x, y, z = map(int, key.split("-"))
        w = width / 2 ** d
        nx0, ny0 = b[0] + x * w, b[1] + y * w
        if nx0 > x1 or nx0 + w < x0 or ny0 > y1 or ny0 + w < y0:
            return
        n = table.get(key)
        if n is None:
            return
        if n == -1:
            table = h(key); n = table[key]
        if n > 0:
            out.append((key, n))
        if d < depth:
            for dx in (0, 1):
                for dy in (0, 1):
                    for dz in (0, 1):
                        walk(f"{d + 1}-{2 * x + dx}-{2 * y + dy}-{2 * z + dz}", table)
    walk("0-0-0-0", h("0-0-0-0"))
    return meta, depth, out

class Grid:
    def __init__(self, win):
        self.win = win
        mlat, mlon = mlat_mlon(0.5 * (win["south"] + win["north"]))
        self.dlat, self.dlon = CELL / mlat, CELL / mlon
        self.rows = int(math.ceil((win["north"] - win["south"]) / self.dlat))
        self.cols = int(math.ceil((win["east"] - win["west"]) / self.dlon))
        n = self.rows * self.cols
        self.dsm = np.full(n, -np.inf, np.float32)
        self.gsum = np.zeros(n, np.float32); self.gcnt = np.zeros(n, np.uint16)
        self.ucnt = np.zeros(n, np.uint16); self.single = np.zeros(n, np.uint16)
        self.owner = np.zeros(n, np.uint8)            # which dataset filled the cell (1-based), 0 none

    def add(self, x, y, z, cls, nret, owner):
        lon = np.degrees(x / R); lat = np.degrees(2 * np.arctan(np.exp(y / R)) - np.pi / 2)
        i = np.floor((lat - self.win["south"]) / self.dlat).astype(np.int64)
        j = np.floor((lon - self.win["west"]) / self.dlon).astype(np.int64)
        ok = (i >= 0) & (i < self.rows) & (j >= 0) & (j < self.cols) & (cls != 7) & (cls != 18) & (cls != 9) & (cls != 17)
        k = (i * self.cols + j)[ok]; z = z[ok].astype(np.float32); cls = cls[ok]; nret = nret[ok]
        o = self.owner[k]
        mine = (o == 0) | (o == owner)
        k, z, cls, nret = k[mine], z[mine], cls[mine], nret[mine]
        self.owner[k] = owner
        np.maximum.at(self.dsm, k, z)
        g = cls == 2
        np.add.at(self.gsum, k[g], z[g]); np.add.at(self.gcnt, k[g], 1)
        u = cls == 1
        np.add.at(self.ucnt, k[u], 1); np.add.at(self.single, k[u & (nret == 1)], 1)
        return int(len(k))

def read_node(ds, cache, key):
    import laspy
    path = os.path.join(cache, key + ".laz")
    data = get(f"{EPT}{ds['name']}/ept-data/{key}.laz", path)
    las = laspy.read(io.BytesIO(data))
    t = np.asarray(las.gps_time)
    return (np.asarray(las.x), np.asarray(las.y), np.asarray(las.z), np.asarray(las.classification).astype(np.uint8),
            np.asarray(las.number_of_returns).astype(np.uint8), (float(t.min()), float(t.max())) if len(t) else None, len(data))

def gps_date(t):
    # Adjusted standard GPS time (LAS 1.4 global encoding bit): GPS seconds minus 1e9. GPS epoch 1980-01-06, 18 leap seconds by 2017.
    return (datetime.datetime(1980, 1, 6, tzinfo=datetime.timezone.utc) + datetime.timedelta(seconds=t + 1e9 - 18)).date().isoformat()

def accumulate(inputs, win):
    grid = Grid(win)
    report = []
    for owner, ds in enumerate(DATASETS, 1):
        cache = os.path.join(inputs, "lidar", ds["name"]); os.makedirs(cache, exist_ok=True)
        meta, depth, todo = nodes(ds, cache, win)
        total, used, nbytes, times = 0, 0, 0, []
        print(f"{ds['name']}: {len(todo)} nodes to depth {depth}, {sum(n for _, n in todo)} points", file=sys.stderr, flush=True)
        keys = sorted(todo)
        with cf.ThreadPoolExecutor(6) as pool:
            # In batches, so that decoded points never pile up ahead of the accumulation.
            for b0 in range(0, len(keys), 24):
                for x, y, z, cls, nret, tr, nb in pool.map(lambda kn: read_node(ds, cache, kn[0]), keys[b0:b0 + 24]):
                    total += len(x); nbytes += nb
                    used += grid.add(x, y, z, cls, nret, owner)
                    if tr: times.append(tr)
                if b0 % 480 == 0:
                    print(f"  {b0}/{len(keys)} nodes, {total} points", file=sys.stderr, flush=True)
        dates = sorted({gps_date(a) for a, _ in times} | {gps_date(b) for _, b in times}) if times else []
        report.append({"dataset": ds["name"], "usgs_project": ds["project"], "state": ds["state"], "ept": EPT + ds["name"] + "/ept.json",
                       "depth": depth, "nodes": len(todo), "points_read": total, "points_used": used, "laz_bytes": nbytes,
                       "flown": [dates[0], dates[-1]] if dates else None,
                       "points_total_in_dataset": meta["points"]})
    return grid, report

def nearest_fill(a, valid):
    from scipy.ndimage import distance_transform_edt
    if valid.all():
        return a
    idx = distance_transform_edt(~valid, return_distances=False, return_indices=True)
    return a[tuple(idx)]

def analyse(grid):
    from scipy import ndimage as nd
    H, W = grid.rows, grid.cols
    dsm = grid.dsm.reshape(H, W); gcnt = grid.gcnt.reshape(H, W).astype(np.float32)
    ucnt = grid.ucnt.reshape(H, W).astype(np.float32); single = grid.single.reshape(H, W).astype(np.float32)
    covered = grid.owner.reshape(H, W) > 0
    gmean = np.where(gcnt > 0, grid.gsum.reshape(H, W) / np.maximum(gcnt, 1), 0)
    dtm = nd.gaussian_filter(nearest_fill(gmean, gcnt > 0), 1.0)
    dsm_f = nearest_fill(dsm, np.isfinite(dsm))
    ndsm = np.clip(dsm_f - dtm, 0, 80).astype(np.float32)
    ndsm[~covered] = 0
    del dsm_f
    # Single-return share over each 3 x 3 cells (one cell holds about 4 returns: too few for a share on its own).
    us, ss = nd.uniform_filter(ucnt, 3), nd.uniform_filter(single, 3)
    frac = np.where(us > 0, ss / np.maximum(us, 1e-6), 0)
    lap = np.abs(nd.laplace(nd.gaussian_filter(ndsm, 1.0)))
    roof = (ndsm > 2.5) & (frac >= 0.75) & (lap < 0.5)
    roof = nd.binary_opening(nd.binary_closing(roof, iterations=1), iterations=1)
    # The smoothing eats a roof's edge cells: grow back one cell where the surface is still raised.
    roof = nd.binary_dilation(roof, iterations=1) & (ndsm > 2.0)
    return {"dtm": dtm, "ndsm": ndsm, "roof": roof, "gcnt": gcnt, "ucnt": ucnt, "covered": covered}

def min_area_rect(points):
    """Minimum-area enclosing rectangle by rotating calipers over the convex hull (Freeman and Shapira 1975)."""
    from scipy.spatial import ConvexHull
    if len(points) < 3:
        return None
    try:
        hull = points[ConvexHull(points).vertices]
    except Exception:
        return None
    best = None
    for k in range(len(hull)):
        e = hull[(k + 1) % len(hull)] - hull[k]
        L = math.hypot(*e)
        if L == 0: continue
        u = e / L; v = np.array([-u[1], u[0]])
        a, b = hull @ u, hull @ v
        area = (a.max() - a.min()) * (b.max() - b.min())
        if best is None or area < best[0]:
            best = (area, u, v, a.min(), a.max(), b.min(), b.max())
    area, u, v, a0, a1, b0, b1 = best
    corners = [u * a + v * b for a, b in ((a0, b0), (a1, b0), (a1, b1), (a0, b1))]
    return area, np.array(corners), u, v, (a0, a1, b0, b1)

def simplify(points, tol):
    """Douglas-Peucker on a closed ring (list of (n, e))."""
    pts = list(points)
    if len(pts) < 4: return pts
    def rec(a, b):
        (ay, ax), (by, bx) = pts[a], pts[b]
        dx, dy = bx - ax, by - ay; L = math.hypot(dx, dy) or 1e-9
        best, at = -1, -1
        for k in range(a + 1, b):
            d = abs((pts[k][1] - ax) * dy - (pts[k][0] - ay) * dx) / L
            if d > best: best, at = d, k
        if best > tol: return rec(a, at)[:-1] + rec(at, b)
        return [pts[a], pts[b]]
    far = max(range(len(pts)), key=lambda k: (pts[k][0] - pts[0][0]) ** 2 + (pts[k][1] - pts[0][1]) ** 2)
    ring = rec(0, far)[:-1] + rec(far, len(pts) - 1)
    return ring[:-1] if ring[0] == ring[-1] else ring

def runway_clearance(grid, runways, margin=60):
    """Cells within `margin` metres of any runway's pavement."""
    mlat, mlon = CELL / grid.dlat, CELL / grid.dlon
    ii, jj = np.mgrid[0:grid.rows, 0:grid.cols]
    n = (ii + 0.5) * CELL; e = (jj + 0.5) * CELL
    block = np.zeros((grid.rows, grid.cols), bool)
    for r in runways:
        (a, b) = [((p["lat"] - grid.win["south"]) * mlat, (p["lon"] - grid.win["west"]) * mlon) for p in r["ends"]]
        L = math.hypot(b[0] - a[0], b[1] - a[1]); u = ((b[0] - a[0]) / L, (b[1] - a[1]) / L)
        s = (n - a[0]) * u[0] + (e - a[1]) * u[1]; c = np.abs((n - a[0]) * u[1] - (e - a[1]) * u[0])
        half = r.get("width_ft", 150) * 0.3048 / 2
        block |= (s > -margin) & (s < L + margin) & (c < half + margin)
    return block

class ImagerySampler:
    """Colours from the baked NAIP tiles (the finest level that covers a point)."""
    def __init__(self, out, world):
        from PIL import Image
        self.Image = Image
        e = world.get("imagery")
        self.index = json.load(open(os.path.join(out, e["file"]))) if e else None
        self.dir = os.path.join(out, e["dir"]) if e else None
        self.have = {(k, x, y) for k, x, y, *_ in self.index["tiles"]} if e else set()
        self.cache = {}
    def tile(self, key):
        if key not in self.cache:
            if len(self.cache) > 300: self.cache.clear()
            self.cache[key] = np.asarray(self.Image.open(os.path.join(self.dir, "%d-%d-%d.webp" % key)).convert("RGB")).astype(np.float64)
        return self.cache[key]
    def mean(self, lats, lons):
        """Mean linear colour of the points, returned as sRGB bytes; None without imagery."""
        if not self.index: return None
        b = self.index["bounds"]
        u = (np.asarray(lons) - b["west"]) / (b["east"] - b["west"]); v = (np.asarray(lats) - b["south"]) / (b["north"] - b["south"])
        acc = []
        for k in range(self.index["levels"] - 1, -1, -1):
            n = 2 ** k
            x, y = int(u.mean() * n), int(v.mean() * n)
            if (k, x, y) in self.have:
                img = self.tile((k, x, y))
                px = np.clip(((u * n - x) * 240 + 8).astype(int), 0, 255); py = np.clip(((1 - (v * n - y)) * 240 + 8).astype(int), 0, 255)
                c = img[py, px] / 255.0
                lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).mean(axis=0)
                return [int(round(255 * (12.92 * x if x <= 0.0031308 else 1.055 * x ** (1 / 2.4) - 0.055))) for x in np.clip(lin, 0, 1)]
        return None

def extract(grid, A, runways, sampler):
    from scipy import ndimage as nd
    import rasterio.features
    H, W = grid.rows, grid.cols
    ndsm = A["ndsm"]
    block = runway_clearance(grid, runways)
    lat_of = lambda i: grid.win["south"] + (i + 0.5) * grid.dlat
    lon_of = lambda j: grid.win["west"] + (j + 0.5) * grid.dlon
    # Buildings.
    labels, n = nd.label(A["roof"] & ~block)
    buildings = []
    for idx, sl in enumerate(nd.find_objects(labels), 1):
        if sl is None: continue
        part = labels[sl] == idx
        area = int(part.sum())
        if area < 40: continue
        hs = ndsm[sl][part]
        height = float(np.percentile(hs, 90))
        if height < 2.5 or height > 80: continue
        ii, jj = np.nonzero(part)
        pts = np.stack([ii + sl[0].start + 0.5, jj + sl[1].start + 0.5], 1) * CELL
        # Rectangle from the cell corners, so a one-cell-wide part still has width.
        corners = np.concatenate([pts + d for d in (np.array([0.5, 0.5]), np.array([-0.5, 0.5]), np.array([0.5, -0.5]), np.array([-0.5, -0.5]))])
        rect = min_area_rect(corners)
        if rect is None: continue
        rarea, rc, u, v, (a0, a1, b0, b1) = rect
        fill = area * CELL * CELL / rarea
        if fill < 0.55: continue
        roof_kind, eave = 0, height
        if fill >= 0.8:
            ring = [tuple(p) for p in rc]
            # Gable: the long axis's middle third against its two long edges.
            long_u = (a1 - a0) >= (b1 - b0)
            along, across = (u, v) if long_u else (v, u)
            c0, c1 = (b0, b1) if long_u else (a0, a1)
            t = (pts @ across - c0) / max(c1 - c0, 1e-6)
            mid, edge = hs[(t > 1 / 3) & (t < 2 / 3)], hs[(t < 0.2) | (t > 0.8)]
            if len(mid) > 4 and len(edge) > 4 and min(a1 - a0, b1 - b0) < 25:
                ridge, eaves = float(np.percentile(mid, 95)), float(np.percentile(edge, 20))
                if ridge - eaves > 1.0 and eaves > 2.0:
                    roof_kind, height, eave = 1, ridge, eaves
            if roof_kind == 1:
                # Order the ring so that edges 0-1 and 2-3 are the short (gable) ends.
                e01 = np.linalg.norm(rc[1] - rc[0]); e12 = np.linalg.norm(rc[2] - rc[1])
                if e01 > e12: ring = ring[1:] + ring[:1]
        else:
            shapes = list(rasterio.features.shapes(part.astype(np.uint8), mask=part, connectivity=4))
            if not shapes: continue
            geom = max(shapes, key=lambda s: len(s[0]["coordinates"][0]))[0]
            outer = [((y + sl[0].start) * CELL, (x + sl[1].start) * CELL) for x, y in geom["coordinates"][0]]
            ring = simplify(outer[:-1], 1.0)
            if len(ring) < 3 or len(ring) > 60: continue
        # Roof colour from the imagery inside the footprint (a subsample of its cells).
        step = max(1, len(pts) // 200)
        colour = sampler.mean([lat_of(p[0] / CELL - 0.5) for p in pts[::step]], [lon_of(p[1] / CELL - 0.5) for p in pts[::step]]) or [110, 108, 104]
        buildings.append({"ring": ring, "height": height, "eave": eave, "kind": roof_kind, "colour": colour, "area": area})
    # Trees.
    chm = np.where((ndsm > 3) & ~A["roof"] & ~block & A["covered"], ndsm, 0).astype(np.float32)
    building_mask = nd.binary_dilation(labels > 0, iterations=2)
    chm[building_mask] = 0
    smooth = nd.gaussian_filter(chm, 1.0)
    tops = np.zeros_like(chm, bool)
    # Variable window: one maximum filter per window size, each applied where the CHM's height asks for it.
    for wsize in range(3, 15, 2):
        hmin = math.sqrt(max(wsize - 2 - 2.51503, 0) / 0.00901) if wsize > 3 else 0
        hmax = math.sqrt(max(wsize - 2.51503, 0) / 0.00901)
        band = (smooth >= hmin) & (smooth < hmax) if wsize < 13 else (smooth >= hmin)
        if not band.any(): continue
        mx = nd.maximum_filter(smooth, size=wsize)
        tops |= band & (smooth == mx) & (smooth > 3)
    ti, tj = np.nonzero(tops)
    canopy = smooth > 2.0
    marker = np.zeros_like(chm, np.int32); marker[ti, tj] = np.arange(1, len(ti) + 1)
    from scipy.ndimage import distance_transform_edt
    dist, nearest = distance_transform_edt(marker == 0, return_indices=True)
    owner = marker[nearest[0], nearest[1]]
    owner[~canopy | (dist > 12)] = 0
    areas = np.bincount(owner.ravel(), minlength=len(ti) + 1)
    gcnt, ucnt = A["gcnt"], A["ucnt"]
    gsum_t = np.bincount(owner.ravel(), weights=gcnt.ravel(), minlength=len(ti) + 1)
    usum_t = np.bincount(owner.ravel(), weights=ucnt.ravel(), minlength=len(ti) + 1)
    trees = []
    for k in range(len(ti)):
        i, j = ti[k], tj[k]
        a = areas[k + 1]
        if a < 3: continue
        radius = float(np.clip(math.sqrt(a / math.pi) * CELL, 1.5, 12.0))
        h = float(chm[max(i - 1, 0):i + 2, max(j - 1, 0):j + 2].max())
        ground_share = gsum_t[k + 1] / max(gsum_t[k + 1] + usum_t[k + 1], 1)
        trees.append({"i": int(i), "j": int(j), "height": h, "radius": radius, "evergreen": bool(ground_share < 0.12), "ground_share": float(ground_share)})
    # Tree colour: the inner 60 % of the crown, sampled on a ring of points (cheap, and enough for a mean).
    ang = np.linspace(0, 2 * math.pi, 9)[:-1]
    for t in trees:
        rr = t["radius"] * 0.6 / CELL
        ii = np.concatenate([[t["i"]], t["i"] + rr * np.sin(ang), t["i"] + 0.5 * rr * np.sin(ang)])
        jj = np.concatenate([[t["j"]], t["j"] + rr * np.cos(ang), t["j"] + 0.5 * rr * np.cos(ang)])
        t["colour"] = sampler.mean([lat_of(x) for x in ii], [lon_of(y) for y in jj]) or [60, 75, 50]
    return buildings, trees

def encode(grid, buildings, trees, header):
    win = grid.win
    Q = 65535
    clampq = lambda x: min(Q, max(0, int(round(x))))
    q = lambda lat, lon: (clampq((lat - win["south"]) / (win["north"] - win["south"]) * Q), clampq((lon - win["west"]) / (win["east"] - win["west"]) * Q))
    tb = bytearray()
    for t in sorted(trees, key=lambda t: (t["i"], t["j"])):
        la, lo = q(win["south"] + (t["i"] + 0.5) * grid.dlat, win["west"] + (t["j"] + 0.5) * grid.dlon)
        tb += struct.pack("<HHBBBBBB", la, lo, min(255, int(round(t["height"] / 0.25))), min(255, int(round(t["radius"] / 0.1))), *t["colour"], 1 if t["evergreen"] else 0)
    bb = bytearray()
    for b in sorted(buildings, key=lambda b: (round(b["ring"][0][0]), round(b["ring"][0][1]))):
        ring = b["ring"]
        n0, e0 = ring[0]
        la, lo = q(win["south"] + n0 * grid.dlat / CELL, win["west"] + e0 * grid.dlon / CELL)
        # Offsets from the quantised first vertex, so that decoding is exact to 0.25 m.
        qn0 = la / Q * (win["north"] - win["south"]) / grid.dlat * CELL
        qe0 = lo / Q * (win["east"] - win["west"]) / grid.dlon * CELL
        rec = struct.pack("<HHBBHHBBBB", la, lo, len(ring), b["kind"], min(65535, int(round(b["height"] / 0.05))), min(65535, int(round(b["eave"] / 0.05))), *b["colour"], 0)
        for n, e in ring[1:]:
            rec += struct.pack("<hh", int(round((n - qn0) / 0.25)), int(round((e - qe0) / 0.25)))
        bb += rec
    header = {**header, "bounds": win, "q": Q, "trees": len(trees), "buildings": len(buildings), "tree_bytes": len(tb), "building_bytes": len(bb),
              "tree_record": "u16 lat q, u16 lon q, u8 height/0.25 m, u8 crown radius/0.1 m, u8 r g b, u8 flags (1 evergreen)",
              "building_record": "u16 lat q, u16 lon q, u8 n, u8 roof (0 flat, 1 gable: edges 0-1 and 2-3 are the gable ends), u16 height/0.05 m, u16 eave/0.05 m, u8 r g b, u8 0, (n-1) x (i16 north, i16 east)/0.25 m from vertex 0",
              "metres_per_degree": [CELL / grid.dlat, CELL / grid.dlon]}
    hj = json.dumps(header, separators=(",", ":"), sort_keys=True).encode()
    hj += b" " * ((-len(hj)) % 4)
    return b"SIMOBJ1\0" + struct.pack("<I", len(hj)) + hj + bytes(tb) + bytes(bb)

def bake(out, inputs, world):
    airport = world["airports"][0]
    win = window(airport, airport["runways"])
    # The extraction is cached (by window, cell and this file's text): re-encoding does not redo the analysis.
    tag = hashlib.sha256((json.dumps(win, sort_keys=True) + open(__file__).read().split("def encode(")[0] + str(world.get("imagery", {}).get("sha256"))).encode()).hexdigest()[:16]
    memo = os.path.join(inputs, "lidar", f"extract-{tag}.json")
    if os.path.exists(memo):
        m = json.load(open(memo)); report, buildings, trees, cover, shape = m["report"], m["buildings"], m["trees"], m["canopy_cover"], m["grid"]
        grid = Grid.__new__(Grid); grid.win = win
        mlat, mlon = mlat_mlon(0.5 * (win["south"] + win["north"])); grid.dlat, grid.dlon = CELL / mlat, CELL / mlon
        grid.rows, grid.cols = shape
    else:
        grid, report = accumulate(inputs, win)
        print("analysing", file=sys.stderr, flush=True)
        A = analyse(grid)
        sampler = ImagerySampler(out, world)
        buildings, trees = extract(grid, A, airport["runways"], sampler)
        cover = round(float((A["ndsm"] > 3).mean()), 3)
        for b in buildings: b["ring"] = [[float(a), float(c)] for a, c in b["ring"]]
        json.dump({"report": report, "buildings": buildings, "trees": trees, "canopy_cover": cover, "grid": [grid.rows, grid.cols]}, open(memo, "w"))
    ev = sum(t["evergreen"] for t in trees)
    hs = np.array([t["height"] for t in trees]) if trees else np.zeros(1)
    stats = {"trees": len(trees), "evergreen": ev, "tree_height_m": {"median": round(float(np.median(hs)), 1), "p95": round(float(np.percentile(hs, 95)), 1)},
             "buildings": len(buildings), "gable": sum(b["kind"] == 1 for b in buildings),
             "building_height_m": {"median": round(float(np.median([b["height"] for b in buildings])), 1) if buildings else 0},
             "canopy_cover": cover, "grid": [grid.rows, grid.cols], "cell_m": CELL}
    header = {"format": 1, "stats": stats}
    data = encode(grid, buildings, trees, header)
    sha = hashlib.sha256(data).hexdigest()
    name = f"objects-{sha[:12]}.simobj.bin"
    for old in os.listdir(out):
        if old.startswith("objects-"): os.remove(os.path.join(out, old))
    open(os.path.join(out, name), "wb").write(data)
    entry = {"file": name, "sha256": sha, "bytes": len(data), "bounds": win, **stats}
    source = {"product": "USGS 3DEP Lidar Point Cloud (Entwine Point Tiles on AWS Open Data, usgs-lidar-public)", "licence": "Public domain (U.S. Government work)",
              "datasets": report, "method": "bake/lidar.py header: DSM/DTM at 1 m, single-return roofs, variable-window treetops, Voronoi crowns",
              "colour": "roofs and crowns from the baked NAIP tiles (imagery entry)"}
    return entry, source

if __name__ == "__main__":
    out = sys.argv[1]
    world = json.load(open(os.path.join(out, "world.json")))
    entry, source = bake(out, os.path.join(os.path.dirname(os.path.abspath(__file__)), "inputs"), world)
    world["objects"] = entry; world["sources"]["objects"] = source
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    print(json.dumps(entry), json.dumps(source["datasets"]))
