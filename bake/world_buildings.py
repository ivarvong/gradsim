"""Real roofs for the tile's buildings: a side-car to the SIMBLD1 buildings product (bake/wide.py), refitted from
denser lidar than that bake could read.

bake/wide.py read the 3DEP point clouds at about 0.07 points per m2 (a house got about ten returns), so 83 % of its
137,172 rectangles carry a height or a roof form DERIVED from the occupancy class (every such house: a 5.6 m eave and a
35 degree gable along its long axis). This bake streams the same two public point clouds two octree levels deeper (about
1 point per m2 over the whole tile, never stored on disk), keeps the returns that fall on a footprint, and fits per part:

  - the roof form among flat, shed (toward either side of either axis), gable (ridge along EITHER axis, the ridge free
    to sit off the centre line: saltboxes and lean-to extensions), hip / pyramid; least squares on the LAST returns
    above 1.8 m (a leaf-off pulse that reaches a roof under branches ends on the roof), two robust passes, the simplest
    model within tolerance (after Vosselman and Dijkman 2001; selection rule as bake/wide.py);
  - eave and ridge heights above the lidar ground beside the building (ground returns, 6 m cells);
  - for flat roofs the deck (median) and how far the parapet and rooftop plant stand above it (95th percentile);
  - for the product's polygons, the deck height (which the product caps at 51 m: towers were cut off) and the clutter.

Sources (public domain, U.S. Government works): USGS 3DEP Lidar Point Cloud, Entwine Point Tiles on AWS Open Data
(bucket usgs-lidar-public): NY_FEMAR2_Central_B1_2018 and CT_Statewide_B1_2016 (CT only where NY has no points).
Footprints: the SIMBLD1 product itself (FEMA/ORNL USA Structures, regularised by bake/wide.py).

Output <out>/roofs-<sha12>/roofs.bin (+ manifest.json beside it):
  "WROOF1\\0\\0", u32 header length, header JSON, zlib body:
  rects   (10 bytes each, in the product's order): u16 lat q, u16 lon q (the product's own centre, the join key),
          u8 flags (bits 0-1 kind 0 flat 1 gable 2 hip 3 shed (high side +v); bits 2-3 quarter turns of the part's frame
          (odd: length and width swap, the ridge runs across the product's long axis); bit 4 form derived; bit 5 height
          derived (both: the product's values are kept)), i8 ridge offset (gable: /100 of the half width toward +v) or
          u8 clutter height / 0.05 m (flat), u16 eave / 0.05 m, u16 ridge / 0.05 m
  polygons (8 bytes each): u16 lat q, u16 lon q (first vertex), u8 flags (bit 5 height derived), u8 clutter / 0.05 m,
          u16 deck / 0.05 m

Run (about 1 GB streamed, nothing cached but the octree index):
  nice -n 15 python -I bake/world_buildings.py web/world /Users/ivar/code/gradsim-data/world --lib <dir with laspy>
"""
import concurrent.futures as cf, hashlib, io, json, math, os, struct, sys, time, urllib.request, zlib
import numpy as np

EPT = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/"
DATASETS = [("NY_FEMAR2_Central_B1_2018", 11), ("CT_Statewide_B1_2016", 9)]
R = 6378137.0
GCELL = 6.0


def get(url, tries=5):
    for t in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            if t == tries - 1: raise
            time.sleep(2 + 3 * t)


def merc(lat, lon):
    return math.radians(lon) * R, R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def nodes(name, depth, win, cache):
    """EPT nodes that intersect the window down to `depth`: [(key, points)]."""
    base = EPT + name
    os.makedirs(cache, exist_ok=True)
    def cached(rel):
        p = os.path.join(cache, rel.replace("/", "_"))
        if not os.path.exists(p): open(p, "wb").write(get(base + "/" + rel))
        return json.load(open(p))
    meta = cached("ept.json")
    b = meta["bounds"]; width = b[3] - b[0]
    x0, y0 = merc(win[0], win[1]); x1, y1 = merc(win[2], win[3])
    hier, out = {}, []
    def h(key):
        if key not in hier: hier[key] = cached(f"ept-hierarchy/{key}.json")
        return hier[key]
    def walk(key, table):
        d, x, y, z = map(int, key.split("-"))
        w = width / 2 ** d
        nx0, ny0 = b[0] + x * w, b[1] + y * w
        if nx0 > x1 or nx0 + w < x0 or ny0 > y1 or ny0 + w < y0: return
        n = table.get(key)
        if n is None: return
        if n == -1: table = h(key); n = table[key]
        if n > 0: out.append((key, n))
        if d < depth:
            for dx in (0, 1):
                for dy in (0, 1):
                    for dz in (0, 1): walk(f"{d + 1}-{2 * x + dx}-{2 * y + dy}-{2 * z + dz}", table)
    walk("0-0-0-0", h("0-0-0-0"))
    return out


def read_product(path):
    d = open(path, "rb").read()
    assert d[:8] == b"SIMBLD1\0"
    hl, zl = struct.unpack_from("<II", d, 8)
    h = json.loads(d[16:16 + hl]); body = zlib.decompress(d[16 + hl:])
    rects = np.frombuffer(body[:h["rect_bytes"]], dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("L", "<u2"), ("W", "<u2"), ("a", "<u2"), ("f", "u1"), ("e", "u1"), ("r", "u1"), ("c", "u1", 3)]))
    polys, at = [], h["rect_bytes"]
    for _ in range(h["polygons"]):
        la, lo, n, fl, eave = struct.unpack_from("<HHBBB", body, at); at += 10
        off = np.frombuffer(body, dtype="<i2", count=2 * (n - 1), offset=at).reshape(-1, 2).astype(np.float64) * 0.25; at += 4 * (n - 1)
        polys.append((la, lo, n, fl, eave, off))
    return h, rects, polys


def inside_poly(px, py, ring):
    c = np.zeros(len(px), bool)
    for i in range(len(ring)):
        (x0, y0), (x1, y1) = ring[i], ring[(i + 1) % len(ring)]
        if y0 == y1: continue
        cond = ((y0 > py) != (y1 > py)) & (px < (x1 - x0) * (py - y0) / (y1 - y0) + x0)
        c ^= cond
    return c


def lsq(A, z):
    c = np.linalg.lstsq(A, z, rcond=None)[0]
    r = z - A @ c
    return c, float(np.sqrt(np.mean(r * r))), r


def fit_part(u, v, z, L, W):
    """Roof model for one rectangular part. u along the length from the centre, v across, z metres above the ground.
    Returns (kind, turns, eave, ridge, extra, rms) or None. kind 0 flat 1 gable 2 hip 3 shed; `turns` quarter turns."""
    if len(z) < 12: return None
    lo, hi = np.percentile(z, [4, 96]); keep = (z >= lo - 0.05) & (z <= hi + 0.05)
    u, v, z = u[keep], v[keep], z[keep]
    best = None
    for _ in range(2):
        if len(z) < 10: return None
        one = np.ones_like(z)
        cands = {}
        med = float(np.median(z)); rf = float(np.sqrt(np.mean((z - med) ** 2)))
        cands["flat"] = (rf, None, z - med)
        for name, t, half in (("shed_v", v, W), ("shed_u", u, L)):
            c, r, res = lsq(np.stack([one, t], 1), z)
            cands[name] = (r, c, res, abs(c[1]) * half)
        bestg = None
        for k in range(-3, 4):
            v0 = k * 0.1 * W
            c, r, res = lsq(np.stack([one, -np.abs(v - v0)], 1), z)
            if c[1] <= 0: continue
            if k != 0: r_cmp = r * 1.15 + 0.02          # an off-centre ridge must earn it
            else: r_cmp = r
            if bestg is None or r_cmp < bestg[0]: bestg = (r_cmp, r, c, res, v0)
        if bestg: cands["gable_u"] = (bestg[1], bestg[2], bestg[3], bestg[2][1] * W / 2, bestg[4])
        c, r, res = lsq(np.stack([one, -np.abs(u)], 1), z)
        if c[1] > 0: cands["gable_v"] = (r, c, res, c[1] * L / 2, 0.0)
        d = np.maximum(np.abs(v), np.abs(u) - max(0.0, (L - W) / 2))
        c, r, res = lsq(np.stack([one, -d], 1), z)
        if c[1] > 0: cands["hip"] = (r, c, res, c[1] * W / 2)
        kind = "flat"
        order = ("shed_v", "shed_u", "gable_u", "gable_v", "hip")
        for k in order:
            if k not in cands: continue
            r, rise = cands[k][0], cands[k][3]
            if rise <= 0.6: continue
            cur = cands[kind][0]
            if kind == "flat": ok = r < 0.8 * cur - 0.05
            elif k == "hip": ok = r < cur * 0.9 - 0.02
            else: ok = r < cur - max(0.05, 0.15 * cur)
            if ok: kind = k
        best = (kind, cands[kind])
        res = cands[kind][2]; tol = max(0.5, 2.5 * cands[kind][0])
        keep = np.abs(res) < tol
        if keep.all(): break
        u, v, z = u[keep], v[keep], z[keep]
    kind, c = best
    rms = c[0]
    if kind == "flat":
        deck = float(np.median(z)); clutter = max(0.0, float(np.percentile(z, 97)) - deck)
        return (0, 0, deck, deck, clutter, rms)
    co = c[1]
    if kind == "shed_v":
        lo_, hi_ = co[0] - abs(co[1]) * W / 2, co[0] + abs(co[1]) * W / 2
        return (3, 0 if co[1] >= 0 else 2, float(lo_), float(hi_), 0.0, rms)
    if kind == "shed_u":
        lo_, hi_ = co[0] - abs(co[1]) * L / 2, co[0] + abs(co[1]) * L / 2
        # A quarter turn puts the new +v along the old +u (turn 3) or -u (turn 1): see apply in the loader.
        return (3, 3 if co[1] >= 0 else 1, float(lo_), float(hi_), 0.0, rms)
    if kind == "gable_u":
        return (1, 0, float(co[0] - co[1] * W / 2), float(co[0]), float(c[4] / (W / 2)), rms)
    if kind == "gable_v":
        return (1, 1, float(co[0] - co[1] * L / 2), float(co[0]), 0.0, rms)
    return (2, 0, float(co[0] - co[1] * W / 2), float(co[0]), 0.0, rms)


def main():
    args = sys.argv[1:]
    if "--lib" in args:
        i = args.index("--lib"); sys.path.append(args[i + 1]); del args[i:i + 2]
    plan = "--plan" in args
    if plan: args.remove("--plan")
    depth_add = 0
    if "--shallower" in args:
        i = args.index("--shallower"); depth_add = -int(args[i + 1]); del args[i:i + 2]
    web, out_root = os.path.abspath(args[0]), os.path.abspath(args[1])
    scratch = os.environ.get("WB_SCRATCH", "/tmp/world_buildings")
    world = json.load(open(os.path.join(web, "world.json")))
    prod = world["buildings"]
    h, rects, polys = read_product(os.path.join(web, prod["file"]))
    B = h["bounds"]; S, Wd, N, E = B["south"], B["west"], B["north"], B["east"]; Q = h["q"]
    mlat, mlon = h["metres_per_degree"]
    lat0, lon0 = (S + N) / 2, (Wd + E) / 2
    jobs = []
    for name, depth in DATASETS:
        ns = nodes(name, depth + depth_add, (S, Wd, N, E), os.path.join(scratch, "ept-" + name))
        jobs += [(name, k, n) for k, n in sorted(ns)]
        print(f"{name}: depth {depth + depth_add}, {len(ns)} nodes, {sum(n for _, n in ns) / 1e6:.1f} M points", file=sys.stderr, flush=True)
    if plan: return
    import laspy

    # ---- footprints as sorted 1 m cell keys ----
    t0 = time.time()
    n_r = len(rects)
    rx = (Wd + rects["lo"] / Q * (E - Wd) - lon0) * mlon; ry = (S + rects["la"] / Q * (N - S) - lat0) * mlat
    rL = rects["L"] * 0.1; rW = rects["W"] * 0.1; rA = rects["a"] / 65536 * 2 * math.pi
    W1 = 40000
    keys, ids = [], []
    for k in range(n_r):
        ca, sa = math.cos(rA[k]), math.sin(rA[k]); hl, hw = rL[k] / 2 + 0.6, rW[k] / 2 + 0.6
        ex, ey = abs(ca) * hl + abs(sa) * hw, abs(sa) * hl + abs(ca) * hw
        gx = np.arange(math.floor(rx[k] - ex), math.ceil(rx[k] + ex)) + 0.5; gy = np.arange(math.floor(ry[k] - ey), math.ceil(ry[k] + ey)) + 0.5
        X, Y = np.meshgrid(gx - rx[k], gy - ry[k])
        m = (np.abs(X * ca + Y * sa) <= hl) & (np.abs(-X * sa + Y * ca) <= hw)
        cx = np.floor(X[m] + rx[k]).astype(np.int64); cy = np.floor(Y[m] + ry[k]).astype(np.int64)
        keys.append((cy + 20000) * W1 + cx + 20000); ids.append(np.full(len(cx), k, np.int32))
    prings = []
    for p, (la, lo, n, fl, eave, off) in enumerate(polys):
        x0 = (Wd + lo / Q * (E - Wd) - lon0) * mlon; y0 = (S + la / Q * (N - S) - lat0) * mlat
        # Offsets are (north, east) in 0.25 m steps of the product's metres per degree.
        ring = [(x0, y0)] + [(x0 + e_, y0 + n_) for n_, e_ in off]
        prings.append(ring)
        xs, ys = [q[0] for q in ring], [q[1] for q in ring]
        gx = np.arange(math.floor(min(xs)), math.ceil(max(xs))) + 0.5; gy = np.arange(math.floor(min(ys)), math.ceil(max(ys))) + 0.5
        X, Y = np.meshgrid(gx, gy)
        m = inside_poly(X.ravel(), Y.ravel(), ring)
        cx = np.floor(X.ravel()[m]).astype(np.int64); cy = np.floor(Y.ravel()[m]).astype(np.int64)
        keys.append((cy + 20000) * W1 + cx + 20000); ids.append(np.full(len(cx), n_r + p, np.int32))
    keys = np.concatenate(keys); ids = np.concatenate(ids)
    o = np.argsort(keys, kind="stable"); keys, ids = keys[o], ids[o]
    # A cell under two parts (an L plan's joint) keeps the first: the fit tests each point against its own rectangle,
    # and neighbours' points are looked up again below.
    first = np.ones(len(keys), bool); first[1:] = keys[1:] != keys[:-1]
    keys, ids = keys[first], ids[first]
    print(f"footprint cells: {len(keys) / 1e6:.1f} M in {time.time() - t0:.0f} s", file=sys.stderr, flush=True)

    # ---- ground grid and the pass over the points ----
    gx0, gy0 = (Wd - lon0) * mlon, (S - lat0) * mlat
    gcols, grows = int(math.ceil((E - Wd) * mlon / GCELL)), int(math.ceil((N - S) * mlat / GCELL))
    gsum = np.zeros(grows * gcols, np.float64); gcnt = np.zeros(grows * gcols, np.uint32); owner = np.zeros(grows * gcols, np.uint8)
    bid, bx, by, bz = [], [], [], []
    total = nbytes = 0

    def read(job):
        name, key, _ = job
        data = get(f"{EPT}{name}/ept-data/{key}.laz")
        las = laspy.read(io.BytesIO(data))
        x, y = np.asarray(las.x), np.asarray(las.y)
        lon = np.degrees(x / R); lat = np.degrees(2 * np.arctan(np.exp(y / R)) - np.pi / 2)
        return ((lon - lon0) * mlon, (lat - lat0) * mlat, np.asarray(las.z, np.float32), np.asarray(las.classification, np.uint8),
                np.asarray(las.return_number, np.uint8), np.asarray(las.number_of_returns, np.uint8), len(data))

    t0 = time.time(); done = 0
    with cf.ThreadPoolExecutor(3) as pool:
        for b0 in range(0, len(jobs), 9):
            batch = jobs[b0:b0 + 9]
            for (name, key, _), (x, y, z, cls, rn, nr, nb) in zip(batch, pool.map(read, batch)):
                total += len(z); nbytes += nb; done += 1
                ok = (cls != 7) & (cls != 18) & (cls != 9) & (cls != 17)
                gi = np.floor((y - gy0) / GCELL).astype(np.int64); gj = np.floor((x - gx0) / GCELL).astype(np.int64)
                ok &= (gi >= 0) & (gi < grows) & (gj >= 0) & (gj < gcols)
                c = gi * gcols + gj
                own = 1 if name.startswith("NY") else 2
                mine = ok.copy(); oc = owner[c[ok]]; mine[np.nonzero(ok)[0]] = (oc == 0) | (oc == own)
                owner[c[mine]] = own
                g = mine & (cls == 2)
                np.add.at(gsum, c[g], z[g]); np.add.at(gcnt, c[g], 1)
                kk = (np.floor(y).astype(np.int64) + 20000) * W1 + np.floor(x).astype(np.int64) + 20000
                pos = np.searchsorted(keys, kk)
                hit = mine & (pos < len(keys)) & (rn == nr)
                hit[hit] = keys[pos[hit]] == kk[hit]
                if hit.any():
                    bid.append(ids[pos[hit]]); bx.append(x[hit].astype(np.float32)); by.append(y[hit].astype(np.float32)); bz.append(z[hit])
            if (b0 // 9) % 20 == 0:
                print(f"  {done}/{len(jobs)} nodes, {total / 1e6:.0f} M points, {nbytes / 1e6:.0f} MB, {sum(len(a) for a in bz) / 1e6:.1f} M on roofs, {time.time() - t0:.0f} s", file=sys.stderr, flush=True)
    bid = np.concatenate(bid); bx = np.concatenate(bx); by = np.concatenate(by); bz = np.concatenate(bz)
    o = np.argsort(bid, kind="stable"); bid, bx, by, bz = bid[o], bx[o], by[o], bz[o]
    from scipy import ndimage as nd
    gmean = np.where(gcnt > 0, gsum / np.maximum(gcnt, 1), np.nan).reshape(grows, gcols)
    valid = np.isfinite(gmean)
    idx = nd.distance_transform_edt(~valid, return_distances=False, return_indices=True)
    ground = gmean[tuple(idx)]
    del gsum, gcnt, keys, ids
    st0 = np.searchsorted(bid, np.arange(n_r + len(polys))); st1 = np.searchsorted(bid, np.arange(n_r + len(polys)), side="right")

    def ground_at(x, y, rad):
        i0, i1 = int((y - rad - gy0) / GCELL), int((y + rad - gy0) / GCELL) + 1
        j0, j1 = int((x - rad - gx0) / GCELL), int((x + rad - gx0) / GCELL) + 1
        w = ground[max(i0, 0):max(i1, 1), max(j0, 0):max(j1, 1)]
        v = valid[max(i0, 0):max(i1, 1), max(j0, 0):max(j1, 1)]
        # The ground beside the walls: the median of the cells that had ground returns around the footprint.
        return float(np.median(w[v])) if v.any() else float(np.median(w)) if w.size else 0.0

    # Parts that touch (one building's wings) lend each other their points: the join cell went to one of them.
    cell = 48.0
    grid = {}
    for k in range(n_r): grid.setdefault((int(rx[k] // cell), int(ry[k] // cell)), []).append(k)
    stats = {"fitted": 0, "height_only": 0, "kept": 0, "flat": 0, "gable": 0, "hip": 0, "shed": 0, "turned": 0, "offset_ridge": 0, "points": int(len(bz)), "poly_measured": 0}
    rec = bytearray()
    npts = np.zeros(n_r, np.int32)
    for k in range(n_r):
        L, Wk = float(rL[k]), float(rW[k]); ca, sa = math.cos(rA[k]), math.sin(rA[k])
        cand = [k]
        reach = (L + 60) / 2
        for cxk in range(int((rx[k] - reach) // cell), int((rx[k] + reach) // cell) + 1):
            for cyk in range(int((ry[k] - reach) // cell), int((ry[k] + reach) // cell) + 1):
                for j in grid.get((cxk, cyk), ()):
                    if j != k and math.hypot(rx[j] - rx[k], ry[j] - ry[k]) < (L + rL[j]) / 2 + 1: cand.append(j)
        px = np.concatenate([bx[st0[j]:st1[j]] for j in cand]).astype(np.float64) - rx[k]
        py = np.concatenate([by[st0[j]:st1[j]] for j in cand]).astype(np.float64) - ry[k]
        pz = np.concatenate([bz[st0[j]:st1[j]] for j in cand]).astype(np.float64)
        u = px * ca + py * sa; v = -px * sa + py * ca
        inr = (np.abs(u) <= L / 2) & (np.abs(v) <= Wk / 2)
        g0 = ground_at(rx[k], ry[k], max(L, Wk) / 2 + GCELL)
        hgt = pz[inr] - g0
        roof = hgt > 1.8
        u, v, hgt = u[inr][roof], v[inr][roof], hgt[roof]
        npts[k] = len(hgt)
        f = rects["f"][k]; kind0, klass = f & 3, (f >> 2) & 3
        fit = fit_part(u, v, hgt, L, Wk) if len(hgt) >= 12 and roof.mean() >= 0.4 else None
        if fit is not None and fit[3] >= 2.0:
            kind, turns, eave, ridge, extra, _ = fit
            eave = max(2.0, eave); ridge = max(eave, ridge)
            if kind != 0 and ridge - eave < 0.5: kind, eave, extra = 0, ridge, 0.0
            flags = kind | (turns << 2)
            ex = int(np.clip(round(extra / 0.05), 0, 255)) if kind == 0 else int(np.clip(round(extra * 100), -100, 100)) & 255
            stats["fitted"] += 1; stats[("flat", "gable", "hip", "shed")[kind]] += 1
            stats["turned"] += turns & 1; stats["offset_ridge"] += int(kind == 1 and abs(extra) > 0.05)
        elif len(hgt) >= 5:
            # Height measured, form derived as bake/wide.py does: houses a 30 degree gable under the measured top.
            top = float(np.percentile(hgt, 95))
            if klass == 0: kind = 1; ridge = max(3.0, top); eave = max(2.2, ridge - math.tan(math.radians(30)) * Wk / 2)
            else: kind = 0; eave = ridge = max(2.5, float(np.median(hgt)))
            flags, ex = kind | 16, 0; stats["height_only"] += 1
        else:
            eave, ridge = rects["e"][k] * 0.2, max(rects["r"][k], rects["e"][k]) * 0.2
            flags, ex = kind0 | 16 | 32, 0; stats["kept"] += 1
        rec += struct.pack("<HHBBHH", int(rects["la"][k]), int(rects["lo"][k]), flags, ex, min(65535, int(round(eave / 0.05))), min(65535, int(round(ridge / 0.05))))
    prec = bytearray()
    for p, (la, lo, n, fl, eave, off) in enumerate(polys):
        j = n_r + p
        ring = prings[p]
        xs, ys = [q[0] for q in ring], [q[1] for q in ring]
        g0 = ground_at(sum(xs) / len(xs), sum(ys) / len(ys), max(max(xs) - min(xs), max(ys) - min(ys)) / 2 + GCELL)
        hgt = bz[st0[j]:st1[j]].astype(np.float64) - g0
        hgt = hgt[hgt > 1.8]
        if len(hgt) >= 8:
            deck = float(np.median(hgt)); clutter = max(0.0, float(np.percentile(hgt, 97)) - deck); flags = 0; stats["poly_measured"] += 1
        else:
            deck, clutter, flags = eave * 0.2, 0.0, 32
        prec += struct.pack("<HHBBH", la, lo, flags, int(np.clip(round(clutter / 0.05), 0, 255)), min(65535, int(round(deck / 0.05))))
    stats["points_per_part"] = {"median": int(np.median(npts)), "p10": int(np.percentile(npts, 10)), "p90": int(np.percentile(npts, 90))}
    header = {"format": 1, "product": prod["file"], "product_sha256": prod["sha256"], "rects": n_r, "polygons": len(polys), "rect_bytes": len(rec), "polygon_bytes": len(prec),
              "q": Q, "bounds": B, "stats": stats,
              "rect_record": "u16 lat q, u16 lon q, u8 flags (bits 0-1 kind 0 flat 1 gable 2 hip 3 shed; bits 2-3 quarter turns; bit 4 form derived; bit 5 height derived), i8 ridge offset/100 of half width (gable) or u8 clutter/0.05 m (flat), u16 eave/0.05 m, u16 ridge/0.05 m",
              "polygon_record": "u16 lat q, u16 lon q, u8 flags (bit 5 derived), u8 clutter/0.05 m, u16 deck/0.05 m"}
    hj = json.dumps(header, separators=(",", ":"), sort_keys=True).encode(); hj += b" " * ((-len(hj)) % 4)
    data = b"WROOF1\0\0" + struct.pack("<I", len(hj)) + hj + zlib.compress(bytes(rec) + bytes(prec), 9)
    sha = hashlib.sha256(data).hexdigest()
    out = os.path.join(out_root, f"roofs-{sha[:12]}"); os.makedirs(out, exist_ok=True)
    open(os.path.join(out, "roofs.bin"), "wb").write(data)
    manifest = {"file": "roofs.bin", "sha256": sha, "bytes": len(data), "stats": stats,
                "sources": [{"product": "USGS 3DEP Lidar Point Cloud (Entwine Point Tiles, AWS Open Data usgs-lidar-public)", "licence": "Public domain (U.S. Government work)",
                             "datasets": [{"name": n_, "ept": EPT + n_ + "/ept.json", "depth": d_ + depth_add} for n_, d_ in DATASETS], "points_read": total, "laz_bytes": nbytes},
                            {"product": "SIMBLD1 footprints (bake/wide.py: FEMA/ORNL USA Structures, U.S. Government Works)", "file": prod["file"], "sha256": prod["sha256"]}],
                "command": "nice -n 15 python -I bake/world_buildings.py web/world /Users/ivar/code/gradsim-data/world --lib <laspy dir>" + (f" --shallower {-depth_add}" if depth_add else ""),
                "method": "bake/world_buildings.py header"}
    json.dump(manifest, open(os.path.join(out, "manifest.json"), "w"), indent=1)
    print(json.dumps({"out": out, "bytes": len(data), "stats": stats, "seconds": round(time.time() - t0)}))


if __name__ == "__main__":
    main()
