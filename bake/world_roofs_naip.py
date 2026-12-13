#!/usr/bin/env python3
"""world_roofs_naip.py: per-part roof material and condition from the NAIP 2024 0.6 m 4-band photograph.

Until now the renderer picked a roof material per building at random. This bake looks at the roof in the photograph,
for every part of the roof side-car (bake/world_buildings.py, roofs.bin "WROOF1"), in that file's own order, so the
renderer can zip the two files 1:1.

Registration first. The footprints are NOT where the photograph shows the roofs: per block of 1.2 km the outline
raster of the low parts (< 12 m) is cross-correlated with the luminance gradient; the peak is 3.1 m off (median of the
183 blocks that register, p90 6.2 m: whole roofs beside their outlines at 0.6 m, crops in the notebook). Blocks with too
few parts (z < 4.5 or < 25 parts) borrow the 4 nearest registered blocks (inverse distance, within 5 km). Tall parts
(>= 12 m) lean on top of that (NAIP is not orthorectified for buildings: measured on downtown White Plains, 0.24 m east
per m of height in that block): a lean rate per block from its tall parts' outlines (coarse-to-fine grid, kept when the
mean outline gradient gains >= 15 %), then a residual search per tall part within 0.25 m per m (kept when +20 %).

Per part it then samples the NAIP pixels inside the footprint shrunk by 0.8 m (rect: the SIMBLD1 centre, length, width,
angle; polygon: its ring buffered inward), displaced as registered, after the ground bake's per-quad colour gains
(work/mosaic.json, linear light) when present, and measures: median R G B NIR (DN), NDVI median and the share of
NDVI > 0.2, luminance p10/p50/p90, texture (robust std of luminance minus its 1.5 m normalised-convolution low-pass over
roof pixels only, so the roof edge does not count), a linear-feature score (gradient energy anisotropy along the part's
own axes), blotchiness (std of that low-pass inside the roof), median saturation, median NIR / luminance, median B - R,
and the shares of low-NIR mid-dark pixels (EPDM, mod-bit, modules), white NIR-bright pixels (TPO / PVC / coatings),
sky-blue shade, cyan (pools) and terracotta pixels.

Classes (ids fixed, the renderer depends on them): 0 unknown/no coverage (also: swimming pools mapped as structures),
1 asphalt shingle, 2 metal, 3 membrane light, 4 membrane dark, 5 gravel ballast / built-up, 6 vegetated or tree-covered,
7 solar panels (defined but never emitted: see CANNOT), 8 clay/concrete tile. rule() is the decision list; its
thresholds T were chosen on parts labelled by eye in the photograph (LABELS, BLIND1-3; confusion tables in the
manifest). The priors: SIMBLD1 class and size (houses are shingle unless the photo says otherwise) and the roofs.bin
form (a gable or hip house is never membrane; airport parts >= 1000 m2 that are pitched or ribbed are hangars).
The roofs.bin form alone is a weak prior here: 42 % of the house parts are fitted flat, most of them visibly pitched.

Coverage: the 15 full-resolution quarter-quads on disk (0.6 m); where none covers a part, the 2.4 m block-mean
decimations (naip/dec4/*.npy) for parts over 400 m2 only (transforms of the quads without a tif on disk: the NAIP STAC
items on the Planetary Computer, copied into DEC4_ONLY below); everything else is class 0.

Output <out>/roofmat-<sha12>/roofmat.bin (+ manifest.json), and <out>/roofmat.json {"dir", "file"}:
  "WRMAT1\\0\\0", u32 header length (JSON padded to 4 bytes), header JSON, zlib body of 8-byte records:
  u8 class, u8 confidence (0..255), u8 R, u8 G, u8 B (median DN, NAIP's sRGB-like encoding), u8 NIR (median DN),
  u8 texture (robust std of the 1.5 m luminance high-pass, DN x 4, clipped; 0 at 2.4 m), u8 condition (128 = the
  class median; up = more luminance spread and blotchiness than the class: streaked, stained, patched, or cluttered with
  rooftop plant; 0 where not measured), rects first then polygons, record k <-> roofs.bin record k. Unmeasured parts
  are all-zero records (class 0). <out>/roofmat-<sha12>/registration.json: the displacement of every block.
  Runtime about 11 minutes on this machine (15 quads, 2-pass registration, 140 k parts).

Sources: USDA NAIP 2024 (public domain); FEMA/ORNL USA Structures footprints (U.S. Government Works) via the SIMBLD1
product (bake/wide.py) and the roof side-car (bake/world_buildings.py, USGS 3DEP lidar, public domain).

Usage:
  python -I bake/world_roofs_naip.py bake  <web/world> <gradsim-data> <out root>      # measure, classify, write
  python -I bake/world_roofs_naip.py look  <web/world> <gradsim-data> <lat> <lon> <half m> <out.jpg>  # numbered parts
  python -I bake/world_roofs_naip.py crops <web/world> <gradsim-data> <i,j,...> <out.jpg>             # crop mosaic
  python -I bake/world_roofs_naip.py feats <web/world> <gradsim-data> <i,j,...>                         # feature rows
  (look / crops / feats reuse the registration of the last bake from $RM_SCRATCH; RM_FEATS=<feats.npy> makes bake
  classify cached features instead of measuring: iteration only)
"""
import hashlib, json, math, os, struct, sys, time, zlib
import numpy as np

CLASSES = ["unknown", "asphalt_shingle", "metal", "membrane_light", "membrane_dark", "gravel_builtup", "vegetated", "solar", "tile"]
SHRINK = 0.8
SCRATCH = os.environ.get("RM_SCRATCH", "/private/tmp/claude-501/s/706861245054/scratchpad/roofs")
DEC4_MIN_AREA = 400.0
# NAIP quads with only a 2.4 m decimation on disk: (id, epsg, transform[:6], shape, date) from
# https://planetarycomputer.microsoft.com/api/stac/v1/collections/naip/items/<id> (proj:transform, proj:shape).
DEC4_ONLY = [
    ("ny_m_4007302_nw_18_060_20240702", "EPSG:26918", [0.6, 0.0, 594603.6, 0.0, -0.6, 4539447.6], [11719, 8958], "2024-07-02"),
    ("ny_m_4107350_nw_18_060_20240913", "EPSG:26918", [0.6, 0.0, 594244.8, 0.0, -0.6, 4567201.8], [11721, 8926], "2024-09-13"),
    ("ny_m_4107350_sw_18_060_20240913", "EPSG:26918", [0.6, 0.0, 594334.8, 0.0, -0.6, 4560262.8], [11720, 8934], "2024-09-13"),
    ("ny_m_4107358_nw_18_060_20240913", "EPSG:26918", [0.6, 0.0, 594424.2, 0.0, -0.6, 4553324.4], [11720, 8942], "2024-09-13"),
    ("ny_m_4107358_sw_18_060_20240913", "EPSG:26918", [0.6, 0.0, 594514.2, 0.0, -0.6, 4546386.0], [11720, 8950], "2024-09-13"),
    ("ny_m_4107352_nw_18_060_20240702", "EPSG:26918", [0.6, 0.0, 615191.4, 0.0, -0.6, 4567518.0], [11746, 8959], "2024-07-02"),
    ("ny_m_4107352_sw_18_060_20240702", "EPSG:26918", [0.6, 0.0, 615301.2, 0.0, -0.6, 4560579.6], [11746, 8967], "2024-07-02"),
    ("ct_m_4007304_nw_18_060_20250704", "EPSG:26918", [0.6, 0.0, 615629.4, 0.0, -0.6, 4539763.8], [11745, 8991], "2025-07-04"),
    ("ct_m_4107360_nw_18_060_20250704", "EPSG:26918", [0.6, 0.0, 615411.0, 0.0, -0.6, 4553640.6], [11745, 8975], "2025-07-04"),
    ("ct_m_4107360_sw_18_060_20250704", "EPSG:26918", [0.6, 0.0, 615520.2, 0.0, -0.6, 4546702.2], [11745, 8983], "2025-07-04"),
]
FEATS = ["n", "R", "G", "B", "N", "ndvi", "f_veg", "L10", "L50", "L90", "tex", "lin", "sat", "blotch", "f_lownir", "f_white",
         "f_tile", "res", "quad", "valid", "f_shade", "sx", "sy", "reg", "f_pool", "nirr", "bmr"]
F = {k: i for i, k in enumerate(FEATS)}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- parts
def read_roofs(path):
    d = open(path, "rb").read()
    assert d[:8] == b"WROOF1\0\0", "not a WROOF1 file"
    hl = struct.unpack_from("<I", d, 8)[0]
    h = json.loads(d[12:12 + hl]); body = zlib.decompress(d[12 + hl:])
    rects = np.frombuffer(body[:10 * h["rects"]], dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("f", "u1"), ("x", "u1"), ("e", "<u2"), ("r", "<u2")]))
    polys = np.frombuffer(body[10 * h["rects"]:10 * h["rects"] + 8 * h["polygons"]], dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("f", "u1"), ("c", "u1"), ("d", "<u2")]))
    return h, rects, polys, hashlib.sha256(d).hexdigest()


def load_parts(web, data):
    """Everything about each part in the roofs.bin order: dict of arrays (rects then polygons) and the polygon rings."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from world_buildings import read_product
    world = json.load(open(os.path.join(web, "world.json")))
    prod = world["buildings"]
    ph, prect, ppoly = read_product(os.path.join(web, prod["file"]))
    ptr = json.load(open(os.path.join(data, "world", "roofs.json")))
    rpath = os.path.join(data, "world", ptr["dir"], ptr["file"])
    rh, rrect, rpoly, rsha = read_roofs(rpath)
    assert rh["rects"] == len(prect) and rh["polygons"] == len(ppoly), "roofs.bin does not match the product"
    assert rh["product_sha256"] == prod["sha256"], "roofs.bin was aligned to another product"
    assert (rrect["la"] == prect["la"]).all() and (rrect["lo"] == prect["lo"]).all(), "rect order differs"
    B = ph["bounds"]; S, Wd, N, E = B["south"], B["west"], B["north"], B["east"]; Q = ph["q"]
    mlat, mlon = ph["metres_per_degree"]
    nr, npo = len(prect), len(ppoly)
    lat = np.concatenate([S + prect["la"] / Q * (N - S), S + np.array([p[0] for p in ppoly]) / Q * (N - S)])
    lon = np.concatenate([Wd + prect["lo"] / Q * (E - Wd), Wd + np.array([p[1] for p in ppoly]) / Q * (E - Wd)])
    L = np.concatenate([prect["L"] * 0.1, np.zeros(npo)]); W = np.concatenate([prect["W"] * 0.1, np.zeros(npo)])
    ang = np.concatenate([prect["a"] / 65536 * 2 * math.pi, np.zeros(npo)])
    kind = np.concatenate([rrect["f"] & 3, np.zeros(npo, np.uint8)]).astype(np.uint8)          # polygons: flat decks
    derived = np.concatenate([(rrect["f"] >> 4) & 1, np.zeros(npo, np.uint8)]).astype(bool)
    pclass = np.concatenate([(prect["f"] >> 2) & 3, np.ones(npo, np.uint8)]).astype(np.uint8)
    height = np.concatenate([rrect["r"] * 0.05, rpoly["d"] * 0.05])
    # Rings in lat/lon: offsets are (north, east) in 0.25 m steps of the product's metres per degree.
    rings = []
    for p in ppoly:
        la0, lo0 = S + p[0] / Q * (N - S), Wd + p[1] / Q * (E - Wd)
        off = p[5]
        rings.append(np.array([(la0, lo0)] + [(la0 + n_ / mlat, lo0 + e_ / mlon) for n_, e_ in off]))
    # A rect's corners in lat/lon: the product's own metric frame.
    ca, sa = np.cos(ang), np.sin(ang)
    corners = []
    for su, sv in ((1, 1), (-1, 1), (-1, -1), (1, -1)):
        u, v = su * L / 2, sv * W / 2
        corners.append((lat + (u * sa + v * ca) / mlat, lon + (u * ca - v * sa) / mlon))
    area = np.concatenate([L[:nr] * W[:nr], np.array([poly_area(r, mlat, mlon) for r in rings])])
    return {"n_rect": nr, "n_poly": npo, "lat": lat, "lon": lon, "L": L, "W": W, "ang": ang, "kind": kind, "derived": derived,
            "pclass": pclass, "height": height, "rings": rings, "corners": corners, "area": area, "roofs_sha": rsha,
            "roofs_path": rpath, "roofs_dir": ptr["dir"], "product": prod, "mlat": mlat, "mlon": mlon}


def poly_area(r, mlat, mlon):
    y = (r[:, 0] - r[0, 0]) * mlat; x = (r[:, 1] - r[0, 1]) * mlon
    return 0.5 * abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))


def to_utm(lat, lon):
    from pyproj import Transformer
    t = Transformer.from_crs("EPSG:4269", "EPSG:26918", always_xy=True)
    return t.transform(np.asarray(lon), np.asarray(lat))


def utm_geometry(P):
    """Per part in UTM 18N: centre, unit length axis, shrunk half sizes; polygons: shrunk rings. Bboxes for all."""
    nr = P["n_rect"]; n = nr + P["n_poly"]
    cx, cy = to_utm(P["lat"], P["lon"])
    cx, cy = np.asarray(cx, float), np.asarray(cy, float)
    c0x, c0y = to_utm(*P["corners"][0]); c3x, c3y = to_utm(*P["corners"][3])
    # Corner 0 (+u,+v) minus corner 1 (-u,+v) is the length axis; the UTM grid is turned ~0.85 deg from true north here.
    c1x, c1y = to_utm(*P["corners"][1])
    ux, uy = np.asarray(c0x) - np.asarray(c1x), np.asarray(c0y) - np.asarray(c1y)
    nrm = np.maximum(np.hypot(ux, uy), 1e-9); ux, uy = ux / nrm, uy / nrm
    L, W = P["L"], P["W"]
    hl = np.maximum(L / 2 - SHRINK, 0.5 * L / 2); hw = np.maximum(W / 2 - SHRINK, 0.5 * W / 2)
    ex = np.abs(ux) * hl + np.abs(uy) * hw; ey = np.abs(uy) * hl + np.abs(ux) * hw
    bb = np.stack([cx - ex, cy - ey, cx + ex, cy + ey], 1)
    from shapely.geometry import Polygon
    rings = []
    for p, r in enumerate(P["rings"]):
        x, y = to_utm(r[:, 0], r[:, 1])
        g = Polygon(np.stack([x, y], 1)).buffer(0)
        s = g.buffer(-SHRINK)
        if s.is_empty or s.area < 0.3 * g.area: s = g
        if s.geom_type == "MultiPolygon": s = max(s.geoms, key=lambda q: q.area)
        ring = np.asarray(s.exterior.coords)
        rings.append(ring)
        k = nr + p
        bb[k] = (ring[:, 0].min(), ring[:, 1].min(), ring[:, 0].max(), ring[:, 1].max())
        cx[k], cy[k] = s.centroid.x, s.centroid.y
        ux[k], uy[k] = 1.0, 0.0
    return {"cx": cx, "cy": cy, "ux": ux, "uy": uy, "hl": hl, "hw": hw, "bb": bb, "rings": rings}


# ---------------------------------------------------------------- the photograph
def quads(data):
    """Full-resolution quads first (items.json order), then the decimation-only ones: dicts with id, tr, shape, date."""
    import rasterio
    from affine import Affine
    out = []
    items = json.load(open(os.path.join(data, "naip", "items.json")))["items"]
    try: gains = json.load(open(os.path.join(data, "work", "mosaic.json")))["gains"]
    except Exception: gains = {}
    for it in sorted(items, key=lambda i: (i["rank"], i["id"])):
        p = os.path.join(data, "naip", it["id"] + ".tif")
        if not os.path.exists(p): continue
        with rasterio.open(p) as s: tr, shape = s.transform, (s.height, s.width)
        out.append({"id": it["id"], "tif": p, "tr": tr, "shape": shape, "date": it["date"], "res": 0.6, "gain": gains.get(it["id"]),
                    "dec4": os.path.join(data, "naip", "dec4", it["id"] + ".npy")})
    for qid, _, t, shp, date in DEC4_ONLY:
        p = os.path.join(data, "naip", "dec4", qid + ".npy")
        if os.path.exists(p): out.append({"id": qid, "tif": None, "tr": Affine(*t), "shape": tuple(shp), "date": date, "res": 0.6,
                                          "gain": gains.get(qid), "dec4": p})
    return out


def lut(gain):
    """Per-band 256-entry table: the mosaic's linear-light gain and offset applied to sRGB-encoded DN (NIR untouched)."""
    x = np.arange(256) / 255.0
    lin = np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)
    t = np.zeros((4, 256), np.uint8)
    for b in range(4):
        if gain is None or b == 3: t[b] = np.arange(256); continue
        y = np.clip(lin * gain[b] + gain[4 + b], 0, 1)
        t[b] = np.clip(np.round(255 * np.where(y <= 0.0031308, 12.92 * y, 1.055 * y ** (1 / 2.4) - 0.055)), 0, 255)
    return t


def read_window(q, r0, c0, h, w, dec):
    """(4, h, w) uint8 of the quad (full res, or the decimation when dec), gains applied; out-of-quad pixels are 0."""
    out = np.zeros((4, h, w), np.uint8)
    H, Wq = (q["shape"][0] // 4, q["shape"][1] // 4) if dec else q["shape"]
    rr0, cc0, rr1, cc1 = max(r0, 0), max(c0, 0), min(r0 + h, H), min(c0 + w, Wq)
    if rr1 <= rr0 or cc1 <= cc0: return out
    if dec:
        a = np.load(q["dec4"], mmap_mode="r")[rr0:rr1, cc0:cc1]
        out[:, rr0 - r0:rr1 - r0, cc0 - c0:cc1 - c0] = np.transpose(a, (2, 0, 1))
    else:
        import rasterio
        from rasterio.windows import Window
        with rasterio.open(q["tif"]) as s:
            out[:, rr0 - r0:rr1 - r0, cc0 - c0:cc1 - c0] = s.read(window=Window(cc0, rr0, cc1 - cc0, rr1 - rr0))
    t = lut(q["gain"])
    for b in range(3): out[b] = t[b][out[b]]
    return out


def pixel_frame(q, dec):
    tr = q["tr"]; px = tr.a * (4 if dec else 1)
    return tr.c, tr.f, px


# ---------------------------------------------------------------- measurement
def part_mask(G, k, nr, x0, y0, px, r0, c0, h, w, sx=0.0, sy=0.0):
    """Boolean mask of part k, displaced by (sx, sy) m, over rows r0..r0+h, cols c0..c0+w of a raster (origin x0, y0)."""
    cols = x0 + (np.arange(c0, c0 + w) + 0.5) * px - sx; rows = y0 - (np.arange(r0, r0 + h) + 0.5) * px - sy
    X, Y = np.meshgrid(cols, rows)
    if k < nr:
        dx, dy = X - G["cx"][k], Y - G["cy"][k]
        du = dx * G["ux"][k] + dy * G["uy"][k]; dv = -dx * G["uy"][k] + dy * G["ux"][k]
        return (np.abs(du) <= G["hl"][k]) & (np.abs(dv) <= G["hw"][k])
    from skimage.measure import points_in_poly
    return points_in_poly(np.stack([X.ravel(), Y.ravel()], 1), G["rings"][k - nr]).reshape(h, w)


def outline(G, P, k, step=0.3):
    """Points (x, y) every `step` m on the part's full (unshrunk) outline in UTM."""
    nr = P["n_rect"]
    if k < nr:
        L, W = P["L"][k], P["W"][k]
        cs = [(su * L / 2, sv * W / 2) for su, sv in ((1, 1), (-1, 1), (-1, -1), (1, -1))]
        cs = [(G["cx"][k] + u * G["ux"][k] - v * G["uy"][k], G["cy"][k] + u * G["uy"][k] + v * G["ux"][k]) for u, v in cs]
    else:
        cs = [tuple(p) for p in G["rings"][k - nr]]
    pts = []
    for i in range(len(cs)):
        (xa, ya), (xb, yb) = cs[i], cs[(i + 1) % len(cs)]
        m = max(1, int(math.hypot(xb - xa, yb - ya) / step))
        t = np.arange(m) / m
        pts.append(np.stack([xa + (xb - xa) * t, ya + (yb - ya) * t], 1))
    return np.concatenate(pts)


MAXS = 12.0          # m: the largest footprint-to-photo displacement searched for a block
TALL = 12.0          # m: parts at least this high lean by the block's lean rate on top of the block's displacement
LEAN = 0.6           # largest lean rate searched (m per m of height)


def register(gm, P, G, ctx, x0, y0, px, R0, C0):
    """Displacement (sx, sy) m of the footprints in the photograph over this window, by cross-correlating the outline
    raster of the low parts (< TALL: little lean) with the luminance gradient magnitude. Returns (sx, sy, z, count)."""
    from skimage.draw import line
    h, w = gm.shape
    o = np.zeros((h, w), np.float32); cnt = 0
    for k in ctx:
        pts = outline(G, P, k, px * 0.7)
        cc = np.round((pts[:, 0] - x0) / px - C0 - 0.5).astype(int); rr = np.round((y0 - pts[:, 1]) / px - R0 - 0.5).astype(int)
        ok = (rr >= 0) & (rr < h) & (cc >= 0) & (cc < w)
        o[rr[ok], cc[ok]] = 1.0; cnt += 1
    if cnt < 8: return 0.0, 0.0, 0.0, cnt
    g = gm - gm.mean()
    Fc = np.fft.irfft2(np.fft.rfft2(g) * np.conj(np.fft.rfft2(o)), s=g.shape)
    m = int(MAXS / px)
    ii = np.arange(-m, m + 1)
    sub = Fc[np.ix_(ii % h, ii % w)]
    i, j = np.unravel_index(int(sub.argmax()), sub.shape)
    z = float((sub.max() - sub.mean()) / (sub.std() + 1e-9))
    # A footprint pixel at (r, c) is seen at (r + di, c + dj): east dj px, north -di px.
    return float((j - m) * px), float(-(i - m) * px), z, cnt


def block_lean(gm, G, P, tall, x0, y0, px, R0, C0, sx, sy, h0):
    """One lean rate (m of roof displacement per m of height above the low parts' h0, east and north) for the tall
    parts of a block: a single camera frame leans them all the same way. Coarse-to-fine grid search over
    |rate| <= LEAN on the mean of each part's outline gradient score relative to its score at the block displacement;
    kept when the mean gain is at least 15 % over three or more parts. Returns (ax, ay, gain, parts)."""
    from scipy import ndimage as nd
    rr, cc, dh, seg = [], [], [], [0]
    for k in tall:
        o = outline(G, P, k, 0.6)
        rr.append((y0 - o[:, 1]) / px - R0 - 0.5); cc.append((o[:, 0] - x0) / px - C0 - 0.5)
        dh.append(np.full(len(o), float(P["height"][k]) - h0)); seg.append(seg[-1] + len(o))
    if len(tall) < 3: return 0.0, 0.0, 1.0, len(tall)
    rr, cc, dh, seg = np.concatenate(rr), np.concatenate(cc), np.concatenate(dh), np.array(seg[:-1])
    cnt = np.diff(np.append(seg, len(rr)))
    def score(ax, ay):
        v = nd.map_coordinates(gm, [rr - (sy + dh * ay) / px, cc + (sx + dh * ax) / px], order=1, mode="constant")
        return np.add.reduceat(v, seg) / cnt
    base = score(0.0, 0.0) + 1e-3
    best = (1.0, 0.0, 0.0)
    for step, span, c0 in ((0.1, LEAN, (0.0, 0.0)), (0.025, 0.1, None)):
        cx_, cy_ = c0 if c0 else (best[1], best[2])
        for ax in np.round(np.arange(cx_ - span, cx_ + span + 1e-6, step), 3):
            for ay in np.round(np.arange(cy_ - span, cy_ + span + 1e-6, step), 3):
                if ax * ax + ay * ay > LEAN * LEAN: continue
                g = float(np.mean(score(ax, ay) / base))
                if g > best[0]: best = (g, float(ax), float(ay))
    if best[0] < 1.15: return 0.0, 0.0, best[0], len(tall)
    return best[1], best[2], best[0], len(tall)


def refine(gm, G, P, k, x0, y0, px, R0, C0, sx, sy, rad):
    """A tall part's own residual displacement within `rad` m of the block's prediction, by its outline's gradient
    score; kept only when it beats the prediction by 20 % (neighbouring roofs' edges must not capture it)."""
    from scipy import ndimage as nd
    o = outline(G, P, k, 0.3)
    rr0 = (y0 - o[:, 1]) / px - R0 - 0.5; cc0 = (o[:, 0] - x0) / px - C0 - 0.5
    st = np.arange(-int(rad / px), int(rad / px) + 1) * px
    DX, DY = np.meshgrid(st, st); keep = DX ** 2 + DY ** 2 <= rad * rad + 1e-6
    DX, DY = DX[keep], DY[keep]
    if len(DX) < 2: return sx, sy, False
    v = nd.map_coordinates(gm, [(rr0[None] - (sy + DY[:, None]) / px).ravel(), (cc0[None] + (sx + DX[:, None]) / px).ravel()], order=1, mode="constant")
    sc = v.reshape(len(DX), len(o)).mean(1)
    i0 = int(np.argmin(DX ** 2 + DY ** 2)); ib = int(sc.argmax())
    if sc[ib] < 1.2 * sc[i0]: return sx, sy, False
    return sx + float(DX[ib]), sy + float(DY[ib]), True


def measure(P, G, Qs, only=None, verbose=True, reg=None):
    """Features (n parts x len(FEATS), NaN where not measured). `only`: restrict to these part indices. `reg`: block
    displacements from an earlier full run (registration.json), so that a subset is sampled exactly as the bake did.

    Registration: per block of 2048 x 2048 pixels (1.2 km; dec4: 1024 x 1024 = 2.5 km) of each quad, register() over
    the low parts; strong blocks (z >= 4.5 over >= 25 parts) keep their own; the others are done after every quad,
    with the inverse-distance mean of the 4 nearest strong blocks of any quad within 5 km (else no displacement)."""
    from scipy import ndimage as nd
    nr = P["n_rect"]; n = nr + P["n_poly"]
    feats = np.full((n, len(FEATS)), np.nan, np.float32)
    todo = np.zeros(n, bool)
    if only is None: todo[:] = True
    else: todo[np.asarray(only)] = True
    low_part = P["height"] < TALL
    bb = G["bb"]
    t0 = time.time()
    reg = dict(reg or {})
    deferred = []
    pending = np.zeros(n, bool)

    def frame(q, dec):
        x0, y0, px = pixel_frame(q, dec)
        H, Wq = (q["shape"][0] // 4, q["shape"][1] // 4) if dec else q["shape"]
        c_lo = np.floor((bb[:, 0] - x0) / px).astype(np.int64); c_hi = np.floor((bb[:, 2] - x0) / px).astype(np.int64) + 1
        r_lo = np.floor((y0 - bb[:, 3]) / px).astype(np.int64); r_hi = np.floor((y0 - bb[:, 1]) / px).astype(np.int64) + 1
        inside = (c_lo >= 0) & (r_lo >= 0) & (c_hi <= Wq) & (r_hi <= H)
        return x0, y0, px, c_lo, c_hi, r_lo, r_hi, inside

    def block(qi, q, dec, b, ids, fr, given):
        x0, y0, px, c_lo, c_hi, r_lo, r_hi, inside = fr
        BLK = 2048 if not dec else 1024
        key = f"{q['id']}/{int(dec)}/{b}"
        pad = int((MAXS + 25.0) / px) + 6
        br, bcl = int(b // 100000), int(b % 100000)
        # The window covers the whole block, so its displacement does not depend on which parts are asked for.
        R0, C0 = min(br * BLK, int(r_lo[ids].min())) - pad, min(bcl * BLK, int(c_lo[ids].min())) - pad
        R1, C1 = max((br + 1) * BLK, int(r_hi[ids].max())) + pad, max((bcl + 1) * BLK, int(c_hi[ids].max())) + pad
        img = read_window(q, R0, C0, R1 - R0, C1 - C0, dec).astype(np.float32)
        Rr, Gg, Bb, Nn = img
        Lum = 0.2126 * Rr + 0.7152 * Gg + 0.0722 * Bb
        valid = img.max(0) > 0
        gm = np.hypot(nd.sobel(Lum, 0), nd.sobel(Lum, 1)); gm = np.minimum(gm, np.percentile(gm, 99))
        ux_, uy_ = x0 + (bcl * BLK + BLK / 2) * px, y0 - (br * BLK + BLK / 2) * px
        if given is not None: e = given
        elif key in reg: e = reg[key]
        else:
            ctx = np.nonzero(inside & low_part & (r_lo // BLK == br) & (c_lo // BLK == bcl))[0]
            if dec: ctx = ctx[P["area"][ctx] >= 150]
            sx, sy, z, cnt = register(gm, P, G, ctx, x0, y0, px, R0, C0)
            if z < 4.5 or cnt < 25:
                deferred.append((qi, q, dec, b, ids, key, ux_, uy_)); return 0
            h0 = float(np.median(P["height"][ctx]))
            ax = ay = 0.0; gain, ntall = 1.0, 0
            if not dec:
                tall = np.nonzero(inside & ~low_part & (P["area"] >= 100) & (r_lo // BLK == br) & (c_lo // BLK == bcl))[0]
                ax, ay, gain, ntall = block_lean(gm, G, P, tall, x0, y0, px, R0, C0, sx, sy, h0)
            e = {"x": round(ux_, 1), "y": round(uy_, 1), "res": px, "sx": sx, "sy": sy, "z": round(z, 2), "parts": cnt, "ax": ax, "ay": ay,
                 "lean_gain": round(float(gain), 3), "tall": ntall, "h0": h0, "how": 0}
        reg[key] = e
        sx, sy, ax, ay, h0, how = e["sx"], e["sy"], e["ax"], e["ay"], e["h0"], e["how"]
        ndvi = (Nn - Rr) / np.maximum(Nn + Rr, 1.0)
        mx = img[:3].max(0); mn = img[:3].min(0); sat = (mx - mn) / np.maximum(mx, 1.0)
        masks = {}
        M = np.zeros(Lum.shape, np.float32)
        for k in ids:
            psx, psy, hk = sx, sy, how
            if P["height"][k] >= TALL and (ax or ay):
                dh = float(P["height"][k]) - h0
                psx, psy, hk = sx + dh * ax, sy + dh * ay, hk + 2
            if P["height"][k] >= TALL and not dec:
                psx, psy, moved = refine(gm, G, P, k, x0, y0, px, R0, C0, psx, psy, min(6.0, 0.25 * (float(P["height"][k]) - h0)))
                if moved: hk |= 4
            a0 = int(math.floor((bb[k, 0] + psx - x0) / px)) - C0; a1 = int(math.floor((bb[k, 2] + psx - x0) / px)) + 1 - C0
            b0 = int(math.floor((y0 - bb[k, 3] - psy) / px)) - R0; b1 = int(math.floor((y0 - bb[k, 1] - psy) / px)) + 1 - R0
            a0, b0 = max(a0, 0), max(b0, 0); a1, b1 = min(a1, Lum.shape[1]), min(b1, Lum.shape[0])
            if a1 <= a0 or b1 <= b0: continue
            m = part_mask(G, k, nr, x0, y0, px, R0 + b0, C0 + a0, b1 - b0, a1 - a0, psx, psy)
            masks[k] = (b0, a0, m, psx, psy, hk)
            M[b0:b1, a0:a1][m] = 1.0
        M *= valid
        sig = 1.5 / px
        if not dec:
            den = nd.gaussian_filter(M, sig, mode="constant"); low = nd.gaussian_filter(Lum * M, sig, mode="constant") / np.maximum(den, 1e-3)
            hp = Lum - low
            gy_, gx_ = np.gradient(Lum)
        done = 0
        for k, (rr, cc, m, psx, psy, hk) in masks.items():
            sl = (slice(rr, rr + m.shape[0]), slice(cc, cc + m.shape[1]))
            vm = m & valid[sl]
            nv = int(vm.sum())
            if nv < 3 or nv < 0.6 * max(1, int(m.sum())): continue
            r_, g_, b_, n_ = Rr[sl][vm], Gg[sl][vm], Bb[sl][vm], Nn[sl][vm]
            lum = Lum[sl][vm]; nv_ = ndvi[sl][vm]
            l10, l50, l90 = np.percentile(lum, [10, 50, 90])
            f = feats[k]
            f[F["n"]] = nv; f[F["R"]] = np.median(r_); f[F["G"]] = np.median(g_); f[F["B"]] = np.median(b_); f[F["N"]] = np.median(n_)
            f[F["ndvi"]] = np.median(nv_); f[F["f_veg"]] = (nv_ > 0.2).mean()
            f[F["L10"]], f[F["L50"]], f[F["L90"]] = l10, l50, l90
            f[F["sat"]] = np.median(sat[sl][vm])
            nl = n_ / np.maximum(lum, 1.0); br_ = b_ - r_
            # Low-NIR mid-dark pixels: EPDM / mod-bit membranes and solar modules alike (glass over silicon, carbon black).
            f[F["f_lownir"]] = ((lum > 70) & (lum < 160) & (nl < 0.56)).mean()
            # White, NIR-bright pixels: TPO / PVC / coated membranes (and the gaps between modules on them).
            f[F["f_white"]] = ((lum > 185) & (nl > 0.80)).mean()
            # Shade: dark and sky-blue (open-sky light).
            f[F["f_shade"]] = ((lum < 80) & (br_ > 28)).mean()
            f[F["f_pool"]] = ((br_ > 60) & (g_ - r_ > 35)).mean()
            f[F["nirr"]] = np.median(nl); f[F["bmr"]] = np.median(br_)
            f[F["f_tile"]] = ((r_ > 1.3 * g_) & (r_ > 1.5 * b_) & (r_ > 80) & (nv_ < 0.2)).mean()
            f[F["res"]] = px; f[F["quad"]] = qi; f[F["valid"]] = nv / max(1, int(m.sum()))
            f[F["sx"]], f[F["sy"]], f[F["reg"]] = psx, psy, hk
            if not dec:
                h_ = hp[sl][vm]
                f[F["tex"]] = 1.4826 * np.median(np.abs(h_ - np.median(h_)))
                f[F["blotch"]] = np.std(low[sl][vm])
                gx, gy = gx_[sl][vm], -gy_[sl][vm]          # rows run south
                gu = gx * G["ux"][k] + gy * G["uy"][k]; gv = -gx * G["uy"][k] + gy * G["ux"][k]
                eu, ev = float((gu * gu).mean()), float((gv * gv).mean())
                f[F["lin"]] = (ev - eu) / max(eu + ev, 1e-6) if k < nr else 0.0
            todo[k] = False; done += 1
        return done

    for dec in (False, True):
        for qi, q in enumerate(Qs):
            if not dec and q["tif"] is None: continue
            fr = frame(q, dec)
            c_lo, r_lo, inside = fr[3], fr[5], fr[7]
            sel = todo & ~pending & inside
            if dec: sel &= P["area"] >= DEC4_MIN_AREA
            idx = np.nonzero(sel)[0]
            if not len(idx): continue
            BLK = 2048 if not dec else 1024
            blk = (r_lo[idx] // BLK) * 100000 + (c_lo[idx] // BLK)
            nd0 = len(deferred); done_here = 0
            for b in np.unique(blk):
                ids = idx[blk == b]
                done_here += block(qi, q, dec, int(b), ids, fr, None)
            for d in deferred[nd0:]: pending[d[4]] = True          # measured after every quad, from this one
            if verbose: log(f"{'dec4' if dec else 'tif '} {q['id']}: {done_here} parts measured, {len(deferred) - nd0} blocks deferred, {time.time() - t0:.0f} s")
    strong = [e for e in reg.values() if e["how"] == 0]
    sxy = np.array([(e["x"], e["y"]) for e in strong]) if strong else np.zeros((0, 2))
    nd_done = 0
    for qi, q, dec, b, ids, key, ux_, uy_ in deferred:
        d = np.hypot(sxy[:, 0] - ux_, sxy[:, 1] - uy_) if len(sxy) else np.zeros(0)
        o = [i for i in np.argsort(d)[:4] if d[i] < 5000]
        if o:
            w = 1.0 / (d[o] + 500.0)
            e = {k_: float(sum(strong[i][k_] * wi for i, wi in zip(o, w)) / w.sum()) for k_ in ("sx", "sy", "ax", "ay", "h0")}
        else: e = {"sx": 0.0, "sy": 0.0, "ax": 0.0, "ay": 0.0, "h0": 7.0}
        e.update({"x": round(ux_, 1), "y": round(uy_, 1), "res": 2.4 if dec else 0.6, "how": 1, "from": len(o)})
        nd_done += block(qi, q, dec, b, ids, frame(q, dec), e)
    if verbose: log(f"deferred blocks: {len(deferred)}, {nd_done} parts, {time.time() - t0:.0f} s")
    measure.reg = reg
    return feats


# ---------------------------------------------------------------- classes
def classify(P, X):
    """(class, confidence 0..1) per part. Rules and thresholds T chosen on LABELS (confusion table in the manifest)."""
    n = len(X)
    cls = np.zeros(n, np.uint8); conf = np.zeros(n, np.float32)
    have = np.isfinite(X[:, F["n"]])
    poly = np.arange(n) >= P["n_rect"]
    # SIMBLD1 polygons carry no class; the labelled ones under 1500 m2 were all large houses (shingle).
    house = ((P["pclass"] == 0) & (P["area"] < T["house_area"])) | (poly & (P["area"] < T["poly_house_area"]))
    for k in np.nonzero(have)[0]:
        cls[k], conf[k] = rule({f: float(X[k, i]) for f, i in F.items()}, bool(P["kind"][k] != 0), bool(house[k]), float(P["area"][k]), bool(P["pclass"][k] == 2),
                                bool(k < P["n_rect"] and P["W"][k] < T["thin_w"]), bool(P["kind"][k] in (1, 2)))
    return cls, conf


T = {  # thresholds; chosen on the labelled set (see LABELS and the manifest's confusion table)
    "house_area": 450.0,            # SIMBLD1 class house and under this: a house (shingle unless the photo says otherwise)
    "poly_house_area": 1500.0,      # SIMBLD1 polygons under this: treated as houses
    "house_white_nirr": 0.84,       # a house's flat roof is membrane light only when this NIR-bright (light grey shingle: 0.81-0.83)
    "pool_share": 0.4,              # share of cyan pixels (B - R > 60, G - R > 35): a swimming pool mapped as a structure
    "veg_share": 0.45, "veg_ndvi": 0.08,   # NDVI > 0.2 share, or the median NDVI: leaves over the roof (or no roof)
    "shade_share": 0.5,             # dark sky-blue pixels: the roof is in shade, the form decides
    "tile_share": 0.35,             # terracotta pixels (R > 1.3 G, R > 1.5 B, R > 80)
    "white_L50": 188.0, "white_nirr": 0.80,     # membrane light: bright and NIR-bright (TPO / PVC / coatings)
    "dark_nirr": 0.58, "dark_lownir": 0.40, "dark_sat": 0.11, "dark_bmr": 15.0, "dark_lownir_alone": 0.75,  # EPDM / mod-bit
    "thin_w": 4.0,                              # m: narrower rect parts are edge slivers; shingle prior, low confidence
    "metal_lin": 0.6, "hangar_area": 1000.0, "hangar_nirr": 0.88,    # airport parts this big, pitched or ribbed (gradient anisotropy): hangars
    "gravel_tex": 6.5,                          # flat mid-grey and smooth at 1.5 m: ballast / built-up (else shingle)
}


def rule(f, pitched, house, area, airport=False, thin=False, hipgable=False):
    """One part: (class id, confidence 0..1). f: the part's features by name. pitched: roofs.bin kind != flat;
    hipgable: kind gable or hip; thin: a rect part under T["thin_w"] wide (slivers of a larger roof: the shrunk
    footprint samples mostly its edge)."""
    coarse = f["res"] > 1.0
    if f["f_pool"] >= T["pool_share"]: return 0, 0.5                               # swimming pool mapped as a structure
    if f["f_tile"] >= T["tile_share"]: return 8, min(1.0, 0.3 + f["f_tile"])
    if f["f_veg"] >= T["veg_share"] or f["ndvi"] >= T["veg_ndvi"]: return 6, min(1.0, 0.5 + max(f["f_veg"], 3 * f["ndvi"]) / 2)
    if f["f_shade"] >= T["shade_share"]: return (1, 0.15) if (house or pitched) else (4, 0.15)
    if thin: return 1, 0.2
    white = f["L50"] >= T["white_L50"] and f["nirr"] >= T["white_nirr"]
    dark = f["nirr"] < T["dark_nirr"] and ((f["f_lownir"] >= T["dark_lownir"] and (f["sat"] >= T["dark_sat"] or f["bmr"] >= T["dark_bmr"]))
                                           or f["f_lownir"] >= T["dark_lownir_alone"])
    if house:
        # Residential solar panels are NOT called: at 0.6 m their low-NIR dark pixels and texture overlap dark
        # shingle (see the manifest). A gable / hip house is shingle however light: light grey shingle and white
        # membrane overlap in brightness and NIR.
        if white and f["nirr"] >= T["house_white_nirr"] and not hipgable: return 3, 0.5
        return 1, 0.7
    if airport and area >= T["hangar_area"] and (pitched or f["lin"] >= T["metal_lin"]) and not dark and f["nirr"] < T["hangar_nirr"]: return 2, 0.5
    if white: return 3, 0.6
    if dark: return 4, 0.5
    if coarse: return (1, 0.2) if pitched else (5, 0.2)
    if f["tex"] < T["gravel_tex"] and not pitched: return 5, 0.35
    return 1, 0.4


# ---------------------------------------------------------------- images
def look(P, G, Qs, lat, lon, half, out):
    """The photograph around (lat, lon) +-half metres with every part's sampled outline and its index."""
    from PIL import Image, ImageDraw
    x, y = to_utm([lat], [lon]); x, y = float(x[0]), float(y[0])
    for q in Qs:
        if q["tif"] is None: continue
        x0, y0, px = pixel_frame(q, False)
        c, r = int((x - half - x0) / px), int((y0 - (y + half)) / px)
        sz = int(2 * half / px)
        if c < 0 or r < 0 or c + sz > q["shape"][1] or r + sz > q["shape"][0]: continue
        img = read_window(q, r, c, sz, sz, False)
        z = max(2, 900 // sz)
        rgb = Image.fromarray(np.transpose(img[:3], (1, 2, 0))).resize((sz * z, sz * z), Image.BILINEAR)
        d = ImageDraw.Draw(rgb)
        from PIL import ImageFont
        font = ImageFont.load_default(size=14)
        nr = P["n_rect"]
        near = np.nonzero((G["bb"][:, 2] > x - half) & (G["bb"][:, 0] < x + half) & (G["bb"][:, 3] > y - half) & (G["bb"][:, 1] < y + half))[0]
        tp = lambda X, Y: (((X - x0) / px - c) * z, ((y0 - Y) / px - r) * z)
        for k in near:
            if k < nr:
                pts = [(G["cx"][k] + su * G["hl"][k] * G["ux"][k] - sv * G["hw"][k] * G["uy"][k], G["cy"][k] + su * G["hl"][k] * G["uy"][k] + sv * G["hw"][k] * G["ux"][k])
                       for su, sv in ((1, 1), (-1, 1), (-1, -1), (1, -1))]
            else: pts = [tuple(p) for p in G["rings"][k - nr]]
            d.polygon([tp(*p) for p in pts], outline=(255, 255, 0))
            d.text(tp(G["cx"][k], G["cy"][k]), str(k), fill=(0, 255, 255), font=font, stroke_width=2, stroke_fill=(0, 0, 0))
        rgb.save(out, quality=85)
        return out
    raise SystemExit("no full-resolution quad covers that window")


def crops(P, G, Qs, ids, out, labels=None, size=160, X=None):
    """Mosaic of square crops (part outline, index, and the label text when given), 6 per row."""
    from PIL import Image, ImageDraw
    nr = P["n_rect"]; cols = 6
    tiles = []
    for j, k in enumerate(ids):
        sx, sy = (float(X[k, F["sx"]]), float(X[k, F["sy"]])) if X is not None and np.isfinite(X[k, F["sx"]]) else (0.0, 0.0)
        b = G["bb"][k]; half = max(b[2] - b[0], b[3] - b[1]) / 2 + 6
        x, y = (b[0] + b[2]) / 2 + sx, (b[1] + b[3]) / 2 + sy
        tile = Image.new("RGB", (size, size + 14), (40, 40, 40))
        for q in Qs:
            if q["tif"] is None: continue
            x0, y0, px = pixel_frame(q, False)
            c, r = int((x - half - x0) / px), int((y0 - (y + half)) / px); sz = max(4, int(2 * half / px))
            if c < 0 or r < 0 or c + sz > q["shape"][1] or r + sz > q["shape"][0]: continue
            img = read_window(q, r, c, sz, sz, False)
            if img.max(0).mean() == 0: continue
            im = Image.fromarray(np.transpose(img[:3], (1, 2, 0))).resize((size, size), Image.BILINEAR)
            d = ImageDraw.Draw(im); s = size / sz
            tp = lambda X, Y: (((X - x0) / px - c) * s, ((y0 - Y) / px - r) * s)
            if k < nr:
                pts = [(G["cx"][k] + su * G["hl"][k] * G["ux"][k] - sv * G["hw"][k] * G["uy"][k], G["cy"][k] + su * G["hl"][k] * G["uy"][k] + sv * G["hw"][k] * G["ux"][k])
                       for su, sv in ((1, 1), (-1, 1), (-1, -1), (1, -1))]
            else: pts = [tuple(p) for p in G["rings"][k - nr]]
            d.polygon([tp(p[0] + sx, p[1] + sy) for p in pts], outline=(255, 255, 0))
            tile.paste(im, (0, 14))
            break
        ImageDraw.Draw(tile).text((2, 1), f"{k} {labels[j] if labels else ''}", fill=(255, 255, 255))
        tiles.append(tile)
    rows = (len(tiles) + cols - 1) // cols
    mos = Image.new("RGB", (cols * (size + 4), rows * (size + 18)), (0, 0, 0))
    for j, t in enumerate(tiles): mos.paste(t, ((j % cols) * (size + 4), (j // cols) * (size + 18)))
    mos.save(out, quality=82)
    return out


# ---------------------------------------------------------------- labelled set
# (part index, class id, roofs.bin u16 lat q, u16 lon q). Labelled by eye from 0.6 m crops (crops(), look(); outline
# drawn where the part was sampled) of roofs.bin 22451be3359f. The key is checked so a new roofs.bin cannot silently
# mislabel. LABELS: chosen (airport, downtown White Plains, Port Chester, houses, candidates mined from the features)
# and used to choose the rules. BLIND1 and BLIND2: stratified by the class then predicted, labelled without seeing
# it, each then used once to fix rules (their scores before the fix are in the manifest). BLIND3: stratified the same
# way after the last change and never used to tune: the honest number. Not labelled: crops too blurred, in shade or
# misregistered to tell (about 1 in 5 drawn).
LABELS = [(694, 1, 88, 33774), (1161, 8, 360, 14676), (2132, 3, 522, 31943), (5722, 8, 1971, 10170), (6697, 1, 2096,
    20594), (8851, 1, 2614, 36916), (8870, 1, 2713, 38200), (9501, 1, 2985, 19688), (10523, 1, 3299, 19889), (12536,
    8, 3584, 30352), (14343, 1, 4336, 19793), (15533, 4, 4568, 35954), (16955, 1, 4906, 10968), (18006, 1, 5127,
    24431), (22840, 1, 6786, 13915), (24407, 4, 7278, 11892), (24930, 1, 7216, 44457), (32829, 1, 10042, 37260),
    (34182, 1, 10535, 49309), (35291, 1, 11066, 29972), (35450, 3, 11119, 45728), (35514, 1, 11158, 49129), (35732, 1,
    11488, 13595), (36033, 6, 11371, 36130), (37538, 7, 12002, 47941), (39030, 1, 12459, 49215), (39843, 1, 12644,
    50473), (41509, 1, 13221, 51932), (42957, 0, 13733, 44335), (43048, 5, 13735, 45837), (43159, 7, 13604, 47951),
    (43967, 3, 13985, 47656), (43971, 3, 14061, 47908), (43976, 3, 13959, 48082), (43979, 3, 14035, 48100), (43998, 1,
    14053, 48441), (44050, 0, 13909, 50835), (44868, 3, 14088, 47857), (44869, 3, 14323, 47860), (45432, 6, 14568,
    22308), (45838, 1, 14505, 47662), (45840, 4, 14419, 47693), (45841, 4, 14471, 47780), (45842, 3, 14591, 47797),
    (45846, 4, 14550, 47868), (45847, 4, 14381, 47880), (45859, 1, 14478, 48176), (45860, 3, 14346, 48208), (45871, 4,
    14474, 48401), (48704, 1, 15268, 37945), (50021, 1, 15604, 47754), (51144, 1, 15785, 48393), (51194, 1, 15714,
    49668), (51195, 1, 15771, 49728), (51198, 3, 15866, 49782), (51202, 1, 15690, 49837), (51203, 1, 15717, 49864),
    (51206, 1, 15762, 49896), (51207, 7, 15803, 49945), (52252, 3, 16126, 55395), (53396, 1, 16469, 21234), (53866, 1,
    16471, 49262), (54541, 1, 16676, 29736), (54869, 1, 16724, 51651), (55431, 1, 17062, 22872), (56895, 1, 17342,
    48855), (57896, 6, 17519, 44044), (58198, 1, 17452, 51185), (63179, 1, 18699, 20517), (63195, 1, 18694, 20822),
    (64144, 3, 18979, 20580), (66814, 3, 19925, 14472), (67003, 3, 19905, 22847), (67027, 3, 19738, 23228), (67806, 7,
    20066, 20083), (67894, 1, 20183, 23490), (67934, 1, 20074, 27911), (71430, 3, 21117, 43844), (72132, 5, 21435,
    34302), (74483, 1, 22064, 26784), (75139, 4, 22332, 16998), (77909, 1, 23073, 26702), (78709, 1, 23458, 26033),
    (81128, 1, 24177, 23240), (81700, 8, 24429, 10586), (81812, 4, 24323, 15655), (82541, 3, 24810, 13425), (82560, 7,
    24715, 14242), (82964, 1, 24800, 42752), (84496, 1, 25261, 57593), (85767, 1, 25853, 41626), (86218, 7, 26004,
    17727), (88007, 1, 26660, 18372), (88579, 1, 27084, 17355), (89137, 7, 27163, 16212), (91405, 1, 28412, 42282),
    (91448, 1, 28415, 51907), (91888, 1, 28482, 57815), (92632, 1, 28942, 40477), (93086, 6, 29425, 31357), (93115, 2,
    29436, 37243), (93652, 2, 29633, 35043), (93653, 2, 29605, 35185), (93658, 2, 29597, 36639), (94141, 7, 29710,
    35964), (95499, 4, 30472, 39069), (95872, 3, 30795, 38343), (96618, 8, 31340, 39349), (96674, 1, 31318, 54556),
    (97017, 1, 31671, 56764), (97238, 2, 31748, 37708), (97504, 4, 32107, 20958), (97805, 3, 32288, 37314), (98569, 2,
    33073, 36638), (98570, 2, 33157, 36819), (98812, 2, 33382, 36434), (99289, 5, 33845, 36332), (101968, 1, 36716,
    46044), (102317, 6, 37258, 33141), (102527, 1, 37524, 35725), (102761, 6, 37876, 32574), (103027, 6, 38106,
    30763), (103272, 1, 38375, 18612), (104220, 6, 39159, 31147), (104222, 6, 38932, 32687), (105292, 1, 40054,
    48337), (106794, 0, 41704, 40121), (108630, 1, 43626, 23062), (109478, 0, 44426, 21917), (110570, 0, 45082,
    39470), (118907, 0, 50386, 34182), (119276, 8, 50562, 22617), (119803, 1, 50716, 55083), (125644, 3, 55364,
    20740), (130701, 6, 58985, 39074), (134326, 6, 62837, 35844), (137471, 1, 11505, 51540), (137491, 1, 44782,
    56484), (137600, 1, 37900, 46631), (137602, 1, 41394, 49742), (138321, 1, 11742, 48000), (138651, 1, 11739,
    43956), (139356, 1, 1690, 33738), (139595, 1, 11413, 32208)]
BLIND1 = [(553, 3, 147, 28365), (14848, 0, 4239, 46342), (15366, 1, 4369, 29944), (18314, 1, 5357, 42375), (19003, 1,
    5390, 35376), (23084, 0, 6904, 26144), (34001, 6, 10749, 35831), (44866, 1, 14198, 47799), (51777, 6, 15988,
    26782), (52389, 0, 16325, 10033), (65416, 1, 19234, 47722), (66483, 1, 19619, 51209), (75351, 3, 22280, 36800),
    (75693, 1, 22422, 59115), (76035, 1, 22602, 19723), (82476, 8, 24708, 10357), (93117, 5, 29255, 40256), (109540,
    1, 44492, 34604), (116338, 0, 48739, 42094), (128737, 6, 57370, 50107), (137920, 1, 1858, 43946), (139160, 1,
    54320, 43583)]
BLIND2 = [(4132, 5, 1461, 10815), (17164, 8, 4866, 29560), (20583, 1, 5913, 34544), (25298, 1, 7657, 13270), (28384,
    1, 8415, 50330), (36761, 8, 11536, 40888), (36848, 4, 11707, 48358), (50851, 3, 15707, 39343), (52238, 0, 15986,
    54755), (53636, 5, 16427, 34470), (71283, 3, 20996, 20236), (74074, 3, 21795, 58261), (79534, 1, 23599, 24507),
    (88839, 1, 27028, 50417), (94140, 3, 29829, 35439), (97998, 1, 32610, 12115), (105387, 1, 40247, 11896), (119015,
    7, 50205, 54854), (125746, 6, 55533, 30040)]
BLIND3 = [(5826, 0, 2033, 14785), (8396, 1, 2577, 11546), (14392, 5, 4226, 22393), (46459, 1, 14655, 25631), (47566,
    0, 15050, 29324), (51218, 1, 15653, 50085), (55796, 8, 16901, 49076), (59932, 3, 18083, 19072), (67121, 6, 19837,
    42578), (67381, 3, 19818, 56464), (67828, 1, 20098, 20924), (67834, 4, 20198, 21170), (80225, 3, 23914, 16129),
    (83364, 1, 24861, 13930), (93654, 2, 29580, 35326), (93662, 2, 29453, 37111), (117234, 6, 49399, 42212)]


CANNOT = [
    "residential solar panels vs dark textured asphalt shingle (low-NIR dark pixels and 1.5 m texture overlap); class 7 is never emitted",
    "solar arrays on flat roofs vs white membrane with rooftop plant and its shadows (the one rule tried was 0 of 2 on a blind sample)",
    "light grey shingle vs white / grey membrane on low-slope houses (brightness and NIR overlap; the roof form from lidar decides)",
    "gravel ballast / built-up vs grey membrane vs grey shingle on big low-slope roofs (ballast stones are sub-pixel); class 5 is the weakest",
    "standing-seam metal vs shingle on houses (seams ~0.4 m apart are below the 0.6 m pixel); metal only from airport hangars",
    "dark membrane vs dark shingle on small non-house parts",
    "roofs in shade (tree or building shadow): class from the form, confidence 0.15",
    "clay tennis courts / tracks mapped as structures look like terracotta tile",
    "open water under a footprint vs black low-NIR roofs (NIR DN ~32 on both)",
]


def check_labels(P):
    h, rr, rp, _ = read_roofs(P["roofs_path"]); nr = len(rr)
    for name, L in (("LABELS", LABELS), ("BLIND1", BLIND1), ("BLIND2", BLIND2), ("BLIND3", BLIND3)):
        for k, c, la, lo in L:
            got = (int(rr["la"][k]), int(rr["lo"][k])) if k < nr else (int(rp["la"][k - nr]), int(rp["lo"][k - nr]))
            assert got == (la, lo), f"{name}: part {k} is no longer the labelled one"


def confusion(P, cls, labels):
    m = np.zeros((len(CLASSES), len(CLASSES)), int)
    for k, c, *_ in labels: m[c, cls[k]] += 1
    return m


def table(m):
    used = [i for i in range(len(CLASSES)) if m[i].sum() or m[:, i].sum()]
    head = "truth \\ bake".ljust(16) + "".join(CLASSES[i][:8].rjust(9) for i in used)
    rows = [head] + [CLASSES[i][:15].ljust(16) + "".join(str(m[i, j]).rjust(9) for j in used) for i in used]
    acc = np.trace(m) / max(1, m.sum())
    return rows + [f"accuracy {np.trace(m)}/{m.sum()} = {acc:.2f}"]


# ---------------------------------------------------------------- bake
def condition(cls, X):
    """0 uniform/new .. 255 streaked/aged/patched: blotchiness and luminance spread against the class median."""
    out = np.zeros(len(cls), np.uint8)
    spread = (X[:, F["L90"]] - X[:, F["L10"]]) / np.maximum(X[:, F["L50"]], 20)
    bl = X[:, F["blotch"]] / np.maximum(X[:, F["L50"]], 20)
    for c in range(1, len(CLASSES)):
        sel = (cls == c) & np.isfinite(spread)
        if sel.sum() < 5: continue
        s = np.where(np.isfinite(bl[sel]), bl[sel], np.nanmedian(bl[sel]))
        z = 0.5 * (spread[sel] - np.median(spread[sel])) / (np.std(spread[sel]) + 1e-6) + 0.5 * (s - np.median(s)) / (np.std(s) + 1e-6)
        out[sel] = np.clip(128 + 48 * z, 0, 255).astype(np.uint8)
    return out


def bake(web, data, out_root):
    t0 = time.time()
    P = load_parts(web, data); G = utm_geometry(P); Qs = quads(data)
    log(f"parts: {P['n_rect']} rects, {P['n_poly']} polygons; quads {len(Qs)}; {time.time() - t0:.0f} s")
    fx = os.environ.get("RM_FEATS")           # iteration only: classify cached features instead of measuring again
    if fx:
        X = np.load(fx); measure.reg = json.load(open(os.path.join(SCRATCH, "registration.json")))
    else: X = measure(P, G, Qs)
    cls, conf = classify(P, X)
    cond = condition(cls, X)
    n = len(cls)
    def u8(a, s=1.0): return np.clip(np.nan_to_num(a * s, nan=0), 0, 255).round().astype(np.uint8)
    rec = np.zeros((n, 8), np.uint8)
    rec[:, 0] = cls; rec[:, 1] = u8(conf, 255)
    rec[:, 2] = u8(X[:, F["R"]]); rec[:, 3] = u8(X[:, F["G"]]); rec[:, 4] = u8(X[:, F["B"]]); rec[:, 5] = u8(X[:, F["N"]])
    rec[:, 6] = u8(X[:, F["tex"]], 4); rec[:, 7] = cond
    res = X[:, F["res"]]
    cover = {"full_0.6m": int((res < 1).sum()), "dec4_2.4m": int((res > 1).sum()), "none": int((~np.isfinite(res)).sum())}
    counts = {CLASSES[c]: int((cls == c).sum()) for c in range(len(CLASSES))}
    check_labels(P)
    sets = {n: {"n": len(L), "confusion": table(confusion(P, cls, L)), "misses": [[k, c, int(cls[k])] for k, c, *_ in L if cls[k] != c]}
            for n, L in (("labelled", LABELS), ("blind1", BLIND1), ("blind2", BLIND2), ("blind3", BLIND3))}
    sets["blind1"]["before_fix"] = "12/22 (metal 0/2, membrane light 1/3, membrane dark 0/2, gravel 0/1, solar 0/2 right): house-solar rule dropped, polygons < 1500 m2 and light houses -> shingle, hangar rule needs >= 1000 m2"
    sets["blind2"]["before_fix"] = "6/19: solar-array rule dropped (0/2), slivers < 4 m wide and gable/hip houses -> shingle, hangar rule needs NIR/L < 0.88 (an open-water rule was tried and dropped: on the mosaic it took 351 parts, black low-NIR roofs among them)"
    conf_l = sets["labelled"]["confusion"]; conf_h = sets["blind3"]["confusion"]
    reg = list(measure.reg.values()); strong = [e for e in reg if e["how"] == 0]
    mag = np.hypot([e["sx"] for e in strong], [e["sy"] for e in strong]) if strong else np.zeros(1)
    registration = {"blocks": len(reg), "registered": len(strong), "borrowed": len(reg) - len(strong),
                    "shift_m_median": round(float(np.median(mag)), 2), "shift_m_p90": round(float(np.percentile(mag, 90)), 2),
                    "blocks_with_lean": sum(1 for e in strong if e["ax"] or e["ay"]),
                    "parts_lean_moved": int(((X[:, F["reg"]] >= 2) & np.isfinite(X[:, F["reg"]])).sum()),
                    "parts_refined": int(((np.nan_to_num(X[:, F["reg"]]).astype(int) & 4) > 0).sum()), "file": "registration.json"}
    header = {"format": 1, "rects": P["n_rect"], "polygons": P["n_poly"], "roofs_sha256": P["roofs_sha"], "roofs_dir": P["roofs_dir"],
              "product_sha256": P["product"]["sha256"], "classes": CLASSES, "record_bytes": 8,
              "record": "u8 class, u8 confidence/255, u8 R, u8 G, u8 B (median DN), u8 NIR (median DN), u8 texture (DN x4), u8 condition (0 uniform .. 255 aged/streaked, vs class)",
              "order": "rects then polygons, record k <-> roofs.bin record k", "coverage": cover, "counts": counts}
    hj = json.dumps(header, separators=(",", ":"), sort_keys=True).encode(); hj += b" " * ((-len(hj)) % 4)
    blob = b"WRMAT1\0\0" + struct.pack("<I", len(hj)) + hj + zlib.compress(rec.tobytes(), 9)
    sha = hashlib.sha256(blob).hexdigest()
    od = os.path.join(out_root, f"roofmat-{sha[:12]}"); os.makedirs(od, exist_ok=True)
    open(os.path.join(od, "roofmat.bin"), "wb").write(blob)
    manifest = {"file": "roofmat.bin", "sha256": sha, "bytes": len(blob), "header": header, "thresholds": T, "shrink_m": SHRINK,
                "dec4_min_area_m2": DEC4_MIN_AREA,
                "evaluation": sets, "registration": registration,
                "cannot_separate": CANNOT,
                "sources": [{"product": "USDA NAIP 2024 4-band 0.6 m quarter-quads (Planetary Computer STAC collection naip)", "licence": "Public domain",
                             "quads": [{"id": q["id"], "date": q["date"], "full_res": q["tif"] is not None} for q in Qs]},
                            {"product": "FEMA/ORNL USA Structures via SIMBLD1 (bake/wide.py)", "licence": "U.S. Government Works", "file": P["product"]["file"], "sha256": P["product"]["sha256"]},
                            {"product": "roof side-car (bake/world_buildings.py, USGS 3DEP lidar, public domain)", "dir": P["roofs_dir"], "sha256": P["roofs_sha"]}],
                "command": "nice -n 15 /Users/ivar/code/gradsim-data/venv/bin/python -I bake/world_roofs_naip.py bake web/world /Users/ivar/code/gradsim-data /Users/ivar/code/gradsim-data/world",
                "seconds": round(time.time() - t0), "method": "bake/world_roofs_naip.py docstring"}
    json.dump(manifest, open(os.path.join(od, "manifest.json"), "w"), indent=1)
    json.dump({"dir": os.path.basename(od), "file": "roofmat.bin"}, open(os.path.join(out_root, "roofmat.json"), "w"))
    json.dump(measure.reg, open(os.path.join(od, "registration.json"), "w"), separators=(",", ":"))
    if os.path.isdir(SCRATCH):
        np.save(os.path.join(SCRATCH, "feats.npy"), X)
        json.dump(measure.reg, open(os.path.join(SCRATCH, "registration.json"), "w"))
    print(json.dumps({"out": od, "bytes": len(blob), "coverage": cover, "counts": counts, "seconds": round(time.time() - t0)}))
    for n_, v in sets.items(): print(n_, "\n" + "\n".join(v["confusion"]))
    print(json.dumps(registration))
    mosaic(P, G, Qs, X, cls, cond, os.path.join(SCRATCH, "roofmat-mosaic.jpg"))
    return P, G, Qs, X, cls


def mosaic(P, G, Qs, X, cls, cond, out):
    """Validation image: up to 3 random 0.6 m parts per class (seeded), class and condition drawn on each crop."""
    if not os.path.isdir(os.path.dirname(out)): return
    rng = np.random.default_rng(12)
    ids, labs = [], []
    for c in range(len(CLASSES)):
        i = np.nonzero((cls == c) & (X[:, F["res"]] < 1) & (P["area"] >= 60))[0]
        for k in rng.choice(i, min(3, len(i)), replace=False):
            ids.append(int(k)); labs.append(f"{CLASSES[c][:11]} c{cond[k]}")
    crops(P, G, Qs, ids, out, labs, X=X)
    log("mosaic:", out)


def main():
    a = sys.argv[1:]
    cmd, web, data = a[0], os.path.abspath(a[1]), os.path.abspath(a[2])
    if cmd == "bake": return bake(web, data, os.path.abspath(a[3]))
    P = load_parts(web, data); G = utm_geometry(P); Qs = quads(data)
    rp = os.path.join(SCRATCH, "registration.json")
    reg = json.load(open(rp)) if os.path.exists(rp) else None
    if cmd == "look": print(look(P, G, Qs, float(a[3]), float(a[4]), float(a[5]), a[6]))
    elif cmd == "crops":
        ids = [int(s) for s in a[3].split(",")]
        X = measure(P, G, Qs, only=ids, reg=reg); cls, _ = classify(P, X)
        print(crops(P, G, Qs, ids, a[4], [CLASSES[c][:10] for c in cls[ids]], X=X))
    elif cmd == "feats":
        ids = [int(s) for s in a[3].split(",")]
        X = measure(P, G, Qs, only=ids, reg=reg)
        print("k kind area " + " ".join(FEATS))
        for k in ids: print(k, P["kind"][k], round(float(P["area"][k])), " ".join(f"{v:.2f}" for v in X[k]))


if __name__ == "__main__":
    main()
