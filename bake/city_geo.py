"""Roofs and walls out of a height raster (bake/city.py): one building at a time, a window of the surface (row 0 south) and the building's mask
become pieces (flat roofs, slanted planes, tapering crowns), the pieces' borders become straight walls that neighbours share, and the pieces
a stack of prisms in which every part stands on a part at least as tall as itself.

Why shared borders: each piece simplified on its own gives cracks and stair-steps where two meet. Here the borders are cut into arcs between
the points where three pieces meet; an arc is simplified once, its straight runs are fitted to all the raster's border points along them
(better than a cell), and runs that lie within a few degrees of the building's own axes share one coordinate with every run they touch
(`regularise`): walls come out straight, square and flush from the street to the crown.

Pure numpy, numba, OpenCV, shapely. Lengths in metres, heights as the raster has them."""
import math
import numpy as np, numba as nb, cv2, shapely
from shapely.geometry import Polygon

def _med(v): v = np.asarray(v); k = v.size // 2; return np.partition(v, k, axis=None)[k]
def _pct(v, a, b): n = v.size - 1; i, j = int(a * n + .5), int(b * n + .5); w = np.partition(v, (i, j)); return w[i], w[j]

def fix(p):
    """A polygon whose outline crosses itself, as clean polygons. (buffer(0) keeps one side of such an outline, now and then the smaller.)"""
    if p.is_valid: return p
    g = shapely.make_valid(p); g = [q for q in shapely.get_parts(g) if q.geom_type in ("Polygon", "MultiPolygon")]
    return shapely.union_all(g) if g else Polygon()

# ---- pieces ------------------------------------------------------------------------------------------------------------------------------

@nb.njit(cache=True)
def _facets(z, m, cell, rms_max, turn):
    """Smooth cells (a plane through the 3 x 3 cells about them fits to rms_max) joined where their planes agree: labels 1.., 0 elsewhere."""
    H, W = z.shape; ok = np.zeros((H, W), np.bool_); gx = np.zeros((H, W), np.float32); gy = np.zeros((H, W), np.float32)
    for i in range(1, H - 1):
        for j in range(1, W - 1):
            if not m[i, j]: continue
            s = 0.; sx = 0.; sy = 0.; full = True
            for a in range(-1, 2):
                for b in range(-1, 2):
                    if not m[i + a, j + b]: full = False; break
                    v = z[i + a, j + b]; s += v; sx += b * v; sy += a * v
                if not full: break
            if not full: continue
            s /= 9; sx /= 6; sy /= 6; e = 0.
            for a in range(-1, 2):
                for b in range(-1, 2): d = z[i + a, j + b] - s - sx * b - sy * a; e += d * d
            if e / 9 <= rms_max * rms_max: ok[i, j] = True; gx[i, j] = sx; gy[i, j] = sy
    lab = np.zeros((H, W), np.int32); n = 0; stack = np.empty((H * W, 2), np.int32)
    for i in range(H):
        for j in range(W):
            if not ok[i, j] or lab[i, j]: continue
            n += 1; lab[i, j] = n; stack[0, 0] = i; stack[0, 1] = j; top = 1
            while top:
                top -= 1; a, b = stack[top, 0], stack[top, 1]
                for k in range(4):
                    c = a + (1 if k == 0 else -1 if k == 1 else 0); d = b + (1 if k == 2 else -1 if k == 3 else 0)
                    if not ok[c, d] or lab[c, d]: continue
                    if abs(gx[a, b] - gx[c, d]) + abs(gy[a, b] - gy[c, d]) > turn * cell: continue
                    p = z[a, b] + (gx[a, b] + gx[c, d]) * .5 * (d - b) + (gy[a, b] + gy[c, d]) * .5 * (c - a)
                    if abs(z[c, d] - p) > rms_max * 1.6: continue
                    lab[c, d] = n; stack[top, 0] = c; stack[top, 1] = d; top += 1
    return lab, n

@nb.njit(cache=True)
def _grow(z, m, lab, P, tol):
    """Give unlabelled cells of the mask the neighbouring label whose plane P[l] = (a, b, c) comes nearest to their height, within tol, until none is left."""
    H, W = z.shape; todo = [(i, j) for i in range(1, H - 1) for j in range(1, W - 1) if m[i, j] and lab[i, j] == 0]
    while todo:
        new = [(0, 0, 0)]; new.pop(); rest = [(0, 0)]; rest.pop()
        for i, j in todo:
            best = 0; bc = tol
            for k in range(4):
                l = lab[i + (1 if k == 0 else -1 if k == 1 else 0), j + (1 if k == 2 else -1 if k == 3 else 0)]
                if l > 0:
                    c = abs(z[i, j] - (P[l, 0] * j + P[l, 1] * i + P[l, 2]))
                    if c < bc: bc = c; best = l
            if best: new.append((i, j, best))
            else: rest.append((i, j))
        if not new: break
        for i, j, l in new: lab[i, j] = l
        todo = rest

@nb.njit(cache=True)
def _majority(lab, m, it):
    """Smooth label borders: a cell takes a label that at least 5 of its 8 neighbours hold (outside counts as a label, but the mask stays)."""
    H, W = lab.shape
    for _ in range(it):
        out = lab.copy()
        for i in range(1, H - 1):
            for j in range(1, W - 1):
                if not m[i, j]: continue
                me = lab[i, j]; same = 0; best = 0; bn = 0
                for a in range(-1, 2):
                    for b in range(-1, 2):
                        l = lab[i + a, j + b]
                        if l == me: same += 1
                        if l == 0 or l == me: continue
                        c = 0
                        for a2 in range(-1, 2):
                            for b2 in range(-1, 2): c += lab[i + a2, j + b2] == l
                        if c > bn: bn = c; best = l
                if bn >= 5 or (same <= 2 and bn >= 3): out[i, j] = best
        lab[:] = out

def _borders(lab):
    """Lengths (cells) of the borders between labels: {(a, b): n}, a < b, 0 the outside."""
    out = {}
    for p, q in ((lab[:, 1:], lab[:, :-1]), (lab[1:], lab[:-1])):
        d = p != q; a, b = np.minimum(p[d], q[d]).astype(np.int64), np.maximum(p[d], q[d]).astype(np.int64)
        k, c = np.unique(a << 32 | b, return_counts=True)
        for kk, cc in zip(k.tolist(), c.tolist()): t = (kk >> 32, kk & 0xffffffff); out[t] = out.get(t, 0) + cc
    return out

def pieces(z, m, cell, amin, join, slants=True, fixed=None, layer=2.5, walls=False):
    """Label the mask's cells by roof piece. amin: smallest piece, m2; join: flat pieces closer than this in height are one. `fixed` (int array, 0 none)
    pre-labels cells (crowns). `walls`: roofs of one height stay apart where a parapet runs between them. Returns lab (1..n, 0 outside) and info {label: {"h", "area", "plane": (a, b, c) per cell or None, "fixed"}}."""
    H, W = z.shape; m = m.copy(); m[[0, -1]] = False; m[:, [0, -1]] = False
    free = m if fixed is None else m & (fixed == 0)
    fac, n = _facets(z, free, cell, .16 + .14 * cell, .5)
    info = {}; lab = np.zeros((H, W), np.int32); nxt = 1; planes = [(0., 0., 0.)]
    def add(cells, plane, h, fx=0, slant=False):
        nonlocal nxt
        lab[cells] = nxt; info[nxt] = dict(h=float(h), area=0, plane=plane if slant else None, fixed=fx); planes.append(plane); nxt += 1
    c2 = cell * cell
    if n:
        cnt = np.bincount(fac.ravel(), minlength=n + 1); order = np.argsort(fac.ravel(), kind="stable"); start = np.concatenate([[0], np.cumsum(cnt)])
        for l in range(1, n + 1):
            if cnt[l] * c2 < max(2.0, 4 * c2): continue
            idx = order[start[l]:start[l + 1]]; i, j = idx // W, idx % W; v = z.ravel()[idx]; lo, hi = _pct(v, .04, .96)
            if hi - lo < 1.0: add((i, j), (0., 0., float(_med(v))), _med(v)); continue
            M = np.stack([j, i, np.ones(len(i))], 1).astype(np.float64); p = np.linalg.lstsq(M, v, rcond=None)[0]; r = v - M @ p; g = np.abs(r) < 2.5 * r.std() + .05
            p = np.linalg.lstsq(M[g], v[g], rcond=None)[0]; rms = float(np.sqrt(np.mean((v[g] - M[g] @ p) ** 2))); slope = math.hypot(p[0], p[1]) / cell
            if hi - lo < 1.6 and slope < .07: add((i, j), (0., 0., float(_med(v))), _med(v))
            elif rms < .35 + .35 * min(slope, 1.) and slope < 2.2: add((i, j), tuple(p), _med(v), slant=slants and cnt[l] * c2 >= max(amin, 12))
            else:       # a curved roof: steps of `layer`
                k = np.floor((v - lo) / layer).clip(0).astype(int)
                for q in np.unique(k): s = k == q; add((i[s], j[s]), (0., 0., float(_med(v[s]))), _med(v[s]))
    if fixed is not None:
        for f in np.unique(fixed[fixed > 0]): c = np.nonzero((fixed == f) & m); add(c, (0., 0., float(np.min(z[c]))), np.min(z[c]), int(f))
    P = np.array(planes)
    if nxt > 1: _grow(z, m, lab, P, .8 + .4 * cell)
    # What no plane explains: rough plant, sculpted tops. In lumps of the smallest piece or more they are pieces of their own, in steps where they are high.
    left = (m & (lab == 0)).astype(np.uint8)
    if left.any():
        k, comp, st, _ = cv2.connectedComponentsWithStats(left, connectivity=4)
        for q in range(1, k):
            if st[q, 4] * c2 < amin: continue
            x, y, w, h = st[q, :4]; s = (slice(y, y + h), slice(x, x + w)); c = comp[s] == q
            core = cv2.erode(np.pad(c.astype(np.uint8), 1), np.ones((3, 3), np.uint8))[1:-1, 1:-1]
            if core.sum() * c2 < .15 * amin: continue
            v = z[s][c]; lo, hi = _pct(v, .1, .9); i, j = np.nonzero(c); i += y; j += x; steps = 1 if hi - lo < 1.6 * layer else int(math.ceil((hi - lo) / (1.3 * layer)))
            b = np.clip(np.floor((v - lo) / max(hi - lo, 1e-3) * steps), 0, steps - 1).astype(int)
            # steps too small to stand alone go with the next lower: alone they would be taken for crumbs of the roof below
            n_ = np.bincount(b, minlength=steps); to_ = np.arange(steps); acc = 0
            for t in range(steps - 1, 0, -1):
                acc += n_[t]
                if acc * c2 < 1.2 * amin: to_[to_ == t] = t - 1
                else: acc = 0
            b = to_[b]
            for t in range(steps):
                r = b == t
                if r.any(): add((i[r], j[r]), (0., 0., float(_med(v[r]))), _med(v[r]))
    if nxt == 1: v = z[m]; add(np.nonzero(m), (0., 0., float(_med(v))) , _med(v))
    _grow(z, m, lab, np.array(planes), 1e9)
    lab[~m] = 0
    # Labels that fell apart become separate, then neighbours merge: nearly equal roofs first, then what is too small to draw.
    lab, info = _split(lab, info)
    lab, info = _merge(z, lab, info, cell, amin, join, walls)
    _majority(lab, m, 2 if cell < .9 else 1)
    lab, info = _split(lab, info)
    return _merge(z, lab, info, cell, amin, join, walls)

def _split(lab, info):
    out = np.zeros_like(lab); n = 1; ni = {}
    k, comp = _components(lab)
    ids = np.zeros(k + 1, np.int64); f = np.flatnonzero(comp.ravel()); u, at = np.unique(comp.ravel()[f], return_index=True); src = lab.ravel()[f[at]]
    for q, l in zip(u.tolist(), src.tolist()): ids[q] = n; ni[n] = dict(info[l]); n += 1
    return ids[comp].astype(np.int32), ni

@nb.njit(cache=True)
def _components(lab):
    H, W = lab.shape; out = np.zeros((H, W), np.int32); st = np.empty((H * W, 2), np.int32); n = 0
    for i in range(H):
        for j in range(W):
            if lab[i, j] == 0 or out[i, j]: continue
            n += 1; out[i, j] = n; st[0, 0] = i; st[0, 1] = j; t = 1; l = lab[i, j]
            while t:
                t -= 1; a, b = st[t, 0], st[t, 1]
                for k in range(4):
                    c = a + (1 if k == 0 else -1 if k == 1 else 0); d = b + (1 if k == 2 else -1 if k == 3 else 0)
                    if 0 <= c < H and 0 <= d < W and lab[c, d] == l and not out[c, d]: out[c, d] = n; st[t, 0] = c; st[t, 1] = d; t += 1
    return n, out

def _merge(z, lab, info, cell, amin, join, walls=False):
    n = max(info) + 1 if info else 1; area = np.bincount(lab.ravel(), minlength=n).astype(float) * cell * cell; adj = {l: {} for l in info}
    for (a, b), c in _borders(lab).items():
        if a: adj[a][b] = c; adj[b][a] = c
    ridge = {}
    if walls:       # the length of each border along which something 0.4 m or more over both roofs stands within a metre
        zd = cv2.dilate(z, np.ones((3, 3), np.uint8), iterations=max(1, int(round(.8 / cell)))); hh = np.zeros(n); hh[list(info)] = [d["h"] for d in info.values()]
        for p, q, u, v in ((lab[:, 1:], lab[:, :-1], zd[:, 1:], zd[:, :-1]), (lab[1:], lab[:-1], zd[1:], zd[:-1])):
            d = (p != q) & (p > 0) & (q > 0); a, b = p[d], q[d]; e = np.minimum(u[d], v[d]) > np.maximum(hh[a], hh[b]) + .4; k, c = np.unique(np.minimum(a, b)[e].astype(np.int64) << 32 | np.maximum(a, b)[e], return_counts=True)
            for kk, cc in zip(k.tolist(), c.tolist()): t = (kk >> 32, kk & 0xffffffff); ridge[t] = ridge.get(t, 0) + cc
    apart = lambda a, b, L: ridge.get((min(a, b), max(a, b)), 0) * cell > max(5., .55 * L * cell) and min(area[a], area[b]) > 35
    to = np.arange(n); H = {l: d["h"] for l, d in info.items()}
    def fuse(a, b):         # b goes into a, which keeps its height (the larger area's)
        to[to == b] = a; area[a] += area[b]
        for q, c in adj.pop(b).items():
            adj[q].pop(b, None)
            if ridge and q != a: k = (min(a, q), max(a, q)); ridge[k] = ridge.get(k, 0) + ridge.pop((min(b, q), max(b, q)), 0)
            if q != a: adj[a][q] = adj[a].get(q, 0) + c; adj[q][a] = adj[a][q]
        info.pop(b); H.pop(b)
    flat = lambda l: info[l]["plane"] is None and not info[l]["fixed"]
    import heapq
    q = [(abs(H[a] - H[b]), a, b) for a in adj for b in adj[a] if a < b and flat(a) and flat(b)]; q = [t for t in q if t[0] < join]; heapq.heapify(q)
    while q:
        d, a, b = heapq.heappop(q)
        if a not in H or b not in H or b not in adj[a] or abs(abs(H[a] - H[b]) - d) > 1e-6 or ridge and apart(a, b, adj[a][b]): continue
        if area[a] < area[b]: a, b = b, a
        h = (H[a] * area[a] + H[b] * area[b]) / (area[a] + area[b]); fuse(a, b); H[a] = info[a]["h"] = h
        for c in adj[a]:
            if flat(c) and abs(H[c] - h) < join: heapq.heappush(q, (abs(H[c] - h), min(a, c), max(a, c)))
    # Too small to draw: under amin, or under three times that where it is hardly a step either.
    crumb = lambda l: not info[l]["fixed"] and (area[l] < amin or area[l] < 3 * amin and info[l]["plane"] is None and min((abs(H[c] - H[l]) for c in adj[l]), default=0) < 1.6)
    small = [(area[l], l) for l in info if crumb(l)]; heapq.heapify(small)
    while small:
        s, l = heapq.heappop(small)
        if l not in info or area[l] > s + 1e-9: continue
        nb_ = [(abs(H[c] - H[l]) - .02 * k, c) for c, k in adj[l].items() if not info[c]["fixed"]] or [(0, c) for c in adj[l]]
        if not nb_: continue
        c = min(nb_)[1]; fuse(c, l)
        if crumb(c): heapq.heappush(small, (area[c], c))
    lab = to[lab].astype(np.int32)
    for l in info: info[l]["area"] = float(area[l])
    # Heights again from the cells (inner ones where there are enough): merging kept the parts' medians.
    order = np.argsort(lab.ravel(), kind="stable"); c = np.bincount(lab.ravel(), minlength=n); s = np.concatenate([[0], np.cumsum(c)]); zr = z.ravel()
    for l, d in info.items():
        if d["plane"] is None and not d["fixed"] and c[l]: d["h"] = float(_med(zr[order[s[l]:s[l + 1]]]))
    return lab, info

# ---- buildings in a block ----------------------------------------------------------------------------------------------------------------

def houses(z, m, ground, cell, amin=20.):
    """Split a block that one old outline covers into its buildings by what their roofs say: pieces of roof (pieces()) belong together when one stands on the other
    (most of its border is with it), when the lower is a narrow terrace along the higher, or when it is plant, a light well's bottom or a yard shed; else a step between two
    roofs is a party wall. Returns labels 1.. on the mask. (INFERRED: roofs of one height side by side stay one building unless a parapet divides them.)"""
    lab, info = pieces(z, m, cell, amin, 1.0 + .3 * cell, slants=False, layer=4., walls=True)
    if len(info) < 2: return (lab > 0).astype(np.int32)
    B = {l: {} for l in info}; out = {l: 0. for l in info}
    for (a, b), c in _borders(lab).items():
        c *= cell
        if a: B[a][b] = c; B[b][a] = c
        else: out[b] = c
    A = {l: d["area"] for l, d in info.items()}; Hh = {l: d["h"] - ground for l, d in info.items()}; top = dict(A); to = {l: l for l in info}; big = dict(A); hmax = dict(Hh)
    per = lambda l: out[l] + sum(B[l].values())
    def fuse(a, b):         # b into a: a building's height is its largest roof's for the comparisons, hmax its tallest
        for q, c in B.pop(b).items():
            B[q].pop(b)
            if q != a: B[a][q] = B[a].get(q, 0) + c; B[q][a] = B[a][q]
        out[a] += out.pop(b); A[a] += A.pop(b); hb, bb = Hh.pop(b), big.pop(b)
        if bb > big[a]: big[a] = bb; Hh[a] = hb
        hmax[a] = max(hmax[a], hmax.pop(b)); to[b] = a
    def why(l, q):          # a score when l should join q, else 0
        c = B[l][q]; p = per(l); f = c / p; w = 2 * A[l] / p; dz = Hh[l] - Hh[q]
        if A[l] < 45: return 3 + f
        if dz > 0 and f > .55: return 2 + f                                                 # stands on it
        if dz > 0 and f > .38 and A[l] < .3 * A[q]: return 1.5 + f
        if dz < 0 and w < (3.2 if hmax[q] < 40 else 5.) and f > .3: return 2 + f            # a terrace or a strip along it
        if dz < 0 and Hh[l] < 7 and hmax[q] > 9 and A[l] < 160: return 1 + f                # a yard building
        if hmax[l] > 45 and hmax[q] > 45 and f > .22 and abs(dz) < .3 * max(hmax[l], hmax[q]) and (A[l] < 700 or A[l] < .7 * A[q]): return 1 + f    # a tower's steps
        if Hh[l] > 4.5 * math.sqrt(A[l]) and A[l] < 600 and f > .2 and hmax[q] > .6 * Hh[l]: return 1 + f        # too slender to stand alone
        if min(hmax[l], hmax[q]) > 85 and f > .22: return 1 + f                             # wings of a skyscraper
        if abs(dz) < 1.2 and f > .2 and A[l] < 90: return .5 + f
        return 0
    while True:
        n = len(B)
        for l in sorted(B, key=lambda t: A[t]):
            if l not in B: continue
            best = None
            for q in B[l]:
                if A[l] > A[q] and not (Hh[l] > Hh[q] and B[l][q] > .55 * per(l)): continue
                t = why(l, q)
                if t and (best is None or t > best[0]): best = (t, q)
            if best: fuse(best[1], l)
        if len(B) == n: break
    r = np.zeros(max(info) + 1, np.int32); num = {}
    for l in info:
        k = l
        while to[k] != k: k = to[k]
        r[l] = num.setdefault(k, len(num) + 1)
    return r[lab]

# ---- crowns ------------------------------------------------------------------------------------------------------------------------------

def crowns(z, m, cell, ang, step=2.0, amin=25.0, hmin=4.5):
    """Tapering tops: where the sets of cells above height h shrink steadily about one centre (a pyramid, a dome, a hipped roof, a lantern).
    Returns fixed (int labels) and [{"label", "levels": [(h, centre x, centre y, extent u, extent v, area)] from the foot up, in cells}]: u, v along `ang`."""
    H, W = z.shape; fixed = np.zeros((H, W), np.int32); out = []
    v = z[m]
    if v.size == 0: return fixed, out
    lo, hi = float(np.percentile(v, 2)), float(v.max())
    if hi - lo < hmin: return fixed, out
    hs = np.arange(hi - .3, lo + .5, -step)
    if len(hs) > 260: hs = hs[:260]
    c2 = cell * cell; ca, sa = math.cos(ang), math.sin(ang)
    chains = [];             # a chain: [(h, area, cx, cy, eu, ev, mask box, comp id)]
    zz = np.where(m, z, -1e9)
    for h in hs:
        n, comp, st, cen = cv2.connectedComponentsWithStats((zz >= h).astype(np.uint8), connectivity=8); own = {}
        for c in chains:
            if c["done"]: continue
            i, j = c["seed"]; own.setdefault(int(comp[i, j]), []).append(c)
        for q in range(1, n):
            a = st[q, 4] * c2; cs = own.get(q, [])
            if not cs:
                x, y, w, hh = st[q, :4]; s = comp[y:y + hh, x:x + w] == q; i, j = np.unravel_index(np.argmax(np.where(s, z[y:y + hh, x:x + w], -1e9)), s.shape)
                chains.append(dict(seed=(i + y, j + x), rows=[], done=False)); cs = [chains[-1]]
            big = max(cs, key=lambda c: c["rows"][-1][1] if c["rows"] else 0)
            for c in cs:
                if c is not big: c["done"] = True; c["end"] = "joined"
            others = sum(c["rows"][-1][1] for c in cs if c is not big and c["rows"])
            if others > .35 * a: big["done"] = True; continue
            x, y, w, hh = st[q, :4]; ii, jj = np.nonzero(comp[y:y + hh, x:x + w] == q); X = jj + x + .5; Y = ii + y + .5; U = X * ca + Y * sa; V = -X * sa + Y * ca
            # extents from the second moments' box would round corners off: the 1 % and 99 % marks keep them and drop stray cells
            nq = len(U); k0 = nq // 100; k1 = nq - 1 - k0; U.partition((k0, k1)); V.partition((k0, k1)); u0, u1, v0, v1 = U[k0], U[k1], V[k0], V[k1]
            big["rows"].append((float(h), a, (u0 + u1) / 2, (v0 + v1) / 2, (u1 - u0) + 1, (v1 - v0) + 1))
        for c in chains:
            if not c["done"] and c["rows"] and c["rows"][-1][0] != float(h): c["done"] = True
    lab = 0
    for c in chains:
        r = c["rows"]
        if len(r) < 3: continue
        a = np.array([q[1] for q in r]); best = 0; k = 0; still = 0
        while k + 1 < len(r):
            g = a[k + 1] / a[k]; sh = math.hypot(r[k + 1][2] - r[k][2], r[k + 1][3] - r[k][3]) * cell; size = math.sqrt(a[k + 1])
            if a[k + 1] > 45 and g > (2.6 if a[k + 1] < 350 else 1.75) or sh > .14 * size + .8: break
            still = still + 1 if g < 1.035 and a[k] >= 1.6 * amin else 0
            if still >= 3: k -= 2; break
            k += 1
        k = max(k, 0)
        while k > 0 and a[k] / a[k - 1] < 1.035: k -= 1
        if k < 2 or a[k] < amin: continue
        drop = a[k] - a[0]; steps = a[1:k + 1] - a[:k]; height = r[0][0] - r[k][0]
        if height < hmin or a[0] > .55 * a[k] or steps.max() > .5 * drop + 6: continue
        # The set at the foot must be its own box or its inscribed ellipse, more or less: a crossing of wings is no loft.
        eu, ev = r[k][4] * cell, r[k][5] * cell
        if a[k] < .62 * eu * ev: continue
        i, j = c["seed"]; n, comp = cv2.connectedComponents((zz >= r[k][0]).astype(np.uint8), connectivity=8); s = comp == comp[i, j]
        if (fixed[s] > 0).any(): continue
        f = dict(label=lab + 1, levels=[(q[0], q[2] * ca - q[3] * sa, q[2] * sa + q[3] * ca, q[4], q[5], q[1]) for q in r[k::-1]], fill=float(a[k] / (eu * ev)))
        # and the solid must be what is there: a frame round an open top shrinks as steadily as a dome does
        e = np.abs(crown_surface(f, z.shape, ang)[s] - z[s]); e.sort()
        if e[len(e) // 2] > .3 + .15 * step + .045 * height or e[int(.85 * len(e))] > max(1.3, .5 + .08 * height) + .25 * (step - 1.5): continue
        lab += 1; fixed[s] = lab; out.append(f)
    return fixed, out

def crown_surface(f, shape, ang):
    """Heights of a crown's solid over the window's cells: boxes (ellipses where its foot is round) between the levels."""
    i, j = np.mgrid[:shape[0], :shape[1]]; ca, sa = math.cos(ang), math.sin(ang); U = (j + .5) * ca + (i + .5) * sa; V = -(j + .5) * sa + (i + .5) * ca; L = f["levels"]; out = np.full(shape, L[0][0], np.float32); last = np.full(shape, 1e9)
    for k, (h, cx, cy, eu, ev, _) in enumerate(L):
        du, dv = np.abs(U - (cx * ca + cy * sa)) / (eu / 2), np.abs(V - (-cx * sa + cy * ca)) / (ev / 2); r = np.maximum(du, dv) if f["fill"] > .87 else np.hypot(du, dv); up = L[k + 1][0] if k + 1 < len(L) else h; q = r <= 1; out[q] = h + (up - h) * np.clip(1 - r[q], 0, 1) * .5
    return out

# ---- borders -----------------------------------------------------------------------------------------------------------------------------

@nb.njit(cache=True)
def _trace(lab):
    """Every label's border loops on the grid's corners, the label on the left (counter-clockwise outside, holes clockwise). Corners as i * (W + 1) + j.
    Returns points, loop starts, loop labels, and per point 1 where borders branch."""
    H, W = lab.shape; W1 = W + 1; g = lambda i, j: lab[i, j] if 0 <= i < H and 0 <= j < W else 0
    # directed edges: 0 east (label above/north side = row i), 1 north, 2 west, 3 south; left of east-going edge on corner row i is cell row i
    used = np.zeros(((H + 1) * W1, 4), np.bool_); pts = []; starts = [0]; labels = []; node = []
    for i0 in range(H):
        for j0 in range(W):
            l = lab[i0, j0]
            if l == 0: continue
            # start on the cell's south edge (going east) if it is a border
            if g(i0 - 1, j0) == l or used[i0 * W1 + j0, 0]: continue
            i, j, d = i0, j0, 0
            while True:
                used[i * W1 + j, d] = True
                a, b, c, e = g(i, j), g(i, j - 1), g(i - 1, j - 1), g(i - 1, j)      # cells round this corner: NE NW SW SE
                k = 1 + (b != a) + (c != a and c != b) + (e != a and e != b and e != c)
                cross = (a == c and b == e and a != b)
                pts.append(i * W1 + j); node.append(1 if k >= 3 or cross else 0)
                if d == 0: j += 1
                elif d == 1: i += 1
                elif d == 2: j -= 1
                else: i -= 1
                # turn: prefer left (keeps diagonal cells of one label apart: 4-connected)
                for t in (1, 0, 3, 2):
                    n = (d + t) % 4
                    if n == 0: L, R = g(i, j), g(i - 1, j)
                    elif n == 1: L, R = g(i, j - 1), g(i, j)
                    elif n == 2: L, R = g(i - 1, j - 1), g(i, j - 1)
                    else: L, R = g(i - 1, j), g(i - 1, j - 1)
                    if L == l and R != l: d = n; break
                if i == i0 and j == j0 and d == 0: break
            starts.append(len(pts)); labels.append(l)
    return np.array(pts, dtype=np.int64), np.array(starts, dtype=np.int64), np.array(labels, dtype=np.int64), np.array(node, dtype=np.int8)

@nb.njit(cache=True)
def _dp(x, y, tol):
    n = len(x); keep = np.zeros(n, np.bool_); keep[0] = keep[-1] = True; st = [(0, n - 1)]
    while st:
        a, b = st.pop()
        if b <= a + 1: continue
        dx, dy = x[b] - x[a], y[b] - y[a]; L = math.hypot(dx, dy); best = -1.; at = a
        for k in range(a + 1, b):
            d = abs((x[k] - x[a]) * dy - (y[k] - y[a]) * dx) / L if L > 1e-9 else math.hypot(x[k] - x[a], y[k] - y[a])
            if d > best: best = d; at = k
        if best > tol: keep[at] = True; st.append((a, at)); st.append((at, b))
    return keep

def main_angle(segs):
    """The direction (radians, 0..pi/2) most of the length of [(dx, dy)] runs along, modulo a right angle."""
    if len(segs) == 0: return 0.
    s = np.asarray(segs); L = np.hypot(s[:, 0], s[:, 1]); a = np.arctan2(s[:, 1], s[:, 0]) % (math.pi / 2); w = L ** 1.5
    h, _ = np.histogram(a, 90, (0, math.pi / 2), weights=w); h = h + np.roll(h, 1) + np.roll(h, -1); c = (np.argmax(h) + .5) * math.pi / 180
    d = (a - c + math.pi / 4) % (math.pi / 2) - math.pi / 4; k = np.abs(d) < .05
    return float((c + (np.sum(d[k] * w[k]) / max(np.sum(w[k]), 1e-9))) % (math.pi / 2))

def regularise(lab, cell, x0, y0, tol, ang=None):
    """Polygons of every label with shared, straightened borders. (x0, y0): the window's south-west corner. Returns ({label: Polygon or MultiPolygon}, ang)."""
    H, W = lab.shape; W1 = W + 1
    pts, starts, labels, node = _trace(lab)
    if len(labels) == 0: return {}, 0.
    px = (pts % W1).astype(np.float64) * cell; py = (pts // W1).astype(np.float64) * cell
    arcs = {}; loops = []           # arcs: key -> (vertex ids, raw x, raw y)
    for k in range(len(labels)):
        a, b = starts[k], starts[k + 1]; idx = np.arange(a, b); nd = np.flatnonzero(node[a:b])
        chain = []
        if len(nd) == 0:            # an island: start at its extreme corner so that both sides cut it alike, and halve it at the point farthest off
            s = int(np.argmin(pts[a:b])); idx = np.roll(idx, -s); idx = np.append(idx, idx[0]); d = np.hypot(px[idx] - px[idx[0]], py[idx] - py[idx[0]]); q = np.flatnonzero(d > d.max() - 1e-6); f = int(q[np.argmin(pts[idx[q]])])
            segs = [idx[:f + 1], idx[f:]]
        else:
            idx = np.roll(idx, -int(nd[0])); nd = np.append(nd - nd[0], len(idx)); idx = np.append(idx, idx[0]); segs = [idx[nd[t]:nd[t + 1] + 1] for t in range(len(nd) - 1)]
        for s in segs:
            v = pts[s]; rev = (v[-1], v[-2]) < (v[0], v[1])
            if rev: s = s[::-1]; v = v[::-1]
            key = (int(v[0]), int(v[1]), int(v[-1]), len(v))
            if key not in arcs: arcs[key] = s
            chain.append((key, rev))
        loops.append((int(labels[k]), chain))
    # Simplify every arc; the runs between kept points.
    runs = []; keep = {}
    for key, s in arcs.items():
        x, y = px[s], py[s]; k = np.flatnonzero(_dp(x, y, tol)); keep[key] = [int(pts[s[t]]) for t in k]
        for a, b in zip(k[:-1], k[1:]):
            # the border as the middles of its cell edges: the stairs of a slanting wall even out
            mx = (x[a:b] + x[a + 1:b + 1]) / 2; my = (y[a:b] + y[a + 1:b + 1]) / 2
            runs.append((int(pts[s[a]]), int(pts[s[b]]), x[b] - x[a], y[b] - y[a], mx, my))
    if ang is None: ang = main_angle([(r[2], r[3]) for r in runs])
    ca, sa = math.cos(ang), math.sin(ang)
    vid = {}
    for r in runs: vid.setdefault(r[0], len(vid)); vid.setdefault(r[1], len(vid))
    n = len(vid); raw = np.array(list(vid)); vx = (raw % W1) * cell; vy = (raw // W1) * cell; U = vx * ca + vy * sa; V = -vx * sa + vy * ca
    # Union-find over the vertices' u and v: a run along v fixes one u for both its ends.
    par = np.arange(2 * n); 
    def find(a):
        while par[a] != a: par[a] = par[par[a]]; a = par[a]
        return a
    S = np.zeros(2 * n); G = np.zeros(2 * n); lines = [[] for _ in range(n)]; links = []
    def note(a, val, w): r = find(a); S[r] += val * w; G[r] += w
    # the long runs first: they say where a wall is. A run that lies off the wall it would join by more than the tolerance stays a slanting one, so that a gentle curve
    # is not pulled straight piece by piece.
    for a, b, dx, dy, mx, my in sorted(runs, key=lambda r: (-math.hypot(r[2], r[3]), r[0], r[1])):
        a, b = vid[a], vid[b]
        if a == b: continue
        L = math.hypot(dx, dy); du, dv = dx * ca + dy * sa, -dx * sa + dy * ca; mu, mv = mx * ca + my * sa, -mx * sa + my * ca
        lim = math.sin(math.radians(9)) if L > 12 else math.sin(math.radians(15)) if L > 5 else math.sin(math.radians(32)) if L > 2.2 else .75
        for k, along, off, m in ((0, dv, du, mu), (1, du, dv, mv)):
            if abs(off) <= min(lim * L, 1.6 + 1.2 * cell) and abs(along) > abs(off):
                p, q = find(k * n + a), find(k * n + b); mean = float(np.mean(m))
                if any(G[t] > 0 and abs(S[t] / G[t] - mean) > 1.1 * tol + .3 for t in (p, q)): continue
                if p != q: par[q] = p; S[p] += S[q]; G[p] += G[q]
                note(p, mean, L); links.append((L, 1 - k, a, b)); break
        else:
            c = np.array([mu.mean(), mv.mean()]); d = np.stack([mu, mv], 1) - c
            if len(mu) > 3: _, _, vt = np.linalg.svd(d, full_matrices=False); t = vt[0]
            else: t = np.array([du, dv]) / L
            nrm = np.array([-t[1], t[0]]); lines[a].append((nrm, float(nrm @ c), L)); lines[b].append((nrm, float(nrm @ c), L))
    # Short jogs: a run shorter than the tolerance between two parallel walls makes them one wall.
    for L, k, a, b in sorted(links, key=lambda t: t[:4]):
        if L > 1.25 * tol: break
        p, q = find(k * n + a), find(k * n + b)
        if p != q and G[p] > 0 and G[q] > 0 and abs(S[p] / G[p] - S[q] / G[q]) < 1.25 * tol: par[q] = p; S[p] += S[q]; G[p] += G[q]
    X = np.empty(n); Y = np.empty(n)
    for a in range(n):
        p, q = find(a), find(n + a); u = S[p] / G[p] if G[p] > 0 else None; v = S[q] / G[q] if G[q] > 0 else None
        if (u is None or v is None) and lines[a]:
            # free directions: where the fitted slanting walls meet, held to the raster's corner by a small weight
            A = [[.05, 0], [0, .05]]; B = [.05 * U[a], .05 * V[a]]
            for nr, c, L in lines[a]: w = min(L, 10) / 10 + .1; A.append([nr[0] * w, nr[1] * w]); B.append(c * w)
            A = np.array(A); B = np.array(B)
            if u is not None: v = float((A[:, 1] @ (B - A[:, 0] * u)) / (A[:, 1] @ A[:, 1]))
            elif v is not None: u = float((A[:, 0] @ (B - A[:, 1] * v)) / (A[:, 0] @ A[:, 0]))
            else: u, v = np.linalg.lstsq(A, B, rcond=None)[0]
        if u is None or abs(u - U[a]) > 2.5 * tol + 1.5: u = U[a] if u is None or G[p] == 0 else u
        if v is None or abs(v - V[a]) > 2.5 * tol + 1.5: v = V[a] if v is None or G[q] == 0 else v
        X[a] = x0 + u * ca - v * sa; Y[a] = y0 + u * sa + v * ca
    out = {}
    shells = {}; holes = {}
    for l, chain in loops:
        ids = []
        for key, rev in chain:
            k = keep[key]; k = k[::-1] if rev else k; ids += [vid[t] for t in k[:-1]]
        r = []
        for t in ids:
            p = (X[t], Y[t])
            if not r or abs(p[0] - r[-1][0]) + abs(p[1] - r[-1][1]) > 1e-6: r.append(p)
        if len(r) > 1 and abs(r[0][0] - r[-1][0]) + abs(r[0][1] - r[-1][1]) <= 1e-6: r.pop()
        (shells if _ccw(chain, arcs, px, py) else holes).setdefault(l, []).append(r)
    for l, sh in shells.items():
        g = [Polygon(r) for r in sh if len(r) >= 3]; g = [q for q in map(fix, g) if not q.is_empty]
        if not g: continue
        g = shapely.union_all(g) if len(g) > 1 else g[0]
        h = [Polygon(r) for r in holes.get(l, []) if len(r) >= 3]
        if h: g = g.difference(shapely.union_all([fix(p) for p in h]))
        if not g.is_empty: out[l] = g
    return _coverage(out, lab, cell, x0, y0), ang

def _coverage(polys, lab, cell, x0, y0):
    """Straightening moves slanting borders a little across each other here and there. Cut all outlines at each other and give every face to one piece, so that the
    pieces tile the building exactly and unions of them are quick and clean."""
    if len(polys) < 2: return polys
    ids = list(polys); arr = np.array([polys[l] for l in ids], dtype=object); flat = shapely.get_parts(arr)
    if shapely.coverage_is_valid(flat): return polys
    faces = shapely.get_parts(shapely.polygonize([shapely.set_precision(shapely.union_all(shapely.boundary(arr), grid_size=1e-3), 1e-3)])); faces = faces[shapely.area(faces) > 1e-4]
    if len(faces) == 0: return polys
    pt = shapely.point_on_surface(faces); X, Y = shapely.get_x(pt), shapely.get_y(pt); tree = shapely.STRtree(arr); hits = {}
    for f, a in zip(*tree.query(pt, predicate="intersects").tolist()): hits.setdefault(f, []).append(ids[a])
    H, W = lab.shape; i = np.clip(((Y - y0) / cell).astype(int), 0, H - 1); j = np.clip(((X - x0) / cell).astype(int), 0, W - 1); at = lab[i, j]; own = {}
    for f in range(len(faces)):
        c = hits.get(f)
        if not c: continue
        own.setdefault(int(at[f]) if int(at[f]) in c else c[0], []).append(faces[f])
    out = {}
    for l, fs in own.items():
        try: g = shapely.coverage_union_all(fs) if len(fs) > 1 else fs[0]
        except Exception: g = shapely.union_all(fs)
        out[l] = g
    return out

def _ccw(chain, arcs, px, py):
    a = 0.
    for key, rev in chain:
        s = arcs[key]; x, y = px[s], py[s]; t = float(np.sum(x[:-1] * y[1:] - x[1:] * y[:-1])); a += -t if rev else t
    return a > 0

# ---- stacks ------------------------------------------------------------------------------------------------------------------------------

def rings_of(g, hole_min=6.0, amin=3.0, ang=0.):
    """Outlines without holes for a polygon: small holes are filled, a larger one is opened by cutting the polygon along the building's axis through it."""
    out = []; todo = [g]
    while todo:
        p = todo.pop()
        if p.is_empty: continue
        if p.geom_type != "Polygon":
            if hasattr(p, "geoms"): todo += list(p.geoms)
            continue
        if p.area < amin: continue
        h = [Polygon(r) for r in p.interiors]; h = [q for q in h if q.area >= hole_min]
        if not h: out.append(Polygon(p.exterior)); continue
        c = max(h, key=lambda q: q.area).representative_point(); L = 3000; dx, dy = math.cos(ang), math.sin(ang)
        if len(todo) + len(out) > 60: out.append(Polygon(p.exterior)); continue
        half = Polygon([(c.x - L * dx, c.y - L * dy), (c.x + L * dx, c.y + L * dy), (c.x + L * dx - L * dy, c.y + L * dy + L * dx), (c.x - L * dx - L * dy, c.y - L * dy + L * dx)])
        p = Polygon(p.exterior, [q.exterior for q in h]); todo += [p.intersection(half), p.difference(half)]
    return out

def tidy(p, eps=.06):
    """Drop points that carry no corner."""
    q = shapely.simplify(p, eps); return q if q.geom_type == "Polygon" and q.is_valid and len(q.exterior.coords) > 3 else p

def _join(P):
    """The union of pieces that share their borders point for point (fast), by the general way where they do not quite."""
    if len(P) == 1: return P[0]
    flat = [q for p in P for q in (p.geoms if hasattr(p, "geoms") else [p])]
    try:
        g = shapely.coverage_union_all(flat)
        if g.is_valid and abs(g.area - sum(q.area for q in flat)) < .02 * g.area: return g
    except Exception: pass
    return shapely.union_all(P)

def _comps(S, adj):
    """Connected groups of labels."""
    S = set(S); out = []
    while S:
        c = [S.pop()]; st = list(c)
        while st:
            for q in adj[st.pop()]:
                if q in S: S.discard(q); c.append(q); st.append(q)
        out.append(c)
    return out

def stack(polys, info, adj, ground, sink=.5):
    """The pieces as prisms standing on each other. polys: {label: Polygon}; adj: {label: set of labels}. Returns [{poly, base, top, level (0 at the ground), labels, leaf}]:
    `poly` may be a MultiPolygon. A part starts at the roof under it; where that roof's own prism is lower than the part (a thin terrace under a tall
    shaft), it starts where that prism starts, so that whatever stands on a part is no taller than it and a renderer may leave out the short ones first."""
    out = []; todo = [(sorted(polys), None)]
    while todo:
        S, parent = todo.pop(); lo = min(info[l]["h"] for l in S); base = ground if parent is None else parent["top"]
        # A step of under 1.6 m needs no slab under the whole of what stands higher: the low pieces alone, and the rest from the same roof beside them.
        if parent is not None and lo - base < 1.6 and len(S) > 1:
            low = [l for l in S if info[l]["h"] <= lo + .25]; high = {l for l in S if info[l]["h"] > lo + .25}
            if high and not any(info[l]["fixed"] or info[l]["plane"] is not None for l in low):
                for c in _comps(low, adj): p = dict(poly=_join([polys[l] for l in c]), base=base, base0=base, top=lo, level=parent["level"] + 1, labels=c, parent=parent, leaf=True, single=c[0] if len(c) == 1 else None); parent["leaf"] = False; out.append(p)
                todo += [(sorted(c), parent) for c in _comps(high, adj)]; continue
        g = _join([polys[l] for l in S])
        p = dict(poly=g, base=base, base0=base, top=lo, level=0 if parent is None else parent["level"] + 1, labels=S, parent=parent, leaf=True, single=S[0] if len(S) == 1 else None)
        if parent is not None: parent["leaf"] = False
        out.append(p)
        todo += [(sorted(c), p) for c in _comps({l for l in S if info[l]["h"] > lo + .25}, adj)]
    for p in out:
        q = p["parent"]
        if q is None: continue
        b = p["base"]
        while q is not None and q["top"] - q["base0"] < p["top"] - b: b = q["base0"]; q = q["parent"]
        p["base0"] = b
        p["base"] = b if q is None else b - sink
    return out
