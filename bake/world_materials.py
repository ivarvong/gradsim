"""The ground as materials: a land-cover / material map and a de-lighting map on the ground pyramid's grid.

WHAT. For every pixel of the ground pyramid (bake/ground.py: level k = 2^k x 2^k tiles over the terrain tile's
latitude-longitude bounds, 272 x 360 content pixels in an 8-pixel gutter, level 7 = 0.6 m) this bake says what the
ground IS (a material id from web/lab/hero/world/baked/ground-classes.json, a second material and its share for the
transitions), whether a tree crown hides it in the photograph, how much the photograph's own shadow darkens it (a
relight gain) and how vigorous its vegetation was (NDVI). The renderer (web/lab/hero/terrain.js) draws the ground from
it as lit materials; the vegetation agent places grass and trees from it.

SOURCES (all public domain; DATA.md):
  USDA NAIP 4-band 0.6 m quarter-quads on disk (<data>/naip/*.tif, items.json; and their 2.4 m decimations dec4/*.npy)
  and the products already in <world>: NLCD (landcover), the lidar canopy grid and tree instances (canopy, objects),
  FEMA/ORNL USA Structures (buildings), FAA airport pavement polygons (airport_surfaces), TIGER roads and streets,
  USGS NHD water, the 1" terrain (slope).

METHOD (every threshold below is CHOSEN by looking at the previews this script writes; none is a measurement).
  1. Mosaic: each quad is warped (bilinear) to the pyramid's grid; the first quad by rank that has data wins. The
     ground bake's per-quad gain and offset (linear light, <data>/work/mosaic.json) are applied when present.
  2. Vegetation: NDVI = (NIR - R) / (NIR + R) on digital numbers; above NDVI_VEG (0.12, the ground bake's) is vegetation.
  3. Shadow: brightness I = mean of the four bands in linear light, against a local sunlit reference of the same
     group (vegetation / not) within REF_M metres: the mean of the group's pixels brighter than 0.7 of the group's
     local mean. A pixel is in shadow where I / reference falls under ~0.5 AND it carries skylight's signature: on bare
     surfaces blue over red rises and NIR over red falls (direct sunlight is rich in NIR, skylight is not); on
     vegetation NIR falls under NIR_SHADE of the reference. Dark but neutral ground is a dark MATERIAL, not a shadow.
     Where the lidar window has tree instances and building heights, the shadow those cast for the acquisition sun
     (stage `sun`: fitted by searching azimuth and elevation for the best agreement with the spectral mask, checked
     against the solar ephemeris of the flight date) confirms and completes the spectral mask.
     The relight gain is reference luminance / local luminance (a 2-pixel blur, so texture survives), raised to the
     shadow strength, at most 6; the renderer multiplies the photograph by it and removes the skylight's blue cast.
  4. Material: rules on the de-lit colour (brightness, saturation, warmth), NDVI, local texture (coefficient of
     variation in 3 m), the vector masks and NLCD: see classify(). A tree crown (vegetation where the lidar has a crown,
     or rough dark vegetation where the canopy grid has trees) is flagged and the ground UNDER it is given: leaf
     litter in closed forest, lawn under a yard or park tree.
  5. Transitions: the one-hot class planes are blurred by 0.8 pixel; the best two classes and the second's share are
     stored, so a boundary is a blend the shader can break up by height, not a staircase.
  6. Coarser levels: level 6 from 7 and levels 4..0 from 5 by summing class shares over 2 x 2 (the two largest win),
     averaging gain and vigour.

OUTPUT (outside the repository):
  <data>/world/materials-<sha12>.json            the index: grid, levels, coverage bitmaps, class statistics, the sun fit
  <data>/world/materials-<sha12>/<k>/<x>-<y>.png  RGBA8, encoding in ground-classes.json "encoding"
  <data>/world/materials-<sha12>/SHA256SUMS, bake.json
  <data>/world/materials.json                    { "index": "materials-<sha12>.json" }: what the page opens

Usage (nice it; 3 workers at most):
  python -I bake/world_materials.py web/world <data> --stage preview --at 41.067,-73.7076 [--level 7]
  python -I bake/world_materials.py web/world <data> --stage sun
  python -I bake/world_materials.py web/world <data> [--fine-km 2.6] [--jobs 3]
Needs numpy, rasterio, shapely 2, opencv, pillow.
"""
import base64, hashlib, json, math, os, struct, sys, time, zlib
import numpy as np

CW, CH, GUTTER = 272, 360, 8
TW, TH = CW + 2 * GUTTER, CH + 2 * GUTTER
FULL, WIDE = 7, 5
NDVI_VEG = -0.03                 # with green over blue above GB_VEG: this mosaic's NIR band is weak (mown July grass reads 0.05, crowns 0.33, pavement under -0.1)
GB_VEG = 1.5
HAZE = np.array([0.012, 0.018, 0.027, 0.013], np.float32)   # path radiance: the 0.1 percentile of each band about the airport (MEASURED on this mosaic), subtracted first
EXPOSURE = 0.32                  # mosaic linear value -> rough reflectance (CHOSEN: the runway's aged asphalt at 0.16, mown grass at 0.11)
REF_M = 30.0
MAX_GAIN = 6.0
MARGIN = 64                      # pixels of context around a chunk (the reference window, textures)
HERE = os.path.dirname(os.path.abspath(__file__))
CLASSES = os.path.join(HERE, "..", "web", "lab", "hero", "world", "baked", "ground-classes.json")

def log(*a): print(*a, file=sys.stderr, flush=True)

LUT = np.where(np.arange(256) / 255.0 <= 0.04045, np.arange(256) / 255.0 / 12.92, ((np.arange(256) / 255.0 + 0.055) / 1.055) ** 2.4).astype(np.float32)

# ---------------------------------------------------------------------------------------------------- the products

def read_vectors(path):
    d = open(path, "rb").read(); assert d[:8] == b"SIMVEC1\0"
    hl, n = struct.unpack_from("<II", d, 8)
    h = json.loads(d[16:16 + hl]); c = np.frombuffer(d, "<u2", 2 * n, 16 + hl).reshape(-1, 2)
    b, q = h["bounds"], h["q"]
    return h["features"], b["south"] + c[:, 1] / q * (b["north"] - b["south"]), b["west"] + c[:, 0] / q * (b["east"] - b["west"])

RECT = np.dtype([("la", "<u2"), ("lo", "<u2"), ("L", "<u2"), ("W", "<u2"), ("a", "<u2"), ("f", "u1"), ("eave", "u1"), ("ridge", "u1"), ("rgb", "u1", 3)])
TREE = np.dtype([("la", "<u2"), ("lo", "<u2"), ("h", "u1"), ("r", "u1"), ("rgb", "u1", 3), ("f", "u1")])

def read_buildings(path):
    d = open(path, "rb").read(); assert d[:8] == b"SIMBLD1\0"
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
    return h, rects, polys

def read_objects(path):
    d = open(path, "rb").read(); assert d[:8] == b"SIMOBJ1\0"
    hl = struct.unpack_from("<I", d, 8)[0]
    h = json.loads(d[12:12 + hl])
    return h, np.frombuffer(d, TREE, count=h["trees"], offset=12 + hl)

def read_grid_u8(path, magic):
    d = open(path, "rb").read(); assert d[:8] == magic, d[:8]
    hl, zl = struct.unpack_from("<II", d, 8)
    return json.loads(d[16:16 + hl]), zlib.decompress(d[16 + hl:])

class World:
    """Everything the classifier knows besides the photograph, in metres east (x) and north (y) of the tile's south-west corner."""
    def __init__(self, out):
        import shapely
        self.out = out
        self.w = w = json.load(open(os.path.join(out, "world.json")))
        t = w["terrain"]
        self.bounds = b = {k: t[k] for k in ("south", "west", "north", "east")}
        lat0 = (b["south"] + b["north"]) / 2
        self.mlat = 111132.92 - 559.82 * math.cos(2 * math.radians(lat0)) + 1.175 * math.cos(4 * math.radians(lat0))
        self.mlon = 111412.84 * math.cos(math.radians(lat0)) - 93.5 * math.cos(3 * math.radians(lat0))
        xy = lambda lat, lon: ((np.asarray(lon) - b["west"]) * self.mlon, (np.asarray(lat) - b["south"]) * self.mlat)
        self.xy = xy
        def evenodd(rings):
            g = None
            for r in rings:
                if len(r) < 3: continue
                p = shapely.make_valid(shapely.Polygon(r)); g = p if g is None else g.symmetric_difference(p)
            return g
        feats, lat, lon = read_vectors(os.path.join(out, w["water"]["file"]))
        x, y = xy(lat, lon)
        self.water = [g for g in (evenodd([list(zip(x[s:s + n], y[s:s + n])) for s, n in f["parts"]]) for f in feats) if g is not None]
        self.pavement, self.airport_buildings, self.runway_surface = [], [], []
        if "airport_surfaces" in w:
            ap = json.load(open(os.path.join(out, w["airport_surfaces"]["file"])))
            u, o = ap["unit_deg"], ap["origin"]
            def ring(flat):
                a = np.asarray(flat, float).reshape(-1, 2); return list(zip(*xy(o["lat"] + a[:, 1] * u, o["lon"] + a[:, 0] * u)))
            kinds = {"apron": 1, "stopway": 2, "taxiway": 3, "runway": 4}
            self.pavement = sorted(((evenodd([ring(r) for r in p["rings"]]), kinds.get(p["kind"], 1)) for p in ap["pavements"]), key=lambda t: t[1])
            self.airport_buildings = [evenodd([ring(r) for r in bb["rings"]]) for bb in ap.get("buildings", [])]
            surf = {r["id"]: r.get("surface", "") for a in w.get("airports", []) for r in a.get("runways", [])}
            self.runway_surface = [(evenodd([ring(r) for r in p["rings"]]), surf.get(p.get("name"), "")) for p in ap["pavements"] if p["kind"] == "runway" and surf.get(p.get("name"))]
        foot, self.foot_h = list(self.airport_buildings), [8.0] * len(self.airport_buildings)
        if "buildings" in w:
            bh, rects, polys = read_buildings(os.path.join(out, w["buildings"]["file"]))
            bb, Q = bh["bounds"], bh["q"]
            cx, cy = xy(bb["south"] + rects["la"] / Q * (bb["north"] - bb["south"]), bb["west"] + rects["lo"] / Q * (bb["east"] - bb["west"]))
            L, W, ang = rects["L"] * 0.05, rects["W"] * 0.05, rects["a"] / 65536 * 2 * math.pi
            ca, sa = np.cos(ang), np.sin(ang)
            corners = np.stack([np.stack([cx + du * L * ca - dv * W * sa, cy + du * L * sa + dv * W * ca], -1) for du, dv in ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1))], 1)
            foot += list(shapely.polygons(corners)); self.foot_h += list(np.maximum(rects["eave"], rects["ridge"]) * 0.25)
            for r in polys: foot.append(evenodd([list(zip(*xy(*zip(*r))))])); self.foot_h.append(8.0)
        keep = [i for i, g in enumerate(foot) if g is not None and not g.is_empty]
        self.foot = np.array([foot[i] for i in keep], dtype=object); self.foot_h = np.array([self.foot_h[i] for i in keep], np.float32)
        self.foot_tree = shapely.STRtree(self.foot) if len(self.foot) else None
        def lines(entry, half):
            feats, lat, lon = read_vectors(os.path.join(out, entry["file"]))
            x, y = xy(lat, lon); g = []
            for f in feats:
                hw = half(f)
                if hw is None: continue
                for s, n in f["parts"]:
                    if n >= 2: g.append(shapely.LineString(np.stack([x[s:s + n], y[s:s + n]], -1)).buffer(hw, quad_segs=4))
            return g
        roads = lines(w["roads"], lambda f: {"S1100": 9.0, "S1200": 5.5}.get(f.get("mtfcc"))) if "roads" in w else []
        roads += lines(w["streets"], lambda f: 4.0) if "streets" in w else []
        self.roads = np.array(roads, dtype=object); self.road_tree = shapely.STRtree(self.roads) if len(roads) else None
        # Grids (row 0 south).
        lc = w["landcover"]; d = open(os.path.join(out, lc["file"]), "rb").read(); assert d[:8] == b"SIMGRID1"
        rows, cols = struct.unpack_from("<II", d, 8)
        self.nlcd = np.frombuffer(zlib.decompress(d[44:]), np.uint8, rows * cols).reshape(rows, cols)
        ch, body = read_grid_u8(os.path.join(out, w["canopy"]["file"]), b"SIMCAN1\0")
        n = ch["rows"] * ch["cols"]
        self.can_h = np.frombuffer(body, np.uint8, n).reshape(ch["rows"], ch["cols"]).astype(np.float32)
        self.can_cover = (((np.frombuffer(body, np.uint8, n, n) >> 2) & 7) / 7).reshape(ch["rows"], ch["cols"]).astype(np.float32)
        self.can = ch
        self.trees = None
        if "objects" in w:
            oh, tr = read_objects(os.path.join(out, w["objects"]["file"]))
            ob, Q = oh["bounds"], oh["q"]
            tx, ty = xy(ob["south"] + tr["la"] / Q * (ob["north"] - ob["south"]), ob["west"] + tr["lo"] / Q * (ob["east"] - ob["west"]))
            self.trees = (tx.astype(np.float32), ty.astype(np.float32), tr["h"] * 0.25, tr["r"] * 0.1)
            self.tree_box = xy(np.array([ob["south"], ob["north"]]), np.array([ob["west"], ob["east"]]))
        self.heights = None
        try:
            d = open(os.path.join(out, t["file"]), "rb").read()
            hl = struct.unpack_from("<I", d, 8)[0]; th = json.loads(d[12:12 + hl])     # SIMTILE: header then u16 heights
            self.tile_header = th
        except Exception: self.tile_header = None

    def level(self, k):
        b = self.bounds
        return (b["north"] - b["south"]) / (CH * 2 ** k), (b["east"] - b["west"]) / (CW * 2 ** k)

    def affine_m(self, k, r0, c0):
        """Raster (row r0.., col c0.. of level k) -> metres frame."""
        from affine import Affine
        dlat, dlon = self.level(k)
        return Affine(dlon * self.mlon, 0, c0 * dlon * self.mlon, 0, -dlat * self.mlat, (CH * 2 ** k - r0) * dlat * self.mlat)

    def sample_grid(self, grid, k, r0, r1, c0, c1, bilinear=False, cells=False, hdr=None):
        """A row-0-south grid over the tile's bounds resampled to the chunk (nearest or bilinear)."""
        import cv2
        H, Wd = grid.shape
        dlat, dlon = self.level(k); b = self.bounds
        if hdr is None:   # nodes over the bounds
            fx = lambda lon: (lon - b["west"]) / (b["east"] - b["west"]) * (Wd - 1); fy = lambda lat: (lat - b["south"]) / (b["north"] - b["south"]) * (H - 1)
        else:             # cells of hdr["cell_m"] from the south-west corner
            fx = lambda lon: (lon - b["west"]) / hdr["dlon"] - 0.5; fy = lambda lat: (lat - b["south"]) / hdr["dlat"] - 0.5
        lon = b["west"] + (np.arange(c0, c1) + 0.5) * dlon; lat = b["north"] - (np.arange(r0, r1) + 0.5) * dlat
        mx = np.broadcast_to(fx(lon).astype(np.float32)[None, :], (r1 - r0, c1 - c0)); my = np.broadcast_to(fy(lat).astype(np.float32)[:, None], (r1 - r0, c1 - c0))
        return cv2.remap(grid, np.ascontiguousarray(mx), np.ascontiguousarray(my), cv2.INTER_LINEAR if bilinear else cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE)

    def raster(self, geoms, k, r0, r1, c0, c1, values=None, tree=None):
        from rasterio import features
        import shapely
        shape = (r1 - r0, c1 - c0)
        A = self.affine_m(k, r0, c0)
        if tree is not None:
            x0, y1 = A * (0, 0); x1, y0 = A * (shape[1], shape[0])
            idx = tree.query(shapely.box(x0, y0, x1, y1))
            geoms = [geoms[i] for i in idx]; values = None if values is None else [values[i] for i in idx]
        if not len(geoms): return np.zeros(shape, np.float32 if values is not None else np.uint8)
        if values is None: return features.rasterize(((g, 1) for g in geoms), out_shape=shape, transform=A, dtype="uint8")
        return features.rasterize(((g, float(v)) for g, v in sorted(zip(geoms, values), key=lambda t: t[1])), out_shape=shape, transform=A, dtype="float32")

    def crowns(self, k, r0, r1, c0, c1):
        """Lidar tree instances as a crown-height raster (m; 0 where none), or None outside the lidar window."""
        import cv2
        if self.trees is None: return None
        A = self.affine_m(k, r0, c0); shape = (r1 - r0, c1 - c0)
        x0, y1 = A * (0, 0); x1, y0 = A * (shape[1], shape[0])
        (bx0, bx1), (by0, by1) = self.tree_box[0], self.tree_box[1]
        if x1 < bx0 or x0 > bx1 or y1 < by0 or y0 > by1: return None
        tx, ty, th, tr = self.trees
        m = (tx > x0 - 15) & (tx < x1 + 15) & (ty > y0 - 15) & (ty < y1 + 15)
        out = np.zeros(shape, np.float32)
        px = A.a
        order = np.argsort(th[m])
        for x, y, h, r in zip(tx[m][order], ty[m][order], th[m][order], tr[m][order]):
            cv2.circle(out, (int(round((x - x0) / px - 0.5)), int(round((y1 - y) / -A.e - 0.5))), max(1, int(round(r / px))), float(h), -1)
        inside = np.zeros(shape, np.uint8)
        cv2.rectangle(inside, (int((bx0 - x0) / px), int((y1 - by1) / -A.e)), (int((bx1 - x0) / px), int((y1 - by0) / -A.e)), 1, -1)
        return out, inside

# ---------------------------------------------------------------------------------------------------- the photograph

class Mosaic:
    def __init__(self, data, world):
        import rasterio
        self.world = world
        items = json.load(open(os.path.join(data, "naip", "items.json")))["items"]
        gains = {}
        try: gains = json.load(open(os.path.join(data, "work", "mosaic.json")))["gains"]
        except Exception as e: log("no mosaic gains:", e)
        self.quads = []
        for it in sorted(items, key=lambda i: (i["rank"], i["id"])):
            p = os.path.join(data, "naip", it["id"] + ".tif")
            if not os.path.exists(p): continue
            with rasterio.open(p) as s: tr, crs, shape = s.transform, s.crs, (s.height, s.width)
            self.quads.append({"id": it["id"], "path": p, "tr": tr, "crs": crs, "shape": shape, "bbox": it["bbox"], "date": it["date"], "sha256": it.get("sha256"),
                               "gain": gains.get(it["id"]), "dec4": os.path.join(data, "naip", "dec4", it["id"] + ".npy")})
        self.gained = sum(1 for q in self.quads if q["gain"])

    def render(self, k, r0, r1, c0, c1):
        """(h, w, 4) float32 linear light with the mosaic's gains, and a validity mask."""
        import rasterio
        from rasterio.warp import reproject, Resampling
        from affine import Affine
        w = self.world; dlat, dlon = w.level(k); b = w.bounds
        dst_tr = Affine(dlon, 0, b["west"] + c0 * dlon, 0, -dlat, b["north"] - r0 * dlat)
        west, east = b["west"] + c0 * dlon, b["west"] + c1 * dlon; north, south = b["north"] - r0 * dlat, b["north"] - r1 * dlat
        out = np.zeros((r1 - r0, c1 - c0, 4), np.float32); have = np.zeros((r1 - r0, c1 - c0), bool)
        for q in self.quads:
            bb = q["bbox"]
            if bb[0] > east or bb[2] < west or bb[1] > north or bb[3] < south: continue
            dst = np.zeros((4, r1 - r0, c1 - c0), np.uint8)
            if k >= FULL - 1:
                with rasterio.open(q["path"]) as s:
                    reproject(rasterio.band(s, [1, 2, 3, 4]), dst, dst_transform=dst_tr, dst_crs="EPSG:4269", resampling=Resampling.bilinear if k == FULL else Resampling.average)
            else:
                if not os.path.exists(q["dec4"]): continue
                src = np.load(q["dec4"], mmap_mode="r")
                reproject(np.ascontiguousarray(src.transpose(2, 0, 1)), dst, src_transform=q["tr"] * Affine.scale(4), src_crs=q["crs"], dst_transform=dst_tr, dst_crs="EPSG:4269",
                          resampling=Resampling.bilinear if k == WIDE else Resampling.average)
            ok = (dst.max(0) > 0) & ~have
            if not ok.any(): continue
            lin = LUT[dst.transpose(1, 2, 0)]
            if q["gain"]: lin = np.clip(lin * np.asarray(q["gain"][:4], np.float32) + np.asarray(q["gain"][4:8], np.float32), 0, 1)
            out[ok] = lin[ok]; have |= ok
            if have.all(): break
        return out, have

# ---------------------------------------------------------------------------------------------------- the classifier

def smooth(x, a, b): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

def masked_mean(v, m, size):
    import cv2
    s = (size, size)
    den = cv2.blur(m.astype(np.float32), s)
    return cv2.blur(v * m, s) / np.maximum(den, 1e-4), den

def sun_shadow(height, px, az, el, reach=60.0):
    """Ground shadow of a height raster (m above ground; row 0 north) for the sun at azimuth az (degrees from north, clockwise), elevation el."""
    import cv2
    t = math.tan(math.radians(el)); dx, dy = math.sin(math.radians(az)), -math.cos(math.radians(az))   # toward the sun, in (col, row)
    sh = np.zeros(height.shape, bool); step = max(px, 1.0)
    n = int(reach / step)
    for i in range(1, n + 1):
        d = i * step
        M = np.float32([[1, 0, -dx * d / px], [0, 1, -dy * d / px]])
        sh |= cv2.warpAffine(height, M, height.shape[::-1], flags=cv2.INTER_NEAREST, borderValue=0) > height + d * t + 0.5   # above the receiver's own top
    return sh

def classify(world, lin, have, k, r0, r1, c0, c1, sun=None, want_debug=False):
    """The chunk's material planes from its photograph (linear, (h, w, 4)) and the world's priors."""
    import cv2
    dlat, dlon = world.level(k); px = dlat * world.mlat
    lin = np.maximum(lin - HAZE, 0) * EXPOSURE
    R, G, B, N = (lin[..., i] for i in range(4))
    enc = lambda c: np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(np.maximum(c, 1e-6), 1 / 2.4) - 0.055)
    ndvi = (enc(N) - enc(R)) / np.maximum(enc(N) + enc(R), 1e-3)
    I = (R + G + B + N) * 0.25
    L = 0.2126 * R + 0.7152 * G + 0.0722 * B
    veg = (ndvi > NDVI_VEG) & (G > GB_VEG * B)
    args = (k, r0, r1, c0, c1)
    water = world.raster(world.water, *args).astype(bool)
    pav = world.raster([g for g, _ in world.pavement], *args, values=[v for _, v in world.pavement]) if world.pavement else np.zeros(I.shape, np.float32)
    bld = world.raster(world.foot, *args, tree=world.foot_tree).astype(bool) if world.foot_tree is not None else np.zeros(I.shape, bool)
    road = world.raster(world.roads, *args, tree=world.road_tree).astype(bool) if world.road_tree is not None else np.zeros(I.shape, bool)
    nlcd = world.sample_grid(world.nlcd, *args)
    can_h = world.sample_grid(world.can_h, *args, bilinear=True, hdr=world.can); can_c = world.sample_grid(world.can_cover, *args, bilinear=True, hdr=world.can)

    # --- texture (coefficient of variation of luminance over ~3 m) and tree crowns
    ws = max(3, int(round(3.0 / px)) | 1)
    mu = cv2.blur(L, (ws, ws)); cv = np.sqrt(np.maximum(cv2.blur(L * L, (ws, ws)) - mu * mu, 0)) / np.maximum(mu, 0.01)
    crowns = world.crowns(*args) if k >= FULL - 1 else None
    rough_veg = veg & ((cv > 0.22) | (mu < 0.035)) & (can_h > 4) & (can_c > 0.2)
    if crowns is not None:
        chm, inside = crowns
        tree = np.where(inside > 0, (chm > 2.5) & (ndvi > 0.08) & ~water, rough_veg)
    else: chm, tree = None, rough_veg
    tree = cv2.morphologyEx(tree.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)).astype(bool) & ~bld & (pav == 0)

    # --- shadow: dark against the local sunlit reference of its group, with skylight's signature
    size = int(round(2 * REF_M / px)) | 1
    Is = cv2.GaussianBlur(I, (0, 0), 0.8) if k == FULL else I
    Ls = cv2.GaussianBlur(L, (0, 0), 2.0 if k == FULL else 0.7)
    s = np.zeros(I.shape, np.float32); refL = np.ones(I.shape, np.float32); refC = np.ones(I.shape + (3,), np.float32)
    groups = [(veg & ~tree & ~water, True), (~veg & ~water & ~bld, False), (bld, False), (tree, True)]
    for gm, is_veg in groups:
        gm = gm & have
        if gm.sum() < 50: continue
        m1, den = masked_mean(I, gm, size)
        lit = gm & (I > 0.7 * m1)
        refI, _ = masked_mean(I, lit, size); rL, _ = masked_mean(L, lit, size); rN, _ = masked_mean(N, lit, size)
        rR, _ = masked_mean(R, lit, size); rG, _ = masked_mean(G, lit, size); rB, _ = masked_mean(B, lit, size)
        rBR = rB / np.maximum(rR, 1e-3); rNV = rN / np.maximum(rR + rG + rB, 1e-3)
        q = Is / np.maximum(refI, 1e-3)
        dark = 1 - smooth(q, 0.36, 0.62)
        if is_veg: cue = 1 - smooth(N / np.maximum(rN, 1e-3), 0.40, 0.62)
        else: cue = smooth((B / np.maximum(R, 0.002)) / np.maximum(rBR, 0.2), 1.05, 1.22) * (0.5 + 0.5 * (1 - smooth((N / np.maximum(R + G + B, 0.003)) / np.maximum(rNV, 0.02), 0.6, 0.9)))
        sg = dark * cue
        s = np.where(gm, sg, s); refL = np.where(gm, rL, refL)
        for i, rr in enumerate((rR, rG, rB)): refC[..., i] = np.where(gm, rr, refC[..., i])
    geo = None
    if sun and chm is not None:
        hmap = np.maximum(chm, world.raster(world.foot, *args, values=world.foot_h, tree=world.foot_tree) if world.foot_tree is not None else 0)
        geo = sun_shadow(hmap, px, sun["az"], sun["el"])
        geo_d = cv2.dilate(geo.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(np.float32)
        geo_s = cv2.GaussianBlur(geo_d, (0, 0), 2.0)
        q_all = Is / np.maximum(cv2.blur(I, (size, size)), 1e-3)
        s = np.where(inside > 0, np.maximum(s * (0.45 + 0.55 * geo_s), geo_s * (1 - smooth(q_all, 0.45, 0.8)) * 0.9), s)
    s = cv2.GaussianBlur(np.clip(s, 0, 1), (0, 0), 0.7) * (~water)
    gain = np.clip(refL / np.maximum(Ls, 1e-3), 1.0, MAX_GAIN) ** s
    gain = np.where(tree, np.minimum(gain, 2.5), gain)

    # --- material from the de-lit colour
    # In a shadow the hue is skylight's, not the surface's: the de-lit colour takes its hue from the sunlit reference
    # of the same group and its luminance (with the photo's texture) from the relit pixel. The shader does the same
    # with the class's mean sunlit colour (index "class_stats").
    dl = lin[..., :3] * gain[..., None]
    hue = refC * (L * gain / np.maximum(refL, 1e-3))[..., None]
    dl = dl + (hue - dl) * np.clip((gain - 1) / 1.5, 0, 1)[..., None]
    r, g, b = dl[..., 0], dl[..., 1], dl[..., 2]
    V = (r + g + b) / 3; mx = dl.max(-1); mn = dl.min(-1)
    sat = (mx - mn) / np.maximum(mx, 0.01); warm = (r - b) / np.maximum(mx, 0.01)
    cls = np.zeros(I.shape, np.uint8)
    slope = None
    nl = lambda *codes: np.isin(nlcd, codes)
    developed = nl(21, 22, 23, 24)
    # not vegetation
    grey = sat < 0.16
    cls[:] = 5                                                        # bare soil unless something below says otherwise
    grey = sat < 0.30
    cls[grey & (V < 0.07)] = 7                                        # dark neutral: fresh asphalt
    cls[grey & (V >= 0.07) & (V < 0.175)] = 8                         # mid grey: aged asphalt
    cls[grey & (V >= 0.175)] = 9                                      # bright neutral: concrete
    cls[~grey & (warm > 0.3) & (V >= 0.20)] = 12                      # bright and warm: sand
    cls[(cv > 0.3) & (V > 0.08) & (V < 0.2) & ~road & (pav == 0) & ~nl(23, 24)] = 10     # rough, mid-bright, off the roads: gravel
    cls[(cls == 5) & road] = 8
    cls[(cls == 5) & nl(31) & (V > 0.15)] = 12
    cls[(cls == 8) & ~developed & ~road & (pav == 0) & (cv > 0.25)] = 13   # grey, rough, in undeveloped land: rock
    # vegetation
    # structure from texture (mown or rough); how green it is travels separately as vigour
    lawn = veg & (cv < 0.14)
    cls[veg] = 2
    cls[lawn] = 1
    cls[veg & ~lawn & (ndvi <= 0.12)] = 3
    cls[veg & nl(82)] = 4
    cls[veg & nl(52) & ~lawn] = 19
    cls[veg & nl(90, 95) & ~lawn] = 15
    # ground under a crown: litter in closed forest, lawn under a yard tree
    forest = (can_c > 0.55) | nl(41, 42, 43, 90)
    cls[tree] = np.where(forest, 6, 1)[tree]
    # the vector masks
    pv = pav > 0
    cls[pv & ~np.isin(cls, (7, 8, 9))] = 8
    for g, surf in world.runway_surface:
        m = world.raster([g], *args).astype(bool)
        if surf.startswith("ASPH"): cls[m] = np.where(V[m] < 0.07, 7, 8)
        elif surf.startswith("CONC"): cls[m] = 9
    cls[bld] = 11
    cls[water] = 14
    # no photograph: NLCD alone
    table = json.load(open(CLASSES))["nlcd"]["map"]
    lut = np.zeros(256, np.uint8)
    for code, cid in table.items(): lut[int(code)] = cid
    cls = np.where(have, cls, lut[nlcd])
    # a 3 x 3 majority takes single-pixel speckle out (classes are surfaces, not pixels)
    if k == FULL:
        onehot_mode = np.zeros(I.shape, np.float32); best = cls.copy()
        for cid in np.unique(cls):
            sc = cv2.blur((cls == cid).astype(np.float32), (3, 3))
            up = sc > onehot_mode; best[up] = cid; onehot_mode[up] = sc[up]
        keep = np.isin(cls, (11, 14)) | pv
        cls = np.where(keep, cls, best)
        cls[bld] = 11; cls[water] = 14

    # --- transitions: the two largest blurred class shares
    p1 = np.zeros(I.shape, np.float32); p2 = np.zeros(I.shape, np.float32); a = cls.copy(); bq = cls.copy()
    for cid in np.unique(cls):
        sc = cv2.GaussianBlur((cls == cid).astype(np.float32), (0, 0), 0.8)
        first = sc > p1; second = ~first & (sc > p2)
        p2[first] = p1[first]; bq[first] = a[first]; p1[first] = sc[first]; a[first] = cid
        p2[second] = sc[second]; bq[second] = cid
    wB = np.where(bq != a, p2 / np.maximum(p1 + p2, 1e-4), 0)
    vig = np.clip((ndvi + 0.1) / 0.6, 0, 1) * veg * have
    o = {"a": a, "b": bq, "w": wB.astype(np.float32), "tree": tree & have, "bld": bld, "gain": np.where(have, gain, 1).astype(np.float32), "vig": vig.astype(np.float32)}
    if want_debug: o.update(s=s, dl=dl, geo=geo, cv=cv, ndvi=ndvi)
    return o

def pack(o):
    """Planes -> the RGBA8 encoding (ground-classes.json "encoding"). Gain to 5 bits, vigour to 4: they are smooth fields."""
    R = (o["a"].astype(np.uint8) & 31) | (np.round(np.clip(o["w"], 0, 0.5) * 14).astype(np.uint8) << 5)
    G = (o["b"].astype(np.uint8) & 31) | (o["tree"].astype(np.uint8) << 5) | (o["bld"].astype(np.uint8) << 6)
    B = (np.round(np.log(np.clip(o["gain"], 1, MAX_GAIN)) / math.log(MAX_GAIN) * 31) * 255 / 31).astype(np.uint8)
    A = (1 + np.round(o["vig"] * 15) * 254 / 15).astype(np.uint8)
    return np.stack([R, G, B, A], -1)

def unpack(t):
    return {"a": t[..., 0] & 31, "w": (t[..., 0] >> 5) / 14.0, "b": t[..., 1] & 31, "tree": (t[..., 1] >> 5) & 1, "bld": (t[..., 1] >> 6) & 1, "gain": t[..., 2].astype(np.float32), "vig": t[..., 3].astype(np.float32)}

def halve(t):
    """A packed raster at half resolution: class shares summed over 2 x 2 (the two largest win), gain and vigour averaged."""
    u = unpack(t); h, w = t.shape[0] // 2, t.shape[1] // 2
    q = lambda x: x[:2 * h, :2 * w].reshape(h, 2, w, 2).transpose(0, 2, 1, 3).reshape(h, w, 4)
    a, b, wb = q(u["a"]), q(u["b"]), q(u["w"])
    p1 = np.zeros((h, w), np.float32); p2 = np.zeros((h, w), np.float32); A = np.zeros((h, w), np.uint8); Bq = np.zeros((h, w), np.uint8)
    for cid in np.unique(np.concatenate([np.unique(u["a"]), np.unique(u["b"])])):
        sc = (((a == cid) * (1 - wb)) + ((b == cid) * wb)).sum(-1).astype(np.float32)
        first = sc > p1; second = ~first & (sc > p2)
        p2[first] = p1[first]; Bq[first] = A[first]; p1[first] = sc[first]; A[first] = cid
        p2[second] = sc[second]; Bq[second] = cid
    Bq = np.where(p2 > 0, Bq, A)
    o = {"a": A, "b": Bq, "w": np.where(Bq != A, p2 / np.maximum(p1 + p2, 1e-4), 0), "tree": q(u["tree"]).sum(-1) >= 2, "bld": q(u["bld"]).sum(-1) >= 2}
    R = (o["a"] & 31) | (np.round(np.clip(o["w"], 0, 0.5) * 14).astype(np.uint8) << 5)
    G = (o["b"] & 31) | (o["tree"].astype(np.uint8) << 5) | (o["bld"].astype(np.uint8) << 6)
    return np.stack([R, G, np.round(q(u["gain"]).mean(-1)).astype(np.uint8), np.maximum(1, np.round(q(u["vig"]).mean(-1))).astype(np.uint8)], -1)

# ---------------------------------------------------------------------------------------------------- stages

PALETTE = np.array([[255, 0, 255], [120, 200, 80], [150, 170, 70], [200, 190, 110], [170, 200, 60], [150, 110, 70], [110, 70, 40], [40, 40, 45], [120, 120, 120], [215, 215, 205],
                    [180, 160, 140], [200, 60, 60], [240, 220, 150], [150, 150, 160], [40, 90, 200], [60, 150, 150], [170, 170, 180], [250, 250, 255], [230, 180, 120], [90, 130, 60], [90, 70, 50]] + [[0, 0, 0]] * 11, np.uint8)

def chunk(world, mosaic, k, r0, r1, c0, c1, sun, debug=False):
    n = CH * 2 ** k, CW * 2 ** k
    R0, R1, C0, C1 = max(0, r0 - MARGIN), min(n[0], r1 + MARGIN), max(0, c0 - MARGIN), min(n[1], c1 + MARGIN)
    lin, have = mosaic.render(k, R0, R1, C0, C1)
    o = classify(world, lin, have, k, R0, R1, C0, C1, sun, debug)
    cut = (slice(r0 - R0, r1 - R0), slice(c0 - C0, c1 - C0))
    return {key: (v[cut] if v is not None else None) for key, v in o.items()}, lin[cut], have[cut]

def to8(lin): return (np.clip(np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.power(np.maximum(lin, 1e-6), 1 / 2.4) - 0.055), 0, 1) * 255).astype(np.uint8)

def stage_preview(world, mosaic, args, sun):
    from PIL import Image
    lat, lon = (float(v) for v in args["at"].split(","))
    k = int(args.get("level", FULL)); dlat, dlon = world.level(k); b = world.bounds
    half = int(args.get("half", 500))
    r = int((b["north"] - lat) / dlat); c = int((lon - b["west"]) / dlon)
    o, lin, have = chunk(world, mosaic, k, r - half, r + half, c - half, c + half, sun, True)
    out = args.get("out", "."); os.makedirs(out, exist_ok=True); tag = args.get("tag", "p")
    Image.fromarray(to8(np.maximum(lin[..., :3] - HAZE[:3], 0) * EXPOSURE * 2.2)).save(f"{out}/{tag}-photo.jpg", quality=90)
    Image.fromarray(to8(o["dl"] * 2.2)).save(f"{out}/{tag}-delit.jpg", quality=90)
    Image.fromarray(PALETTE[o["a"]]).save(f"{out}/{tag}-class.png")
    sh = np.stack([o["s"], o["geo"].astype(np.float32) if o["geo"] is not None else o["s"] * 0, o["tree"].astype(np.float32)], -1)
    Image.fromarray((sh * 255).astype(np.uint8)).save(f"{out}/{tag}-shadow.jpg", quality=90)
    ids, cnt = np.unique(o["a"], return_counts=True)
    names = [c["name"] for c in json.load(open(CLASSES))["classes"]]
    log({names[i]: round(float(n) / o["a"].size, 3) for i, n in zip(ids, cnt)}, "shadow share", round(float((o["s"] > 0.5).mean()), 3))

def solar(lat, lon, when):
    """Sun azimuth (from north, clockwise) and elevation, degrees: NOAA's low-accuracy formulae (about 0.01 degree in declination, a minute in the equation of time)."""
    import datetime
    d = when.timetuple().tm_yday + (when.hour + when.minute / 60) / 24
    g = 2 * math.pi / 365.25 * (d - 1)
    decl = 0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g)
    eot = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    ha = math.radians((when.hour * 60 + when.minute + eot + 4 * lon) / 4 - 180)
    la = math.radians(lat)
    el = math.asin(math.sin(la) * math.sin(decl) + math.cos(la) * math.cos(decl) * math.cos(ha))
    az = math.atan2(-math.sin(ha), math.tan(decl) * math.cos(la) - math.sin(la) * math.cos(ha))
    return math.degrees(az) % 360, math.degrees(el)

def stage_sun(world, mosaic, args):
    """Fit the acquisition sun: the azimuth and elevation whose predicted shadows (lidar crowns and buildings) best match the spectral shadow mask."""
    import cv2, datetime
    ap = world.w["airports"][0]; k = FULL; dlat, dlon = world.level(k); b = world.bounds; px = dlat * world.mlat
    best_all = []
    for dn, de in ((900, -1500), (-1300, 900), (1500, 1200)):          # three 720 m windows of houses and trees about the airport
        lat, lon = ap["lat"] + dn / world.mlat, ap["lon"] + de / world.mlon
        r = int((b["north"] - lat) / dlat); c = int((lon - b["west"]) / dlon); half = 600
        o, lin, have = chunk(world, mosaic, k, r - half, r + half, c - half, c + half, None, True)
        got = world.crowns(k, r - half, r + half, c - half, c + half)
        if got is None: continue
        A = (k, r - half, r + half, c - half, c + half)
        hmap = np.maximum(got[0], world.raster(world.foot, *A, values=world.foot_h, tree=world.foot_tree))
        open_ = ~o["tree"] & (hmap < 1) & have
        spec = (o["s"] > 0.5) & open_
        res = []
        for el in range(24, 76, 3):
            for az in range(60, 271, 5):
                g = sun_shadow(hmap, px, az, el) & open_
                inter = (g & spec).sum(); union = (g | spec).sum()
                res.append((inter / max(union, 1), az, el))
        res.sort(reverse=True); best_all.append(res)
        log("window", dn, de, "best", [(round(s, 3), az, el) for s, az, el in res[:4]], "spectral shadow share", round(float(spec.mean()), 3))
    score = {}
    for res in best_all:
        for s, az, el in res: score[(az, el)] = score.get((az, el), 0) + s / len(best_all)
    top = sorted(((s, az, el) for (az, el), s in score.items()), reverse=True)[:6]
    wsum = sum(s for s, _, _ in top[:4]); az = sum(s * a for s, a, _ in top[:4]) / wsum; el = sum(s * e for s, _, e in top[:4]) / wsum
    date = datetime.datetime.strptime(mosaic.quads[[q["id"] for q in mosaic.quads].index(next(q["id"] for q in mosaic.quads if q["bbox"][0] < ap["lon"] < q["bbox"][2] and q["bbox"][1] < ap["lat"] < q["bbox"][3]))]["date"], "%Y-%m-%d")
    track = [(abs(((solar(ap["lat"], ap["lon"], date + datetime.timedelta(minutes=m))[0] - az + 180) % 360) - 180) + abs(solar(ap["lat"], ap["lon"], date + datetime.timedelta(minutes=m))[1] - el), m) for m in range(12 * 60, 22 * 60, 5)]
    err, m = min(track); eaz, eel = solar(ap["lat"], ap["lon"], date + datetime.timedelta(minutes=m))
    fit = {"az": round(az, 1), "el": round(el, 1), "iou": round(top[0][0], 3), "top": [(round(s, 3), a, e) for s, a, e in top],
           "ephemeris": {"date": date.strftime("%Y-%m-%d"), "utc": f"{m // 60:02d}:{m % 60:02d}", "az": round(eaz, 1), "el": round(eel, 1), "mismatch_deg": round(err, 1)}}
    log("sun fit", json.dumps(fit))
    return fit

def tiles_of(world, k, km, centres):
    """Level-k tiles within km of any centre (lat, lon)."""
    dlat, dlon = world.level(k); b = world.bounds; n = 2 ** k; out = set()
    for y in range(n):
        for x in range(n):
            lat = b["south"] + (y + 0.5) * CH * dlat; lon = b["west"] + (x + 0.5) * CW * dlon
            if any(math.hypot((lat - la) * world.mlat, (lon - lo) * world.mlon) < km * 1000 + 150 for la, lo in centres): out.add((x, y))
    return out

def write_tiles(world, level_raster, k, r0, c0, tiles, out, stats):
    """Cut the tiles of level k that lie wholly inside the raster (with gutter, edge-replicated at the pyramid's border)."""
    from PIL import Image
    n = 2 ** k; H, W = level_raster.shape[:2]; done = []
    for x, y in tiles:
        ra = (n - 1 - y) * CH - GUTTER - r0; ca = x * CW - GUTTER - c0
        rs = np.clip(np.arange(ra, ra + TH), max(0, -r0), min(H, CH * n - r0) - 1); cs = np.clip(np.arange(ca, ca + TW), max(0, -c0), min(W, CW * n - c0) - 1)
        if ra + GUTTER < 0 or ca + GUTTER < 0 or ra + GUTTER + CH > H or ca + GUTTER + CW > W: continue
        t = level_raster[np.ix_(rs, cs)]
        os.makedirs(f"{out}/{k}", exist_ok=True)
        Image.fromarray(t, "RGBA").save(f"{out}/{k}/{x}-{y}.png", optimize=True)
        done.append((x, y))
    return done

def stage_bake(world, mosaic, data, args, sun):
    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image
    t0 = time.time()
    ap = [(a["lat"], a["lon"]) for a in world.w["airports"]]
    fine_km = float(args.get("fine-km", 2.6)); jobs = int(args.get("jobs", 3))
    tmp = os.path.join(data, "world", "materials-tmp"); os.makedirs(tmp, exist_ok=True)
    names = [c["name"] for c in json.load(open(CLASSES))["classes"]]
    stats = {"count": np.zeros(32), "sum": np.zeros((32, 3)), "shadow": 0.0, "pixels": 0}
    cover = {}
    def accumulate(o, lin, have):
        dl = np.maximum(lin[..., :3] - HAZE[:3], 0) * o["gain"][..., None]
        for cid in np.unique(o["a"]):
            m = (o["a"] == cid) & have & ~o["tree"]
            stats["count"][cid] += m.sum(); stats["sum"][cid] += dl[m].sum(0)
        stats["shadow"] += float((o["gain"] > 1.5).sum()); stats["pixels"] += int(have.sum())
    def run_level(k, tiles, group):
        """Classify level k over `tiles` in groups of group x group tiles; returns the tiles written."""
        blocks = {}
        for x, y in tiles: blocks.setdefault((x // group, y // group), []).append((x, y))
        n = 2 ** k
        def one(item):
            (bx, by), ts = item
            x0, x1 = min(t[0] for t in ts), max(t[0] for t in ts); y0, y1 = min(t[1] for t in ts), max(t[1] for t in ts)
            r0 = (n - 1 - y1) * CH - GUTTER; r1 = (n - y0) * CH + GUTTER; c0 = x0 * CW - GUTTER; c1 = (x1 + 1) * CW + GUTTER
            R0, R1, C0, C1 = max(0, r0), min(CH * n, r1), max(0, c0), min(CW * n, c1)
            o, lin, have = chunk(world, mosaic, k, R0, R1, C0, C1, sun)
            accumulate(o, lin, have) if k == FULL or k == WIDE and not fine_tiles else None
            return write_tiles(world, pack(o), k, R0, C0, ts, tmp, stats)
        with ThreadPoolExecutor(jobs) as ex:
            done = []
            for i, d in enumerate(ex.map(one, sorted(blocks.items()))):
                done += d
                if i % 8 == 0: log(f"level {k}: {len(done)}/{len(tiles)} tiles, {time.time() - t0:.0f} s")
        return set(done)
    def reduce(k, tiles_above):
        """Level k tiles whose four children exist at k + 1."""
        done = set()
        for x, y in sorted({(x // 2, y // 2) for x, y in tiles_above}):
            kids = [(2 * x + i, 2 * y + j) for j in (1, 0) for i in (0, 1)]          # north row first
            if not all(kd in tiles_above for kd in kids): continue
            im = [np.asarray(Image.open(f"{tmp}/{k + 1}/{kx}-{ky}.png")) for kx, ky in kids]
            inner = [t[GUTTER:-GUTTER, GUTTER:-GUTTER] for t in im]
            big = np.concatenate([np.concatenate(inner[:2], 1), np.concatenate(inner[2:], 1)], 0)
            big = np.pad(big, ((2 * GUTTER,) * 2, (2 * GUTTER,) * 2, (0, 0)), mode="edge")
            # the true gutter where the children have it (their own gutters are the neighbours' ground)
            big[:2 * GUTTER + CH, :2 * GUTTER + CW] = np.where(True, big[:2 * GUTTER + CH, :2 * GUTTER + CW], 0)
            t = halve(big)
            os.makedirs(f"{tmp}/{k}", exist_ok=True)
            Image.fromarray(t, "RGBA").save(f"{tmp}/{k}/{x}-{y}.png", optimize=True)
            done.add((x, y))
        log(f"level {k}: {len(done)} tiles by reduction")
        return done
    fine_tiles = tiles_of(world, FULL, fine_km, ap) if fine_km > 0 else set()
    if fine_tiles:
        cover[FULL] = run_level(FULL, fine_tiles, 4)
        cover[FULL - 1] = reduce(FULL - 1, cover[FULL])
    all5 = {(x, y) for x in range(2 ** WIDE) for y in range(2 ** WIDE)}
    cover[WIDE] = run_level(WIDE, all5, 4)
    for k in range(WIDE - 1, -1, -1): cover[k] = reduce(k, cover[k + 1])
    # index
    sums = []
    for k in sorted(cover):
        for x, y in sorted(cover[k]):
            p = f"{k}/{x}-{y}.png"; sums.append(f"{hashlib.sha256(open(os.path.join(tmp, p), 'rb').read()).hexdigest()}  {p}")
    open(os.path.join(tmp, "SHA256SUMS"), "w").write("\n".join(sums) + "\n")
    def bitmap(k):
        n = 2 ** k; bits = bytearray((n * n + 7) // 8)
        for x, y in cover[k]: i = y * n + x; bits[i >> 3] |= 1 << (i & 7)
        return base64.b64encode(bytes(bits)).decode()
    cnt = stats["count"]; mean = stats["sum"] / np.maximum(cnt[:, None], 1)
    total = sum(os.path.getsize(os.path.join(tmp, s.split("  ")[1])) for s in sums)
    index = {"format": 1, "kind": "materials", "bounds": world.bounds, "content": [CW, CH], "tile": [TW, TH], "gutter": GUTTER, "mips": 1, "levels": FULL + 1, "full": WIDE,
             "coverage": {str(k): bitmap(k) for k in (FULL - 1, FULL) if k in cover}, "classes": "ground-classes.json", "max_gain": MAX_GAIN,
             "shadow_tint": [1.0, 0.93, 0.78], "sun": sun,
             "class_stats": {names[i]: {"share": round(float(cnt[i] / max(cnt.sum(), 1)), 4), "delit_linear_rgb": [round(float(v), 4) for v in mean[i]]} for i in range(len(names)) if cnt[i] > 0},
             "shadow_share": round(stats["shadow"] / max(stats["pixels"], 1), 4), "tiles": len(sums), "bytes": total, "sums_sha256": hashlib.sha256(open(os.path.join(tmp, "SHA256SUMS"), "rb").read()).hexdigest()}
    text = json.dumps(index, sort_keys=True).encode(); sha = hashlib.sha256(text).hexdigest()[:12]
    final = os.path.join(data, "world", f"materials-{sha}")
    record = {"command": "python -I " + " ".join(sys.argv), "seconds": round(time.time() - t0), "quads": [{k: q[k] for k in ("id", "date", "sha256")} for q in mosaic.quads], "gains_applied": mosaic.gained,
              "licence": "USDA NAIP: public domain (credit: NAIP imagery provided by USDA Farm Service Agency); NLCD, 3DEP lidar, NHD, TIGER, FAA, USA Structures: public domain / US Government works",
              "world": {k: world.w[k]["file"] for k in ("landcover", "canopy", "objects", "buildings", "water", "roads", "streets", "airport_surfaces") if k in world.w}}
    json.dump(record, open(os.path.join(tmp, "bake.json"), "w"), indent=1)
    if os.path.exists(final):
        import shutil; shutil.rmtree(final)
    os.rename(tmp, final)
    open(os.path.join(data, "world", f"materials-{sha}.json"), "wb").write(text)
    json.dump({"index": f"materials-{sha}.json", "dir": f"materials-{sha}"}, open(os.path.join(data, "world", "materials.json"), "w"))
    log(f"materials-{sha}: {len(sums)} tiles, {total / 1e6:.1f} MB, {time.time() - t0:.0f} s; shadow share {index['shadow_share']}")
    log(json.dumps(index["class_stats"]))

def main():
    pos = [a for a in sys.argv[1:] if not a.startswith("--")]
    args = {}
    av = sys.argv[1:]
    for i, a in enumerate(av):
        if a.startswith("--"): args[a[2:]] = av[i + 1] if i + 1 < len(av) and not av[i + 1].startswith("--") else "1"
    pos = [a for i, a in enumerate(av) if not a.startswith("--") and (i == 0 or not av[i - 1].startswith("--"))]
    out, data = pos[0], pos[1]
    world = World(out); mosaic = Mosaic(data, world)
    log(f"{len(mosaic.quads)} quads on disk, gains for {mosaic.gained}; {len(world.foot)} footprints, {len(world.roads)} road ribbons, {len(world.water)} water bodies")
    sun_path = os.path.join(data, "world", "materials-sun.json")
    sun = json.load(open(sun_path)) if os.path.exists(sun_path) and "nosun" not in args else None
    stage = args.get("stage", "bake")
    if stage == "sun":
        os.makedirs(os.path.dirname(sun_path), exist_ok=True)
        json.dump(stage_sun(world, mosaic, args), open(sun_path, "w"))
    elif stage == "preview": stage_preview(world, mosaic, args, sun)
    else: stage_bake(world, mosaic, data, args, sun)

if __name__ == "__main__":
    main()
