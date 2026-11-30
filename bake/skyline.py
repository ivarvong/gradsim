"""Buildings and bridges of a city region as the eye sees them from a height: real footprints, lidar heights,
setbacks and spires where the points show them, bridge decks and towers from the lidar's bridge class.

Sources (U.S. Government works, public domain):
  - FEMA / Oak Ridge National Laboratory "USA Structures" footprints (FEMA's USA_Structures_View feature service; the
    New York City footprints are NGA's, imagery of 2013-08-15 as the IMAGE_DATE field states; licence: U.S. Government
    Works per data.gov). Its HEIGHT field (NGA, "Unverified") is kept as a fallback only: it is wrong for towers (85.6 m
    for the Empire State Building, 183.7 m for One World Trade Center).
  - USGS 3DEP lidar, Entwine Point Tiles on AWS Open Data (`usgs-lidar-public`, dataset NY_NewYorkCity; GPS times
    2013-08 to 2014-04, see the manifest), classes: 1 unclassified (roofs are here: there is no building class),
    2 ground, 9 water, 17 (flight-line overlap here, not bridge decks: see step 5), 7/18 noise. Heights NAVD88, made ellipsoidal with the region tile's GEOID18.
    New Jersey has no points in this dataset: its buildings keep the footprint's HEIGHT or a DERIVED one.

Method (each step CHOSEN where not cited):
  1. Two rasters of the points: 2 m cells from EPT depth 7 (about 1.5 m point spacing) over the near box
     (NEAR, lower Manhattan to Long Island City), 5 m cells from depth 5 (5.8 m) over the whole dataset in the tile.
     Per cell: the highest return of class 1 or 17 (the surface), the mean of ground returns, the lowest class-1/17
     return, the highest class-17 return, the mean water return.
  1b. Despiking (`despike`): surface cells above 560 m NAVD88 dropped (nothing stands higher), and on the 5 m raster
     cells 60 m or more above the median of their 5 x 5 neighbourhood (aircraft on the airports' approaches, birds).
  2. Per footprint (shapely, projected to metres about its cell): the cells whose centres fall inside, the outline
     eroded by one cell so walls' edge returns and the street do not count. Ground: the 10th percentile of the DTM in
     the footprint grown by 6 m. Roof: the 90th percentile of the surface (Alharthy and Bethel 2002 use percentiles of
     the same kind). Fewer than 4 cells (or no lidar): the footprint's HEIGHT field (flagged NGA), else 9 m (DERIVED).
  3. Setbacks, where the 2 m raster covers a footprint 40 m tall or more and 300 m2 or larger: the surface heights
     are clustered into up to four tiers (1-D k-means on the cells, tiers merged unless 10 % and 8 m apart); each
     tier above the first is the part of the footprint whose cells reach it (rasterio's polygonisation of the mask,
     opened by one cell, simplified to 1.5 m, intersected with the footprint), kept when over 60 m2. Each tier is a
     prism from the ground to the tier's median height (the tiers stack like a wedding cake).
  4. Spires and masts: the highest cell of a footprint 25 m or more above its top tier becomes a 3 x 3 m prism to that
     height (the mast is thinner; lidar sees only a few returns on it, so its true top may be higher).
  5. Bridges: the dataset's class 17 is not bridge decks here (it lies in stripes along the flight lines, flight-line
     overlap), so a bridge is what stands 8 m or more above open water (NLCD 11, one node in from every shore, so piers
     and quays are left out), in connected parts spanning 120 m or more; only the spans over water are drawn (approach
     viaducts over land are not found). Decks: blocks of 30 m, each a 3 m slab under its 60th-percentile surface;
     towers: connected cells 20 to 200 m above their block's deck, 30 to 4000 m2, an oriented rectangle from the water
     up to their 95th percentile. Cables and trusses are not drawn (too few returns to place them honestly).
  6. Footprints simplified by Douglas-Peucker: 0.5 m within 3 km of the region's focus, 1.5 m to 8 km, 3 m beyond;
     rings of more than 60 points simplified again.

Product: skyline-<sha12>-<ring>.simsky.bin, one file per distance ring from the region's focus (the default eye), so
the near city arrives first. Each is a SIMSKY1 file:
  "SIMSKY1\0", u32 header bytes, header JSON, then parts. Header: {"kind", "ring", "cells": [{"lat", "lon", "first",
  "parts", "top"}], ...}. A part: u8 kind (0 building tier, 1 spire, 2 bridge deck, 3 bridge tower), u8 points n,
  u8 flags (bit 0 lidar height, bit 1 NGA height, bit 2 derived, bit 3 setback tier), u8 storey hint (CHOSEN: 0),
  u16 base, u16 top (ellipsoidal, 0.1 m steps from -100 m), n x (i16 east, i16 north) in 0.05 m about the cell's
  origin (its south-west corner). Parts within a cell are sorted by height (top - base), tallest first, so a
  renderer can draw a prefix: every part taller than a threshold.

Run: python3 -I bake/skyline.py <region dir> [--stage fetch|build]
"""
import argparse, concurrent.futures as cf, hashlib, json, math, os, struct, sys, urllib.parse, zlib
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import lidar  # noqa: E402
import importlib.util
_spec = importlib.util.spec_from_file_location("surroundings", os.path.join(HERE, "surroundings.py"))
surroundings = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(surroundings)

INPUTS = os.path.join(HERE, "inputs", "nyc")
STRUCTURES = "https://services2.arcgis.com/FiaPA4ga0iQKduv3/ArcGIS/rest/services/USA_Structures_View/FeatureServer/0/query"
DATASET = {"name": "NY_NewYorkCity", "project": "NY_NewYorkCity (USGS 3DEP)", "state": "NY"}
NEAR = {"south": 40.695, "north": 40.770, "west": -74.030, "east": -73.925}
FOCUS = (40.7130, -74.0132)                 # One World Trade Center: the region's default eye
RINGS = [3000, 8000, 15000, 1e9]            # m from the focus
CELL_M = 1000.0
R = 6378137.0
H_OFF, H_STEP = -100.0, 0.1

def merc_inv(x, y):
    return np.degrees(2 * np.arctan(np.exp(y / R)) - np.pi / 2), np.degrees(x / R)

# ---- Footprints ---------------------------------------------------------------------------------------------

def footprints(bounds):
    s, w, n, e = bounds
    out, offset = [], 0
    os.makedirs(os.path.join(INPUTS, "structures"), exist_ok=True)
    while True:
        q = {"where": "1=1", "geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": "4326",
             "spatialRel": "esriSpatialRelIntersects", "outFields": "OBJECTID,HEIGHT,OCC_CLS,SOURCE,IMAGE_DATE", "orderByFields": "OBJECTID",
             "resultOffset": str(offset), "resultRecordCount": "2000", "geometryPrecision": "2", "f": "json"}
        path = os.path.join(INPUTS, "structures", f"page-{offset:07d}.json")
        data = json.loads(lidar.get(STRUCTURES + "?" + urllib.parse.urlencode(q), path))
        if "features" not in data:
            raise SystemExit(f"structures page {offset}: {str(data)[:200]}")
        for f in data["features"]:
            rings = (f.get("geometry") or {}).get("rings") or []
            if not rings: continue
            a = f["attributes"]
            out.append({"id": a["OBJECTID"], "rings": rings, "height": a.get("HEIGHT"), "occ": a.get("OCC_CLS") or "",
                        "source": a.get("SOURCE") or "", "date": a.get("IMAGE_DATE")})
        if not data.get("exceededTransferLimit") and len(data["features"]) < 2000: break
        offset += 2000
        if offset % 40000 == 0: print("structures", offset, flush=True)
    return out

# ---- Point rasters ------------------------------------------------------------------------------------------

class Raster:
    def __init__(self, win, cell):
        self.win, self.cell = win, cell
        lat0 = 0.5 * (win["south"] + win["north"])
        self.mlat, self.mlon = 111132.954 - 559.822 * math.cos(2 * math.radians(lat0)), 111412.84 * math.cos(math.radians(lat0))
        self.dlat, self.dlon = cell / self.mlat, cell / self.mlon
        self.rows = int(math.ceil((win["north"] - win["south"]) / self.dlat))
        self.cols = int(math.ceil((win["east"] - win["west"]) / self.dlon))
        n = self.rows * self.cols
        self.top = np.full(n, -np.inf, np.float32); self.low = np.full(n, np.inf, np.float32)
        self.deck = np.full(n, -np.inf, np.float32)
        self.gsum = np.zeros(n, np.float32); self.gcnt = np.zeros(n, np.uint16)
        self.wsum = np.zeros(n, np.float32); self.wcnt = np.zeros(n, np.uint16)
        self.cnt = np.zeros(n, np.uint16)
    def index(self, lat, lon):
        i = np.floor((lat - self.win["south"]) / self.dlat).astype(np.int64)
        j = np.floor((lon - self.win["west"]) / self.dlon).astype(np.int64)
        ok = (i >= 0) & (i < self.rows) & (j >= 0) & (j < self.cols)
        return i * self.cols + j, ok
    def add(self, lat, lon, z, cls):
        k, ok = self.index(lat, lon)
        k, z, cls = k[ok], z[ok].astype(np.float32), cls[ok]
        s = (cls == 1) | (cls == 17)
        np.maximum.at(self.top, k[s], z[s]); np.minimum.at(self.low, k[s], z[s]); np.add.at(self.cnt, k[s], 1)
        b = cls == 17
        np.maximum.at(self.deck, k[b], z[b])
        g = cls == 2
        np.add.at(self.gsum, k[g], z[g]); np.add.at(self.gcnt, k[g], 1)
        w = cls == 9
        np.add.at(self.wsum, k[w], z[w]); np.add.at(self.wcnt, k[w], 1)
    def save(self, path):
        np.savez(path, top=self.top, low=self.low, deck=self.deck, gsum=self.gsum, gcnt=self.gcnt, wsum=self.wsum, wcnt=self.wcnt, cnt=self.cnt,
                 meta=np.array([self.rows, self.cols, self.cell]))
    def load(self, path):
        d = np.load(path)
        for k in ("top", "low", "deck", "gsum", "gcnt", "wsum", "wcnt", "cnt"): setattr(self, k, d[k])

def read_points(win, min_spacing, raster, tag):
    path = os.path.join(INPUTS, f"raster-{tag}.npz")
    if os.path.exists(path):
        raster.load(path); return json.load(open(path + ".json"))
    cache = os.path.join(INPUTS, "lidar"); os.makedirs(cache, exist_ok=True)
    lidar.MIN_SPACING = min_spacing
    meta, depth, todo = lidar.nodes(DATASET, cache, win)
    print(f"{tag}: {len(todo)} nodes to depth {depth}, {sum(n for _, n in todo)} points", flush=True)
    keys = sorted(k for k, _ in todo)
    total, nbytes, times = 0, 0, []
    def job(key):
        x, y, z, cls, nret, tr, nb = lidar.read_node(DATASET, cache, key)
        lat, lon = merc_inv(x, y)
        return lat, lon, z, cls, tr, nb
    with cf.ThreadPoolExecutor(4) as pool:
        for b0 in range(0, len(keys), 16):
            for lat, lon, z, cls, tr, nb in pool.map(job, keys[b0:b0 + 16]):
                raster.add(lat, lon, z, cls); total += len(z); nbytes += nb
                if tr: times.append(tr)
            if b0 % 320 == 0: print(f"  {tag} {b0}/{len(keys)} nodes, {total} points", flush=True)
    t0, t1 = min(a for a, _ in times), max(b for _, b in times)
    rep = {"dataset": DATASET["name"], "ept": lidar.EPT + DATASET["name"] + "/ept.json", "depth": depth, "nodes": len(keys),
           "points_read": total, "laz_bytes": nbytes, "gps_time_range": [t0, t1], "flown": [lidar.gps_date(t0), lidar.gps_date(t1)],
           "points_total_in_dataset": meta["points"], "window": win, "cell_m": raster.cell}
    raster.save(path); json.dump(rep, open(path + ".json", "w"))
    return rep

# ---- Building the parts -------------------------------------------------------------------------------------

TALLEST_M = 560.0    # NAVD88: One World Trade Center's tip is 541 m above a street at about 3 m; nothing in the data stands higher
def despike(near, far):
    """Returns that are not structures (aircraft on the LaGuardia and JFK approaches, birds, noise the classification left):
    every surface cell above TALLEST_M is dropped, and on the 5 m raster every cell standing 60 m or more above the median
    of its 5 x 5 neighbourhood (a building 15 m or wider fills that neighbourhood; a lone spike does not). Thin masts and
    stacks on the 5 m raster go too (CHOSEN: the price of dropping the aircraft); on the 2 m raster they stay."""
    from scipy import ndimage as nd
    for ras in (near, far):
        t = ras.top
        bad = np.isfinite(t) & (t > TALLEST_M)
        ras.stats_despiked = int(bad.sum()); t[bad] = -np.inf
    H, W = far.rows, far.cols
    t = far.top.reshape(H, W)
    filled = np.where(np.isfinite(t), t, np.nan)
    g = np.where(far.gcnt > 0, far.gsum / np.maximum(far.gcnt, 1), np.nan).reshape(H, W)
    base = np.where(np.isfinite(filled), filled, np.where(np.isfinite(g), g, 0.0)).astype(np.float32)
    med = nd.median_filter(base, size=5)
    spike = np.isfinite(t) & (t > med + 60)
    far.stats_spikes = int(spike.sum()); t[spike] = -np.inf
    print("despiked", near.stats_despiked, far.stats_despiked, "spikes", far.stats_spikes, flush=True)

def kmeans1d(v, k, iters=20):
    c = np.percentile(v, np.linspace(10, 95, k))
    for _ in range(iters):
        lab = np.argmin(np.abs(v[:, None] - c[None, :]), 1)
        c2 = np.array([v[lab == j].mean() if (lab == j).any() else c[j] for j in range(k)])
        if np.allclose(c2, c): break
        c = c2
    return np.sort(c)

class Builder:
    def __init__(self, region, tile, near, far, cover):
        self.tile, self.near, self.far, self.cover = tile, near, far, cover
        self.parts = []                       # (lat, lon of the first point, kind, flags, base, top, [(lat, lon)])
        self.stats = {"footprints": 0, "lidar": 0, "nga": 0, "derived": 0, "tiers": 0, "spires": 0, "bridge_parts": 0, "dropped": 0}
    def raster_for(self, lat, lon):
        w = self.near.win
        if w["south"] < lat < w["north"] and w["west"] < lon < w["east"]: return self.near
        return self.far
    def cells_in(self, ras, poly_ll, erode):
        """Indices of raster cells whose centres lie inside the polygon (lat, lon pairs), eroded by `erode` cells."""
        from matplotlib.path import Path
        lats = [p[0] for p in poly_ll]; lons = [p[1] for p in poly_ll]
        i0 = max(0, int((min(lats) - ras.win["south"]) / ras.dlat) - 1); i1 = min(ras.rows - 1, int((max(lats) - ras.win["south"]) / ras.dlat) + 1)
        j0 = max(0, int((min(lons) - ras.win["west"]) / ras.dlon) - 1); j1 = min(ras.cols - 1, int((max(lons) - ras.win["west"]) / ras.dlon) + 1)
        if i1 < i0 or j1 < j0: return None
        ii, jj = np.mgrid[i0:i1 + 1, j0:j1 + 1]
        clat = ras.win["south"] + (ii + 0.5) * ras.dlat; clon = ras.win["west"] + (jj + 0.5) * ras.dlon
        path = Path(np.array([[(p[1] - lons[0]) * ras.mlon, (p[0] - lats[0]) * ras.mlat] for p in poly_ll]))
        pts = np.stack([((clon - lons[0]) * ras.mlon).ravel(), ((clat - lats[0]) * ras.mlat).ravel()], 1)
        inside = path.contains_points(pts).reshape(ii.shape)
        return ii, jj, inside
    def geoid(self, lat, lon):
        return self.tile.geoid(lat, lon)

def ring_area(xy):
    return 0.5 * abs(sum(xy[i][0] * xy[i - 1][1] - xy[i - 1][0] * xy[i][1] for i in range(len(xy))))

def build(region_dir, world):
    import shapely
    from shapely.geometry import Polygon, mapping
    from rasterio import features as rfeatures
    from rasterio.transform import Affine
    t = world["terrain"]
    bounds = (t["south"], t["west"], t["north"], t["east"])
    tile = surroundings.Tile(open(os.path.join(region_dir, t["file"]), "rb").read())
    lc = world["landcover"]
    import zlib as _z
    raw = open(os.path.join(region_dir, lc["file"]), "rb").read()
    rows, cols = struct.unpack_from("<II", raw, 8); s0, w0, st = struct.unpack_from("<ddd", raw, 16)
    cover = np.frombuffer(_z.decompress(raw[44:]), np.uint8).reshape(rows, cols)
    from scipy import ndimage as _nd
    open_water = _nd.binary_erosion(cover == 11, iterations=1)       # one node (45 m) off every shore: no piers, no quays
    def water_at(lat, lon):
        """Open water (NLCD 11, a node in from the shore) at arrays of latitude and longitude."""
        i = np.clip(np.round((lat - s0) / st).astype(np.int64), 0, rows - 1); j = np.clip(np.round((lon - w0) / st).astype(np.int64), 0, cols - 1)
        return open_water[i, j]

    meta = json.load(open(os.path.join(INPUTS, "lidar", "ept.json")))
    b = meta["bounds"]; la0, lo0 = merc_inv(np.array([b[0]]), np.array([b[1]])); la1, lo1 = merc_inv(np.array([b[3]]), np.array([b[4]]))
    lwin = {"south": max(bounds[0], float(la0[0])), "west": max(bounds[1], float(lo0[0])), "north": min(bounds[2], float(la1[0])), "east": min(bounds[3], float(lo1[0]))}
    near, far = Raster(NEAR, 2.0), Raster(lwin, 5.0)
    rep_near = read_points(NEAR, 1.3, near, "near")
    rep_far = read_points(lwin, 5.0, far, "far")
    despike(near, far)
    B = Builder(world, tile, near, far, cover)
    def derived(r):
        top = np.where(np.isfinite(r.top), r.top, np.nan)
        g = np.where(r.gcnt > 0, r.gsum / np.maximum(r.gcnt, 1), np.nan)
        return top.reshape(r.rows, r.cols), g.reshape(r.rows, r.cols)
    T_near, G_near = derived(near); T_far, G_far = derived(far)
    lowr = {id(near): near.low.reshape(near.rows, near.cols), id(far): far.low.reshape(far.rows, far.cols)}
    tops = {id(near): T_near, id(far): T_far}; grounds = {id(near): G_near, id(far): G_far}
    m0lat = 111132.954 - 559.822 * math.cos(2 * math.radians(FOCUS[0])); m0lon = 111412.84 * math.cos(math.radians(FOCUS[0]))
    def dist_focus(lat, lon): return math.hypot((lat - FOCUS[0]) * m0lat, (lon - FOCUS[1]) * m0lon)
    in_lidar = lambda lat, lon: lwin["south"] < lat < lwin["north"] and lwin["west"] < lon < lwin["east"]

    fps = footprints(bounds)
    print("footprints", len(fps), flush=True)
    import pickle
    cache_parts = os.path.join(INPUTS, "parts-" + hashlib.sha256(open(__file__, "rb").read().split(b"\ndef " + b"bridges(B,")[0]).hexdigest()[:12] + ".pickle")
    if os.path.exists(cache_parts):
        # The footprints' parts depend only on the code above `bridges` and the cached inputs: reuse them.
        B.parts, B.stats = pickle.load(open(cache_parts, "rb"))
        fps_iter = []
    else:
        fps_iter = fps
    for n_fp, fp in enumerate(fps_iter):
        if n_fp % 50000 == 0: print("building", n_fp, dict(B.stats), flush=True)
        ring = fp["rings"][0]
        x = np.array([p[0] for p in ring]); y = np.array([p[1] for p in ring])
        lat, lon = merc_inv(x, y)
        ll = list(zip(lat.tolist(), lon.tolist()))[:-1] if len(ring) > 3 else None
        if not ll or len(ll) < 3: continue
        clat, clon = float(np.mean(lat)), float(np.mean(lon))
        if not (bounds[0] < clat < bounds[2] and bounds[1] < clon < bounds[3]): continue
        B.stats["footprints"] += 1
        d = dist_focus(clat, clon)
        tol = 0.5 if d < 3000 else 1.5 if d < 8000 else 3.0
        mlat_, mlon_ = 111132.954 - 559.822 * math.cos(2 * math.radians(clat)), 111412.84 * math.cos(math.radians(clat))
        xy = [((p[1] - clon) * mlon_, (p[0] - clat) * mlat_) for p in ll]
        area = ring_area(xy)
        if area < 12: B.stats["dropped"] += 1; continue
        try:
            poly = Polygon(xy).buffer(0)
        except Exception:
            continue
        if poly.is_empty: continue
        if poly.geom_type == "MultiPolygon": poly = max(poly.geoms, key=lambda g: g.area)
        simple = poly.simplify(tol, preserve_topology=True)
        if len(simple.exterior.coords) > 61: simple = poly.simplify(tol * 3, preserve_topology=True)
        to_ll = lambda pts: [(clat + py / mlat_, clon + px / mlon_) for px, py in pts]
        ras = B.raster_for(clat, clon)
        ground_ortho, top_ortho, flags, tiers = None, None, 0, []
        if in_lidar(clat, clon):
            er = poly.buffer(-ras.cell) if ras is near else poly.buffer(-1.0)
            if er.is_empty or er.area < 4 * ras.cell ** 2: er = poly
            if er.geom_type == "MultiPolygon": er = max(er.geoms, key=lambda g: g.area)
            got = B.cells_in(ras, to_ll(list(er.exterior.coords)[:-1]), 0)
            if got is not None:
                ii, jj, inside = got
                T, G = tops[id(ras)], grounds[id(ras)]
                vals = T[ii[inside], jj[inside]]; vals = vals[np.isfinite(vals)]
                # Ground: the footprint's surroundings (grown by 6 m) ground returns, 10th percentile.
                gi0, gi1 = max(0, ii.min() - int(6 / ras.cell)), min(ras.rows, ii.max() + int(6 / ras.cell) + 1)
                gj0, gj1 = max(0, jj.min() - int(6 / ras.cell)), min(ras.cols, jj.max() + int(6 / ras.cell) + 1)
                gv = G[gi0:gi1, gj0:gj1]; gv = gv[np.isfinite(gv)]
                if len(gv): ground_ortho = float(np.percentile(gv, 10))
                if len(vals) >= (4 if ras is near else 1) and ground_ortho is not None:
                    top_ortho = float(np.percentile(vals, 90)); flags |= 1
                    hgt = top_ortho - ground_ortho
                    # Setbacks on the fine raster.
                    if ras is near and hgt >= 40 and area >= 300 and len(vals) >= 30:
                        c = kmeans1d(vals, 4)
                        levels = [c[0]]
                        for v in c[1:]:
                            if v - levels[-1] >= max(8.0, 0.10 * (levels[-1] - ground_ortho)): levels.append(v)
                        if len(levels) > 1:
                            Tsub = np.where(inside, T[ii, jj], np.nan)
                            for lv_lo, lv in zip([None] + [(levels[k - 1] + levels[k]) / 2 for k in range(1, len(levels))], levels):
                                if lv_lo is None: continue
                                mask = np.nan_to_num(Tsub, nan=-1e9) >= lv_lo
                                from scipy import ndimage as nd
                                mask = nd.binary_opening(mask, iterations=1)
                                if mask.sum() * ras.cell ** 2 < 60: continue
                                # Polygonise in local metres of this footprint.
                                lat00 = ras.win["south"] + ii[0, 0] * ras.dlat; lon00 = ras.win["west"] + jj[0, 0] * ras.dlon
                                ox, oy = (lon00 - clon) * mlon_, (lat00 - clat) * mlat_
                                tf = Affine(ras.dlon * mlon_, 0, ox, 0, ras.dlat * mlat_, oy)
                                geoms = [shapely.geometry.shape(g) for g, v in rfeatures.shapes(mask.astype(np.uint8), mask=mask, transform=tf) if v == 1]
                                if not geoms: continue
                                tier = shapely.unary_union(geoms).simplify(1.5).intersection(poly)
                                if tier.is_empty: continue
                                parts_ = list(tier.geoms) if hasattr(tier, "geoms") else [tier]
                                tv = vals[vals >= lv_lo]
                                for g in parts_:
                                    if g.geom_type != "Polygon" or g.area < 60: continue
                                    tiers.append((g, float(np.median(tv))))
                            if tiers: B.stats["tiers"] += len(tiers)
                        top_ortho = float(np.median(vals[vals < (levels[0] + levels[1]) / 2])) if len(levels) > 1 else top_ortho
                    # Spire / mast: the highest cell far above the top.
                    if hgt >= 60:
                        k = int(np.nanargmax(np.where(inside, T[ii, jj], -np.inf)))
                        zmax = float(np.where(inside, T[ii, jj], -np.inf).ravel()[k])
                        roof = max([top_ortho] + [h for _, h in tiers])
                        if zmax - roof >= 25:
                            si, sj = ii.ravel()[k], jj.ravel()[k]
                            slat = ras.win["south"] + (si + 0.5) * ras.dlat; slon = ras.win["west"] + (sj + 0.5) * ras.dlon
                            sx, sy = (slon - clon) * mlon_, (slat - clat) * mlat_
                            sq = [(sx - 1.5, sy - 1.5), (sx + 1.5, sy - 1.5), (sx + 1.5, sy + 1.5), (sx - 1.5, sy + 1.5)]
                            tiers.append((Polygon(sq), zmax, 1))
                            B.stats["spires"] += 1
        geoid = tile.geoid(clat, clon)
        if ground_ortho is None:
            ground_ell = tile.height(clat, clon)
        else:
            ground_ell = ground_ortho + geoid
        if top_ortho is not None and top_ortho - ground_ortho > 1.5:
            top_ell = top_ortho + geoid; B.stats["lidar"] += 1
        elif fp["height"] and fp["height"] > 2:
            top_ell = ground_ell + fp["height"]; flags = 2; B.stats["nga"] += 1
        else:
            top_ell = ground_ell + 9.0; flags = 4; B.stats["derived"] += 1
        B.parts.append((clat, clon, 0, flags, ground_ell, top_ell, to_ll(list(simple.exterior.coords)[:-1]), fp["id"]))
        for tr in tiers:
            g, h = tr[0], tr[1]
            kind = tr[2] if len(tr) > 2 else 0
            pts = list(g.exterior.coords)[:-1]
            if len(pts) > 40: pts = list(g.simplify(2.5).exterior.coords)[:-1]
            if len(pts) < 3: continue
            B.parts.append((clat, clon, kind, flags | 8, ground_ell, h + geoid, to_ll(pts), fp["id"]))
    if fps_iter: pickle.dump((B.parts, B.stats), open(cache_parts, "wb"))
    # Memory for the bridges' pass: the footprints and the derived rasters are done with.
    dates = sorted({fp["date"] for fp in fps if fp["date"]}); n_fps = len(fps)
    del fps, fps_iter, T_near, G_near, T_far, G_far, tops, grounds, lowr
    import gc; gc.collect()
    # Footprints over bridges and viaducts are not buildings: the bridge parts replace nothing, both are drawn.
    print("bridges", flush=True)
    bridges(B, near, far, nhd_water(region_dir, world), tile)
    print("bridges done", B.stats, flush=True)
    return B, {"near": rep_near, "far": rep_far}, (dates, n_fps)

def bridges(B, near, far, water_polys, tile):
    """Bridge decks, viaducts and bridge towers (step 5): the lidar's bridge-deck class (17) on each raster (the near box
    at 2 m, elsewhere 5 m), cut into blocks of 30 m (CHOSEN: a deck's rise over 30 m is a metre or two, a visible step
    only close up) whose outlines are polygonised from the cells (rasterio) and simplified to 1.5 m; each block a 3 m
    slab (CHOSEN) under its 60th-percentile deck height. Towers: connected cells within 12 m of a deck (dilated mask)
    whose surface stands 20 m or more above the nearest deck block, 30 to 4000 m2 (CHOSEN, excludes buildings), an
    oriented rectangle from the water or ground to their 95th-percentile height, capped at 200 m above the deck (noise)."""
    from scipy import ndimage as nd
    from rasterio import features as rfeatures
    from rasterio.transform import Affine
    import shapely
    for ras in (near, far):
        H, W = ras.rows, ras.cols
        top = ras.top.reshape(H, W)
        # Class 17 in this dataset is not bridge decks (it lies in stripes along the flight lines: overlap): a
        # bridge is what stands 8 m or more above open water. Water: the region's NHD polygons (bridges do not
        # interrupt them, as they do NLCD's), rasterised on this raster and eroded by 20 m (no piers, no quays).
        wl = np.where(ras.wcnt > 0, ras.wsum / np.maximum(ras.wcnt, 1), np.nan)
        level = float(np.nanmedian(wl)) if np.isfinite(wl).any() else 0.0
        from rasterio.transform import from_origin as _fo
        tfw = _fo(ras.win["west"], ras.win["south"] + H * ras.dlat, ras.dlon, ras.dlat)
        water = rfeatures.rasterize(((g, 1) for g in water_polys), out_shape=(H, W), transform=tfw, fill=0, dtype="uint8")[::-1].astype(bool)
        water = nd.binary_erosion(water, iterations=max(1, int(20 / ras.cell)))
        mask = water & np.isfinite(top) & (top > level + 8)
        del water
        deck = np.where(mask, top, np.nan)
        if ras is far:
            w = near.win
            i0 = int((w["south"] - ras.win["south"]) / ras.dlat); i1 = int((w["north"] - ras.win["south"]) / ras.dlat)
            j0 = int((w["west"] - ras.win["west"]) / ras.dlon); j1 = int((w["east"] - ras.win["west"]) / ras.dlon)
            mask[max(0, i0):max(0, i1), max(0, j0):max(0, j1)] = False
        mask = nd.binary_closing(mask, iterations=1) & np.isfinite(top)
        # Components shorter than 120 m are moored ships, buoys and the like, not spans.
        lab_c, nlab = nd.label(mask, structure=np.ones((3, 3)))
        sizes = nd.sum(mask, lab_c, index=np.arange(1, nlab + 1))
        ext = nd.find_objects(lab_c)
        keep = np.zeros(nlab + 1, bool)
        for k, sl in enumerate(ext, 1):
            span = max((sl[0].stop - sl[0].start) * ras.dlat * ras.mlat, (sl[1].stop - sl[1].start) * ras.dlon * ras.mlon)
            keep[k] = span >= 120 and sizes[k - 1] * ras.cell ** 2 >= 600
        mask = keep[lab_c]; del lab_c
        z = top
        # Blocks of 30 m: an integer label per (block row, block column) where the mask is set.
        bsz = max(1, int(round(30 / ras.cell)))
        nbw = (W + bsz - 1) // bsz
        block = (np.arange(H, dtype=np.int32)[:, None] // bsz) * nbw + (np.arange(W, dtype=np.int32)[None, :] // bsz) + 1
        lab = np.where(mask, block, 0).astype(np.int32)
        del block
        tf = Affine(ras.dlon, 0, ras.win["west"], 0, ras.dlat, ras.win["south"])
        # Deck height per block.
        flat = lab.ravel(); zf = z.ravel()
        sel = flat > 0
        order = np.argsort(flat[sel], kind="stable"); keys = flat[sel][order]; vals = zf[sel][order]
        starts = np.searchsorted(keys, np.unique(keys))
        uniq = keys[starts]; height = {}
        for k in range(len(uniq)):
            v = vals[starts[k]: starts[k + 1] if k + 1 < len(uniq) else len(vals)]
            v = v[np.isfinite(v)]
            if len(v) >= 2: height[int(uniq[k])] = float(np.percentile(v, 60))
        deck_map = np.zeros((H, W), np.float32)
        for (g, v) in rfeatures.shapes(lab, mask=lab > 0, transform=tf):
            v = int(v)
            if v not in height: continue
            poly = shapely.geometry.shape(g)
            if poly.geom_type != "Polygon": continue
            if poly.area * ras.mlat * ras.mlon < 30: continue
            clat, clon = poly.centroid.y, poly.centroid.x
            ring = list(poly.simplify(1.5 / ras.mlat).exterior.coords)[:-1]
            if len(ring) < 3 or len(ring) > 200: continue
            geoid = tile.geoid(clat, clon); zt = height[v] + geoid
            B.parts.append((clat, clon, 2, 1, zt - 3.0, zt, [(la, lo) for lo, la in ring], -v))
            B.stats["bridge_parts"] += 1
        # Towers, component by component (crops keep the memory small): cells within 12 m of a deck block, their
        # nearest block's deck height (a distance transform with indices on the crop), tall enough above it.
        # A bridge's towers stand near the shore, where the open-water mask (a node in from the shore) is not: look
        # within 60 m of the spans, outside every building footprint (rasterised from the parts), for cells 25 m or
        # more above the nearest deck block.
        grow = max(1, int(60 / ras.cell))
        from rasterio.transform import from_origin
        from shapely.geometry import Polygon as _P
        comp, nc = nd.label(nd.binary_dilation(mask, iterations=grow), structure=np.ones((3, 3)))
        tall = np.zeros((H, W), bool)
        for ci_, sl in enumerate(nd.find_objects(comp), 1):
            cm = comp[sl] == ci_
            lm = lab[sl]
            if not (lm > 0).any(): continue
            la0 = ras.win["south"] + sl[0].start * ras.dlat; lo0 = ras.win["west"] + sl[1].start * ras.dlon
            la1 = ras.win["south"] + sl[0].stop * ras.dlat; lo1 = ras.win["west"] + sl[1].stop * ras.dlon
            shapes = [(_P([(lo, la) for la, lo in ll]), 1) for (clat, clon, kind, fl, bz, tz, ll, ident) in B.parts
                      if kind <= 1 and la0 - 0.002 < clat < la1 + 0.002 and lo0 - 0.002 < clon < lo1 + 0.002 and len(ll) >= 3]
            tf = from_origin(lo0, la1, ras.dlon, ras.dlat)
            bld = rfeatures.rasterize(shapes, out_shape=cm.shape, transform=tf, fill=0, dtype="uint8")[::-1].astype(bool) if shapes else np.zeros(cm.shape, bool)
            idx = nd.distance_transform_edt(lm == 0, return_distances=False, return_indices=True)
            nb = lm[idx[0], idx[1]]
            dh = np.vectorize(lambda b: height.get(int(b), np.nan), otypes=[np.float32])(nb)
            tp = top[sl]
            tall[sl] |= cm & ~bld & np.isfinite(tp) & (tp - dh >= 25) & (tp - dh <= 200)
        del comp
        tl, tn = nd.label(tall, structure=np.ones((3, 3)))
        for k, sl in enumerate(nd.find_objects(tl), 1):
            m = tl[sl] == k
            area = m.sum() * ras.cell ** 2
            if area < 30 or area > 4000: continue
            ci, cj = np.nonzero(m); ci += sl[0].start; cj += sl[1].start
            la = ras.win["south"] + (ci + 0.5) * ras.dlat; lo = ras.win["west"] + (cj + 0.5) * ras.dlon
            clat, clon = float(la.mean()), float(lo.mean())
            P = np.stack([(lo - clon) * ras.mlon, (la - clat) * ras.mlat], 1)
            rect = lidar.min_area_rect(P + np.random.default_rng(k).normal(0, 1e-3, P.shape)) if len(P) >= 3 else None
            if rect is None:
                c0 = P.mean(0); corners = [c0 + np.array(d) * ras.cell / 2 for d in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            else:
                _, _, u, v_, (a0, a1, b0, b1) = rect
                a0 -= ras.cell / 2; a1 += ras.cell / 2; b0 -= ras.cell / 2; b1 += ras.cell / 2
                corners = [u * a + v_ * b for a, b in ((a0, b0), (a1, b0), (a1, b1), (a0, b1))]
            geoid = tile.geoid(clat, clon)
            base = tile.height(clat, clon)
            ztop = float(np.percentile(top[ci, cj], 95)) + geoid
            B.parts.append((clat, clon, 3, 1, min(base, ztop - 5), ztop, [(clat + c[1] / ras.mlat, clon + c[0] / ras.mlon) for c in corners], -k))
            B.stats["bridge_parts"] += 1
            B.stats["bridge_towers"] = B.stats.get("bridge_towers", 0) + 1

def nhd_water(region_dir, world):
    """The region's water polygons (bake/surroundings.py's SIMVEC1 product from USGS NHD): shapely polygons in
    longitude and latitude, the first part of each feature its outline and the rest its holes (islands)."""
    from shapely.geometry import Polygon
    e = world["water"]; d = open(os.path.join(region_dir, e["file"]), "rb").read()
    n, points = struct.unpack_from("<II", d, 8)
    h = json.loads(d[16:16 + n]); xy = np.frombuffer(d, "<u2", 2 * points, 16 + n).reshape(-1, 2).astype(np.float64)
    b, q = h["bounds"], h["q"]
    lon = b["west"] + xy[:, 0] / q * (b["east"] - b["west"]); lat = b["south"] + xy[:, 1] / q * (b["north"] - b["south"])
    out = []
    for f in h["features"]:
        rings = [list(zip(lon[s:s + c], lat[s:s + c])) for s, c in f["parts"]]
        try:
            p = Polygon(rings[0], rings[1:]).buffer(0)
        except Exception:
            continue
        if not p.is_empty: out.append(p)
    return out

def city_heights(B, near, far, tile, info):
    """The city's surface for shadows (step 7, README): on a grid of half the terrain tile's posting (0.75" here, about
    23 x 17 m), the highest of the bare ground (the tile), the lidar's surface (class 1 and 17: roofs, trees, bridges;
    max-pooled from the 5 m and 2 m rasters) and every part drawn (so New Jersey, without points, casts its footprints'
    shadows), as heights above the geoid (orthometric, m). Returns (grid rows x cols, south, west, step)."""
    from rasterio import features as rfeatures
    from rasterio.transform import from_origin
    from shapely.geometry import Polygon
    step = info["step_arcsec"] / 3600.0 / 2
    s, w = info["south"], info["west"]
    rows = (info["rows"] - 1) * 2 + 1; cols = (info["cols"] - 1) * 2 + 1
    lat = s + np.arange(rows) * step; lon = w + np.arange(cols) * step
    # Bare ground: the tile's heights upsampled 2 x (bilinear), less the geoid (a 6 x 6 lattice, bilinear: GEOID18 is smooth).
    from scipy.ndimage import zoom
    ground = zoom(tile.heights.astype(np.float32), (rows / tile.rows, cols / tile.cols), order=1)        # node to node: exactly 2 x
    gl = np.array([[tile.geoid(la, lo) for lo in np.linspace(lon[0], lon[-1], 6)] for la in np.linspace(lat[0], lat[-1], 6)], np.float32)
    ground -= zoom(gl, (rows / 6, cols / 6), order=1)
    top = ground.copy()
    # Lidar surfaces, max-pooled into the grid's cells (centred on the nodes).
    for ras in (far, near):
        H, W = ras.rows, ras.cols
        z = ras.top.reshape(H, W)
        ii, jj = np.nonzero(np.isfinite(z))
        la = ras.win["south"] + (ii + 0.5) * ras.dlat; lo = ras.win["west"] + (jj + 0.5) * ras.dlon
        gi = np.round((la - s) / step).astype(np.int64); gj = np.round((lo - w) / step).astype(np.int64)
        ok = (gi >= 0) & (gi < rows) & (gj >= 0) & (gj < cols)
        np.maximum.at(top, (gi[ok], gj[ok]), z[ii[ok], jj[ok]].astype(np.float32))
    # Every part, rasterised at the node centres (heights ascending: the last written, the highest, wins).
    shapes = []
    for (clat, clon, kind, flags, base, topz, ll, ident) in B.parts:
        if len(ll) < 3: continue
        shapes.append((topz - tile.geoid(clat, clon), Polygon([(lo, la) for la, lo in ll])))
    shapes.sort(key=lambda t: t[0])
    tf = from_origin(w - step / 2, s + (rows - 0.5) * step, step, step)
    r = rfeatures.rasterize(((g, float(h)) for h, g in shapes if g.is_valid), out_shape=(rows, cols), transform=tf, fill=-1000.0, dtype="float32")
    r = r[::-1]                                   # row 0 south
    top = np.maximum(top, r)
    return top, s, w, step

def encode_heights(top, s, w, step):
    """SIMHGT1: u16 heights in 0.25 m steps from -50 m (orthometric), row 0 south, each row stored as its first value
    and then differences from the left neighbour (mod 2^16: most are 0), zlib."""
    q = np.clip(np.round((top + 50.0) / 0.25), 0, 65535).astype(np.int64)
    d = q.copy(); d[:, 1:] = q[:, 1:] - q[:, :-1]
    body = zlib.compress((d % 65536).astype("<u2").tobytes(), 9)
    rows, cols = top.shape
    return b"SIMHGT1\0" + struct.pack("<IIddddd", rows, cols, s, w, step, 0.25, -50.0) + struct.pack("<I", len(body)) + body

def encode(B, region_bounds):
    """Group parts into 1 km cells, the cells into distance rings from the focus; one SIMSKY1 file per ring."""
    m0lat = 111132.954 - 559.822 * math.cos(2 * math.radians(FOCUS[0])); m0lon = 111412.84 * math.cos(math.radians(FOCUS[0]))
    s, w = region_bounds[0], region_bounds[1]
    cells = {}
    for p in B.parts:
        lat, lon = p[0], p[1]
        key = (int((lat - s) * m0lat // CELL_M), int((lon - w) * m0lon // CELL_M))
        cells.setdefault(key, []).append(p)
    rings = [[] for _ in RINGS]
    for key, parts in cells.items():
        clat = s + (key[0] + 0.5) * CELL_M / m0lat; clon = w + (key[1] + 0.5) * CELL_M / m0lon
        d = math.hypot((clat - FOCUS[0]) * m0lat, (clon - FOCUS[1]) * m0lon)
        r = next(k for k, lim in enumerate(RINGS) if d < lim)
        rings[r].append((d, key, parts))
    files = []
    for r, group in enumerate(rings):
        group.sort()
        header = {"kind": "skyline", "format": 1, "ring": r, "ring_m": [0 if r == 0 else RINGS[r - 1], RINGS[r] if RINGS[r] < 1e8 else None],
                  "cell_m": CELL_M, "q": 0.05, "height": {"offset": H_OFF, "step": H_STEP, "reference": "ellipsoid"},
                  "kinds": ["building", "spire", "bridge_deck", "bridge_tower"], "cells": []}
        body = bytearray(); count = 0
        for d, key, parts in group:
            lat0 = s + key[0] * CELL_M / m0lat; lon0 = w + key[1] * CELL_M / m0lon
            mlat = 111132.954 - 559.822 * math.cos(2 * math.radians(lat0)); mlon = 111412.84 * math.cos(math.radians(lat0))
            # Tallest first by the stored (quantised) heights, so a prefix is exactly "every part at least h tall".
            q = lambda z: max(0, min(65535, int(round((z - H_OFF) / H_STEP))))
            parts = sorted(parts, key=lambda p: -(q(p[5]) - q(p[4])))
            first = count; maxtop = -1e9
            for (_, _, kind, flags, base, top, ll, ident) in parts:
                pts = [(round((lo - lon0) * mlon / 0.05), round((la - lat0) * mlat / 0.05)) for la, lo in ll]
                if len(pts) < 3 or len(pts) > 255: continue
                if any(abs(a) > 32767 or abs(b) > 32767 for a, b in pts): continue
                bq = int(round((base - H_OFF) / H_STEP)); tq = int(round((top - H_OFF) / H_STEP))
                if tq <= bq: continue
                body += struct.pack("<BBBBHH", kind, len(pts), flags, 0, max(0, min(65535, bq)), max(0, min(65535, tq)))
                for a, b in pts: body += struct.pack("<hh", a, b)
                count += 1; maxtop = max(maxtop, top)
            header["cells"].append({"lat": lat0, "lon": lon0, "first": first, "parts": count - first, "top": round(maxtop, 1), "d": round(d)})
        header["parts"] = count
        hb = json.dumps(header, separators=(",", ":")).encode()
        data = b"SIMSKY1\0" + struct.pack("<I", len(hb)) + hb + bytes(body)
        files.append((r, data, count))
    return files

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("out"); ap.add_argument("--stage", default="all")
    a = ap.parse_args()
    world_path = os.path.join(a.out, "world.json"); world = json.load(open(world_path))
    t = world["terrain"]; bounds = (t["south"], t["west"], t["north"], t["east"])
    if a.stage == "fetch":
        print("footprints", len(footprints(bounds))); return
    if a.stage == "points":
        cache = os.path.join(INPUTS, "lidar"); os.makedirs(cache, exist_ok=True)
        meta = json.loads(lidar.get(lidar.EPT + DATASET["name"] + "/ept.json", os.path.join(cache, "ept.json")))
        b = meta["bounds"]; la0, lo0 = merc_inv(np.array([b[0]]), np.array([b[1]])); la1, lo1 = merc_inv(np.array([b[3]]), np.array([b[4]]))
        lwin = {"south": max(bounds[0], float(la0[0])), "west": max(bounds[1], float(lo0[0])), "north": min(bounds[2], float(la1[0])), "east": min(bounds[3], float(lo1[0]))}
        print(read_points(NEAR, 1.3, Raster(NEAR, 2.0), "near")); print(read_points(lwin, 5.0, Raster(lwin, 5.0), "far")); return
    B, reps, fps = build(a.out, world)
    near_r, far_r, tile_r = B.near, B.far, B.tile
    files = encode(B, bounds)
    for old in os.listdir(a.out):
        if old.startswith("skyline-") and old.endswith(".simsky.bin"): os.remove(os.path.join(a.out, old))
    entries = []
    for r, data, count in files:
        sha = hashlib.sha256(data).hexdigest(); name = f"skyline-{sha[:12]}-{r}.simsky.bin"
        open(os.path.join(a.out, name), "wb").write(data)
        entries.append({"file": name, "sha256": sha, "bytes": len(data), "ring": r, "parts": count})
    top, hs, hw, hstep = city_heights(B, near_r, far_r, tile_r, t)
    data = encode_heights(top, hs, hw, hstep); sha = hashlib.sha256(data).hexdigest()
    for old in os.listdir(a.out):
        if old.startswith("cityheight-") and old.endswith(".simhgt.bin"): os.remove(os.path.join(a.out, old))
    hname = f"cityheight-{sha[:12]}.simhgt.bin"; open(os.path.join(a.out, hname), "wb").write(data)
    world["cityheight"] = {"file": hname, "sha256": sha, "bytes": len(data), "rows": int(top.shape[0]), "cols": int(top.shape[1]),
                           "step_arcsec": hstep * 3600, "encoding": "u16 x 0.25 m from -50 m, orthometric (NAVD88), row 0 south, differences along each row (mod 65536), zlib",
                           "contents": "max of bare ground, lidar class 1/17 surface (2 m and 5 m rasters) and every drawn part; for the scene's city shadows",
                           "max_m": float(top.max())}
    dates, n_fps = fps
    B.stats["despiked_cells"] = {"above_560m": int(B.near.stats_despiked + B.far.stats_despiked), "spikes_5m": int(B.far.stats_spikes)}
    world["skyline"] = {"files": entries, "focus": {"lat": FOCUS[0], "lon": FOCUS[1]}, "rings_m": RINGS[:-1], "stats": B.stats,
                        "bounds": dict(zip(("south", "west", "north", "east"), bounds)), "near_window": NEAR}
    world.setdefault("sources", {})["skyline"] = {
        "footprints": {"product": "FEMA / ORNL USA Structures (USA_Structures_View feature service)", "service": STRUCTURES,
                       "licence": "U.S. Government Works (data.gov)", "count": n_fps,
                       "image_dates": [str(np.datetime64(int(dates[0]), 'ms'))[:10], str(np.datetime64(int(dates[-1]), 'ms'))[:10]] if dates else None,
                       "height_field": "NGA HEIGHT, 'Unverified'; used only where the lidar has no points"},
        "lidar": {"product": "USGS 3DEP lidar point cloud, EPT on AWS Open Data", "licence": "Public domain (U.S. Government work)", **reps}}
    json.dump(world, open(world_path, "w"), indent=1)
    print("skyline", B.stats, [(e["file"], e["bytes"], e["parts"]) for e in entries])

if __name__ == "__main__":
    main()
