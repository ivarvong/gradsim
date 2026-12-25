"""New York's buildings as solids that look like the buildings: real outlines, every roof level with its bulkheads, plant and water tanks, setbacks, slanted roofs
and tapering crowns, from the 2017 lidar (city_points.py) and the 2013 footprints the older product carries (skyline.py). Replaces skyline.py's parts.

Steps, for each 1 km cell of the product (its buildings, seen in a window 300 m wider):
  1. Surface, ground (class 2, filled over 5 m blocks), height above ground; foliage by the share of returns from pulses with several returns.
  2. Buildings: raster cells standing over 2.5 m that are no foliage, given to the old outline they lie in or next to; what stands outside any is a new building when it
     is big enough (60 m2, 4 m wide). `new`: no old outline, or the surface differs from the old product's by more than 6 m on average.
  3. Pieces of the roof (city_geo.pieces), crowns (city_geo.crowns), masts; borders straightened together (city_geo.regularise); the stack of prisms (city_geo.stack).
  4. Where the lidar has nothing (New Jersey, the outer edge) the older product's parts stay as they are.
  5. Hand-made towers (nyc_towers.json) and bridges (nyc_bridges.json) replace what the lidar has inside their outlines.
  6. city_style.assign gives every building its record; SIMSKY2 files, one per ring (format: below, encode()).

SIMSKY2: "SIMSKY2\\0", u32 header bytes, header JSON { kind, ring, q: 0.05, height: {offset: -100, step: 0.1}, cells: [{lat, lon, first, parts, top}], parts, buildings },
`buildings` records of 24 bytes (city_style.pack), then the parts: u8 kind (0 body, 1 mast, 2 bridge deck, 3 bridge tower, 4 loft, 5 plant), u8 n, u8 flags (1 lidar, 2 NGA
height, 4 derived, 8 setback, 16 per-vertex tops, 32 no windows, 64 hand-made), u8 0, u32 building, u16 base, u16 top, n x (i16 east, i16 north) from the cell's south-west corner; a loft
then its n points at the top; flag 16 then n x u16 tops. Heights above the ellipsoid. Parts of a cell tallest first, and every part stands on one at least as tall.

Run: python3 bake/city.py units [--ring 0..3] [--jobs 3]; python3 bake/city.py encode <out dir>. Units are kept in INPUTS/city/ and only made again when --force."""
import argparse, collections, concurrent.futures as cf, glob, hashlib, json, math, os, pickle, shutil, struct, sys, time
import numpy as np, cv2, shapely
from shapely.geometry import Polygon
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import city_geo as geo, city_points as points  # noqa: E402

REGION = os.path.join(HERE, "..", "web", "world", "nyc")
OLD = os.environ.get("CITY_OLD", REGION)            # where the SIMSKY1 rings are
UNITS = os.path.join(points.INPUTS, "city")
FOCUS = (40.7130, -74.0132); RINGS = [3000, 8000, 15000, 1e9]; CELL_M = 1000.0; Q = .05; H_OFF, H_STEP = -100.0, .1
MARGIN = 300
# By distance from the focus (m): raster cell, smallest piece (m2), roofs closer in height than this are one (m), border tolerance (m), layer of curved roofs (m).
LEVELS = [(1700, .5, 6., 1.1, .8, 2.5), (3000, .5, 9., 1.3, .9, 2.5), (6000, 1.0, 22., 1.8, 1.3, 3.), (9000, 1.0, 55., 2.4, 1.6, 4.), (40000, 2.0, 90., 3.5, 2.6, 6.)]

M0LAT = 111132.954 - 559.822 * math.cos(2 * math.radians(FOCUS[0])); M0LON = 111412.84 * math.cos(math.radians(FOCUS[0]))
def metres(lat): return 111132.954 - 559.822 * math.cos(2 * math.radians(lat)), 111412.84 * math.cos(math.radians(lat))

_T = {}
def utm(lon, lat):
    from pyproj import Transformer
    if "f" not in _T: _T["f"] = Transformer.from_crs(4326, 26918, always_xy=True)
    return _T["f"].transform(lon, lat)
def lonlat(x, y):
    from pyproj import Transformer
    if "i" not in _T: _T["i"] = Transformer.from_crs(26918, 4326, always_xy=True)
    return _T["i"].transform(x, y)

# ---- the older product -------------------------------------------------------------------------------------------------------------------

class Old:
    """Every part of the SIMSKY1 rings as flat arrays (560,000 outlines as objects would take a gigabyte in every worker)."""
    def __init__(self, z):
        self.kind, self.flags, self.base, self.top, self.key, self.at, self.xy = (z[k] for k in ("kind", "flags", "base", "top", "key", "at", "xy"))
        a = self.at[:-1]; self.x0, self.y0 = np.minimum.reduceat(self.xy[:, 0], a), np.minimum.reduceat(self.xy[:, 1], a); self.x1, self.y1 = np.maximum.reduceat(self.xy[:, 0], a), np.maximum.reduceat(self.xy[:, 1], a)
    def ring(self, i): return self.xy[self.at[i]:self.at[i + 1]]
    def poly(self, i): return geo.fix(Polygon(self.ring(i)))
    def near(self, x0, y0, x1, y1): return np.flatnonzero((self.x1 > x0) & (self.x0 < x1) & (self.y1 > y0) & (self.y0 < y1))

_OLD = None
def old():
    global _OLD
    if _OLD is not None: return _OLD
    path = os.path.join(UNITS, "old.npz")
    if not os.path.exists(path):
        meta = []; xs = []; info = json.load(open(os.path.join(REGION, "world.json"))); s, w = info["terrain"]["south"], info["terrain"]["west"]
        for f in sorted(glob.glob(os.path.join(OLD, "skyline-*.simsky.bin"))):
            b = open(f, "rb").read()
            if b[:8] != b"SIMSKY1\0": continue
            n, = struct.unpack_from("<I", b, 8); h = json.loads(b[12:12 + n]); at = 12 + n
            for c in h["cells"]:
                key = (round((c["lat"] - s) * M0LAT / CELL_M), round((c["lon"] - w) * M0LON / CELL_M)); mla, mlo = metres(c["lat"]); xy = []
                for _ in range(c["parts"]):
                    kind, k, fl, _s, ba, to = struct.unpack_from("<BBBBHH", b, at); xy.append(np.frombuffer(b, "<i2", 2 * k, at + 8).reshape(k, 2) * .05); at += 8 + 4 * k; meta.append((kind, fl, ba * .1 - 100, to * .1 - 100, k, *key))
                if xy: p = np.concatenate(xy); xs.append(np.stack(utm(c["lon"] + p[:, 0] / mlo, c["lat"] + p[:, 1] / mla), 1))
        m = np.array(meta); os.makedirs(UNITS, exist_ok=True)
        np.savez(path[:-4] + "-tmp.npz", kind=m[:, 0].astype(np.uint8), flags=m[:, 1].astype(np.uint8), base=m[:, 2].astype(np.float32), top=m[:, 3].astype(np.float32), key=m[:, 5:7].astype(np.int32), at=np.concatenate([[0], np.cumsum(m[:, 4])]).astype(np.int64), xy=np.concatenate(xs))
        os.replace(path[:-4] + "-tmp.npz", path)
    _OLD = Old(np.load(path)); return _OLD

_TILE = None
def tile():
    global _TILE
    if _TILE is None:
        import surroundings
        t = json.load(open(os.path.join(REGION, "world.json")))["terrain"]; _TILE = surroundings.Tile(open(os.path.join(REGION, t["file"]), "rb").read())
    return _TILE

def bounds():
    t = json.load(open(os.path.join(REGION, "world.json")))["terrain"]; return t["south"], t["west"], t["north"], t["east"]

# ---- one cell of the product -------------------------------------------------------------------------------------------------------------

def fill_ground(gr, cell):
    """The ground everywhere: means of 5 m blocks, holes (buildings) filled from round about by widening averages, back to the raster."""
    k = int(round(5 / cell)); H, W = gr.shape; h, w = H // k, W // k; g = gr[:h * k, :w * k].reshape(h, k, w, k); ok = ~np.isnan(g); n = ok.sum((1, 3)); s = np.where(ok, g, 0).sum((1, 3))
    v = np.where(n > 0, s / np.maximum(n, 1), 0).astype(np.float32); a = (n > 0).astype(np.float32); out = v.copy(); have = a > 0
    for r in (1, 2, 4, 8, 16, 32):
        if have.all(): break
        den = cv2.GaussianBlur(a, (0, 0), r); num = cv2.GaussianBlur(v * a, (0, 0), r); f = ~have & (den > .02); out[f] = num[f] / den[f]; have |= f
    if have.any(): out[~have] = np.median(out[have])
    out = cv2.GaussianBlur(out, (0, 0), .8)
    return cv2.resize(out, (W, H), interpolation=cv2.INTER_LINEAR)

def nearest_fill(t):
    bad = np.isnan(t)
    if not bad.any(): return t
    if bad.all(): return np.zeros_like(t)
    from scipy import ndimage as nd
    i = nd.distance_transform_edt(bad, return_distances=False, return_indices=True); return t[tuple(i)]

def raster_ids(shape, x0, y0, cell, polys, ids):
    lab = np.zeros(shape, np.int32)
    for g, i in zip(polys, ids):
        for p in (g.geoms if hasattr(g, "geoms") else [g]):
            if p.geom_type != "Polygon" or p.is_empty: continue
            q = np.round(((np.asarray(p.exterior.coords) - (x0, y0)) / cell - .5) * 256).astype(np.int32); cv2.fillPoly(lab, [q.reshape(-1, 1, 2)], int(i), lineType=cv2.LINE_8, shift=8)
    return lab

def disk(r): y, x = np.mgrid[-r:r + 1, -r:r + 1]; return (x * x + y * y <= (r + .3) ** 2).astype(np.uint8)

def unit(key, force=False, debug=None):
    """Make one cell's buildings. Returns {"key", "level", "buildings": [...], "kept": [indices of old parts that stay]}."""
    path = os.path.join(UNITS, f"u-{key[0]}-{key[1]}.pickle")
    if os.path.exists(path) and not force and debug is None: return pickle.load(open(path, "rb"))
    cv2.setNumThreads(1); s, w, n, e = bounds(); lat0, lon0 = s + key[0] * CELL_M / M0LAT, w + key[1] * CELL_M / M0LON; cla, clo = lat0 + 500 / M0LAT, lon0 + 500 / M0LON
    d = math.hypot((cla - FOCUS[0]) * M0LAT, (clo - FOCUS[1]) * M0LON); lv = next(k for k, l in enumerate(LEVELS) if d < l[0]); _, cell, amin, join, tol, layer = LEVELS[lv]
    # The product's cells are squares in latitude and longitude: their place in UTM, a box round it.
    cx, cy = utm(np.array([lon0, lon0 + 1000 / M0LON, lon0, lon0 + 1000 / M0LON]), np.array([lat0, lat0, lat0 + 1000 / M0LAT, lat0 + 1000 / M0LAT]))
    x0, y0 = math.floor((cx.min() - MARGIN) / 10) * 10, math.floor((cy.min() - MARGIN) / 10) * 10; x1, y1 = math.ceil((cx.max() + MARGIN) / 10) * 10, math.ceil((cy.max() + MARGIN) / 10) * 10
    O = old(); near = O.near(x0, y0, x1, y1).tolist(); mine = [i for i in near if tuple(O.key[i]) == tuple(key)]; G = {i: O.poly(i) for i in near if O.kind[i] == 0}
    M = points.surface(cell, x0, y0, x1, y1)
    if M is not None and np.isfinite(M["top"]).mean() < .02: M = None
    out = dict(key=key, level=lv, cell=cell, buildings=[], kept=[])
    if M is None:
        out["kept"] = mine; return save(path, out, debug)
    raw = M["top"]; H, W = raw.shape; have = np.isfinite(raw); T = nearest_fill(raw); g = fill_ground(M["gr"], cell); zm = cv2.medianBlur(T, 3); hag = zm - g
    void = cv2.erode((~have).astype(np.uint8), disk(int(round(5 / cell)))) > 0; void = cv2.dilate(void.astype(np.uint8), disk(int(round(5 / cell)))) > 0; hag[void] = 0        # wide gaps (still water, the edge of the survey) hold no roof
    # Foliage: most pulses there came back more than once.
    k = 5 if cell < .9 else 3; mu = cv2.blur(M["mult"].astype(np.float32), (k, k)) / np.maximum(cv2.blur(M["n"].astype(np.float32), (k, k)), .2); leaf = mu > .5
    rough = cv2.blur(np.abs(T - zm), (k, k)); leaf |= (mu > .38) & (rough > .35)
    # The old outlines, the big ones first so that a small one inside shows.
    base = [i for i in near if O.kind[i] == 0 and not O.flags[i] & 8]; base.sort(key=lambda i: -G[i].area); fp = raster_ids((H, W), x0, y0, cell, [G[i] for i in base], range(1, len(base) + 1))
    geoid = tile().geoid(cla, clo); oldtop = np.full((H, W), -1e3, np.float32)
    for i in sorted((i for i in near if O.kind[i] == 0), key=lambda i: O.top[i]):
        q = np.round(((O.ring(i) - (x0, y0)) / cell - .5) * 256).astype(np.int32); cv2.fillPoly(oldtop, [q.reshape(-1, 1, 2)], float(O.top[i] - geoid), shift=8)
    deck = cv2.morphologyEx((M["d"] > 0).astype(np.uint8), cv2.MORPH_CLOSE, disk(int(2 / cell))) > 0
    # Leaves over a roof are rare, plant that answers like leaves is not: inside an outline, well in, foliage needs to be rough and near certain.
    inner = cv2.erode((fp > 0).astype(np.uint8), disk(max(1, int(round(2 / cell))))) > 0
    veg = np.where(inner, (mu > .72) & (rough > .5) & (hag < 25), leaf & (hag < 34))        # nothing that grows here is taller
    veg = cv2.morphologyEx(veg.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    # A tower's own wall returns look like leaves along its edge: foliage thinner than 3 m beside a roof is wall.
    core = cv2.morphologyEx(veg.astype(np.uint8), cv2.MORPH_OPEN, disk(max(1, int(round(1.5 / cell))))) > 0; veg = cv2.dilate(core.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    wide = cv2.dilate(deck.astype(np.uint8), disk(max(1, int(round(1.5 / cell))))) > 0          # its parapets and the cars along them
    up = (hag > 2.5) & ~veg & ~deck & ~(wide & (hag < 12)); up = cv2.morphologyEx(up.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    up = cv2.morphologyEx(up.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0; up &= ~core
    from scipy import ndimage as nd
    dist, (ii, jj) = nd.distance_transform_edt(fp == 0, return_indices=True); own = np.where(up & (dist * cell <= 2.2), fp[ii, jj], 0).astype(np.int32)
    rest = (up & (own == 0)).astype(np.uint8); solid = cv2.morphologyEx(rest, cv2.MORPH_OPEN, disk(int(round(2 / cell)))); nn, comp, st, _ = cv2.connectedComponentsWithStats(rest, connectivity=4)
    keepn = np.bincount(comp[solid > 0], minlength=nn) * cell * cell; nid = len(base) + 1; newids = np.zeros(nn, np.int32)
    wet = cv2.blur((M["w"] > 0).astype(np.float32), (41, 41))
    for q in range(1, nn):
        x, y, ww, hh, a = st[q]; sl = (slice(y, y + hh), slice(x, x + ww))
        if keepn[q] < 40 or a * cell * cell < 60:
            # crumbs along an outline (a bay, a canopy) go with it
            if a * cell * cell >= 6:
                c = comp[sl] == q; t = fp[ii[sl][c], jj[sl][c]]; dd = dist[sl][c].min() * cell
                if dd <= 2.8 and (dist[sl][c].max() * cell) < 9: own[sl][c] = np.bincount(t).argmax()
            continue
        c = comp[sl] == q
        if np.median(hag[sl][c]) < (6 if a * cell * cell < 250 else 3.2) or wet[sl][c].mean() > .3: continue      # sheds over pavements, lorries, boats
        newids[q] = nid; nid += 1
    own = np.where(newids[comp] > 0, newids[comp], own); nold = len(base)
    # The old outlines are whole blocks where buildings touch: cut them into buildings.
    split = np.zeros_like(own); nid = 1; src = [0]
    for b, bx in enumerate(nd.find_objects(own), 1):
        if bx is None: continue
        sl = tuple(slice(max(0, t.start - 2), t.stop + 2) for t in bx); m = own[sl] == b; A = m.sum() * cell * cell
        if A < (12 if b <= nold else 60): continue
        t = geo.houses(zm[sl], m, float(np.percentile(g[sl][m], 5)), cell, 20. if cell < 1.5 else 60.) if A > 120 else m.astype(np.int32); k = int(t.max()); split[sl] = np.where(t > 0, t + nid - 1, split[sl]); nid += k; src += [b] * k
    own = split
    # Party walls: a lower building runs one cell on into the taller neighbour, so that no slit opens between two outlines straightened apart.
    boxes = nd.find_objects(own)
    if debug is not None: debug.update(T=T, zm=zm, hag=hag, g=g, own=own, fp=fp, veg=veg, x0=x0, y0=y0, cell=cell, M=M, deck=deck, oldtop=oldtop, nold=nold, base=base, boxes=boxes, amin=amin, join=join, tol=tol, layer=layer, raw=raw, G=G)
    # what stands within 10 m, thin things apart: a mast rises over it, a hoist or a tower's own wall seen from the roof beside it does not
    high = cv2.dilate(cv2.morphologyEx(T, cv2.MORPH_OPEN, np.ones((int(3 / cell),) * 2, np.uint8)), disk(int(round(10 / cell))))
    import zlib; ids = np.zeros((H, W), np.uint16)
    for b, bx in enumerate(boxes, 1):
        if bx is None: continue
        i0, i1, j0, j1 = max(0, bx[0].start - 3), min(H, bx[0].stop + 3), max(0, bx[1].start - 3), min(W, bx[1].stop + 3); sl = (slice(i0, i1), slice(j0, j1)); m = own[sl] == b; A = m.sum() * cell * cell
        if A < 12: continue
        yy, xx = np.nonzero(m); mx, my = x0 + (j0 + xx.mean() + .5) * cell, y0 + (i0 + yy.mean() + .5) * cell; lo, la = lonlat(mx, my)
        # Two windows cut a block a little differently, so a middle near the cells' border could fall outside both: 8 m more are made here, and encode() keeps one of two.
        if max(abs((la - s) * M0LAT / CELL_M - key[0] - .5), abs((lo - w) * M0LON / CELL_M - key[1] - .5)) * CELL_M > 508: continue
        r = building(sl, b, m, zm, T, high, g, own, hag, cell, x0, y0, amin, join, tol, layer)
        if r is None: continue
        ot = oldtop[sl][m]; r["new"] = bool(src[b] > nold or (ot < -500).mean() > .5 or np.median(zm[sl][m]) - np.median(ot) > max(12, .35 * r["height"])); r["lat"], r["lon"] = la, lo
        v = M["it"][sl][m & have[sl]]; r["roof_refl"] = float(np.median(v)) if v.size else None
        out["buildings"].append(r); ids[sl][m] = len(out["buildings"])
    out["ids"] = (x0, y0, cell, (H, W), zlib.compress(ids.tobytes(), 3))       # which cell is which building: city_walls.py measures their walls
    out["decks"] = decks(key, deck, T, g, cell, x0, y0, s, w)
    # Old outlines where the lidar saw nothing at all (beyond its edge) keep their old parts; so do bridges, until bridges come by hand.
    seen = cv2.blur(have.astype(np.float32), (int(20 / cell) | 1,) * 2)
    for i in mine:
        c = O.ring(i).mean(0); a, q = int((c[1] - y0) / cell), int((c[0] - x0) / cell)
        if O.kind[i] == 2 and 0 <= a < H and 0 <= q < W and wide[a, q]: continue          # the 2017 deck is better
        if O.kind[i] >= 2: out["kept"].append(i); continue
        if 0 <= a < H and 0 <= q < W and seen[a, q] > .25: continue
        out["kept"].append(i)
    return save(path, out, debug)

def decks(key, deck, T, g, cell, x0, y0, s, w):
    """Bridges, viaducts and elevated roads as the lidar's own class 17 shows them, over land and water: pieces of 30 m, whose corners take the height of the deck there
    (the lower part of what stands on 4 m of it, so that lorries do not count) and so meet without a step."""
    out = []; H, W = deck.shape; m = cv2.morphologyEx(deck.astype(np.uint8), cv2.MORPH_OPEN, disk(max(1, int(round(1.5 / cell))))); n, comp, st, _ = cv2.connectedComponentsWithStats(m, connectivity=8); big = np.zeros(n, bool); big[1:] = st[1:, 4] * cell * cell > 250; m = big[comp]
    if not m.any(): return out
    k = int(round(4 / cell)); h, ww = H // k, W // k; b = np.where(m, T, np.nan)[:h * k, :ww * k].reshape(h, k, ww, k).transpose(0, 2, 1, 3).reshape(h, ww, k * k); has = np.isfinite(b).sum(2) >= 3
    v = np.zeros((h, ww), np.float32); v[has] = np.nanpercentile(b[has], 30, axis=1); a = has.astype(np.float32); num, den = cv2.GaussianBlur(v * a, (0, 0), 1.2), cv2.GaussianBlur(a, (0, 0), 1.2)
    from scipy import ndimage as nd
    z = num / np.maximum(den, 1e-6); z = z[tuple(nd.distance_transform_edt(den < .02, return_distances=False, return_indices=True))] if (den < .02).any() else z
    at = lambda r: nd.map_coordinates(z, [(r[:, 1] - y0) / (k * cell) - .5, (r[:, 0] - x0) / (k * cell) - .5], order=1, mode="nearest")
    yy, xx = np.nonzero(m); lab = np.zeros((H, W), np.int32); lab[yy, xx] = (np.floor((y0 + yy * cell) / 30).astype(int) - int(y0 // 30)) * 100 + (np.floor((x0 + xx * cell) / 30).astype(int) - int(x0 // 30)) + 1
    polys, _ = geo.regularise(lab, cell, x0, y0, 1.0 if cell < 1.5 else 2.0)
    for p in polys.values():
        for r in geo.rings_of(p, 30., 15.):
            c = r.representative_point(); lo, la = lonlat(c.x, c.y)
            if (math.floor((la - s) * M0LAT / CELL_M), math.floor((lo - w) * M0LON / CELL_M)) != tuple(key): continue
            r = np.asarray(shapely.geometry.polygon.orient(geo.tidy(r, .3)).exterior.coords)[:-1]
            if len(r) > 60 or len(r) < 3: continue
            t = at(r); low = float(g[min(H - 1, max(0, int((c.y - y0) / cell))), min(W - 1, max(0, int((c.x - x0) / cell)))])
            if t.max() - low < 2: continue
            out.append(dict(kind=2, flags=1 | 16 | 32, base=float(t.min()) - 1.8 if t.min() - low > 5 else low - 1., top=float(t.max()), ring=r, tops=t))
    return out

def save(path, out, debug):
    if debug is None:
        os.makedirs(UNITS, exist_ok=True); pickle.dump(out, open(path + ".tmp", "wb")); os.replace(path + ".tmp", path)
    return out

def octagon(c, r): return Polygon([(c[0] + r * math.cos((k + .5) * math.pi / 4), c[1] + r * math.sin((k + .5) * math.pi / 4)) for k in range(8)])

def building(sl, b, m, zm, T, high, g, own, hag, cell, x0, y0, amin, join, tol, layer):
    """One building: {"height", "area", "outline", "parts": [{kind, flags, base, top, ring, ring2?, tops?}]} in UTM and NAVD88."""
    z = zm[sl]; i0, j0 = sl[0].start, sl[1].start; X0, Y0 = x0 + j0 * cell, y0 + i0 * cell
    # one cell under a taller neighbour
    o = own[sl]; ring = (cv2.dilate(m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & ~m & (o > 0)
    if ring.any():
        zlow = cv2.erode(np.where(m, z, 1e4).astype(np.float32), np.ones((3, 3), np.uint8)); add = ring & (z > zlow + 1.5)
        if add.any(): z = np.where(add, zlow, z); m = m | add
    ground = float(np.percentile(g[sl][m], 3)); top = float(np.percentile(z[m], 99))
    # The outline alone first: its direction is the building's.
    P0, ang = geo.regularise(m.astype(np.int32), cell, X0, Y0, tol)
    fixed, lofts = (None, [])
    if top - ground > 9: fixed, lofts = geo.crowns(z, m, cell, ang, step=1.5 if cell < .9 else 2.0 if cell < 1.5 else 3.0, amin=25 if cell < .9 else 45)
    lab, info = geo.pieces(z, m, cell, amin, join, slants=cell < 1.5, fixed=fixed, layer=layer)
    if not info: return None
    for l, d in info.items():
        if d["plane"] is not None:      # a slanted roof stands from its low edge up
            i, j = np.nonzero(lab == l); v = d["plane"][0] * j + d["plane"][1] * i + d["plane"][2]; lo_, hi_ = np.percentile(v, (1, 99))
            if hi_ - lo_ < 1.2: d["plane"] = None; d["h"] = float(np.median(v))
            else: d["low"], d["high"] = float(lo_), float(hi_); d["h"] = d["low"]
        d["h"] = max(d["h"], ground + 2.2)
    polys, ang = geo.regularise(lab, cell, X0, Y0, tol, ang)
    polys = {l: p for l, p in polys.items() if p.area > .25}; info = {l: info[l] for l in polys}
    if not polys: return None
    adj = {l: set() for l in polys}
    for (a, c), k in geo._borders(lab).items():
        if a in adj and c in adj and k >= 2: adj[a].add(c); adj[c].add(a)
    comps = []; todo = set(polys)
    while todo:
        a = todo.pop(); cc = [a]; st = [a]
        while st:
            for q in adj[st.pop()]:
                if q in todo: todo.discard(q); cc.append(q); st.append(q)
        comps.append(cc)
    parts = []; L = {f["label"]: f for f in lofts}; height = 0; outline = []
    def emit(poly, base, top_, kind, flags, tops=None, hole=6.0, small=3.0):
        for r in geo.rings_of(poly, hole, small, ang):
            r = geo.tidy(r); c = np.asarray(shapely.geometry.polygon.orient(r).exterior.coords)[:-1]
            if len(c) > 200: c = np.asarray(shapely.simplify(r, 1.5).exterior.coords)[:-1]
            if len(c) < 3: continue
            p = dict(kind=kind, flags=flags, base=base, top=top_, ring=c)
            if tops: v = tops(c); p["flags"] |= 16; p["tops"] = v; p["top"] = float(v.max())
            parts.append(p)
    for cc in comps:
        S = geo.stack({l: polys[l] for l in cc}, info, adj, ground - 1.0)
        for p in S:
            f = 1 | (8 if p["level"] else 0); outline.append(p["poly"]) if p["level"] == 0 else None
            sl_ = [l for l in p["labels"] if info[l]["plane"] is not None and info[l]["h"] <= p["top"] + .25]
            q = p["single"]; h = p["top"] - (p["parent"]["top"] if p["parent"] else ground); height = max(height, p["top"] - ground)
            if q is not None and sl_: emit(p["poly"], p["base"], p["top"], 0, f, tops=_plane(info[q], X0, Y0, cell)); height = max(height, info[q]["high"] - ground); continue
            plant = p["leaf"] and p["level"] > 0 and h <= 9.5 and p["poly"].area < 260 and (p["parent"]["poly"].area > 2.2 * p["poly"].area) and not (q and info[q]["fixed"])
            if plant:
                a = p["poly"]; c = a.centroid
                if 7 < a.area < 60:
                    xy = np.asarray(a.convex_hull.exterior.coords) - (c.x, c.y); rr = np.hypot(xy[:, 0], xy[:, 1]); i, j = np.nonzero(lab == (q or -1))
                    if len(i) * cell * cell > 6:
                        aa = len(i) * cell * cell; rc = np.hypot(i - i.mean(), j - j.mean()).max() * cell + .5 * cell; u = (j * math.cos(ang) + i * math.sin(ang)) * cell; v = (-j * math.sin(ang) + i * math.cos(ang)) * cell
                        if aa > .76 * math.pi * rc * rc and aa < .87 * (np.ptp(u) + cell) * (np.ptp(v) + cell) and rc < 4.5: a = octagon((c.x, c.y), math.sqrt(aa / 2.83))
                emit(a, p["base"], p["top"], 5, f | 32)
            else: emit(p["poly"], p["base"], p["top"], 0, f)
            for l in sl_: emit(polys[l], p["top"] - .5, p["top"], 0, 1 | 8, tops=_plane(info[l], X0, Y0, cell))
            if q and info[q]["fixed"] in L:
                t = loft(polys[q], L[info[q]["fixed"]], cell, X0, Y0, float(np.nanmax(np.where(m & (lab == q), T[sl], -1e9))), ang); parts.extend(t)
                if t: height = max(height, t[-1]["top"] - ground)
    if top - ground > 45: parts += masts(sl, lab, info, T, cell, X0, Y0, ground, high, {f["label"]: geo.crown_surface(f, lab.shape, ang) for f in lofts})
    if not parts: return None
    o = shapely.union_all(outline)
    return dict(height=height, area=float(o.area), ground=ground, outline=o, ang=ang, parts=parts)

def _plane(d, X0, Y0, cell):
    a, b, c = d["plane"]; return lambda r: np.clip(a * ((r[:, 0] - X0) / cell - .5) + b * ((r[:, 1] - Y0) / cell - .5) + c, d["low"] - .8, d["high"] + .8)

def loft(poly, f, cell, X0, Y0, tip, ang):
    """A crown's frusta: the foot's outline carried up, its extents along the building's axes following the measured ones."""
    if poly.geom_type != "Polygon": poly = max(poly.geoms, key=lambda p: p.area)
    p = Polygon(poly.exterior)
    if p.area < .8 * p.convex_hull.area or len(p.exterior.coords) > 14: p = p.convex_hull
    p = shapely.simplify(p, .5); r = np.asarray(shapely.geometry.polygon.orient(p).exterior.coords)[:-1]
    if len(r) > 24: r = np.asarray(shapely.geometry.polygon.orient(shapely.simplify(p, 1.2)).exterior.coords)[:-1]
    Lv = np.array(f["levels"], float); ca, sa = math.cos(ang), math.sin(ang); U = r[:, 0] * ca + r[:, 1] * sa; V = -r[:, 0] * sa + r[:, 1] * ca
    cu, cv, eu, ev = (U.min() + U.max()) / 2, (V.min() + V.max()) / 2, np.ptp(U), np.ptp(V)
    h = Lv[:, 0]; gx, gy = X0 + Lv[:, 1] * cell, Y0 + Lv[:, 2] * cell; lu, lv = gx * ca + gy * sa, -gx * sa + gy * ca; a, b = Lv[:, 3] * cell, Lv[:, 4] * cell
    # a set of cells reads half a cell wide of the slope on every side
    k = h.argsort(); h, lu, lv, a, b = h[k], lu[k], lv[k], np.minimum.accumulate(a[k]), np.minimum.accumulate(b[k])
    a = np.maximum(a / a[0], .2 / eu); b = np.maximum(b / b[0], .2 / ev)
    if tip > h[-1] + .1:
        thin = a[-1] * eu < 4 and b[-1] * ev < 4
        h = np.append(h, tip); lu = np.append(lu, lu[-1]); lv = np.append(lv, lv[-1]); a = np.append(a, min(a[-1], .3 / eu) if thin else a[-1]); b = np.append(b, min(b[-1], .3 / ev) if thin else b[-1])
    lu, lv = lu - lu[0] + cu, lv - lv[0] + cv
    # few frusta: keep the levels where the outline's fall bends
    A = np.stack([a * eu, b * ev, lu, lv], 1); keep = [0, len(h) - 1]; st = [(0, len(h) - 1)]
    while st:
        i, j = st.pop()
        if j <= i + 1: continue
        t = ((h[i:j + 1] - h[i]) / max(h[j] - h[i], 1e-6))[:, None]; dd = np.abs(A[i:j + 1] - (A[i] * (1 - t) + A[j] * t)).max(1); q = int(dd.argmax())
        if dd[q] > .9: keep.append(i + q); st += [(i, i + q), (i + q, j)]
    keep = sorted(set(keep)); out = []
    ringat = lambda k: np.stack([(lu[k] + (U - cu) * a[k]) * ca - (lv[k] + (V - cv) * b[k]) * sa, (lu[k] + (U - cu) * a[k]) * sa + (lv[k] + (V - cv) * b[k]) * ca], 1)
    for i, j in zip(keep[:-1], keep[1:]):
        if h[j] - h[i] < .15: continue
        out.append(dict(kind=4, flags=1 | 8 | 32, base=float(h[i]), top=float(h[j]), ring=ringat(i), ring2=ringat(j)))
    return out

def masts(sl, lab, info, T, cell, X0, Y0, ground, high, crowns):
    """Thin things 7 m or more over every roof within 2 m of them: a square of about their own width, to the highest return."""
    hs = np.full(max(int(lab.max()), max(info)) + 1, ground, np.float32)
    for l, d in info.items(): hs[l] = d.get("high", d["h"])
    hs[0] = -1e3; roof = hs[lab]; z = np.where(lab > 0, T[sl], -1e3).astype(np.float32); top = float(roof.max())
    for l, d in info.items():
        if d["fixed"] in crowns: roof = np.where(lab == l, crowns[d["fixed"]], roof); top = max(top, float(z[lab == l].max()))
    roof = cv2.dilate(roof.astype(np.float32), disk(max(1, int(round(2 / cell))))); up = z > roof + 7; out = []
    n, comp, st, _ = cv2.connectedComponentsWithStats(up.astype(np.uint8), connectivity=8)
    for q in range(1, n):
        a = st[q, 4] * cell * cell
        if a > 50 or st[q, 4] < 2: continue
        i, j = np.nonzero(comp == q); v = z[i, j]; k = int(v.argmax()); h = float(v[k])
        foot = float(roof[i[k], j[k]]); near = float(high[sl][i[k], j[k]])
        if h < near + 4 and not (foot - ground > .6 * (top - ground) and top > near - 1 and a >= 2.5): continue           # a hoist or a crane's rope beside a tower; a turret by its own tower's crown is one
        x, y = X0 + (j[k] + .5) * cell, Y0 + (i[k] + .5) * cell; w = min(1.6, max(.5, .35 * math.sqrt(a)))
        under = float(hs[lab[i[k], j[k]]])
        q = np.array([(x - w, y - w), (x + w, y - w), (x + w, y + w), (x - w, y + w)])
        if a >= 4 and h - foot < 25: c = (X0 + (j.mean() + .5) * cell, Y0 + (i.mean() + .5) * cell); q = np.asarray(octagon(c, min(2.4, math.sqrt(a / 2.83))).exterior.coords)[:-1]; out.append(dict(kind=4, flags=1 | 8 | 32, base=min(foot, under) - .5, top=h, ring=q, ring2=np.asarray(octagon(c, .25).exterior.coords)[:-1]))      # a turret
        else: out.append(dict(kind=1, flags=1 | 8 | 32, base=min(foot, under) - .5, top=h, ring=q))
    return sorted(out, key=lambda p: -p["top"])[:6]

# ---- all of them -------------------------------------------------------------------------------------------------------------------------

def keys_of(ring=None):
    """The product's cells that hold anything, nearest first: [(ring, distance, key)]."""
    s, w, n, e = bounds(); q = []
    for k in map(tuple, np.unique(old().key, axis=0).tolist()):
        cla, clo = s + (k[0] + .5) * CELL_M / M0LAT, w + (k[1] + .5) * CELL_M / M0LON; d = math.hypot((cla - FOCUS[0]) * M0LAT, (clo - FOCUS[1]) * M0LON); q.append((next(i for i, l in enumerate(RINGS) if d < l), d, k))
    return sorted(t for t in q if ring is None or t[0] in ring)

def _job(a):
    t = time.time()
    try: u = unit(*a); return a[0], len(u["buildings"]), sum(len(b["parts"]) for b in u["buildings"]), len(u["kept"]), time.time() - t
    except Exception as e:
        import traceback; return a[0], -1, traceback.format_exc()[-600:], 0, time.time() - t

def units(ring, jobs, force, limit=None):
    q = keys_of(ring); q = [t for t in q if limit is None or t[1] < limit]; old(); t0 = time.time()
    with cf.ProcessPoolExecutor(jobs) as p:
        for i, r in enumerate(p.map(_job, [(k, force) for _, _, k in q])):
            if r[1] < 0 or i % 10 == 0 or r[4] > 60: print(i + 1, len(q), r, round(time.time() - t0), flush=True)
    print("units done", len(q), round(time.time() - t0), flush=True)

# ---- the product -------------------------------------------------------------------------------------------------------------------------

# Bridges and viaducts: concrete and asphalt (CHOSEN).
DECK = dict(pattern=0, floor=4, bay=4, win=0, winh=0, use=3, wall=(142, 138, 130), glass=(60, 60, 60), roof=(96, 95, 94), gloss=0, crown=(142, 138, 130), crown_light=0, crown_colour=(255, 236, 200), seed=0)

def _q(z): return max(0, min(65535, int(round((z - H_OFF) / H_STEP))))

def clean(p, r):
    """An outline that touches or crosses itself once its points lie on the product's 5 cm grid, as outlines that do not. [(part, ring)]."""
    g = Polygon(r)
    if g.is_valid: return [(p, r)]
    out = []; g = geo.fix(g)
    for h in (g.geoms if hasattr(g, "geoms") else [g]):
        if h.is_empty or h.area < 400: continue         # a square metre
        for t in geo.rings_of(h, hole_min=2400, amin=400):
            c = np.round(np.asarray(t.exterior.coords)[:-1]).astype(np.int64)
            if not Polygon(c).is_valid: c = np.round(np.asarray(shapely.simplify(t, 6).exterior.coords)[:-1]).astype(np.int64)
            q = dict(p)
            if p.get("tops") is not None: q["tops"] = p["tops"][np.argmin(((c[:, None] - r[None]) ** 2).sum(2), 1)]
            out.append((q, c))
    return out

def pack_part(p, r, r2, geoid, index):
    """One part's bytes and its sort key, or None when nothing of it is left at the product's 5 cm. r, r2: its outlines in the product's units."""
    tops = p.get("tops")
    if r2 is None:
        k = np.empty(len(r), bool); k[1:] = (r[1:] != r[:-1]).any(1); k[0] = (r[0] != r[-1]).any(); r = r[k]; tops = tops[k] if tops is not None else None
    n = len(r)
    if n < 3 or n > 255 or np.abs(r).max() > 32767 or r2 is not None and np.abs(r2).max() > 32767: return None
    x, y = r[:, 0], r[:, 1]; a = int(x[:-1] @ y[1:] - x[1:] @ y[:-1] + x[-1] * y[0] - x[0] * y[-1])
    if a == 0: return None
    if a < 0: r = r[::-1]; r2 = None if r2 is None else r2[::-1]; tops = None if tops is None else tops[::-1]
    b, t = _q(p["base"] + geoid), _q(p["top"] + geoid)
    if t <= b: return None
    out = struct.pack("<BBBBIHH", p["kind"], n, p["flags"], 0, index, b, t) + r.astype("<i2").tobytes()
    if r2 is not None: out += r2.astype("<i2").tobytes()
    if tops is not None: out += np.array([max(b, min(t, _q(v + geoid))) for v in tops], "<u2").tobytes()
    return t - b, out

_TB = None; _TWICE = set()
COLOURS = {(a, b): c for a, b, *c in json.load(open(os.path.join(HERE, "nyc_colours.json")))} if os.path.exists(os.path.join(HERE, "nyc_colours.json")) else {}
def styled(b, ref, t=None):
    """A lidar building's record; its colours are the ones measured on a photograph where there are any (city_colours.py)."""
    import city_style
    o = city_style.assign(dict(lat=b["lat"], lon=b["lon"], height=b["height"], area=b["area"], new=b["new"], wall_refl=ref[0], wall_dens=ref[1], roof_refl=b["roof_refl"], floors_hint=None, name=t and t["name"], table=t))
    c = None if t else COLOURS.get((round(b["lat"], 5), round(b["lon"], 5)))
    if c: o["wall"], o["glass"] = tuple(c[:3]), tuple(c[3:])
    return o
def product_cell(key):
    """One cell of the product: (key, records, parts [(height, bytes)] tallest first with building numbers from 0, stats, highest top)."""
    global _TB
    import city_style
    if _TB is None: _TB = tables(), wall_file()
    (TW, BR), walls = _TB; s, w, _, _ = bounds(); O = old(); stats = collections.Counter(); lat0, lon0 = s + key[0] * CELL_M / M0LAT, w + key[1] * CELL_M / M0LON; path = os.path.join(UNITS, f"u-{key[0]}-{key[1]}.pickle")
    U = pickle.load(open(path, "rb")) if os.path.exists(path) else dict(buildings=[], kept=np.flatnonzero((O.key == key).all(1)).tolist())
    mid = shapely.Point(*utm(lon0 + 500 / M0LON, lat0 + 500 / M0LAT)); towers, bridges = ([t for t in T if t["zone"].distance(mid) < 1100] for T in (TW, BR)); geoid = tile().geoid(lat0 + 500 / M0LAT, lon0 + 500 / M0LON); jobs = []; records = []; parts = []; cla, clo = lat0 + 500 / M0LAT, lon0 + 500 / M0LON; far = math.hypot((cla - FOCUS[0]) * M0LAT, (clo - FOCUS[1]) * M0LON) >= RINGS[2]
    def add(record, ps, g):
        if not ps: return False
        jobs.append((record, ps, g)); stats["buildings"] += 1
        for p in ps: stats[{0: "bodies", 1: "masts", 2: "decks", 3: "decks", 4: "lofts", 5: "plant"}[p["kind"]]] += 1; stats["slanted"] += "tops" in p; stats["points"] += len(p["ring"])
        return True
    for n, b in enumerate(U["buildings"]):
        if (*key, n) in _TWICE: continue
        ps = [p for p in replaced(b, towers, bridges) if not (p["kind"] == 1 and p["top"] - p["base"] > 60 and p["top"] - p["base"] > .5 * (p["top"] - b["ground"]))]          # a "mast" half its building's height and more is a crane, or the edge of the tower next door
        if not ps: continue
        q = [(t["at"].distance(b["outline"]), i) for i, t in enumerate(towers) if not t["solid"] and t["at"].distance(b["outline"]) < 12 and b["height"] > .5 * (t.get("roof_m") or t.get("height_m") or 0)]; t = towers[min(q)[1]] if q else None
        if t: ps = adorn(b, t, raise_mast(dict(b, parts=ps), t)); stats["matched"] += 1
        o = styled(b, walls.get((*key, n), (None, None)), t)
        if not t: o["crown"] = o["roof"] if n % 6 else o["crown"]          # hipped and domed tops of buildings nobody has described: slate, tile and tar for most, copper for some (CHOSEN)
        if add(o, ps, geoid): stats["new"] += b["new"]; stats["lidar_buildings"] += 1
    if U.get("decks"): add(DECK, [p for p in U["decks"] if not any(t["zone"].contains(shapely.Point(*p["ring"].mean(0))) for t in bridges)], geoid)
    for g, ps in group_old(O, U["kept"]):
        rr = O.ring(g[0]); lo, la = lonlat(*rr.mean(0)); P = geo.fix(Polygon(rr))
        if O.kind[g[0]] < 2 and (P.is_empty or any(t["clears"] and _share(rr, t["zone"]) > .4 for t in towers + bridges)): continue
        if O.kind[g[0]] >= 2 and any(t["zone"].contains(shapely.Point(*rr.mean(0))) for t in bridges): continue
        # The older product draws a whole lot as tall as the tower on it: where a hand-made tower stands on a part of it, the rest is its podium (22 m: CHOSEN).
        ps = [dict(p, top=p["base"] + 22.) if p["kind"] < 2 and p["top"] - p["base"] > 35 and any(t["solid"] and t["zone"].intersection(geo.fix(Polygon(p["ring"]))).area > .15 * min(t["zone"].area, 4000) for t in towers) else p for p in ps]
        H_, A_ = max(float(p["top"]) - float(O.base[g[0]]) for p in ps), float(P.area)
        if far and H_ < 4.5 and A_ < 90 and O.kind[g[0]] == 0: continue         # sheds and garages nobody can see at 15 km
        if far:         # beyond 15 km a hundred houses of a kilometre may look alike: they share records, which are a third of the file otherwise
            j = hash((round(la * 1e5), round(lo * 1e5))) % 7; la, lo = cla + (j - 3) * 1e-4, clo + (j % 3 - 1) * 1e-4; H_, A_ = round(H_ / 2) * 2. if H_ < 40 else H_, 2 ** round(math.log2(max(A_, 30)) * 1.) * 1.
        o = DECK if O.kind[g[0]] >= 2 else city_style.assign(dict(lat=la, lon=lo, height=H_, area=A_, new=False, wall_refl=None, wall_dens=None, roof_refl=None, floors_hint=None, name=None, table=None))
        add(o, ps, 0.); stats["old_parts"] += len(ps)
    for t in towers + bridges:          # the hand-made, in the cell their middle lies in
        if not t["solid"] or (math.floor((t["lat"] - s) * M0LAT / CELL_M), math.floor((t["lon"] - w) * M0LON / CELL_M)) != tuple(key): continue
        o = city_style.assign(dict(lat=t["lat"], lon=t["lon"], height=t.get("height_m") or 80, area=float(t["zone"].area), new=False, wall_refl=None, wall_dens=None, roof_refl=None, floors_hint=None, name=t["name"], table=t)) if t.get("pattern") is not None else DECK
        if add(o, t["prisms"], geoid): stats["towers"] += 1
    # every outline of the cell in one go: a projection per part would take most of an hour
    xy = [r for _, ps, _ in jobs for p in ps for r in (p["ring"], p.get("ring2")) if r is not None]
    if xy:
        a = np.concatenate(xy); lo, la = lonlat(a[:, 0], a[:, 1]); mla, mlo = metres(lat0); a = np.stack([np.round((lo - lon0) * mlo / Q), np.round((la - lat0) * mla / Q)], 1).astype(np.int64); at = 0
        for record, ps, g in jobs:
            i = len(records); q = []
            for p in ps:
                n = len(p["ring"]); r = a[at:at + n]; at += n; r2 = None
                if p.get("ring2") is not None: r2 = a[at:at + n]; at += n
                for p_, r_ in clean(p, r) if r2 is None else [(p, r)]:
                    t = pack_part(p_, r_, r2, g, i)
                    if t: q.append(t)
            if q: records.append(city_style.pack(record)); parts += q
    parts.sort(key=lambda t: -t[0]); return key, records, parts, stats, max((struct.unpack_from("<H", q, 10)[0] for _, q in parts), default=0) * H_STEP + H_OFF

def twice(keys):
    """Buildings that two neighbouring cells both made (their middles lie within 8 m of the border): all but the first of each lot, as (row, column, n)."""
    s, w, _, _ = bounds(); E = []
    for k in keys:
        path = os.path.join(UNITS, f"u-{k[0]}-{k[1]}.pickle")
        if os.path.exists(path):
            for n, b in enumerate(pickle.load(open(path, "rb"))["buildings"]):
                if max(abs((b["lat"] - s) * M0LAT / CELL_M - k[0] - .5), abs((b["lon"] - w) * M0LON / CELL_M - k[1] - .5)) * CELL_M > 492: E.append(((*k, n), b["outline"]))
    if not E: return set()
    G = np.array([g for _, g in E], dtype=object); t = shapely.STRtree(G); out = set()
    for a, b in t.query(G, predicate="intersects").T.tolist():
        if a < b and E[a][0][:2] != E[b][0][:2] and E[a][0] not in out and G[a].intersection(G[b]).area > .5 * min(G[a].area, G[b].area): out.add(E[b][0])
    return out

def encode(out_dir, jobs=2):
    s, w, _, _ = bounds(); old(); rings = {}; stats = collections.Counter(); order = keys_of(); where = {k: (r, d) for r, d, k in order}; [street(t["lat"], t["lon"]) for T in tables()[:1] for t in T if t["solid"]]
    if glob.glob(UNITS + "/walls-*.npz"):
        import city_walls; city_walls.gather()        # the units may be newer than the last gathering
    global _TWICE; _TWICE = twice([k for r, _, k in order]); stats["twice"] = len(_TWICE)
    with cf.ProcessPoolExecutor(jobs) as pool:
        for key, records, parts, st, top in pool.map(product_cell, [k for _, _, k in order], chunksize=4):
            if not parts: continue
            r, d = where[key]; R = rings.setdefault(r, dict(cells=[], body=[], records=[], parts=0)); n = len(R["records"]); stats.update(st); stats["parts"] += len(parts)
            if r == 3:
                share = R.setdefault("share", {}); at = []
                for c in records:
                    if c not in share: share[c] = len(R["records"]); R["records"].append(c)
                    at.append(share[c])
            else: at = range(n, n + len(records)); R["records"] += records
            R["body"] += [q[:4] + struct.pack("<I", at[struct.unpack_from("<I", q, 4)[0]]) + q[8:] for _, q in parts]
            R["cells"].append(dict(lat=s + key[0] * CELL_M / M0LAT, lon=w + key[1] * CELL_M / M0LON, first=R["parts"], parts=len(parts), top=round(top, 1), d=round(d))); R["parts"] += len(parts)
    stats = dict(stats)
    tmp = out_dir.rstrip("/") + ".tmp"; shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp); entries = []
    for r in sorted(rings):
        R = rings[r]; h = dict(kind="skyline", format=2, ring=r, ring_m=[0 if r == 0 else RINGS[r - 1], RINGS[r] if RINGS[r] < 1e8 else None], cell_m=CELL_M, q=Q, height=dict(offset=H_OFF, step=H_STEP, reference="ellipsoid"),
                               kinds=["building", "spire", "bridge_deck", "bridge_tower", "loft", "plant"], cells=R["cells"], parts=R["parts"], buildings=len(R["records"]))
        hb = json.dumps(h, separators=(",", ":")).encode(); data = b"SIMSKY2\0" + struct.pack("<I", len(hb)) + hb + b"".join(R["records"]) + b"".join(R["body"]); sha = hashlib.sha256(data).hexdigest(); name = f"skyline-{sha[:12]}-{r}.simsky.bin"
        open(os.path.join(tmp, name), "wb").write(data); entries.append(dict(file=name, sha256=sha, bytes=len(data), ring=r, parts=R["parts"], buildings=len(R["records"])))
    b = bounds(); idx = json.load(open(os.path.join(points.INPUTS, "nyc17-idx.json")))
    entry = dict(format=2, files=entries, focus=dict(lat=FOCUS[0], lon=FOCUS[1]), rings_m=RINGS[:-1], stats=stats, bounds=dict(zip(("south", "west", "north", "east"), b)), sources=dict(
        lidar=dict(product="2017 NYC Topobathy Lidar (New York City Office of Technology and Innovation), distributed by NOAA Office for Coastal Management", bucket=points.BUCKET, tiles=len(idx), flown=["2017-05-03", "2017-07-26"], licence="Public domain"),
        footprints="as sources.skyline.footprints (USA Structures, NGA 2013 outlines): which cells belong to which building", towers="bake/nyc_towers.json: every entry names its source"))
    json.dump(entry, open(os.path.join(tmp, "skyline.json"), "w"), indent=1); old_dir = out_dir.rstrip("/") + ".old"; shutil.rmtree(old_dir, ignore_errors=True)
    if os.path.exists(out_dir): os.replace(out_dir, old_dir)
    os.replace(tmp, out_dir); shutil.rmtree(old_dir, ignore_errors=True)
    print(json.dumps(stats)); [print(e["file"], e["bytes"], e["parts"], e["buildings"]) for e in entries]

def group_old(O, kept):
    """The older product's parts as buildings: a setback or spire goes with the outline that holds it. [(indices, parts)]."""
    base = [i for i in kept if O.kind[i] == 0 and not O.flags[i] & 8]; rest = [i for i in kept if O.kind[i] <= 1 and (O.flags[i] & 8 or O.kind[i] == 1)]; G = {i: [i] for i in base}
    if rest and base:
        P = np.array([O.poly(i) for i in base], dtype=object); tree = shapely.STRtree(P)
        for i in rest:
            q = tree.query(shapely.Point(*O.ring(i).mean(0)), predicate="dwithin", distance=1.5)
            if len(q): G[base[min(q, key=lambda k: abs(O.base[base[k]] - O.base[i]))]].append(i)
            else: G[i] = [i]
    out = []
    for i, g in list(G.items()) + [(i, [i]) for i in kept if O.kind[i] >= 2]:
        ps = [dict(kind=int(O.kind[j]), flags=int(O.flags[j]) | (32 if O.kind[j] else 0), base=float(O.base[j]) - (.5 if O.kind[j] == 0 else 0), top=float(O.top[j]), ring=O.ring(j)) for j in g]; out.append((g, ps))
    return out

def _box(c, side, deg, chamfer=0.): a = math.radians(deg); u, v = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)]); h = side / 2; return [np.asarray(c) + u * p * h + v * q * h for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
def one_wtc():
    """One World Trade Center: a cube, then a shaft whose edges are cut away from its foot to its roof, eight triangles between a square and a square turned by 45 degrees.
    Published: base 200 ft square and 186 ft high, roof 1,368 ft, tip 541.3 m (CTBUH, SOM). From the 2017 lidar: its place (583353.7, 4507366.6), its turn (-28.4 degrees), the
    drum on the roof (43 m wide, 7 m high) and the mast's widths (14 m to 440 m above the sea, 6 m at 480, 4 m at 520). UTM offsets from its table entry are made in tables()."""
    C = (583353.7, 4507366.6); A = _box(C, 62.2, -28.4); up = lambda r, n=8, t=0.: [np.asarray(C) + r * np.array([math.cos((k + .5) * 2 * math.pi / n + t), math.sin((k + .5) * 2 * math.pi / n + t)]) for k in range(n)]
    mid = [(A[k] + A[(k + 1) % 4]) / 2 for k in range(4)]; e = .1; foot, top = [], []
    for k in range(4):          # every corner and every top corner twice, a hand's breadth apart, so that each face is a plane triangle however its quads are cut
        d1, d2 = (A[k] - A[k - 1]) / 62.2, (A[(k + 1) % 4] - A[k]) / 62.2; t1 = (mid[k] - mid[k - 1]) / np.linalg.norm(mid[k] - mid[k - 1]); foot += [A[k] - d1 * e, A[k] + d2 * e]; top += [mid[k - 1] + t1 * e, mid[k] - t1 * e]
    P = [("body", A, 0., 56.7, None, False), ("loft", foot, 56.7, 417., top, True), ("body", up(20., 16), 417., 423.5, None, False)]
    for h0, h1, r0, r1 in ((423.5, 436.5, 7., 6.8), (436.5, 441., 6.8, 2.8), (441., 480., 2.8, 2.6), (480., 520., 2.4, 1.6), (520., 541.3, 1.2, .3)): P.append(("loft", up(r0), h0, h1, up(r1), False))
    return [dict(kind=k, utm=True, ring=r, base=b, top=t, no_windows=not w and b > 0, windows=w, **({"ring_top": q} if q else {})) for k, r, b, t, q, w in P]

KINDS = {"body": 0, "mast": 1, "spire": 1, "deck": 2, "bridge_deck": 2, "tower": 3, "bridge_tower": 3, "loft": 4, "plant": 5, "bulkhead": 5, "tank": 5}
def tables():
    """The hand tables, when they are there: towers and bridges with `at` (UTM point), `solid` (it brings its own parts), `prisms`, `zone` (what they replace)."""
    out = []
    for name in ("nyc_towers.json", "nyc_bridges.json"):
        path = os.path.join(HERE, name); q = []
        if os.path.exists(path):
            t = json.load(open(path))
            if isinstance(t, dict): t = t.get("towers") or t.get("bridges") or []
            for e in t:
                e = dict(e); e.setdefault("parts", None); e["zone0"] = e.get("zone")
                if e["name"] == "One World Trade Center" and not e["parts"]: e["parts"] = one_wtc()
                lat, lon = e["lat"], e["lon"]; mla, mlo = metres(lat); e["at"] = shapely.Point(*utm(lon, lat)); e["solid"] = bool(e.get("parts")); g = street(lat, lon) if e["solid"] else 0.; e["prisms"] = []
                put = lambda r: np.stack(utm(lon + np.asarray(r, float)[:, 0] / mlo, lat + np.asarray(r, float)[:, 1] / mla), 1)
                if e.get("datum") == "navd88": g = 0.
                for p in e.get("parts") or []:
                    pos = (lambda r: np.asarray(r, float)) if p.get("utm") else put; kind = KINDS[p["kind"]] if isinstance(p["kind"], str) else int(p["kind"]); d = dict(kind=kind, flags=64 | (32 if p.get("no_windows") or kind in (1, 4, 5) and not p.get("windows") else 0), base=g + p["base"] - (1.5 if p["base"] <= 0 and kind == 0 else 0), top=g + p["top"], ring=pos(p["ring"]))
                    if kind == 4 and p["top"] - p["base"] > 40 and not p.get("no_windows"): d["flags"] &= ~32         # a tapering shaft has windows, a crown has not
                    if p.get("lit"): d["flags"] |= 8 | 32          # a pane with a lamp behind it
                    if p.get("ring_top"): d["ring2"] = pos(p["ring_top"]); d["kind"] = 4        # a spire that tapers is drawn as a loft
                    if p.get("tops"): d["tops"] = np.asarray(p["tops"], float) + g; d["flags"] |= 16; d["top"] = float(d["tops"].max())
                    e["prisms"].append(d)
                e["zone"] = shapely.union_all([geo.fix(Polygon(d["ring"])) for d in e["prisms"]]).buffer(1.) if e["prisms"] else e["at"].buffer(1.)
                e["clears"] = e["solid"] or name == "nyc_bridges.json"          # city-bridges.js draws the great bridges in its own mesh; `zone` is what that stands for
                if name == "nyc_bridges.json" and e.get("zone0"): e["zone"] = Polygon(put(e["zone0"])).buffer(0)
                q.append(e)
        out.append(q)
    return out

def street(lat, lon):
    """Height of the street (NAVD88) at a place: the lidar's ground about it, else the region's terrain."""
    path = os.path.join(UNITS, "street.json"); k = f"{lat:.6f},{lon:.6f}"; T = json.load(open(path)) if os.path.exists(path) else {}
    if k in T: return T[k]
    x, y = utm(lon, lat)
    for c in (.5, 1.0, 2.0):
        M = points.mosaic(c, x - 60, y - 60, x + 60, y + 60, ("top", "gr"))
        if M is not None and np.isfinite(M["gr"]).sum() * c * c > 800: v = M["gr"][np.isfinite(M["gr"])]; T[k] = float(np.percentile(v, 40)); json.dump(T, open(path, "w")); return T[k]
    t = tile(); return t.height(lat, lon) - t.geoid(lat, lon)

def replaced(b, towers, bridges):
    """The lidar's parts of a building that stay beside the hand-made ones (all, some, or none): what lies for the greater part inside one goes."""
    P = b["parts"]
    for t in towers + bridges:
        if not t["clears"] or not t["zone"].intersects(b["outline"]): continue
        # a bridge's towers are wider than its deck: what stands high with a good part of itself in the way goes whole
        if not t["solid"] and b["height"] > 25 and b["outline"].intersection(t["zone"]).area > (.1 if b["new"] or b["height"] > 60 and b["area"] < 700 else .3) * b["area"]: return []
        P = [p for p in P if _share(p["ring"], t["zone"]) < .5]
    return P
def _share(r, zone): g = geo.fix(Polygon(r)); return g.intersection(zone).area / max(g.area, 1e-6)

def raise_mast(b, t):
    """The published tip on the building's highest mast (the lidar meets a mast seldom, and rarely at its end)."""
    tip = t.get("tip_m") or 0; have = max(p["top"] for p in b["parts"]); want = b["ground"] + tip
    if tip - (t.get("roof_m") or tip) < 6 or have > want - 2: return b["parts"]
    P = list(b["parts"]); m = [p for p in P if p["kind"] == 1]
    if m: k = max(m, key=lambda p: p["top"]); P[P.index(k)] = dict(k, top=want)
    else:
        k = max(P, key=lambda p: p["top"]); c = (k["ring2"] if k.get("ring2") is not None else k["ring"]).mean(0); w = .9; P.append(dict(kind=1, flags=64 | 32, base=k["top"] - 1, top=want, ring=c + np.array([(-w, -w), (w, -w), (w, w), (-w, w)])))
    return P

def adorn(b, t, ps):
    """What the lidar cannot see and every photograph shows. The Woolworth Building: four copper turrets at the corners under the crown, 9 m over the crown's foot (measured on
    the reference photograph against the crown's own 30 m), 3.4 m wide (CHOSEN), standing where the corners of the tower's top are."""
    if t["name"] == "Chrysler Building": return chrysler(t, ps)
    if t["name"] != "Woolworth Building": return ps
    crown = [p for p in ps if p["kind"] == 4 and p["top"] - b["ground"] > 200]
    if not crown: return ps
    foot = min(p["base"] for p in crown); roof = max((p for p in ps if p["kind"] == 0 and foot - 6 < p["top"] <= foot + 1), key=lambda p: Polygon(p["ring"]).area); r = shapely.minimum_rotated_rectangle(Polygon(roof["ring"])); c = np.asarray(r.exterior.coords)[:4]; m = c.mean(0); out = list(ps)
    for q in c:
        q = q + (m - q) / np.linalg.norm(m - q) * 3.4; o = lambda s: np.asarray(octagon(q, s).exterior.coords)[:-1]
        out += [dict(kind=5, flags=64 | 32, base=roof["top"] - 12, top=foot + 3.5, ring=o(1.7)), dict(kind=4, flags=64 | 32, base=foot + 3.5, top=foot + 9, ring=o(1.7), ring2=o(.2))]
    return out

def chrysler(t, ps):
    """The Chrysler Building's crown, which half-metre points make into steps: on each side seven arches, one behind and above the other, that is seven pairs of crossing vaults;
    three-cornered windows in each, lit at night; a needle. Its place and turn are the lidar's. The arches' heights and widths were read off the reference photograph from the Empire State
    Building (7.9 pixels a metre; +/- 1 m), hung from the published tip, 318.9 m."""
    g = street(t["lat"], t["lon"]); cut = g + 202
    r = shapely.minimum_rotated_rectangle(Polygon(max((p for p in ps if p["kind"] == 0 and p["top"] > g + 215 and p["base"] < g + 195), key=lambda p: Polygon(p["ring"]).area)["ring"]))
    c = np.asarray(r.exterior.coords)[:4]; m = c.mean(0); u = (c[1] - c[0]) / np.linalg.norm(c[1] - c[0]); v = np.array([-u[1], u[0]]); at = lambda q: np.array([m + u * a + v * b for a, b in q])
    cross = lambda d, w: at([(-d, -w), (-w, -w), (-w, -d), (w, -d), (w, -w), (d, -w), (d, w), (w, w), (w, d), (-w, d), (-w, w), (-d, w)]); foot = min(p["top"] for p in ps if p["kind"] == 0 and p["top"] > g + 188)
    out = [p for p in ps if p["top"] <= cut]; sq = lambda s: at([(-s, -s), (s, -s), (s, s), (-s, s)])
    out.append(dict(kind=0, flags=64, base=foot - 1, top=g + 216., ring=cross(11.2, 8.6)))
    wide = lambda D, z0, z1, z: D * max(1 - ((z - z0) / (z1 - z0)) ** 1.7, 0.) ** .5
    for k, (apex, D, rise, steel) in enumerate(((229.5, 11.2, 13.5, False), (232., 11.0, 16., True), (238., 10.3, 15., True), (245., 9.1, 14.5, True), (253., 7.7, 13.5, True), (261., 6.2, 12., True), (269.5, 4.6, 11.5, True), (277.5, 3., 10.5, True), (285.5, 1.7, 9.5, True))):
        z1 = g + apex; z0 = z1 - rise; cuts = [z0 + (z1 - z0) * q for q in (0, .3, .55, .75, .9, .975, 1)]
        for a, b in zip(cuts, cuts[1:]): out.append(dict(kind=4, flags=64 | (32 if steel else 0), base=a, top=b, ring=cross(D, min(wide(D, z0, z1, a), D - .05)), ring2=cross(D, max(wide(D, z0, z1, b), .06))))
        if k < 2 or k > 7: continue
        for j in range(-2, 3) if k < 6 else range(-1, 2):          # the windows, upright three-cornered panes a hand's breadth proud of the steel
            x = j * D * (.36 if k < 6 else .5); h = 2.5 if k < 6 else 2.; wb = min(1.05, D * .17); lim = z0 + (z1 - z0) * max(1 - ((abs(x) + wb) / D) ** 2, 0.) ** (1 / 1.7); b = lim - h - .5
            for e, f in ((u, v), (v, -u), (-u, -v), (-v, u)):
                box = lambda s: np.array([m + e * (D + o) + f * (x + s * q) for q, o in ((-1, -.3), (-1, .12), (1, .12), (1, -.3))])
                out.append(dict(kind=4, flags=64 | 32 | 8, base=b, top=b + h, ring=box(wb), ring2=box(.06)))
    for a, b, p, q in ((284., 289., .95, .6), (289., 318.9, .6, .12)): out.append(dict(kind=4, flags=64 | 32, base=g + a, top=g + b, ring=sq(p), ring2=sq(q)))
    return out

def wall_file():
    p = os.path.join(points.INPUTS, "city", "walls.pickle"); return pickle.load(open(p, "rb")) if os.path.exists(p) else {}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("what", choices=["units", "encode"]); ap.add_argument("out", nargs="?"); ap.add_argument("--ring", default=""); ap.add_argument("--jobs", type=int, default=3); ap.add_argument("--force", action="store_true"); ap.add_argument("--within", type=float)
    a = ap.parse_args()
    if a.what == "units": units([int(c) for c in a.ring] or None, a.jobs, a.force, a.within)
    else: encode(a.out)

if __name__ == "__main__": main()
