"""Trees out of water, pavement and buildings: a post-process of the baked tree products against the bake's own polygons.

Why. The measured trees (bake/lidar.py, objects-*.simobj.bin) are local maxima of a 1 m lidar canopy model; that bake
masks only 60 m about the runways, so what stands tall and is not a single-return roof became a tree: parked aircraft and
light masts on the aprons, returns off the reservoirs' banks and structures that NHD maps as water, and roofs the lidar
did not call roofs but USA Structures maps as buildings. The canopy grid (bake/wide.py, canopy-*.simgrid.bin) counts
every first return that is not ground as canopy, roofs included, in 15 m cells that straddle shores, kerbs and walls;
the page places DERIVED trees at seeded positions anywhere in such a cell (web/layers/objects.js deriveTrees) and raises
the far canopy shell from the same cells (web/gfx/canopy.js). Neither product was ever tested against the water,
pavement or footprints the scene draws.

What this does, to the EXISTING products in <world> (no lidar is read):
  1. Masks, all from products already in world.json (no new source):
       water      USGS NHD polygons (water-*.simvec.bin), islands kept as land
       pavement   FAA runway, taxiway, apron and stopway polygons (airport-*.json)
       footprint  FEMA/ORNL USA Structures as drawn (buildings-*.simbld.bin: rectangles and polygons), the FAA's airport
                  buildings (airport-*.json) and the lidar's own roofs (objects-*.simobj.bin buildings)
       road       TIGER S1100/S1200 centrelines at the width the page draws them (web/surroundings.js ROAD_CLASSES)
       street     TIGER S1400 centrelines, 3.5 m each side (CHOSEN: a two-lane local street is 6 to 9 m of carriageway;
                  TIGER has no widths). Applied to derived trees only: a measured crown over a street is a street tree.
  2. Measured trees: an instance is dropped when its stem (the record's position, the crown's top) is within CLEAR
     metres of a water, pavement, footprint or road polygon. CLEAR is 1 m everywhere (CHOSEN): a mature oak's bole and
     root flare are about a metre across, the record's position is quantised to 0.11 m and the house roofs are drawn
     0.35 m proud of their footprints, so no stem can honestly be nearer; a crown overhanging a roof, a kerb or a shore
     is what real trees do and is kept. The file is rewritten in the same format (SIMOBJ1), buildings untouched.
  3. The canopy grid is rewritten (SIMCAN1, format 2) with a third plane: per 15 m cell a u16 whose bit (si * 4 + sj) is
     set where the 3.75 m sub-cell (si northward, sj eastward) is CLOSED to trees: it touches a polygon grown by CLEAR
     (rasterised all-touched, so a position in an open sub-cell is never inside a polygon). deriveTrees skips closed
     sub-cells and the shell weights each cell by its open share. So trees still reach within 3.75 m of the shore, not a
     cell short of it. A cell with no open sub-cell loses its canopy (height and cover 0).
     Two DERIVED corrections in cells a footprint touches, where the lidar's "not ground" returns include the roof:
     the cover is recomputed with the roof's share of the cell taken out of the return share (the bake's own
     calibration, canopy header cover_calibration, inverted and re-applied), and the height is capped at the median
     of the footprint-free canopy cells within two cells (else the tile's median): a 40 m office block no longer
     grows 40 m trees in its car park. Applied once (the header records it).
  4. --veg <file.npz> (optional): `veg` u8 (H, W), row 0 north, 0..255 the share of each cell that is vegetation (NDVI
     from NAIP's near-infrared band, about 2.4 m), and `bounds` [south, west, north, east]. Then a sub-cell is also
     closed where the mean of veg over it is under --veg-open (default 0.5: most of the sub-cell is not vegetation), and a
     measured tree is dropped where the mean of veg over its crown's square (side 1.4 radii, at least 3 pixels) is under
     --veg-crown (default 0.1: nothing green where the lidar saw a crown; felled since, or never a tree).
     Tuning: run with --veg-sweep. It prints, per threshold, the share of measured trees on NLCD forest that would stay
     (they are the ground truth for "a crown is here": keep it over 97 %) and the share of derived trees that the
     polygon masks reject which veg alone would also reject (the higher the better). Take the highest --veg-open that
     keeps the first; --veg-crown is deliberately low because the lidar already measured the tree.

Acceptance (printed, and recorded in world.json "treemask"; test/treemask.test.mjs recomputes the "after" counts from the
shipped files with the page's own placement): measured trees whose stem is inside a water / pavement / footprint / road
polygon, derived trees (every one the page can place, over the whole tile outside the lidar window) inside each, and
canopy sub-cells (centre inside a polygon, canopy present and open) before and after. After is 0 for each.

Re-running on its own output is safe: the masks only close, the one-time corrections are not repeated, and the "before"
counts are carried from the block already in world.json. To start again from the unmasked products, restore the files
named under treemask.source from git.

Run: python -I bake/treemask.py web/world [--veg veg.npz] [--veg-open 0.5] [--veg-crown 0.1] [--veg-sweep] [--dry]
Needs numpy, shapely 2, rasterio (and opencv for --veg).
"""
import hashlib, json, math, os, struct, sys, warnings, zlib
import numpy as np
import shapely
from shapely import STRtree

SUB = 4                                        # sub-cells per canopy cell side (3.75 m of a 15 m cell)
CLEAR = {"water": 1.0, "pavement": 1.0, "footprint": 1.0, "road": 1.0, "street": 0.0}     # m, CHOSEN (header)
ROAD_WIDTH = {"S1100": 14.0, "S1200": 8.5}     # m, as drawn: web/surroundings.js ROAD_CLASSES
STREET_HALF = 3.5                              # m, CHOSEN (header)
LIDAR_CLASSES = ("water", "pavement", "footprint", "road")             # measured trees are dropped for these
CLASSES = ("water", "pavement", "footprint", "road", "street")         # derived trees and the shell: all of them
TREE = np.dtype([("la", "<u2"), ("lo", "<u2"), ("h", "u1"), ("r", "u1"), ("rgb", "u1", 3), ("f", "u1")])
RECT = np.dtype([("la", "<u2"), ("lo", "<u2"), ("L", "<u2"), ("W", "<u2"), ("a", "<u2"), ("f", "u1"), ("eave", "u1"), ("ridge", "u1"), ("rgb", "u1", 3)])

def log(*a): print(*a, file=sys.stderr, flush=True)

# ---- The products ------------------------------------------------------------------------------------------------

def read_objects(path):
    d = open(path, "rb").read()
    assert d[:8] == b"SIMOBJ1\0", "not an objects product"
    hl = struct.unpack_from("<I", d, 8)[0]
    h = json.loads(d[12:12 + hl])
    trees = np.frombuffer(d, TREE, count=h["trees"], offset=12 + hl).copy()
    tail = d[12 + hl + h["tree_bytes"]:]
    assert len(tail) == h["building_bytes"]
    return h, trees, tail

def write_objects(h, trees, tail):
    hs = trees["h"] * 0.25
    stats = dict(h["stats"], trees=int(len(trees)), evergreen=int((trees["f"] & 1).sum()),
                 tree_height_m={"median": round(float(np.median(hs)), 1), "p95": round(float(np.percentile(hs, 95)), 1)})
    h = dict(h, trees=int(len(trees)), tree_bytes=int(trees.nbytes), stats=stats)
    hj = json.dumps(h, separators=(",", ":"), sort_keys=True).encode()
    hj += b" " * ((-len(hj)) % 4)
    return b"SIMOBJ1\0" + struct.pack("<I", len(hj)) + hj + trees.tobytes() + tail, h

def object_rings(h, tail):
    """The lidar's own roofs in the objects product: [[(lat, lon)]]."""
    b, Q = h["bounds"], h["q"]; mlat, mlon = h["metres_per_degree"]
    at, out = 0, []
    for _ in range(h["buildings"]):
        la, lo, n = struct.unpack_from("<HHB", tail, at)
        lat0 = b["south"] + la / Q * (b["north"] - b["south"]); lon0 = b["west"] + lo / Q * (b["east"] - b["west"])
        off = np.frombuffer(tail, "<i2", count=2 * (n - 1), offset=at + 14).reshape(-1, 2) * 0.25
        out.append([(lat0, lon0)] + [(lat0 + dn / mlat, lon0 + de / mlon) for dn, de in off])
        at += 14 + 4 * (n - 1)
    assert at == len(tail)
    return out

def read_canopy(path):
    d = open(path, "rb").read()
    assert d[:8] == b"SIMCAN1\0", "not a canopy product"
    hl, zl = struct.unpack_from("<II", d, 8)
    h = json.loads(d[16:16 + hl]); body = zlib.decompress(d[16 + hl:])
    n = h["rows"] * h["cols"]
    assert len(body) in (2 * n, 4 * n)
    height = np.frombuffer(body, np.uint8, n).reshape(h["rows"], h["cols"]).copy()
    packed = np.frombuffer(body, np.uint8, n, n).reshape(h["rows"], h["cols"]).copy()
    closed = np.frombuffer(body, "<u2", n, 2 * n).reshape(h["rows"], h["cols"]).copy() if len(body) == 4 * n else np.zeros((h["rows"], h["cols"]), np.uint16)
    return h, height, packed, closed

def write_canopy(h, height, packed, closed):
    hj = json.dumps(h, separators=(",", ":"), sort_keys=True).encode()
    hj += b" " * ((-len(hj)) % 4)
    z = zlib.compress(height.tobytes() + packed.tobytes() + closed.astype("<u2").tobytes(), 9)
    return b"SIMCAN1\0" + struct.pack("<II", len(hj), len(z)) + hj + z

def read_vectors(path):
    d = open(path, "rb").read()
    assert d[:8] == b"SIMVEC1\0"
    hl, n = struct.unpack_from("<II", d, 8)
    h = json.loads(d[16:16 + hl]); c = np.frombuffer(d, "<u2", 2 * n, 16 + hl).reshape(-1, 2)
    b, q = h["bounds"], h["q"]
    lat = b["south"] + c[:, 1] / q * (b["north"] - b["south"]); lon = b["west"] + c[:, 0] / q * (b["east"] - b["west"])
    return h["features"], lat, lon

def read_buildings(path):
    d = open(path, "rb").read()
    assert d[:8] == b"SIMBLD1\0"
    hl, zl = struct.unpack_from("<II", d, 8)
    h = json.loads(d[16:16 + hl]); body = zlib.decompress(d[16 + hl:])
    rects = np.frombuffer(body, RECT, count=h["rects"])
    b, Q = h["bounds"], h["q"]; mlat, mlon = h["metres_per_degree"]
    at, polys = h["rect_bytes"], []
    for _ in range(h["polygons"]):
        la, lo, n = struct.unpack_from("<HHB", body, at)
        lat0 = b["south"] + la / Q * (b["north"] - b["south"]); lon0 = b["west"] + lo / Q * (b["east"] - b["west"])
        off = np.frombuffer(body, "<i2", count=2 * (n - 1), offset=at + 10).reshape(-1, 2) * 0.25
        polys.append([(lat0, lon0)] + [(lat0 + dn / mlat, lon0 + de / mlon) for dn, de in off])
        at += 10 + 4 * (n - 1)
    assert at == len(body)
    return h, rects, polys

# ---- Geometry: metres east and north of the canopy grid's south-west corner ---------------------------------------

class Frame:
    def __init__(self, ch):
        b = ch["bounds"]
        self.south, self.west = b["south"], b["west"]
        self.mlat, self.mlon = ch["cell_m"] / ch["dlat"], ch["cell_m"] / ch["dlon"]
        self.rows, self.cols, self.cell = ch["rows"], ch["cols"], ch["cell_m"]
    def xy(self, lat, lon): return (np.asarray(lon) - self.west) * self.mlon, (np.asarray(lat) - self.south) * self.mlat

def evenodd(rings):
    """Rings [[(x, y)]] as one geometry under the even-odd rule (holes and islands as the page fills them)."""
    g = None
    for r in rings:
        if len(r) < 3: continue
        p = shapely.make_valid(shapely.Polygon(r))
        g = p if g is None else g.symmetric_difference(p)
    return g

def masks(out, world, fr, oh, otail):
    """{class: array of shapely geometries} in the frame, as drawn (not yet grown by CLEAR)."""
    m = {}
    feats, lat, lon = read_vectors(os.path.join(out, world["water"]["file"]))
    x, y = fr.xy(lat, lon)
    m["water"] = [evenodd([list(zip(x[s:s + n], y[s:s + n])) for s, n in f["parts"]]) for f in feats]
    ap = json.load(open(os.path.join(out, world["airport_surfaces"]["file"])))
    u, o = ap["unit_deg"], ap["origin"]
    def ring(flat):
        a = np.asarray(flat, float).reshape(-1, 2)
        return list(zip(*fr.xy(o["lat"] + a[:, 1] * u, o["lon"] + a[:, 0] * u)))
    m["pavement"] = [evenodd([ring(r) for r in p["rings"]]) for p in ap["pavements"]]
    foot = [evenodd([ring(r) for r in b["rings"]]) for b in ap.get("buildings", [])]
    bh, rects, polys = read_buildings(os.path.join(out, world["buildings"]["file"]))
    b, Q = bh["bounds"], bh["q"]
    cx, cy = fr.xy(b["south"] + rects["la"] / Q * (b["north"] - b["south"]), b["west"] + rects["lo"] / Q * (b["east"] - b["west"]))
    L, W, ang = rects["L"] * 0.05, rects["W"] * 0.05, rects["a"] / 65536 * 2 * math.pi       # half length, half width
    ca, sa = np.cos(ang), np.sin(ang)
    # The rectangle as web/layers/buildings.js draws it: the length axis `angle` from east, counter-clockwise.
    corners = np.stack([np.stack([cx + du * L * ca - dv * W * sa, cy + du * L * sa + dv * W * ca], -1) for du, dv in ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1))], 1)
    foot += list(shapely.polygons(corners))
    foot += [evenodd([list(zip(*fr.xy(*zip(*r))))]) for r in polys]
    foot += [evenodd([list(zip(*fr.xy(*zip(*r))))]) for r in object_rings(oh, otail)]
    m["footprint"] = foot
    def lines(entry, half):
        feats, lat, lon = read_vectors(os.path.join(out, entry["file"]))
        x, y = fr.xy(lat, lon)
        g = []
        for f in feats:
            w = half(f)
            if w is None: continue
            for s, n in f["parts"]: g.append(shapely.LineString(np.stack([x[s:s + n], y[s:s + n]], -1)).buffer(w, quad_segs=16))     # round ends: the ribbon is every point within w of the line
        return g
    m["road"] = lines(world["roads"], lambda f: ROAD_WIDTH[f["mtfcc"]] / 2 if f["mtfcc"] in ROAD_WIDTH else None)
    m["street"] = lines(world["streets"], lambda f: STREET_HALF) if "streets" in world else []
    return {k: np.array([g for g in v if g is not None and not g.is_empty], dtype=object) for k, v in m.items()}

def inside(geoms, x, y, distance=0.0):
    """Which of the points (x, y) lie inside any geometry (or within `distance` of one): a boolean array."""
    hit = np.zeros(len(x), bool)
    if not len(geoms) or not len(x): return hit
    tree = STRtree(geoms)
    for a in range(0, len(x), 500000):
        pts = shapely.points(x[a:a + 500000], y[a:a + 500000])
        i = tree.query(pts, predicate="dwithin", distance=distance)[0] if distance > 0 else tree.query(pts, predicate="within")[0]
        hit[a + np.unique(i)] = True
    return hit

def raster(geoms, fr, all_touched):
    """The geometries on the sub-cell grid (row 0 south): True where a sub-cell is touched (or its centre is inside)."""
    from rasterio import features
    from affine import Affine
    shape = (fr.rows * SUB, fr.cols * SUB)
    if not len(geoms): return np.zeros(shape, bool)
    s = fr.cell / SUB
    return features.rasterize(((g, 1) for g in geoms), out_shape=shape, transform=Affine(s, 0, 0, 0, s, 0), all_touched=all_touched, dtype="uint8").astype(bool)

def to_bits(sub, fr):
    """A sub-cell boolean raster as the u16 per cell (bit si * 4 + sj)."""
    v = sub.reshape(fr.rows, SUB, fr.cols, SUB).transpose(0, 2, 1, 3).reshape(fr.rows, fr.cols, SUB * SUB)
    return (v.astype(np.uint16) << np.arange(SUB * SUB, dtype=np.uint16)).sum(-1).astype(np.uint16)

def from_bits(bits, fr):
    v = ((bits[..., None] >> np.arange(SUB * SUB, dtype=np.uint16)) & 1).astype(bool)
    return v.reshape(fr.rows, fr.cols, SUB, SUB).transpose(0, 2, 1, 3).reshape(fr.rows * SUB, fr.cols * SUB)

# ---- The page's placement (web/layers/objects.js allometry and deriveTrees), in numpy ----------------------------

def hash2(a, b):
    a = np.asarray(a, np.uint64); b = np.asarray(b, np.uint64); M = np.uint64(0xFFFFFFFF)
    h = ((a * np.uint64(374761393)) & M) ^ ((b * np.uint64(668265263)) & M)
    h = ((h ^ (h >> np.uint64(13))) * np.uint64(1274126177)) & M
    return (h ^ (h >> np.uint64(16))).astype(np.float64) / 4294967296.0

def allometry(trees):
    hh = (trees["h"] * 0.25).astype(np.float32)[::3]; rr = (trees["r"] * 0.1).astype(np.float32)[::3]
    bins = np.minimum(31, np.floor(hh / np.float32(2)).astype(int))
    med = [None] * 32
    for i in range(32):
        b = np.sort(rr[bins == i])
        if len(b) >= 20: med[i] = float(b[len(b) >> 1])
    for i in range(32):
        if med[i] is None: med[i] = next((x for x in reversed(med[:i]) if x is not None), 3)
    return np.array(med, np.float64)

def derive(ch, height, packed, closed, med, window):
    """Every derived tree the page can place: (x, y) in the frame. `window` is the lidar window (none inside it)."""
    fr = Frame(ch)
    h = height.astype(np.float64); cover = ((packed >> 2) & 7) / 7
    ii, jj = np.nonzero((h >= 4) & (cover >= 0.15))
    hv, cv = h[ii, jj], cover[ii, jj]
    r0 = med[np.minimum(31, np.floor(hv / 2).astype(int))]
    n = cv * ch["cell_m"] * ch["cell_m"] / (math.pi * r0 * r0) * 1.15
    count = np.floor(n + hash2(ii * 7 + 1, jj * 13 + 5)).astype(int)
    cl = closed[ii, jj]
    xs, ys = [], []
    for t in range(int(count.max()) if len(count) else 0):
        s = count > t
        i, j = ii[s], jj[s]
        a = hash2(i * 31 + t, j * 17 + 3); b = hash2(i * 11 + 7, j * 29 + t)
        bit = (np.floor(a * SUB).astype(np.uint16) * SUB + np.floor(b * SUB).astype(np.uint16)).astype(np.uint16)
        lat = fr.south + (i + a) * ch["dlat"]; lon = fr.west + (j + b) * ch["dlon"]
        keep = ((cl[s] >> bit) & 1) == 0
        if window: keep &= ~((lat > window["south"]) & (lat < window["north"]) & (lon > window["west"]) & (lon < window["east"]))
        x, y = fr.xy(lat[keep], lon[keep]); xs.append(x); ys.append(y)
    return (np.concatenate(xs), np.concatenate(ys)) if xs else (np.zeros(0), np.zeros(0))

# ---- Vegetation ----------------------------------------------------------------------------------------------------

def load_veg(path, fr, ch):
    """veg (row 0 south) with its bounds, and its mean per sub-cell (255 where the raster does not reach)."""
    import cv2
    z = np.load(path)
    veg = np.ascontiguousarray(z["veg"][::-1]); s, w, n, e = [float(v) for v in z["bounds"]]
    assert veg.dtype == np.uint8 and veg.ndim == 2, "veg must be u8 (H, W)"
    H, W = veg.shape
    b = ch["bounds"]
    # The canopy grid's own extent (its rows * dlat reach a fraction of a cell past the tile's bounds) in veg pixels, to
    # the nearest pixel edge (half a pixel, about 1.2 m, and not growing across the tile); where the raster does not reach,
    # 255: nothing is closed for want of data.
    r0, r1 = round((b["south"] - s) / (n - s) * H), round((b["south"] + fr.rows * ch["dlat"] - s) / (n - s) * H)
    c0, c1 = round((b["west"] - w) / (e - w) * W), round((b["west"] + fr.cols * ch["dlon"] - w) / (e - w) * W)
    crop = np.full((r1 - r0, c1 - c0), 255, np.uint8)
    a0, a1, b0, b1 = max(r0, 0), min(r1, H), max(c0, 0), min(c1, W)
    assert a1 > a0 and b1 > b0, "the vegetation raster does not touch the canopy grid"
    crop[a0 - r0:a1 - r0, b0 - c0:b1 - c0] = veg[a0:a1, b0:b1]
    sub = cv2.resize(crop, (fr.cols * SUB, fr.rows * SUB), interpolation=cv2.INTER_AREA)
    return {"veg": veg, "bounds": (s, w, n, e), "sub": sub, "sha256": hashlib.sha256(open(path, "rb").read()).hexdigest(), "shape": [H, W],
            "cell_m": [round((n - s) / H * fr.mlat, 2), round((e - w) / W * fr.mlon, 2)]}

def crown_veg(V, fr, lat, lon, radius):
    """The mean of veg (0..1) over each crown's inscribed square (side 1.4 radii, at least 3 pixels)."""
    import cv2
    veg = V["veg"]; s, w, n, e = V["bounds"]; H, W = veg.shape
    px = 0.5 * (V["cell_m"][0] + V["cell_m"][1])
    i = np.clip(((lat - s) / (n - s) * H).astype(int), 0, H - 1); j = np.clip(((lon - w) / (e - w) * W).astype(int), 0, W - 1)
    k = np.maximum(3, 2 * np.round(0.7 * radius / px).astype(int) + 1)
    out = np.zeros(len(lat))
    for size in np.unique(k):
        sel = k == size
        out[sel] = cv2.blur(veg, (int(size), int(size)))[i[sel], j[sel]] / 255
    return out

# ---- Main -----------------------------------------------------------------------------------------------------------

def sha(b): return hashlib.sha256(b).hexdigest()

def main(out, veg_path=None, veg_open=0.5, veg_crown=0.1, sweep=False, dry=False):
    world = json.load(open(os.path.join(out, "world.json")))
    prior = world.get("treemask")
    oe, ce = world["objects"], world["canopy"]
    oh, trees, otail = read_objects(os.path.join(out, oe["file"]))
    ch, height, packed, closed0 = read_canopy(os.path.join(out, ce["file"]))
    fr = Frame(ch)
    chained = bool(prior) and prior["output"]["objects"]["sha256"] == oe["sha256"] and prior["output"]["canopy"]["sha256"] == ce["sha256"]
    assert chained or (not ch.get("treemask") and not closed0.any()), "a masked canopy grid whose history world.json does not record: restore the source products"
    log(f"{len(trees)} measured trees, canopy {fr.rows} x {fr.cols} cells of {fr.cell} m" + (" (already masked: re-run)" if chained else ""))
    M = masks(out, world, fr, oh, otail)
    log("polygons: " + ", ".join(f"{k} {len(v)}" for k, v in M.items()))
    V = load_veg(veg_path, fr, ch) if veg_path else None

    # ---- Measured trees.
    b, Q = oh["bounds"], oh["q"]
    tlat = b["south"] + trees["la"] / Q * (b["north"] - b["south"]); tlon = b["west"] + trees["lo"] / Q * (b["east"] - b["west"])
    tx, ty = fr.xy(tlat, tlon)
    in0 = {k: inside(M[k], tx, ty) for k in CLASSES}
    drop = np.zeros(len(trees), bool); near = {}
    for k in LIDAR_CLASSES:
        near[k] = inside(M[k], tx, ty, CLEAR[k]) | in0[k]
        drop |= near[k]
    lidar = {"trees_before": int(len(trees)), "inside_before": {k: int(in0[k].sum()) for k in CLASSES},
             "within_clearance_before": {k: int(near[k].sum()) for k in LIDAR_CLASSES}}
    # How far inside the water the stems in water stand (for the report: shore disagreement or noise).
    if in0["water"].any():
        shore = shapely.union_all(shapely.boundary(M["water"]))
        d = shapely.distance(shapely.points(tx[in0["water"]], ty[in0["water"]]), shore)
        lidar["water_depth_from_shore_m"] = {"median": round(float(np.median(d)), 1), "p90": round(float(np.percentile(d, 90)), 1), "max": round(float(d.max()), 1),
                                             "over_10m": int((d > 10).sum()), "over_30m": int((d > 30).sum())}
    veg_stats = None
    if V:
        cv_ = crown_veg(V, fr, tlat, tlon, trees["r"] * 0.1)
        bare = cv_ < veg_crown
        veg_stats = {"file": os.path.basename(veg_path), "sha256": V["sha256"], "shape": V["shape"], "cell_m": V["cell_m"], "open_threshold": veg_open, "crown_threshold": veg_crown,
                     "lidar_bare_before": int(bare.sum()), "lidar_bare_only": int((bare & ~drop).sum())}
        if sweep: veg_sweep(out, world, V, fr, ch, height, packed, trees, tlat, tlon, cv_, M, oh)
        drop |= bare
    kept = trees[~drop]
    kx, ky = tx[~drop], ty[~drop]
    lidar.update({"removed": int(drop.sum()), "trees_after": int(len(kept)), "inside_after": {k: int(inside(M[k], kx, ky).sum()) for k in CLASSES}})
    log("measured trees:", json.dumps(lidar))

    # ---- The canopy grid.
    grown = {k: (shapely.buffer(M[k], CLEAR[k]) if CLEAR[k] > 0 and len(M[k]) else M[k]) for k in CLASSES}
    touched = {k: raster(grown[k], fr, True) for k in CLASSES}
    centre = {k: raster(M[k], fr, False) for k in CLASSES}
    block = np.zeros_like(touched["water"])
    for k in CLASSES: block |= touched[k]
    if V:
        noveg = V["sub"] < veg_open * 255
        veg_stats["subcells_closed_by_veg_only"] = int((noveg & ~block).sum())
        block |= noveg
    block |= from_bits(closed0, fr)                                 # a re-run only closes
    has0 = (height > 0) & (((packed >> 2) & 7) > 0)
    up = lambda cellmask: np.repeat(np.repeat(cellmask, SUB, 0), SUB, 1)
    open0 = up(has0) & ~from_bits(closed0, fr)
    cells = {"subcell_m": fr.cell / SUB, "canopy_subcells_before": int(open0.sum()), "inside_before": {k: int((centre[k] & open0).sum()) for k in CLASSES}}
    window = oe["bounds"]
    med0 = allometry(trees)
    dx, dy = derive(ch, height, packed, closed0, med0, window)
    derived = {"trees_before": int(len(dx)), "inside_before": {k: int(inside(M[k], dx, dy).sum()) for k in CLASSES}}
    if V: veg_stats["derived_on_bare_before"] = int((V["sub"][np.minimum((dy / fr.cell * SUB).astype(int), fr.rows * SUB - 1), np.minimum((dx / fr.cell * SUB).astype(int), fr.cols * SUB - 1)] < veg_open * 255).sum())
    log("derived trees before:", json.dumps(derived))

    height, packed = height.copy(), packed.copy()
    note = dict(ch.get("treemask") or {})
    if not note.get("roof_correction"):
        # Cells a footprint touches: the roof's share out of the return share, and the height capped by its neighbours.
        # (The roof's share is the footprints' own area, sampled at sub-cell centres; which cells: any a footprint touches.)
        roof = centre["footprint"].reshape(fr.rows, SUB, fr.cols, SUB).mean((1, 3))
        sel = touched["footprint"].reshape(fr.rows, SUB, fr.cols, SUB).any((1, 3)) & has0
        cal = ch["cover_calibration"]; share = np.array(cal["share"]); cov = np.array(cal["cover"])
        inc = np.concatenate([[True], np.diff(cov) > 0])                       # the calibration's increasing part, to invert it
        c = ((packed >> 2) & 7) / 7
        m = np.interp(np.minimum(c[sel], cov.max()), cov[inc], share[inc])
        m2 = np.where(roof[sel] < 1, np.clip((m - roof[sel]) / np.maximum(1 - roof[sel], 1e-9), 0, 1), 0)
        c2 = np.minimum(c[sel], np.interp(m2, share, cov))
        q = np.clip(np.round(c2 * 7), 0, 7).astype(np.uint8)
        before_cover = float(c[sel].mean())
        packed[sel] = (packed[sel] & 3) | (q << 2)
        clean = has0 & ~touched["footprint"].reshape(fr.rows, SUB, fr.cols, SUB).any((1, 3))
        tile_med = float(np.median(height[clean])) if clean.any() else 0.0
        hp = np.pad(np.where(clean, height, 0).astype(np.float32), 2); hp[hp == 0] = np.nan
        ii, jj = np.nonzero(sel)
        nb = np.stack([hp[ii + a, jj + b_] for a in range(5) for b_ in range(5)], 1)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore"); cap = np.nanmedian(nb, 1)
        cap = np.where(np.isfinite(cap), cap, tile_med)
        newh = np.minimum(height[sel], np.round(cap)).astype(np.uint8)
        note["roof_correction"] = {"cells": int(sel.sum()), "mean_cover_before": round(before_cover, 3), "mean_cover_after": round(float((q / 7).mean()), 3),
                                   "heights_capped": int((newh < height[sel]).sum()), "mean_height_before_m": round(float(height[sel].mean()), 2), "mean_height_after_m": round(float(newh.mean()), 2),
                                   "tile_median_canopy_m": tile_med}
        height[sel] = newh
        gone = sel & (((packed >> 2) & 7) == 0)
        packed[gone] = 0; height[gone] = 0
        log("roof correction:", json.dumps(note["roof_correction"]))
    has = (height > 0) & (((packed >> 2) & 7) > 0)
    closed = to_bits(block, fr)
    full = closed == 0xFFFF
    cells["cells_emptied"] = int((full & has).sum())
    height[full] = 0; packed[full] = 0
    has &= ~full
    closed[~has] = 0                                                # nothing to close where there is no canopy
    open1 = up(has) & ~from_bits(closed, fr)
    cells.update({"canopy_subcells_after": int(open1.sum()), "inside_after": {k: int((centre[k] & open1).sum()) for k in CLASSES},
                  "cells_with_canopy": int(has.sum()), "cells_partly_closed": int(((closed != 0) & has).sum())})
    if V: veg_stats["canopy_subcells_on_bare_after"] = int((open1 & (V["sub"] < veg_open * 255)).sum())
    log("canopy sub-cells:", json.dumps(cells))
    med1 = allometry(kept)
    ax, ay = derive(ch, height, packed, closed, med1, window)
    derived.update({"trees_after": int(len(ax)), "inside_after": {k: int(inside(M[k], ax, ay).sum()) for k in CLASSES}})
    if V:
        veg_stats["derived_on_bare_after"] = int((V["sub"][np.minimum((ay / fr.cell * SUB).astype(int), fr.rows * SUB - 1), np.minimum((ax / fr.cell * SUB).astype(int), fr.cols * SUB - 1)] < veg_open * 255).sum())
        veg_stats["lidar_bare_after"] = int((crown_veg(V, fr, tlat[~drop], tlon[~drop], kept["r"] * 0.1) < veg_crown).sum())
        log("vegetation:", json.dumps(veg_stats))
    log("derived trees after:", json.dumps(derived))

    # ---- Write.
    ch2 = dict(ch, format=2, treemask=note,
               submask={"n": SUB, "plane": "after the two u8 planes, u16 little-endian per cell: bit (si * 4 + sj) is set where the sub-cell (si northward, sj eastward, cell_m / 4 on a side) is closed to trees (bake/treemask.py)"})
    cdata = write_canopy(ch2, height, packed, closed)
    odata, oh2 = write_objects(oh, kept, otail)
    # What the third plane costs: the file against the same two planes deflated alone.
    sizes = {"canopy_bytes": len(cdata), "submask_bytes": len(cdata) - (16 + struct.unpack_from("<I", cdata, 8)[0] + len(zlib.compress(height.tobytes() + packed.tobytes(), 9))),
             "objects_bytes": len(odata)}
    if chained:
        # The "before" of the unmasked products stands; this run's own before is what the last run left (zeros, bar veg).
        for now, was in ((lidar, prior["lidar"]), (derived, prior["derived"]), (cells, prior["canopy"])):
            for key in was:
                if key.endswith("_before") or key == "water_depth_from_shore_m": now[key] = was[key]
        lidar["removed"] = lidar["trees_before"] - lidar["trees_after"]
        cells["cells_emptied"] += prior["canopy"].get("cells_emptied", 0)
    block_ = {"script": "bake/treemask.py", "clearance_m": CLEAR, "road_width_m": ROAD_WIDTH, "street_half_width_m": STREET_HALF, "subcell_m": fr.cell / SUB,
              "source": prior["source"] if chained else {"objects": {k: oe[k] for k in ("file", "sha256", "bytes", "trees")}, "canopy": {k: ce[k] for k in ("file", "sha256", "bytes")}},
              "polygons": {k: int(len(v)) for k, v in M.items()},
              "lidar": lidar, "derived": derived, "canopy": cells, "roof_correction": dict(sorted(note["roof_correction"].items())), "vegetation": veg_stats, "bytes": sizes}
    ok = all(v == 0 for k in LIDAR_CLASSES for v in [lidar["inside_after"][k]]) and all(v == 0 for v in derived["inside_after"].values()) and all(v == 0 for v in cells["inside_after"].values())
    if V: ok = ok and veg_stats["derived_on_bare_after"] == 0 and veg_stats["lidar_bare_after"] == 0 and veg_stats["canopy_subcells_on_bare_after"] == 0
    print(json.dumps(block_, indent=1))
    if not ok: sys.exit("treemask: a count after masking is not zero")
    if dry: return
    names = {}
    for prefix, ext, data, entry in (("objects", "simobj.bin", odata, oe), ("canopy", "simgrid.bin", cdata, ce)):
        s = sha(data); name = f"{prefix}-{s[:12]}.{ext}"
        for old in os.listdir(out):
            if old.startswith(prefix + "-") and old != name: os.remove(os.path.join(out, old))
        open(os.path.join(out, name), "wb").write(data)
        entry.update({"file": name, "sha256": s, "bytes": len(data)})
        names[prefix] = {"file": name, "sha256": s, "bytes": len(data)}
    oe.update({k: oh2["stats"][k] for k in ("trees", "evergreen", "tree_height_m")})
    # As bake/wide.py records them: the share of cells with canopy over 3 m, and the mean cover over the cells the lidar covers.
    ce.update({"format": 2, "submask": SUB, "canopy_over_3m": round(float((height > 3).mean()), 3),
               "mean_cover": round(float((((packed >> 2) & 7) / 7).sum() / (ch["covered_share"] * height.size)), 3)})
    block_["output"] = names
    world["treemask"] = json.loads(json.dumps(block_, sort_keys=True))      # one order of keys, whatever the run
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    log("wrote", names["objects"]["file"], names["canopy"]["file"])

def veg_sweep(out, world, V, fr, ch, height, packed, trees, tlat, tlon, cv_, M, oh):
    """Print what each threshold would keep and reject (see the header's Tuning)."""
    forest = np.ones(len(trees), bool)
    if "landcover" in world:
        d = open(os.path.join(out, world["landcover"]["file"]), "rb").read()
        rows, cols = struct.unpack_from("<II", d, 8); s0, w0, st = struct.unpack_from("<ddd", d, 16)
        cls = np.frombuffer(zlib.decompress(d[44:]), np.uint8).reshape(rows, cols)
        forest = np.isin(cls[np.clip(np.round((tlat - s0) / st).astype(int), 0, rows - 1), np.clip(np.round((tlon - w0) / st).astype(int), 0, cols - 1)], [41, 42, 43])
    tx, ty = fr.xy(tlat, tlon)
    sub_at = lambda x, y: V["sub"][np.minimum((y / fr.cell * SUB).astype(int), fr.rows * SUB - 1), np.minimum((x / fr.cell * SUB).astype(int), fr.cols * SUB - 1)] / 255
    tv = sub_at(tx, ty)
    dx, dy = derive(ch, height, packed, np.zeros_like(height, np.uint16), allometry(trees), world["objects"]["bounds"])
    bad = np.zeros(len(dx), bool)
    for k in ("water", "pavement", "footprint", "road"): bad |= inside(M[k], dx, dy)
    dv = sub_at(dx, dy)
    log("veg sweep: threshold, measured forest trees on an open sub-cell, measured forest crowns kept by --veg-crown at it, polygon-rejected derived trees veg also rejects, all derived trees veg rejects")
    for t in (0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8):
        log(f"  {t:.1f}  {100 * (tv[forest] >= t).mean():5.1f} %  {100 * (cv_[forest] >= t).mean():5.1f} %  {100 * (dv[bad] < t).mean() if bad.any() else 0:5.1f} %  {100 * (dv < t).mean():5.1f} %")

if __name__ == "__main__":
    a = sys.argv[1:]
    def opt(name, cast, default):
        if name not in a: return default
        i = a.index(name); v = cast(a[i + 1]); del a[i:i + 2]
        return v
    def flag(name):
        if name not in a: return False
        a.remove(name); return True
    veg, veg_open, veg_crown = opt("--veg", os.path.abspath, None), opt("--veg-open", float, 0.5), opt("--veg-crown", float, 0.1)
    sweep, dry = flag("--veg-sweep"), flag("--dry")
    if len(a) != 1: sys.exit(__doc__)
    main(os.path.abspath(a[0]), veg, veg_open, veg_crown, sweep, dry)
