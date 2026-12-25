"""New York's ground from above at 0.6 m: imagery pyramid tiles (bake/imagery.py's scheme and file names) fused from

  detail   the 2017 New York City topobathymetric lidar (NOAA/NYC, public domain): the 1064 nm intensity of the highest return is
           an orthophotograph that no building leans in and no shadow falls on: lanes, crossings, cars, roof membranes, plant;
  colour   the region's USDA NAIP photograph (public domain; the tiles of the pyramid this one replaces) and, near the Hudson,
           the New Jersey 2025 orthophotography, 0.15 m, red green blue and near infrared ("Source: NJ Office of Information
           Technology, Office of GIS": public use, commercial use and redistribution allowed, derivative products named as such:
           useconst of ortho_2025_COG_fgdc.xml). West of the river, where there is no city lidar, that photograph is the ground.

A tile holds what is seen from straight above: the roof under a building at its true place (the city's shader takes its roofs
from here), pavement and cars in a street, the ground under a park's trees (the trees are objects). Values are albedo over the
pyramid's own scale (0.10 / mean_linear_luminance, web/lab/hero/data/world.js), so new and old tiles meet at one level.

What is a measurement and what is CHOSEN:
  LUMINANCE   the curve from intensity to visible albedo. Anchors: the mode of the ground's intensities is asphalt (16,500 of 65,535 on
              Manhattan's streets), its shoulder concrete pavement, the roofs' top end white membrane. Their visible albedos (0.12, 0.27,
              0.6) are the usual ones for worn asphalt, old concrete and a cool roof in use (LBNL Heat Island Group's ranges).
  green       plants are bright at 1064 nm: grass is found by the photograph's own green (NAIP) or by near infrared against red (NJ),
              trees by pulses with several returns over a rough top; both take a plant's visible albedo instead.
  cars        returns 0.6 to 2.8 m over a street in a car-sized patch keep their place and their light and dark parts; which paint a car has is
              drawn from the shares CAR_PAINT (CHOSEN: mostly black, white and grey, one yellow cab in twelve).

    python3 bake/nyc_ground.py fetch <nj dir> [radius m]     the New Jersey tiles about One World Trade Center, cut to 0.5 m UTM
    python3 bake/nyc_ground.py bake <region dir> <lidar rasters> <nj dir> <out dir>      tiles, index json, entry.json
    python3 bake/nyc_ground.py citysky <region dir> <lidar rasters> <out dir>      how much sky each street sees
    python3 bake/nyc_ground.py streetkind <region dir> <lidar rasters> <out dir>   what each street line is: width, traffic, height
    python3 bake/nyc_ground.py shore <region dir> <lidar rasters> <nj dir> <out dir>   the harbour's shore, piers and all
    python3 bake/nyc_ground.py citytrees <region dir> <lidar rasters> <out dir>    the trees
    python3 bake/nyc_ground.py citycanopy <region dir> <lidar rasters> <out dir>   how much of the ground trees cover, over the whole region
Lidar rasters: <tile>-<cell>.npz as bake/city_points.py reads them (top, gr, it, n, mult, w, d; meta = column, row, width, height, cell; row 0 south).
"""
import glob, hashlib, json, math, os, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import imagery as I

FOCUS = (583351.0, 4507366.0)        # One World Trade Center, UTM 18N
Y = np.array([0.2126, 0.7152, 0.0722], np.float32)
R8, R7, R6, R5 = 2200.0, 4000.0, 7000.0, 14000.0   # CHOSEN for the download budget: where a level is drawn close enough to be read
NJ_URL = "https://njogis-imagery.s3.us-west-2.amazonaws.com/2025/cog/"

# intensity -> visible albedo (the docstring's LUMINANCE)
GROUND_CURVE = ([0, 8000, 13500, 16500, 20500, 26000, 34000, 44000, 65535], [0.040, 0.070, 0.100, 0.122, 0.175, 0.265, 0.380, 0.50, 0.60])
ROOF_CURVE = ([0, 6000, 12000, 18000, 24000, 30000, 38000, 48000, 65535], [0.030, 0.045, 0.085, 0.140, 0.215, 0.300, 0.430, 0.60, 0.72])
ASPHALT, CONCRETE, ROOF = [np.array(c, np.float32) / float(np.array(c) @ Y) for c in ((0.103, 0.100, 0.094), (0.30, 0.285, 0.25), (0.215, 0.205, 0.187))]
WATER_BED = np.array((0.045, 0.050, 0.042), np.float32)
GRASS, SOIL = np.array((0.058, 0.076, 0.036), np.float32), np.array((0.085, 0.074, 0.048), np.float32)
# share, paint (visible albedo)
CAR_PAINT = [(0.26, (0.020, 0.020, 0.022)), (0.24, (0.50, 0.50, 0.485)), (0.16, (0.13, 0.135, 0.14)), (0.14, (0.36, 0.37, 0.38)), (0.083, (0.55, 0.33, 0.03)), (0.05, (0.03, 0.06, 0.16)), (0.037, (0.28, 0.03, 0.025)), (0.03, (0.10, 0.16, 0.11))]


# ---- inputs -----------------------------------------------------------------------------------------------------------------
class Rasters:
    """The lidar rasters of one directory, by window. Finest cell first."""
    def __init__(self, d):
        self.files = {}
        for f in sorted(glob.glob(os.path.join(d, "*.npz"))):
            cell = f[:-4].rsplit("-", 1)[1]
            try:
                with np.load(f) as z: self.files.setdefault(float(cell), []).append((f, [int(v) for v in z["meta"][:4]]))
            except Exception as e: print("skipped", f, e, file=sys.stderr)
    def _near(self, cell, box):
        return [f for f in self.files.get(cell, []) if (f[1][0] + f[1][2]) * cell > box[0] and f[1][0] * cell < box[2] and (f[1][1] + f[1][3]) * cell > box[1] and f[1][1] * cell < box[3]]
    def any(self, box): return any(self._near(c, box) for c in self.files)
    def window(self, cell, x0, y0, x1, y1):
        """The rasters of a window at one cell size; where that size has none, finer cells pooled, then coarser ones repeated."""
        O = self._window(cell, x0, y0, x1, y1)
        for c in sorted(self.files, key=lambda c: (c > cell, abs(c - cell))):
            hole = np.isnan(O["top"])
            if c == cell or hole.mean() < 0.02 or not self._near(c, (x0, y0, x1, y1)): continue
            P = self._window(c, x0, y0, x1, y1); r = int(round(max(c, cell) / min(c, cell))); H, W = hole.shape
            if c > cell: P = {k: np.repeat(np.repeat(v, r, 0), r, 1)[:H, :W] for k, v in P.items()}
            else:
                B = {k: v[:H * r, :W * r].reshape(H, r, W, r).transpose(0, 2, 1, 3).reshape(H, W, r * r) for k, v in P.items()}; t = np.nan_to_num(B["top"], nan=-1e9); i = t.argmax(-1)[..., None]
                n = np.isfinite(B["gr"]).sum(-1)
                P = {"top": np.where(np.isnan(B["top"]).all(-1), np.nan, t.max(-1)).astype(np.float32), "it": np.take_along_axis(B["it"], i, -1)[..., 0], "gr": np.where(n > 0, np.nan_to_num(B["gr"]).sum(-1) / np.maximum(n, 1), np.nan).astype(np.float32),
                     "n": B["n"].max(-1), "mult": B["mult"].max(-1), "w": B["w"].max(-1)}
            for k in O: O[k][hole] = P[k][hole]
        return O
    def _window(self, cell, x0, y0, x1, y1, keys=("top", "gr", "it", "n", "mult", "w")):
        ix, iy, W, H = int(round(x0 / cell)), int(round(y0 / cell)), int(round((x1 - x0) / cell)), int(round((y1 - y0) / cell))
        O = {k: np.full((H, W), np.nan, np.float32) if k in ("top", "gr") else np.zeros((H, W), np.uint16 if k == "it" else np.uint8) for k in keys}
        for f, (a, b, w, h) in self.files.get(cell, []):
            i0, i1, j0, j1 = max(iy, b), min(iy + H, b + h), max(ix, a), min(ix + W, a + w)
            if i1 <= i0 or j1 <= j0: continue
            S, D = (slice(i0 - b, i1 - b), slice(j0 - a, j1 - a)), (slice(i0 - iy, i1 - iy), slice(j0 - ix, j1 - ix))
            z = held(f); t = z["top"][S]; cur = O["top"][D]; m = ~np.isnan(t) & (np.isnan(cur) | (t > cur))
            for k in keys:
                v = t if k == "top" else z[k][S]; o = O[k][D]
                if k in ("top", "it"): o[m] = v[m]
                elif k == "gr": q = ~np.isnan(v); o[q] = v[q]
                else: np.maximum(o, v, out=o)
        return O


class Jersey:
    """The New Jersey photograph, cut to 0.5 m UTM by `fetch`: sRGB-coded values 0..1 (red, green, blue, near infrared), 0 where there is none."""
    def __init__(self, d):
        self.files = []
        for f in sorted(glob.glob(os.path.join(d, "*.npz"))):
            try:
                with np.load(f) as z: self.files.append((f, [int(v) for v in z["meta"]]))
            except Exception as e: print("skipped", f, e, file=sys.stderr)      # (one still being written)
    def any(self, box): return any((a + w) / 2 > box[0] and a / 2 < box[2] and (b + h) / 2 > box[1] and b / 2 < box[3] for _, (a, b, w, h) in self.files)
    def window(self, x0, y0, x1, y1):
        ix, iy, W, H = int(round(x0 * 2)), int(round(y0 * 2)), int(round((x1 - x0) * 2)), int(round((y1 - y0) * 2)); O = np.zeros((H, W, 4), np.uint8)
        for f, (a, b, w, h) in self.files:
            i0, i1, j0, j1 = max(iy, b), min(iy + H, b + h), max(ix, a), min(ix + W, a + w)
            if i1 <= i0 or j1 <= j0: continue
            v = held(f)["rgbn"][:, i0 - b:i1 - b, j0 - a:j1 - a].transpose(1, 2, 0)
            D = O[i0 - iy:i1 - iy, j0 - ix:j1 - ix]; m = (D[..., 0] == 0) & (v[..., 0] > 0); D[m] = v[m]
        return (O.astype(np.float32) / 255) ** 2


class Pyramid:
    """The pyramid being replaced: its finest tile at a place, as albedo."""
    def __init__(self, region, world):
        e = world["imagery"]; self.dir = os.path.join(region, e["dir"]); self.b = e["bounds"]
        self.index = json.load(open(os.path.join(region, e["file"]))); self.has = {(k, x, y) for k, x, y, *_ in self.index["tiles"]}
        self.scale = 0.10 / self.index["mean_linear_luminance"]; self.held = {}
    def tile(self, k, x, y):
        from PIL import Image
        if (k, x, y) not in self.held:
            if len(self.held) > 400: self.held.clear()
            self.held[k, x, y] = I.srgb_to_linear(np.asarray(Image.open(os.path.join(self.dir, f"{k}-{x}-{y}.webp")).convert("RGB")).astype(np.float32)).astype(np.float32) * self.scale
        return self.held[k, x, y]
    def sample(self, lat, lon, finest=6):
        import cv2
        out = np.zeros(lat.shape + (3,), np.float32); todo = np.ones(lat.shape, bool)
        for k in range(finest, 3, -1):
            n = 2 ** k; u = (lon - self.b["west"]) / (self.b["east"] - self.b["west"]) * n; v = (lat - self.b["south"]) / (self.b["north"] - self.b["south"]) * n
            X, V = np.floor(u).astype(int), np.floor(v).astype(int)
            for x in range(X.min(), X.max() + 1):
                for y in range(V.min(), V.max() + 1):
                    if (k, x, y) not in self.has: continue
                    m = todo & (X == x) & (V == y)
                    if not m.any(): continue
                    r = np.where(m.any(1))[0]; c = np.where(m.any(0))[0]; S = (slice(r[0], r[-1] + 1), slice(c[0], c[-1] + 1)); t = self.tile(k, x, y)
                    a = cv2.remap(t, ((u[S] - x) * 240 + 7.5).astype(np.float32), ((1 - (v[S] - y)) * 240 + 7.5).astype(np.float32), cv2.INTER_LINEAR)
                    out[S][m[S]] = a[m[S]]; todo &= ~m
            if not todo.any(): break
        return out


# ---- the fusion -------------------------------------------------------------------------------------------------------------
def blur(a, s):
    """Gaussian of s cells; a wide one on a coarser grid."""
    import cv2
    if s < 0.3: return a
    q = int(s // 2.5)
    if q < 2 or min(a.shape[:2]) < 8 * q: return cv2.GaussianBlur(a, (0, 0), s)
    H, W = a.shape[:2]; h, w = -(-H // q), -(-W // q); p = cv2.copyMakeBorder(a, 0, h * q - H, 0, w * q - W, cv2.BORDER_REPLICATE)
    return cv2.resize(cv2.GaussianBlur(cv2.resize(p, (w, h), interpolation=cv2.INTER_AREA), (0, 0), s / q), (w * q, h * q), interpolation=cv2.INTER_LINEAR)[:H, :W]

_held = {}
def held(path, most=14):
    """An npz's arrays, the last few files kept: neighbouring windows read the same survey tiles."""
    if path in _held: _held[path] = _held.pop(path)
    else:
        while len(_held) >= most: _held.pop(next(iter(_held)))
        with np.load(path) as z: _held[path] = {k: z[k] for k in z.files if k in ("top", "gr", "it", "n", "mult", "w", "rgbn")}
    return _held[path]

def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

def fill_ground(gr, cell):
    """The bare ground under everything: block means, holes filled from their neighbours outward."""
    import cv2
    q = max(1, int(round(4 / cell))); H, W = gr.shape; h, w = H // q, W // q
    g = gr[:h * q, :w * q].reshape(h, q, w, q); ok = np.isfinite(g); s = np.where(ok, g, 0).sum((1, 3)); n = ok.sum((1, 3)).astype(np.float32)
    if not n.any(): return np.zeros_like(gr), np.zeros_like(gr, bool)
    out, w8 = np.where(n > 0, s / np.maximum(n, 1), 0).astype(np.float32), (n > 0).astype(np.float32); base = out * w8
    for sig in (1.5, 4, 10, 25, 60):
        a, b = blur(base, sig), blur(w8, sig); m = (w8 == 0) & (b > 0.02); m &= out == 0
        out[m] = (a / np.maximum(b, 1e-6))[m]
    full = cv2.resize(out, (w * q, h * q), interpolation=cv2.INTER_LINEAR)
    full = np.pad(full, ((0, H - h * q), (0, W - w * q)), mode="edge")
    return np.where(np.isfinite(gr), gr, full).astype(np.float32), None

def seen_through(gr, cell):
    """Where some pulses reach the ground: under a crown, never through a roof (whose edges and plant scatter returns as leaves do)."""
    ok = np.isfinite(gr).astype(np.float32); d = blur(ok, 2.5 / cell); return d > (0.05 if cell < 1 else 0.12)

def jersey_albedo(dn):
    """The New Jersey print to albedo, its shadows taken out. The print is stretched (sunlit asphalt 0.5, white roofs 0.95, shaded asphalt 0.1 of its
    range): a power that brings sunlit asphalt and white roofs to the LUMINANCE curve's own; a shaded place (told by its level: nothing sunlit is as
    dark but water) goes up by what separates the two asphalts, in its green and blue, and takes concrete's hue in place of the skylight's."""
    lin = I.srgb_to_linear(dn[..., :3] * 255).astype(np.float32); lum = dn[..., :3] @ Y
    l = (lin @ Y)[..., None]; lit = 0.70 * l ** 1.40 * (1 + 0.8 * (lin / np.maximum(l, 1e-4) - 1)); lit = np.maximum(lit, 0)
    shade = np.clip(5.3 * lin[..., 1:2] + 2.6 * lin[..., 2:3], 0, 0.45) * CONCRETE      # (its red is lost in the print's floor)
    s = 1 - step(0.15, 0.27, blur(lum, 1.0))
    return lit * (1 - s[..., None]) + shade * s[..., None], s

def fuse(L, cell, naip, nj, at):
    """Albedo (H, W, 3) of a window. L: the lidar rasters; naip: the old photograph's albedo there; nj: the New Jersey values or None."""
    import cv2
    from scipy.ndimage import label, find_objects
    H, W = L["top"].shape; rng = np.random.default_rng(1); px = 1 / cell
    have = np.isfinite(L["top"]); cover = blur(have.astype(np.float32), 6 * px)
    ground, _ = fill_ground(L["gr"], cell); h = np.where(have, L["top"] - ground, 0)
    # Holes and speckle. A pulse that met an edge or wet glass comes back weak: a cell well under its neighbours' median takes the median; bright cells stay
    # (paint is one cell wide).
    it = L["it"].astype(np.float32); ok = have & (it > 0); sig = 1.2 if cell < 1 else 0.8
    a, b = blur(it * ok, sig), blur(ok.astype(np.float32), sig); it = np.where(ok, it, a / np.maximum(b, 1e-3))
    med = cv2.medianBlur(np.clip(it, 0, 65535).astype(np.uint16), 5).astype(np.float32)
    it = np.where(it < 0.72 * med, med, it)
    near = np.abs(it - med) < 0.16 * med + 900          # within the noise of one surface: smooth it
    it = np.where(near, 0.35 * it + 0.65 * med, it)
    # What is what.
    z = np.where(have, L["top"], ground); rough = cv2.blur(np.abs(z - cv2.blur(z, (5, 5))), (5, 5))
    leafy = ((L["mult"] >= 1) & (h > 2) & (h < 32)).astype(np.float32)
    k = max(3, int(round(3 * px)) | 1); tree = cv2.boxFilter(leafy, -1, (k, k)); tree = ((tree > 0.55) & (rough > 0.25) & seen_through(L["gr"], cell)).astype(np.uint8)
    e = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)); tree = cv2.morphologyEx(tree, cv2.MORPH_OPEN, e) > 0
    roof = (h > 2.9) & ~tree; r2 = cv2.morphologyEx(roof.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    pole = roof & ~r2; roof = r2; it = np.where(pole, cv2.medianBlur(np.clip(it, 0, 65535).astype(np.uint16), 5), it)
    street = ~roof & ~tree
    # The photograph: colour where it is lit.
    P, lit = naip, step(0.035, 0.08, naip @ Y); green = step(0.03, 0.09, (2 * P[..., 1] - P[..., 0] - P[..., 2]) / np.maximum(P.sum(-1), 1e-3))
    if nj is not None and (nj[..., 0] > 0).any():
        A, s = jersey_albedo(nj); has = nj[..., 0] > 0; dn = nj
        ndvi = (dn[..., 3] - dn[..., 0]) / np.maximum(dn[..., 3] + dn[..., 0], 1e-3)
        g2 = step(0.02, 0.10, (2 * A[..., 1] - A[..., 0] - A[..., 2]) / np.maximum(A.sum(-1), 1e-3)) * step(0.02, 0.12, ndvi)
        P = np.where(has[..., None], A, P); lit = np.where(has, 1 - s, lit); green = np.where(has, np.maximum(g2 * (1 - s), 0.6 * green), green)
    # Luminance from the lidar.
    lum = np.where(roof, np.interp(it, *ROOF_CURVE), np.interp(it, *GROUND_CURVE)).astype(np.float32)
    # Hue: the lit photograph's within the same kind of surface, about 4 m, drawn half way to the material's own; never bluer than grey.
    pl = P @ Y; own = np.where(roof[..., None], ROOF, ASPHALT + (CONCRETE - ASPHALT) * step(0.12, 0.24, lum)[..., None]); hue = np.zeros((H, W, 3), np.float32)
    for m, sg in ((roof, 2.0), (street, 4.0)):
        w8 = lit * m; wb = blur(w8.astype(np.float32), sg * px); Q = np.dstack([blur((P[..., c] / np.maximum(pl, 1e-3) * w8).astype(np.float32), sg * px) for c in range(3)]) / np.maximum(wb, 1e-3)[..., None]
        t = np.where(m, 0.6 * step(0.02, 0.25, wb), 0)[..., None]; hue += np.where(m[..., None], own * (1 - t) + Q * t, 0)
    hue[..., 1] = np.minimum(hue[..., 1], 1.02 * hue[..., 0]); hue[..., 2] = np.minimum(hue[..., 2], 1.0 * hue[..., 0]); hue[..., 0] = np.minimum(hue[..., 0], 1.45); hue /= np.maximum(hue @ Y, 1e-3)[..., None]
    out = lum[..., None] * hue
    # Grass, and the ground under trees.
    lawn = (street & (blur(green.astype(np.float32), 1.5 * px) > 0.5) & (med > 18500)).astype(np.uint8); k2 = max(3, int(round(5 * px)) | 1)
    lawn = cv2.morphologyEx(cv2.medianBlur(lawn * 255, 5) // 255, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k2, k2)))   # (a painted crossing is as bright, and narrow)
    grass = blur(lawn.astype(np.float32), 0.6 * px)
    tone = np.clip(it / np.maximum(blur(it, 8 * px), 1), 0.75, 1.3)[..., None]
    gcol = GRASS * (0.75 + 0.5 * np.clip((naip @ Y) / 0.09, 0.4, 1.6))[..., None] * tone
    out = out * (1 - grass[..., None]) + gcol * grass[..., None]
    under = blur(tree.astype(np.float32), 0.7 * px)[..., None]
    # Under a crown nothing was measured: pavement by a street, grass and soil in a park, as the open ground about it.
    park = blur((grass > 0.4).astype(np.float32), 12 * px) / np.maximum(blur((street & ~roof).astype(np.float32), 12 * px), 0.05); big = blur(tree.astype(np.float32), 10 * px)
    soil = np.clip(park * 1.5 + step(0.45, 0.8, big), 0, 1)[..., None]; n = blur(rng.random((H, W), np.float32), 1.5 * px); n = (n - n.mean()) / max(n.std(), 1e-3)
    open_ = (street & ~cv2.dilate(tree.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)).astype(np.float32); near, wn = np.zeros_like(out), np.zeros((H, W, 1), np.float32)
    for sg, f in ((1.5, 1.0), (5.0, 0.05), (14.0, 0.002)): wn += f * blur(open_, sg * px)[..., None]; near += f * np.dstack([blur(out[..., c] * open_, sg * px) for c in range(3)])
    near = np.where(wn > 1e-5, near / np.maximum(wn, 1e-5), ASPHALT * 0.14); near = near * np.minimum(1, 0.16 / np.maximum(near @ Y, 1e-3))[..., None]
    out = out * (1 - under) + (near * (1 - 0.8 * soil) + (0.55 * SOIL + 0.45 * GRASS) * 0.8 * soil) * (1 + 0.10 * n[..., None]) * under
    # Cars.
    car = street & (h > 0.6) & (h < 3.4) & (L["mult"] < 3); car = cv2.morphologyEx(car.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)); lab, nl = label(car)
    cum = np.cumsum([s for s, _ in CAR_PAINT])
    for i, S in enumerate(find_objects(lab)):
        m = lab[S] == i + 1; area = m.sum() * cell * cell; dy, dx = m.shape[0] * cell, m.shape[1] * cell
        if not (3.5 <= area <= 60) or math.hypot(dx, dy) > 16 or area < 0.28 * dx * dy: continue
        cy, cx = at[1] + S[0].start * cell + dy / 2, at[0] + S[1].start * cell + dx / 2; rnd = np.random.default_rng([int(cx // 2), int(cy // 2)])      # (the same car in every tile and level)
        paint = np.array(CAR_PAINT[min(int(np.searchsorted(cum, rnd.random() * cum[-1])), len(CAR_PAINT) - 1)][1] if area < 16 else ((0.48, 0.48, 0.46) if rnd.random() < 0.7 else (0.12, 0.14, 0.2)), np.float32)
        v = it[S][m]; rel = np.clip(v / max(np.percentile(v, 70), 1), 0.35, 1.1)[:, None]; out[S][m] = np.maximum(paint * rel, 0.015)
    # Beyond the lidar: the New Jersey photograph, else the old one.
    c = step(0.35, 0.65, cover)[..., None]; out = out * c + P * (1 - c)
    return np.clip(out, 0.012, 0.75).astype(np.float32), {"roof": roof, "tree": tree, "street": street, "h": h, "grass": grass, "cover": cover, "ground": ground}


# ---- the pyramid ------------------------------------------------------------------------------------------------------------
_T = {}
def transformer(a, b):
    import pyproj
    if (a, b) not in _T: _T[a, b] = pyproj.Transformer.from_crs(a, b, always_xy=True)
    return _T[a, b]

def grid_of(k, x0, y0, nx, ny, b):
    """Latitudes (north first) and longitudes of the pixels of tiles x0.., y0.. of level k with their gutters."""
    dla, dlo = I.level_grid(k, b); G, C = I.GUTTER, I.CONTENT
    lon = b["west"] + (x0 * C - G + 0.5 + np.arange(nx * C + 2 * G)) * dlo; lat = b["south"] + ((y0 + ny) * C + G - 0.5 - np.arange(ny * C + 2 * G)) * dla
    return lat, lon

def to_utm(lat, lon):
    """UTM of a lat/lon pixel grid: the transform at every 32nd pixel, bilinear between (exact to a millimetre at these sizes)."""
    import cv2
    s = 32; i, j = np.arange(0, len(lat) + s, s), np.arange(0, len(lon) + s, s); la = lat[0] + (lat[1] - lat[0]) * i; lo = lon[0] + (lon[1] - lon[0]) * j
    LO, LA = np.meshgrid(lo, la); E, N = transformer(4269, 26918).transform(LO, LA); e0, n0 = E.min(), N.min()
    u = np.broadcast_to((np.arange(len(lon)) / s).astype(np.float32), (len(lat), len(lon))); v = np.broadcast_to((np.arange(len(lat)) / s).astype(np.float32)[:, None], u.shape)
    f = lambda a: cv2.remap(a.astype(np.float32), u.copy(), v.copy(), cv2.INTER_LINEAR)
    return f(E - e0).astype(np.float64) + e0, f(N - n0).astype(np.float64) + n0

def render(lat, lon, R, nj, old, cell):
    """Albedo on a grid of latitudes (north first) and longitudes, and how much of it is new (0..1)."""
    import cv2
    E, N = to_utm(lat, lon); m = 24 if cell < 1 else 40
    a = [math.floor(E.min() - m), math.floor(N.min() - m), math.ceil(E.max() + m), math.ceil(N.max() + m)]; a[2] += (a[2] - a[0]) % 2; a[3] += (a[3] - a[1]) % 2
    if cell == 2: a[0] -= a[0] % 2; a[1] -= a[1] % 2; a[2] += a[2] % 2; a[3] += a[3] % 2
    L = R.window(cell, *a); H, W = L["top"].shape
    ge, gn = np.meshgrid(a[0] + (np.arange(0, W + 16, 16) + 0.5) * cell, a[1] + (np.arange(0, H + 16, 16) + 0.5) * cell); LO, LA = transformer(26918, 4269).transform(ge, gn)
    u = np.broadcast_to((np.arange(W) / 16).astype(np.float32), (H, W)).copy(); v = np.broadcast_to((np.arange(H) / 16).astype(np.float32)[:, None], (H, W)).copy()
    la = cv2.remap((LA - LA.min()).astype(np.float32), u, v, 1).astype(np.float64) + LA.min(); lo = cv2.remap((LO - LO.min()).astype(np.float32), u, v, 1).astype(np.float64) + LO.min()
    naip = old.sample(la, lo); J = nj.window(*a) if nj.any(a) else None
    if J is not None and cell > 0.5: J = cv2.resize(J, (W, H), interpolation=cv2.INTER_AREA)
    out, parts = fuse(L, cell, naip, J, a)
    new = np.maximum(parts["cover"], (J[..., 0] > 0) if J is not None else 0).astype(np.float32)
    mx, my = ((E - a[0]) / cell - 0.5).astype(np.float32), ((N - a[1]) / cell - 0.5).astype(np.float32)
    return cv2.remap(out, mx, my, cv2.INTER_LINEAR), cv2.remap(new, mx, my, cv2.INTER_LINEAR)

def water_mask(region, world, lat, lon):
    """The region's water polygons on a grid of latitudes (north first) and longitudes: True in water."""
    import struct
    from PIL import Image, ImageDraw
    d = open(os.path.join(region, world["water"]["file"]), "rb").read(); hb, n = struct.unpack_from("<II", d, 8)
    head = json.loads(d[16:16 + hb]); c = np.frombuffer(d, "<u2", offset=16 + hb).reshape(-1, 2) / head["q"]; b = head["bounds"]
    X = (b["west"] + c[:, 0] * (b["east"] - b["west"]) - lon[0]) / (lon[1] - lon[0]); V = (b["south"] + c[:, 1] * (b["north"] - b["south"]) - lat[0]) / (lat[1] - lat[0])
    out = np.zeros((len(lat), len(lon)), bool)
    for f in head["features"]:
        ps = [(X[s:s + m], V[s:s + m]) for s, m in f["parts"]]
        if max(p[0].max() for p in ps) < 0 or min(p[0].min() for p in ps) > len(lon) or max(p[1].max() for p in ps) < 0 or min(p[1].min() for p in ps) > len(lat): continue
        part = np.zeros_like(out)
        for x, v in ps:
            im = Image.new("1", (len(lon), len(lat))); ImageDraw.Draw(im).polygon(list(zip(np.clip(x, -1e5, 1e5).tolist(), np.clip(v, -1e5, 1e5).tolist())), fill=1); part ^= np.asarray(im)
        out |= part
    return out

QUALITY = 75        # CHOSEN: levels 5 to 8 are 2,500 tiles
def encode(img):
    import io
    from PIL import Image
    buf = io.BytesIO(); Image.fromarray(np.ascontiguousarray(img), "RGB").save(buf, "WEBP", quality=QUALITY, method=6, exact=False); return buf.getvalue()

def half(a):
    return 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2])

_G = {}
def _open(region, lidar, nj):
    if not _G: w = json.load(open(os.path.join(region, "world.json"))); _G.update(w=w, R=Rasters(lidar), J=Jersey(nj), old=Pyramid(region, w))
    return _G

def block(job):
    """One level-5 tile and all under it: { (k, x, y): webp bytes }, and its level-4 quarter (120 x 120 albedo, weight)."""
    import cv2; cv2.setNumThreads(1)
    region, lidar, nj, x5, y5 = job; g = _open(region, lidar, nj); old, R, J = g["old"], g["R"], g["J"]; b = old.b
    lat, lon = grid_of(5, x5, y5, 1, 1, b); E, N = to_utm(lat, lon); box = (E.min(), N.min(), E.max(), N.max())
    d = math.hypot(max(box[0] - FOCUS[0], 0, FOCUS[0] - box[2]), max(box[1] - FOCUS[1], 0, FOCUS[1] - box[3]))
    top = 8 if d < R8 else 7 if d < R7 else 6; M = I.GUTTER << (top - 5); C = I.CONTENT << (top - 5)   # the native grid's margin and side
    cell = {8: 0.5, 7: 1.0, 6: 2.0}[top]
    if not (R.any(box) or J.any(box)): return (x5, y5), {}, None
    n = 2 ** (top - 5); dla, dlo = I.level_grid(top, b)
    lon = b["west"] + (x5 * C - M + 0.5 + np.arange(C + 2 * M)) * dlo; lat = b["south"] + ((y5 + 1) * C + M - 0.5 - np.arange(C + 2 * M)) * dla
    out, new = np.zeros((len(lat), len(lon), 3), np.float32), np.zeros((len(lat), len(lon)), np.float32); step_ = 720
    for i in range(0, len(lat), step_):
        for j in range(0, len(lon), step_):
            a, w = render(lat[i:i + step_], lon[j:j + step_], R, J, old, cell); out[i:i + step_, j:j + step_] = a; new[i:i + step_, j:j + step_] = w
    wet = water_mask(region, g["w"], lat, lon); la, lo = np.meshgrid(lat, lon, indexing="ij"); was = old.sample(la, lo); w = np.clip(new, 0, 1)[..., None]
    out = out * w + was * (1 - w); out = np.where((wet & (new < 2))[..., None] & (out @ Y < 0.06)[..., None], 0.5 * out + 0.5 * WATER_BED, out)
    enc, k, tiles = lambda a: encode(I.linear_to_srgb(np.clip(a / old.scale, 0, 1))), top, {}
    land = ~wet & (new > 0.3)
    while True:
        m = 2 ** (k - 5); G_ = I.GUTTER; pad = I.GUTTER << (k - 5)
        for ty in range(m):
            for tx in range(m):
                r0, c0 = pad - G_ + (m - 1 - ty) * 240, pad - G_ + tx * 240; S = (slice(r0, r0 + 256), slice(c0, c0 + 256))
                key = (k, (x5 << (k - 5)) + tx, (y5 << (k - 5)) + ty)
                te = E[0, 0] + (E[0, -1] - E[0, 0]) * (tx + 0.5) / m; tn = N[-1, 0] + (N[0, 0] - N[-1, 0]) * (ty + 0.5) / m; dd = math.hypot(te - FOCUS[0], tn - FOCUS[1])
                if k == 8 and dd > R8 or k == 7 and dd > R7 or k == 6 and dd > R6 or k == 5 and dd > R5: continue
                if land[S].mean() < 0.004 and k > 5: continue
                tiles[key] = enc(out[S])
        if k == 5: break
        out, new, land = half(out), half(new), half(land.astype(np.float32)) > 0.25; k -= 1
    q = out[8:248, 8:248]; return (x5, y5), tiles, (half(q), half(new[8:248, 8:248]))

def kept(job):
    """block, its result kept on disk under <out>/blocks so that a bake can be stopped and taken up again."""
    import pickle
    out, job = job[0], job[1:]; path = os.path.join(out, "blocks", f"{job[3]}-{job[4]}.pkl")
    if not os.path.exists(path):
        v = block(job); open(path + ".part", "wb").write(pickle.dumps(v)); os.replace(path + ".part", path)
    return pickle.load(open(path, "rb"))

def bake(region, lidar, nj, out, procs=3, radius=1e9):
    """`radius`: only blocks whose middle lies that near FOCUS (a trial)."""
    from concurrent.futures import ProcessPoolExecutor
    from PIL import Image, features
    g = _open(region, lidar, nj); old, w = g["old"], g["w"]; b = old.b; t0 = time.time(); os.makedirs(os.path.join(out, "blocks"), exist_ok=True)
    jobs = [(out, region, lidar, nj, x, y) for y in range(32) for x in range(32)]
    lat5 = lambda y: b["south"] + (y + 0.5) / 32 * (b["north"] - b["south"]); lon5 = lambda x: b["west"] + (x + 0.5) / 32 * (b["east"] - b["west"])
    T = transformer(4269, 26918); far = {}
    for j in jobs: e, n = T.transform(lon5(j[4]), lat5(j[5])); far[j] = math.hypot(e - FOCUS[0], n - FOCUS[1])
    jobs = sorted((j for j in jobs if far[j] < radius), key=far.get)
    tiles = {}
    r4 = np.zeros((3840 + 16, 3840 + 16, 3), np.float32)
    for y in range(16):
        for x in range(16): r4[(15 - y) * 240:(15 - y) * 240 + 256, x * 240:x * 240 + 256] = old.tile(4, x, y)
    with ProcessPoolExecutor(procs) as pool:
        for i, ((x, y), t, q) in enumerate(pool.map(kept, jobs)):
            tiles.update(t)
            if q is not None:
                S = (slice(8 + (31 - y) * 120, 8 + (32 - y) * 120), slice(8 + x * 120, 8 + (x + 1) * 120)); r4[S] = r4[S] * (1 - np.clip(q[1], 0, 1)[..., None]) + q[0] * np.clip(q[1], 0, 1)[..., None]
            if i % 20 == 0: print(i, len(jobs), len(tiles), round(sum(len(v) for v in tiles.values()) / 1e6, 1), "MB", round(time.time() - t0), "s", flush=True)
    raster = I.linear_to_srgb(np.clip(r4 / old.scale, 0, 1))
    for k in range(4, -1, -1):
        if k < 4: raster = I.downsample(raster)
        for y in range(2 ** k):
            for x in range(2 ** k): tiles[k, x, y] = I.encode(I.tile_of(raster, x, y, 2 ** k))
    for k, x, y, *_ in old.index["tiles"]:                       # what the new ones do not cover stays
        if (k, x, y) not in tiles: tiles[k, x, y] = open(os.path.join(old.dir, f"{k}-{x}-{y}.webp"), "rb").read()
    index = [[k, x, y, hashlib.sha256(v).hexdigest()[:16], len(v)] for (k, x, y), v in sorted(tiles.items())]
    body = {**old.index, "encoding": {"type": "webp", **I.WEBP, "quality_5_to_8": QUALITY, "libwebp": features.version("webp")}, "tiles": index, "fused": "bake/nyc_ground.py"}
    text = json.dumps(body, separators=(",", ":"), sort_keys=True).encode(); sha = hashlib.sha256(text).hexdigest(); name = f"imagery-{sha[:12]}"
    os.makedirs(os.path.join(out, name), exist_ok=True); open(os.path.join(out, name + ".json"), "wb").write(text)
    for (k, x, y), v in tiles.items(): open(os.path.join(out, name, f"{k}-{x}-{y}.webp"), "wb").write(v)
    per = {}
    for k, x, y, _, size in index: e = per.setdefault(str(k), {"tiles": 0, "bytes": 0}); e["tiles"] += 1; e["bytes"] += size
    entry = {**w["imagery"], "file": name + ".json", "dir": name, "sha256": sha, "bytes": len(text), "tiles": len(index), "tile_bytes": sum(i[4] for i in index), "levels": per}
    source = {"product": "fused by bake/nyc_ground.py: luminance from lidar intensity, colour from orthophotography", "parts": [
        {"product": "2017 New York City topobathymetric lidar, 1064 nm intensity", "url": "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/", "licence": "Public domain (U.S. Government work, NOAA; City of New York)"},
        {"product": "USDA NAIP natural colour (the pyramid this one replaces)", "licence": "Public domain (U.S. Government work, USDA FPAC-BC)"},
        {"product": "New Jersey 2025 High Resolution Orthophotography", "credit": "Source: NJ Office of Information Technology, Office of GIS", "url": NJ_URL, "licence": "public use, commercial use and redistribution without fee; derivative products named as such",
         "changes": "resampled to 0.5 m, shadows lifted, print curve taken out, fused with the lidar"}]}
    json.dump({"imagery": entry, "sources.imagery": source}, open(os.path.join(out, "entry.json"), "w"), indent=1); print(json.dumps(entry["levels"]), entry["tile_bytes"], round(time.time() - t0), "s"); return entry

def fetch(out, radius=9500.0, threads=4):
    """The New Jersey tiles within `radius` of FOCUS, each cut to 0.5 m UTM (box averages) and kept as sqrt-coded bytes."""
    import io, urllib.request, zipfile, struct, concurrent.futures as cf, rasterio
    from rasterio.warp import reproject, Resampling, transform_bounds
    from rasterio.transform import from_origin
    os.makedirs(out, exist_ok=True); z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(NJ_URL + "Orthophoto%20Grid%202025%20for%20New%20Jersey.zip").read()))
    dbf, shp = [z.read(next(n for n in z.namelist() if n.endswith(e))) for e in (".dbf", ".shp")]; n, hl, rl = struct.unpack_from("<IHH", dbf, 4); fields, o, at = [], 32, 1
    while dbf[o] != 13: fields.append((dbf[o:o + 11].split(b"\0")[0].decode(), at, dbf[o + 16])); at += dbf[o + 16]; o += 32
    _, p, wd = next(f for f in fields if f[0] == "Name"); names = [dbf[hl + i * rl + p:hl + i * rl + p + wd].decode().strip() for i in range(n)]; boxes, o = [], 100
    while o < len(shp): boxes.append(struct.unpack_from("<4d", shp, o + 12)); o += 8 + 2 * struct.unpack_from(">I", shp, o + 4)[0]
    cx, cy = transformer(26918, 6527).transform(*FOCUS)
    def job(name):
        path = os.path.join(out, name + ".npz")
        if os.path.exists(path): return
        with rasterio.MemoryFile(urllib.request.urlopen(f"{NJ_URL}{name}.tif", timeout=300).read()) as mf, mf.open() as s:
            q = transform_bounds(s.crs, 26918, *s.bounds); x0, y0 = math.floor(q[0] * 2) / 2, math.floor(q[1] * 2) / 2; W, H = math.ceil((q[2] - x0) * 2), math.ceil((q[3] - y0) * 2); a = np.zeros((4, H, W), np.float32)
            for i in range(4):
                v = s.read(i + 1).astype(np.float32); v[v == 0] = 1
                reproject(v, a[i], src_transform=s.transform, src_crs=s.crs, dst_transform=from_origin(x0, y0 + H / 2, 0.5, 0.5), dst_crs="EPSG:26918", resampling=Resampling.average, src_nodata=0, dst_nodata=0)
        np.savez_compressed(path, meta=[int(x0 * 2), int(y0 * 2), W, H], rgbn=np.round(np.sqrt(np.clip(a, 0, 65535) / 65535) * 255).astype(np.uint8)[:, ::-1])
    near = [m for m, q in zip(names, boxes) if 0.3048 * math.hypot(max(q[0] - cx, cx - q[2], 0), max(q[1] - cy, cy - q[3], 0)) < radius]
    with cf.ThreadPoolExecutor(threads) as ex: list(ex.map(job, near))

# ---- the sky a street sees ----------------------------------------------------------------------------------------------------
def city_heights(region, world, R, cell=4.0):
    """Over the region, UTM cells of 4 m: (top, ground, x0, y0) in metres (NAVD88): the lidar's highest return where a building stands (a lone
    tree hides little sky), and where there is no lidar the region's cityheight product."""
    import struct, zlib, cv2
    b = world["terrain"]; e, n = transformer(4269, 26918).transform([b["west"], b["east"], b["west"], b["east"]], [b["south"], b["south"], b["north"], b["north"]])
    x0, y0 = math.floor(min(e) / 64) * 64, math.floor(min(n) / 64) * 64; W, H = int((math.ceil(max(e) / 64) * 64 - x0) / cell), int((math.ceil(max(n) / 64) * 64 - y0) / cell)
    top, gr = np.full((H, W), np.nan, np.float32), np.full((H, W), np.nan, np.float32)
    for c in sorted(R.files, reverse=True):
        q = int(cell / c)
        for f, (a, d, w, h) in R.files[c]:
            j0, i0 = math.ceil(a / q), math.ceil(d / q); w2, h2 = (a + w) // q - j0, (d + h) // q - i0
            if w2 < 1 or h2 < 1: continue
            with np.load(f) as z: S = (slice(i0 * q - d, (i0 + h2) * q - d), slice(j0 * q - a, (j0 + w2) * q - a)); t, g, m = z["top"][S], z["gr"][S], z["mult"][S]
            B = lambda v: v.reshape(h2, q, w2, q).transpose(0, 2, 1, 3).reshape(h2, w2, q * q)
            t, g, m = B(t), B(g), B(m); n = np.isfinite(g).sum(-1); g = np.where(n > 0, np.nan_to_num(g).sum(-1) / np.maximum(n, 1), np.nan); tn = np.isfinite(t).sum(-1)
            hard = np.sort(np.where(np.isfinite(t) & (m < 2), t, -1e3), -1)[..., -2 if q > 2 else -1]; hard = np.where(hard > -100, hard, g); hard = np.where(tn > 0, hard, np.nan)
            Y0, X0 = int(i0 - y0 / cell), int(j0 - x0 / cell); s = (slice(max(0, -Y0), min(h2, H - Y0)), slice(max(0, -X0), min(w2, W - X0)))
            if s[0].stop <= s[0].start or s[1].stop <= s[1].start: continue
            D = (slice(s[0].start + Y0, s[0].stop + Y0), slice(s[1].start + X0, s[1].stop + X0))
            top[D] = np.where(np.isfinite(hard[s]), hard[s], top[D]); gr[D] = np.where(np.isfinite(g[s]), g[s], gr[D])
    ce = world["cityheight"]; raw = open(os.path.join(region, ce["file"]), "rb").read(); body = np.frombuffer(zlib.decompress(raw[60:]), "<u2").reshape(ce["rows"], ce["cols"]); hs = np.cumsum(body, 1, dtype=np.uint16) * 0.25 - 50
    st = ce["step_arcsec"] / 3600; X, V = np.meshgrid(x0 + (np.arange(0, W + 16, 16) + 0.5) * cell, y0 + (np.arange(0, H + 16, 16) + 0.5) * cell); lo, la = transformer(26918, 4269).transform(X, V)
    U, Q = ((lo - b["west"]) / st).astype(np.float32), ((la - b["south"]) / st).astype(np.float32); hs = hs.astype(np.float32); low = np.full((H, W), np.nan, np.float32); have = np.isfinite(top)
    v = np.broadcast_to((np.arange(W) / 16).astype(np.float32), (512, W)).copy()
    for i in range(0, H, 512):                                                      # by strips: the whole grid is 70 million cells
        k = min(512, H - i); q = np.broadcast_to(((i + np.arange(k)) / 16).astype(np.float32)[:, None], (k, W)).copy()
        far = cv2.remap(hs, cv2.remap(U, v[:k], q, 1), cv2.remap(Q, v[:k], q, 1), cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE); t, l = top[i:i + k], low[i:i + k]
        no = np.isnan(t); t[no] = far[no]; l[:] = np.where(np.isfinite(gr[i:i + k]), gr[i:i + k], np.where(no & (far < 3), far, np.nan))
    del gr; g, _ = fill_ground(low, cell); np.maximum(top, g, out=top)
    return top, g, x0, y0, have

def citysky(region, lidar, out, step=0.6 / 3600, cell=4.0):
    """The share of the sky (cosine weighted) that the pavement sees, a byte a node of a 0.6" grid over the region (SIMGRID1, row 0 south):
    V = mean over 16 bearings of cos^2 of the horizon (Timonen 2013, eq. 3, as skyvis.js), marched from 3 m to 500 m, averaged over the open 4 m
    cells about each node; under buildings the nearest streets' value, so that nothing of a roof leaks into the street beside it."""
    import struct, zlib, numba as nb
    w = json.load(open(os.path.join(region, "world.json"))); R = Rasters(lidar); top, gr, x0, y0, _ = city_heights(region, w, R, cell); b = w["terrain"]
    @nb.njit(parallel=True, fastmath=True)
    def march(top, gr):
        H, W = top.shape; V = np.full((H, W), -1.0, np.float32)
        for i in nb.prange(H):
            for j in range(W):
                if top[i, j] - gr[i, j] > 3.0: continue
                y = gr[i, j] + 1.5; s = 0.0
                for a in range(16):
                    c, d = math.cos((a + 0.5) * math.pi / 8), math.sin((a + 0.5) * math.pi / 8); q = 0.0; t = 1.0
                    while t < 125.0:
                        u, v = int(i + 0.5 + d * t), int(j + 0.5 + c * t)
                        if u < 0 or v < 0 or u >= H or v >= W: break
                        q = max(q, (top[u, v] - y) / (t * 4.0)); t += max(1.0, t * 0.09)
                    s += 1.0 / (1.0 + q * q)
                V[i, j] = s / 16
        return V
    V = march(top, gr); rows, cols = int(round((b["north"] - b["south"]) / step)) + 1, int(round((b["east"] - b["west"]) / step)) + 1
    del top, gr; import cv2
    H, W = V.shape; ok = half((V >= 0).astype(np.float32)[:H // 2 * 2, :W // 2 * 2]); V = half(np.maximum(V, 0)[:H // 2 * 2, :W // 2 * 2]); cell *= 2; num, den = np.zeros_like(V), np.zeros_like(V)
    for sg, f in ((1.0, 1.0), (2.5, 0.01), (8.0, 1e-4), (30.0, 1e-7)): num += f * blur(V, sg); den += f * blur(ok, sg)
    A = np.where(den > 1e-9, num / np.maximum(den, 1e-9), 1)
    la, lo = b["south"] + np.arange(rows) * step, b["west"] + np.arange(cols) * step; E, N = to_utm(la, lo); v = cv2.remap(A.astype(np.float32), ((E - x0) / cell - 0.5).astype(np.float32), ((N - y0) / cell - 0.5).astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    q = (np.round(np.clip(v, 0, 1) * 31) * 255 / 31).astype(np.uint8); z = zlib.compress(q.tobytes(), 9)      # 32 steps
    data = b"SIMGRID1" + struct.pack("<IIdddI", rows, cols, b["south"], b["west"], step, len(z)) + z; sha = hashlib.sha256(data).hexdigest(); name = f"citysky-{sha[:12]}.simgrid.bin"
    os.makedirs(out, exist_ok=True); open(os.path.join(out, name), "wb").write(data)
    entry = {"file": name, "sha256": sha, "bytes": len(data), "rows": rows, "cols": cols, "step_arcsec": round(step * 3600, 3), "encoding": "u8: share of the sky the pavement sees x 255 (32 steps), row 0 south, zlib", "contents": "2017 lidar's hard surfaces, the region's cityheight where there is none"}
    json.dump({"citysky": entry}, open(os.path.join(out, "citysky.json"), "w"), indent=1); print(entry); return v

# ---- what each street is ------------------------------------------------------------------------------------------------------
# Manhattan's avenues above 14th Street run on known sides of Fifth Avenue; which way each carries its traffic is New York City DOT practice since the
# conversions of 1951 to 1966: metres east (+) or west of Fifth, along the grid's own axes from Fifth and 34th, and +1 uptown, -1 downtown, 0 both ways.
AVENUES = [(-1935, 0), (-1660, -1), (-1385, 1), (-1110, -1), (-835, 1), (-560, -1), (-283, 1), (0, -1), (152, 1), (300, 0), (437, -1), (585, 1), (800, -1), (1010, 1)]
FIFTH, GRID = (585700.0, 4511270.0), math.radians(29.0)     # Fifth Avenue and West 34th Street in UTM 18N; the avenues' bearing (Commissioners' Plan of 1811)

def vectors(path):
    import struct
    d = open(path, "rb").read(); hb, n = struct.unpack_from("<II", d, 8); head = json.loads(d[16:16 + hb]); c = np.frombuffer(d, "<u2", offset=16 + hb).reshape(-1, 2) / head["q"]; b = head["bounds"]
    return head, b["south"] + c[:, 1] * (b["north"] - b["south"]), b["west"] + c[:, 0] * (b["east"] - b["west"])

def streetkind(region, lidar, out, cell=4.0):
    """What the street lines (world.json streets, then roads: the same parts in the same order) are, from the lidar: SIMSTK1.
    A byte a part: bits 0-1 traffic (0 both ways, 1 along the line, 2 against it), bits 2-4 the free width between buildings (0 under 12 m, then a
    step every 5 m: 7 over 42 m), bit 5 on a structure (a bridge, a viaduct), bit 6 out of sight (a tunnel), bit 7 an avenue (wide, and in Manhattan or a line of over 2.5 km: CHOSEN). A byte a point: the roadway's height,
    half metres from NAVD88 -10 m; 255 unknown. Outside Manhattan's grid a narrow street is taken as one way, by a hash (CHOSEN)."""
    import struct, zlib
    w = json.load(open(os.path.join(region, "world.json"))); R = Rasters(lidar); top, gr, x0, y0, have = city_heights(region, w, R, cell); T = transformer(4269, 26918); H, W = top.shape; kinds, highs, tally = [], [], {}
    at = lambda a, e, n: a[np.clip(((n - y0) / cell).astype(int), 0, H - 1), np.clip(((e - x0) / cell).astype(int), 0, W - 1)]
    offs = np.arange(-30, 31, 3.0)
    for name in ("streets", "roads"):
        head, la, lo = vectors(os.path.join(region, w[name]["file"])); E, N = T.transform(lo, la)
        for f in head["features"]:
            for s, m in f["parts"]:
                e, n = E[s:s + m], N[s:s + m]; seg = np.hypot(np.diff(e), np.diff(n)); L = float(seg.sum()); t = np.concatenate([[0], np.cumsum(seg)]); q = np.linspace(0, L, max(3, min(40, int(L / 12) + 1)))
                qe, qn = np.interp(q, t, e), np.interp(q, t, n); de, dn = np.gradient(qe), np.gradient(qn); l = np.maximum(np.hypot(de, dn), 1e-6); de, dn = de / l, dn / l
                X, V = qe[:, None] + dn[:, None] * offs, qn[:, None] - de[:, None] * offs; free = at(top, X, V) - at(gr, X, V) < 3.0; mid = len(offs) // 2
                width = np.median([3.0 * (np.argmin(np.r_[r[mid:], False]) + np.argmin(np.r_[r[mid::-1], False]) - 1) for r in free] if len(free) else [15])
                over = np.minimum(at(top, qe, qn), at(top, qe + 2 * dn, qn - 2 * de)) - at(gr, qe, qn); nm = f.get("name", "") or ""
                tunnel = bool("Tunl" in nm or "Tunnel" in nm) or name == "streets" and (over > 8).mean() > 0.6; deck = name == "roads" and not tunnel and (over > 3).mean() > 0.45
                if at(have, qe, qn).mean() < 0.5: tunnel, deck, width = "Tun" in nm, False, 15 if name == "streets" else 24
                # Which way.
                a = math.atan2(e[-1] - e[0], n[-1] - n[0]); one = 0; r = (e.mean() - FIFTH[0], n.mean() - FIFTH[1]); u, v = r[0] * math.cos(GRID) - r[1] * math.sin(GRID), r[0] * math.sin(GRID) + r[1] * math.cos(GRID)
                along = math.cos(a - GRID); h = int(hashlib.sha256(struct.pack("<ii", int(e.mean()), int(n.mean()))).hexdigest()[:4], 16)
                if name == "streets" and -2300 < v < 9000 and -2000 < u < 1300:
                    if abs(along) > 0.985:
                        k = min(AVENUES, key=lambda k: abs(k[0] - u)); one = 0 if abs(k[0] - u) > 45 else k[1] * (1 if along > 0 else -1)
                    elif abs(along) < 0.17 and width < 24: st = round((v + 2750) / 80.5); one = (1 if (st % 2 == 0) else -1) * (1 if math.sin(a - GRID) > 0 else -1)      # even streets run east
                elif name == "streets" and width < 17: one = (0, 1, -1, 1, -1)[h % 5]
                island = 580900 < e.mean() < 591500 and -9000 < v and -2600 < u < 2200 and not (e.mean() > 586200 and n.mean() < 4508600); busy = name == "streets" and width >= 22 and (island or L > 2500)
                b = min(7, max(0, int((width - 7) // 5))); k = (128 if busy else 0) | (0 if one == 0 else 1 if one > 0 else 2) | b << 2 | (32 if deck else 0) | (64 if tunnel else 0); kinds.append(k); tally[k] = tally.get(k, 0) + L / 1000
                y = np.where(deck, np.minimum(at(top, e, n), 80), at(gr, e, n)); highs += np.clip(np.round((y + 10) * 2), 0, 254).astype(int).tolist()
    z = zlib.compress(bytes(kinds) + bytes(highs), 9); data = b"SIMSTK1\0" + struct.pack("<III", len(kinds), len(highs), len(z)) + z; sha = hashlib.sha256(data).hexdigest(); name = f"streetkind-{sha[:12]}.simstk.bin"
    os.makedirs(out, exist_ok=True); open(os.path.join(out, name), "wb").write(data); entry = {"file": name, "sha256": sha, "bytes": len(data), "parts": len(kinds), "points": len(highs), "of": [w["streets"]["file"], w["roads"]["file"]]}
    json.dump({"streetkind": entry}, open(os.path.join(out, "streetkind.json"), "w"), indent=1); print(entry); print({k: round(v) for k, v in sorted(tally.items(), key=lambda t: -t[1])[:20]})

# ---- the trees ------------------------------------------------------------------------------------------------------------------
def citytrees(region, lidar, out, most=60000, near=4200.0, far=8200.0):
    """The trees the lidar saw, as bake/lidar.py writes an airport's (SIMOBJ1, no buildings): every crown within `near` of FOCUS, those standing in
    parks (a closed canopy about them) out to `far`; the farthest go first when there are more than `most`. Treetops: local maxima of the canopy
    height (1 m, smoothed) in a window that grows with the height; crown radius: sqrt(area / pi) of its watershed. Colour: the NAIP photograph's
    under it (leaf-on)."""
    import struct, cv2
    from scipy.ndimage import maximum_filter
    from skimage.segmentation import watershed
    w = json.load(open(os.path.join(region, "world.json"))); R, old = Rasters(lidar), Pyramid(region, w); T = transformer(26918, 4269); S, M, found = 1024, 32, []
    for y0 in range(int(FOCUS[1] - far) // S * S, int(FOCUS[1] + far) + 1, S):
        for x0 in range(int(FOCUS[0] - far) // S * S, int(FOCUS[0] + far) + 1, S):
            d = math.hypot(max(x0 - FOCUS[0], 0, FOCUS[0] - x0 - S), max(y0 - FOCUS[1], 0, FOCUS[1] - y0 - S)); box = (x0 - M, y0 - M, x0 + S + M, y0 + S + M)
            if d > far or not R.any(box): continue
            L = R.window(1.0, *box); have = np.isfinite(L["top"])
            if have.mean() < 0.02: continue
            g, _ = fill_ground(L["gr"], 1.0); h = np.where(have, L["top"] - g, 0); z = np.where(have, L["top"], g); rough = cv2.blur(np.abs(z - cv2.blur(z, (5, 5))), (5, 5))
            leafy = ((L["mult"] >= 2) & (h > 2) & (h < 32)).astype(np.float32); t = ((cv2.blur(leafy, (3, 3)) > 0.6) & (rough > 0.35) & seen_through(L["gr"], 1.0)).astype(np.uint8); t = cv2.morphologyEx(t, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
            c = np.where(t, h, 0).astype(np.float32); sm = cv2.GaussianBlur(c, (0, 0), 0.9); small, big = maximum_filter(sm, 5), maximum_filter(sm, 9); top = (sm > 3.2) & t & np.where(sm > 12, sm >= big, sm >= small)
            if not top.any(): continue
            r, q = np.nonzero(top); mark = np.zeros(h.shape, np.int32); mark[r, q] = np.arange(1, len(r) + 1); lab = watershed(-sm, mark, mask=t); area = np.bincount(lab.ravel(), minlength=len(r) + 1)[1:]
            closed = cv2.blur(t.astype(np.float32), (61, 61))[r, q]; e, n = x0 - M + q + 0.5, y0 - M + r + 0.5; dist = np.hypot(e - FOCUS[0], n - FOCUS[1])
            # A cornice or a parapet stands as high as the roof beside it; a tree hardly ever does.
            solid = np.where((L["mult"] == 0) & (h > 3), h, -99); level = np.zeros(len(r), int)
            for a in range(12):
                for u in (2.5, 4.5): level += np.abs(solid[np.clip(r + int(round(u * math.sin(a * math.pi / 6))), 0, len(h) - 1), np.clip(q + int(round(u * math.cos(a * math.pi / 6))), 0, h.shape[1] - 1)] - c[r, q]) < 1.4
            edge = (level >= 3) | (c[r, q] > 10) & (np.sqrt(area / math.pi) < 0.19 * c[r, q])        # (and no tree of 15 m has a crown of 4)
            ok = (q >= M) & (q < M + S) & (r >= M) & (r < M + S) & (area >= 5) & ~edge & ((dist < near) | (dist < far) & (closed > 0.25))
            if not ok.any(): continue
            lo, la = T.transform(e[ok], n[ok]); col = old.sample(la[:, None], lo[:, None])[:, 0] / old.scale
            found += list(zip(dist[ok], la, lo, np.minimum(c[r, q][ok], 63), np.clip(np.sqrt(area[ok] / math.pi) * 1.05, 1.5, 9), I.linear_to_srgb(col)))
    found.sort(key=lambda t: t[0]); total = len(found); found = found[:most]; la, lo = np.array([t[1] for t in found]), np.array([t[2] for t in found]); b = {"south": float(la.min()) - 1e-4, "north": float(la.max()) + 1e-4, "west": float(lo.min()) - 1e-4, "east": float(lo.max()) + 1e-4}
    Q = 65535; tb = b"".join(struct.pack("<HHBBBBBB", round((a - b["south"]) / (b["north"] - b["south"]) * Q), round((o - b["west"]) / (b["east"] - b["west"]) * Q), min(255, round(h * 4)), min(255, round(r * 10)), *map(int, c), 0) for _, a, o, h, r, c in found)
    hs = np.array([t[3] for t in found]); stats = {"trees": len(found), "evergreen": 0, "tree_height_m": {"median": round(float(np.median(hs)), 1), "p95": round(float(np.percentile(hs, 95)), 1)}, "buildings": 0}
    head = json.dumps({"format": 1, "stats": stats, "bounds": b, "q": Q, "trees": len(found), "buildings": 0, "tree_bytes": len(tb), "building_bytes": 0, "metres_per_degree": [110950.0, 111320.0 * math.cos(math.radians(40.713))],
        "tree_record": "u16 lat q, u16 lon q, u8 height/0.25 m, u8 crown radius/0.1 m, u8 r g b, u8 flags (1 evergreen)"}, separators=(",", ":"), sort_keys=True).encode(); head += b" " * (-len(head) % 4)
    data = b"SIMOBJ1\0" + struct.pack("<I", len(head)) + head + tb; sha = hashlib.sha256(data).hexdigest(); name = f"objects-{sha[:12]}.simobj.bin"; os.makedirs(out, exist_ok=True); open(os.path.join(out, name), "wb").write(data)
    entry = {"file": name, "sha256": sha, "bytes": len(data), "bounds": b, **stats}; json.dump({"objects": entry}, open(os.path.join(out, "citytrees.json"), "w"), indent=1); print(entry, "of", total, "to", round(found[-1][0]), "m")

def citycanopy(region, lidar, out, cell=20.0):
    """How much of each 20 m cell of the region trees cover and how tall they stand (SIMCAN1 as bake/wide.py writes it, format 1): the renderer grows
    its own trees by it where citytrees' single ones end. From the lidar as citytrees; where there is none (New Jersey) from the land cover's class."""
    import struct, zlib, cv2
    w = json.load(open(os.path.join(region, "world.json"))); R = Rasters(lidar); b = w["terrain"]; T = transformer(26918, 4269); mla, mlo = I.metres_per_degree(40.775)
    rows, cols = int((b["north"] - b["south"]) * mla / cell), int((b["east"] - b["west"]) * mlo / cell); dla, dlo = (b["north"] - b["south"]) / rows, (b["east"] - b["west"]) / cols
    n, t, hs = np.zeros(rows * cols), np.zeros(rows * cols), np.zeros(rows * cols); S, M = 2048, 32
    e, q = transformer(4269, 26918).transform([b["west"], b["east"], b["west"], b["east"]], [b["south"], b["south"], b["north"], b["north"]])
    for y0 in range(int(min(q)) // S * S, int(max(q)) + 1, S):
        for x0 in range(int(min(e)) // S * S, int(max(e)) + 1, S):
            box = (x0 - M, y0 - M, x0 + S + M, y0 + S + M)
            if not R.any(box): continue
            L = R.window(2.0, *box); have = np.isfinite(L["top"])
            if not have.any(): continue
            g, _ = fill_ground(L["gr"], 2.0); h = np.where(have, L["top"] - g, 0); z = np.where(have, L["top"], g); rough = cv2.blur(np.abs(z - cv2.blur(z, (3, 3))), (3, 3))
            through = blur(np.isfinite(L["gr"]).astype(np.float32), 1.6) > 0.3; leafy = (L["mult"] >= 2) & (h > 3) & (h < 32) & through & (rough > 0.4); leafy = cv2.morphologyEx(cv2.blur(leafy.astype(np.float32), (3, 3)).round().astype(np.uint8), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)) > 0
            s = (slice(M // 2, -M // 2),) * 2; X, V = np.meshgrid(x0 + 2 * np.arange(S // 2) + 1.0, y0 + 2 * np.arange(S // 2) + 1.0); lo, la = T.transform(X, V); i, j = ((la - b["south"]) / dla).astype(int), ((lo - b["west"]) / dlo).astype(int)
            ok = have[s] & (la >= b["south"]) & (lo >= b["west"]) & (i < rows) & (j < cols); k = (i * cols + j)[ok]; f = leafy[s][ok]
            n += np.bincount(k, minlength=rows * cols); t += np.bincount(k, weights=f, minlength=rows * cols); hs += np.bincount(k, weights=np.where(f, h[s][ok], 0), minlength=rows * cols)
    cover = np.where(n > 0, t / np.maximum(n, 1), 0); height = np.where(t > 0, 1.15 * hs / np.maximum(t, 1), 0)                                # a crown's top stands over its mean surface
    raw = open(os.path.join(region, w["landcover"]["file"]), "rb").read(); r, c = struct.unpack_from("<II", raw, 8); st = struct.unpack_from("<d", raw, 32)[0]; lc = np.frombuffer(zlib.decompress(raw[44:]), np.uint8).reshape(r, c)
    k = lc[np.clip(np.round((np.arange(rows) + 0.5) * dla / st).astype(int), 0, r - 1)[:, None], np.clip(np.round((np.arange(cols) + 0.5) * dlo / st).astype(int), 0, c - 1)[None]].ravel(); rnd = np.random.default_rng(3).random(rows * cols)
    for code, (cv, ch) in {21: (0.12, 9), 22: (0.10, 9), 23: (0.05, 8), 41: (0.72, 17), 42: (0.7, 21), 43: (0.72, 19), 90: (0.6, 13)}.items():      # web/lab/hero/data/region.js NLCD_TREES
        m = (n == 0) & (k == code); cover[m] = np.where(cv >= 0.5, cv + (rnd[m] - 0.5) * 0.3, np.where(rnd[m] < cv * 1.6, 0.6, 0)); height[m] = np.where(cover[m] > 0, ch * (0.8 + 0.4 * rnd[m]), 0)
    cq, hq = np.clip(np.round(cover * 7), 0, 7).astype(np.uint8), np.clip(np.round(height), 0, 63).astype(np.uint8); hq[cq == 0] = 0; z = zlib.compress(hq.tobytes() + (cq << 2).tobytes(), 9)
    head = json.dumps({"bounds": {x: b[x] for x in ("south", "west", "north", "east")}, "rows": rows, "cols": cols, "dlat": dla, "dlon": dlo, "cell_m": cell, "format": 1, "cover_calibration": None}, separators=(",", ":"), sort_keys=True).encode(); head += b" " * (-len(head) % 4)
    data = b"SIMCAN1\0" + struct.pack("<II", len(head), len(z)) + head + z; sha = hashlib.sha256(data).hexdigest(); name = f"canopy-{sha[:12]}.simgrid.bin"; open(os.path.join(out, name), "wb").write(data)
    entry = {"file": name, "sha256": sha, "bytes": len(data), "rows": rows, "cols": cols, "cell_m": cell, "mean_cover": round(float(cover[n > 0].mean()), 3)}; json.dump({"canopy": entry}, open(os.path.join(out, "citycanopy.json"), "w"), indent=1); print(entry)

# ---- the shore ------------------------------------------------------------------------------------------------------------------
def shore(region, lidar, nj, out, half_side=9000, cell=2.0):
    """The region's water polygons with the tidal shore about FOCUS taken from the lidar, piers and slips included (NHD's line cuts across them): land is
    a hard return over 0.9 m NAVD88 (mean higher high water at the Battery is 0.7 m: NOAA 8518750) that is no bridge deck; islands of less than 2,000 m2
    (boats and their wakes, dolphins) are water. West of the lidar the New Jersey photograph tells them apart: the river is
    green over red with little near infrared; where a shadow leaves it open the old line stands. Every body keeps its record; new water goes to the nearest body of the old map. Writes water-<sha12>.simvec.bin."""
    import cv2, struct, shapely
    from shapely.geometry import Polygon, MultiPolygon, box as Box
    from scipy.ndimage import distance_transform_edt
    from rasterio.features import rasterize
    from skimage.measure import find_contours
    from rasterio.transform import from_origin
    import surroundings as SU
    w = json.load(open(os.path.join(region, "world.json"))); path = os.path.join(region, w["water"]["file"]); head, la, lo = vectors(path); T, B = transformer(4269, 26918), transformer(26918, 4269); E, N = T.transform(lo, la)
    X0, Y0, S = int((FOCUS[0] - half_side) // 2 * 2), int((FOCUS[1] - half_side) // 2 * 2), int(2 * half_side / cell); R = Rasters(lidar); grid = from_origin(X0, Y0 + S * cell, cell, cell); frame = Box(X0, Y0, X0 + S * cell, Y0 + S * cell)
    polys = []
    for f in head["features"]:
        g = Polygon()
        for s, m in f["parts"]:
            if m >= 4: g = g.symmetric_difference(Polygon(np.c_[E[s:s + m], N[s:s + m]]).buffer(0))
        polys.append(g)
    tidal = [i for i, f in enumerate(head["features"]) if f["ftype"] in (312, 445, 493, 460) and polys[i].intersects(frame)]
    label = rasterize([(polys[i], i + 1) for i in tidal], (S, S), transform=grid, dtype=np.uint8 if len(polys) < 255 else np.uint16)[::-1]      # row 0 south
    land, wet, seen = [np.zeros((S, S), bool) for _ in range(3)]; deck = np.zeros((S, S), bool)
    for c in sorted(R.files, reverse=True):
        q = int(cell / c)
        for f, (a, b, wd, h) in R.files[c]:
            j0, i0 = math.ceil(a / q), math.ceil(b / q); w2, h2 = (a + wd) // q - j0, (b + h) // q - i0; r0, c0 = i0 - Y0 // 2, j0 - X0 // 2
            sl = (slice(max(0, -r0), min(h2, S - r0)), slice(max(0, -c0), min(w2, S - c0)))
            if w2 < 1 or h2 < 1 or sl[0].stop <= sl[0].start or sl[1].stop <= sl[1].start: continue
            with np.load(f) as z: U = (slice(i0 * q - b, (i0 + h2) * q - b), slice(j0 * q - a, (j0 + w2) * q - a)); t, d, v = z["top"][U], z["d"][U], z["w"][U]
            P = lambda m: m.reshape(h2, q, w2, q).any((1, 3))[sl]; D = (slice(sl[0].start + r0, sl[0].stop + r0), slice(sl[1].start + c0, sl[1].stop + c0))
            land[D] |= P((t > 0.9) & (d == 0)); deck[D] |= P(d > 0); wet[D] |= P(v > 0); seen[D] |= P(np.isfinite(t) | (v > 0))
    known = distance_transform_edt(~seen) < 40; new = ~land; near = distance_transform_edt(deck & ~land | ~known, return_distances=False, return_indices=True)      # under a deck, as beside it
    new = np.where(deck & ~land, new[tuple(near)], new); new = np.where(known, new, label > 0)
    if nj:
        for f, (a, b, wd, h) in Jersey(nj).files:                                  # 0.5 m cells to 2 m ones
            j0, i0 = math.ceil(a / 4), math.ceil(b / 4); w2, h2 = (a + wd) // 4 - j0, (b + h) // 4 - i0; r0, c0 = i0 - Y0 // 2, j0 - X0 // 2
            sl = (slice(max(0, -r0), min(h2, S - r0)), slice(max(0, -c0), min(w2, S - c0)))
            if sl[0].stop <= sl[0].start or sl[1].stop <= sl[1].start: continue
            with np.load(f) as z: v = (z["rgbn"][:, i0 * 4 - b:(i0 + h2) * 4 - b, j0 * 4 - a:(j0 + w2) * 4 - a].astype(np.float32) / 255) ** 2
            v = v.reshape(4, h2, 4, w2, 4).mean((2, 4))[(slice(None),) + sl]; D = (slice(sl[0].start + r0, sl[0].stop + r0), slice(sl[1].start + c0, sl[1].stop + c0)); have = v[0] > 0
            y = v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722; water = have & (y > 0.17) & (y < 0.5) & (v[3] < 0.30) & (v[1] > 1.12 * v[0]) & (v[1] > 1.15 * v[3]); dry = have & ~water & (y > 0.2)
            q = new[D]; k = ~known[D]; q[k & water] = True; q[k & dry] = False
    m = cv2.medianBlur(new.astype(np.uint8), 5); n, lab, st, _ = cv2.connectedComponentsWithStats(1 - m, connectivity=4); m[(st[:, cv2.CC_STAT_AREA] * cell * cell < 2000)[lab] & (m == 0)] = 1
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, connectivity=4); meets = np.zeros(n, bool); meets[np.unique(lab[(label > 0) & (m > 0)])] = True; big = st[:, cv2.CC_STAT_AREA] * cell * cell > 4000; m = m & (meets & big)[lab]
    to = label[tuple(distance_transform_edt(label == 0, return_distances=False, return_indices=True))]; lab = np.where(m > 0, to, 0).astype(np.uint8)
    got = {}
    for i in tidal:                                                                 # the line where the smoothed mask crosses a half: no pixel stairs
        r, c = np.nonzero(lab == i + 1)
        if not len(r): continue
        q = np.pad((lab[r.min():r.max() + 1, c.min():c.max() + 1] == i + 1).astype(np.float32), 2); g = Polygon()
        rings = [Polygon(np.c_[X0 + (c.min() - 2 + v[:, 1] + 0.5) * cell, Y0 + (r.min() - 2 + v[:, 0] + 0.5) * cell]).simplify(1.7) for v in find_contours(cv2.GaussianBlur(q, (0, 0), 1.0), 0.5) if len(v) > 8]
        rings = sorted((a.buffer(0) for a in rings if a.area > 250), key=lambda a: -a.area); solid, holes = [], []
        for a in rings: (holes if q[tuple(np.clip(np.array([(a.representative_point().y - Y0) / cell - 0.5 - r.min() + 2, (a.representative_point().x - X0) / cell - 0.5 - c.min() + 2]).round().astype(int), 0, np.array(q.shape) - 1))] < 0.5 else solid).append(a)
        got[i] = shapely.unary_union(solid).difference(shapely.unary_union(holes)) if solid else g
    feats = []; back = lambda x, y: B.transform(x, y)
    for i, f in enumerate(head["features"]):
        g = polys[i]
        if i in tidal:
            new = got.get(i, Polygon()); g = shapely.unary_union([g.difference(frame.buffer(-1)).buffer(0), new.buffer(0.01)]).buffer(0)
            if g.is_empty: continue
        rings = [r for p in (g.geoms if isinstance(g, MultiPolygon) else [g] if isinstance(g, Polygon) else []) for r in [p.exterior, *p.interiors] if Polygon(r).area > 250]
        if i not in tidal: feats.append({**{k: v for k, v in f.items() if k != "parts"}, "parts": [[(float(la[k]), float(lo[k])) for k in range(s, s + n)] for s, n in f["parts"]]}); continue
        p = shapely.maximum_inscribed_circle(g, tolerance=20).centroid if hasattr(shapely, "maximum_inscribed_circle") else g.representative_point(); a, o = back(p.x, p.y)[::-1]
        feats.append({**{k: v for k, v in f.items() if k != "parts"}, "area_m2": round(g.area), "inside": [round(a, 6), round(o, 6)], "parts": [[(y, x) for x, y in zip(*back(*np.array(r.coords).T))] for r in rings]})
    b = head["bounds"]; data = SU.encode_vectors("water", (b["south"], b["west"], b["north"], b["east"]), feats); sha = hashlib.sha256(data).hexdigest(); name = f"water-{sha[:12]}.simvec.bin"; open(os.path.join(out, name), "wb").write(data)
    entry = {**w["water"], "file": name, "sha256": sha, "bytes": len(data), "features": len(feats), "rings": sum(len(f["parts"]) for f in feats), "points": sum(len(p) for f in feats for p in f["parts"]), "estuary": {"a": [0.44, 0.36, 0.56], "bb": [0.15, 0.128, 0.09],    # Kd about 1.4/m, a Secchi depth of 1 m (New York City DEP Harbor Survey: 0.9 to 1.5 m)
             "source": "CHOSEN: silt's flat backscatter (Babin et al. 2003 slopes) at 15 to 25 mg/l over phytoplankton and dissolved matter"}, "shore": "within 9 km of One World Trade Center from the 2017 lidar and, in New Jersey, the 2025 photograph, 1.7 m tolerance (bake/nyc_ground.py shore)"}
    json.dump({"water": entry}, open(os.path.join(out, "cityshore.json"), "w"), indent=1); print({k: entry[k] for k in ("file", "bytes", "features", "rings", "points")}); return m

if __name__ == "__main__":
    if sys.argv[1] == "citysky": citysky(sys.argv[2].rstrip("/"), sys.argv[3], sys.argv[4])
    elif sys.argv[1] == "citytrees": citytrees(sys.argv[2].rstrip("/"), sys.argv[3], sys.argv[4])
    elif sys.argv[1] == "shore": shore(sys.argv[2].rstrip("/"), sys.argv[3], sys.argv[4], sys.argv[5])
    elif sys.argv[1] == "citycanopy": citycanopy(sys.argv[2].rstrip("/"), sys.argv[3], sys.argv[4])
    elif sys.argv[1] == "streetkind": streetkind(sys.argv[2].rstrip("/"), sys.argv[3], sys.argv[4])
    elif sys.argv[1] == "fetch": fetch(sys.argv[2], *map(float, sys.argv[3:4]))
    else: bake(*[p.rstrip("/") for p in sys.argv[2:6]], *map(int, sys.argv[6:8]))
