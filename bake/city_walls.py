"""How the walls of every building answer the 2017 lidar: returns per square metre of wall and their median intensity (1064 nm). Masonry sends many bright returns back,
glass lets most of the light through or throws it away from the aircraft, so it answers seldom and dim: the one thing public data says about what a wall is made of.

A return counts when it lies in a cell within 1 m of an edge of the surface (a drop of 12 m or more between neighbouring cells), 4 m or more over the lower side and 4 m
or more under the higher; it belongs to the highest cell within that metre. The wall's area is that of the same edges, less those 8 m. Reads the raw tiles again
(city_points.py), streamed, none kept: what is kept is by place, not by building, so the buildings may be made anew without it.

Run: python3 bake/city_walls.py <from m> <to m from the focus> [jobs]: INPUTS/city/walls-<tile>.npz per tile; then, with the units there, INPUTS/city/walls.pickle
{(row, column, n): (median intensity, returns per m2)}; `gather` alone does only the last."""
import concurrent.futures as cf, glob, io, json, math, os, pickle, sys, time, urllib.request, zlib
import numpy as np, numba as nb, cv2
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import city, city_points as points  # noqa: E402
OUT = os.path.join(points.INPUTS, "city"); BINS = 32

@nb.njit(cache=True)
def edges(z, drop, cut, cell):
    """For cells within 1 m of an edge: the highest cell there (its index, -1 for none) and the heights between which a return is on its wall; and each cell's own wall area."""
    H, W = z.shape; at = np.full((H, W), -1, np.int64); lo = np.zeros((H, W), np.float32); hi = np.zeros((H, W), np.float32); area = np.zeros((H, W), np.float32); r = int(round(1 / cell))
    for i in range(r, H - r):
        for j in range(r, W - r):
            a = 1e9; b = -1e9; l = -1
            for u in range(-r, r + 1):
                for v in range(-r, r + 1):
                    q = z[i + u, j + v]
                    if q < a: a = q
                    if q > b: b = q; l = (i + u) * W + j + v
            if b - a > drop: at[i, j] = l; lo[i, j] = a + cut; hi[i, j] = b - cut
            for u, v in ((0, 1), (1, 0)):
                p, q = z[i, j], z[i + u, j + v]; w = max(0., abs(p - q) - 2 * cut) * cell * .79 if abs(p - q) > drop else 0.       # the stairs of a slanting edge are longer than it
                if p > q: area[i, j] += w
                else: area[i + u, j + v] += w
    return at, lo, hi, area

def job(a):
    import laspy
    r, cell = a; out = f"{OUT}/walls-{os.path.basename(r['k'])[:-9]}.npz"
    if os.path.exists(out): return 0
    for t in range(5):
        try: l = laspy.read(io.BytesIO(urllib.request.urlopen(points.BUCKET + r["k"], timeout=180).read()), laz_backend=laspy.LazBackend.Lazrs); break
        except Exception:
            if t == 4: return -1
            time.sleep(2 << t)
    x, y, z, c, I = np.asarray(l.x), np.asarray(l.y), np.asarray(l.z, np.float32), np.asarray(l.classification), np.asarray(l.intensity); del l
    k = (c != 7) & (c != 18) & (c != 2) & (c != 9) & (z < 560); x, y, z, I = x[k], y[k], z[k], I[k]
    x0, y0 = math.floor(r["x0"] / 2 - 2) * 2, math.floor(r["y0"] / 2 - 2) * 2; M = points.surface(cell, x0, y0, math.ceil(r["x1"] / 2 + 2) * 2, math.ceil(r["y1"] / 2 + 2) * 2, ("top",))
    s = cv2.medianBlur(city.nearest_fill(M["top"]), 3); H, W = s.shape; at, lo, hi, area = edges(s, 12., 4., cell); i, j = ((y - y0) / cell).astype(np.int64), ((x - x0) / cell).astype(np.int64); q = (i < H) & (j < W); i, j, z, I = i[q], j[q], z[q], I[q]
    t = at[i, j]; q = (t >= 0) & (z > lo[i, j]) & (z < hi[i, j]); t, I = t[q], I[q] >> 11; cells = np.unique(np.concatenate([np.flatnonzero(area.ravel() > 0), t])); n = np.zeros((len(cells), BINS), np.uint16); np.add.at(n, (np.searchsorted(cells, t), I), 1)
    np.savez_compressed(out[:-4] + ".tmp.npz", x=(x0 + (cells % W + .5) * cell).astype(np.float64), y=(y0 + (cells // W + .5) * cell).astype(np.float64), area=area.ravel()[cells], n=n); os.replace(out[:-4] + ".tmp.npz", out); return len(z)

def gather():
    """Every place's returns and wall area to the building of the units that stands there. A return near a corner may name a cell just outside the building's cells: those within 1.5 m count."""
    X, Y, A, N = ([], [], [], [])
    box = {os.path.basename(r["k"])[:-9]: r for r in json.load(open(points.INPUTS + "/nyc17-idx.json"))}
    for f in glob.glob(OUT + "/walls-*.npz"):
        if f.endswith(".tmp.npz"): continue
        d = np.load(f); r = box[os.path.basename(f)[6:-4]]; k = (d["x"] > r["x0"] + .5) & (d["x"] < r["x1"] - .5) & (d["y"] > r["y0"] + .5) & (d["y"] < r["y1"] - .5)        # over its edge a tile has walls but no returns
        X.append(d["x"][k]); Y.append(d["y"][k]); A.append(d["area"][k]); N.append(d["n"][k])
    X, Y, A, N = map(np.concatenate, (X, Y, A, N)); order = np.argsort(X); X, Y, A, N = X[order], Y[order], A[order], N[order]; out = {}
    for f in glob.glob(OUT + "/u-*.pickle"):
        u = pickle.load(open(f, "rb"))
        if "ids" not in u: continue
        x0, y0, c, (H, W), b = u["ids"]; a, e = np.searchsorted(X, (x0, x0 + W * c)); q = np.flatnonzero((Y[a:e] >= y0) & (Y[a:e] < y0 + H * c)) + a
        if len(q) == 0: continue
        ids = cv2.dilate(np.frombuffer(zlib.decompress(b), np.uint16).reshape(H, W).copy(), np.ones((3, 3), np.uint8)); l = ids[np.minimum(((Y[q] - y0) / c).astype(int), H - 1), np.minimum(((X[q] - x0) / c).astype(int), W - 1)]; n = len(u["buildings"]) + 1
        S = np.bincount(l, A[q], n); K = np.zeros((n, BINS)); np.add.at(K, l, N[q])
        for t in range(1, n):
            if S[t] < 60: continue
            s = np.cumsum(K[t]); med = float((np.searchsorted(s, s[-1] / 2) + .5) * 2048) if s[-1] else 0.; out[(*u["key"], t - 1)] = (med, float(s[-1] / S[t]))
    pickle.dump(out, open(OUT + "/walls.pickle.tmp", "wb")); os.replace(OUT + "/walls.pickle.tmp", OUT + "/walls.pickle"); print("walls of", len(out), "buildings", flush=True); return out

if __name__ == "__main__":
    if sys.argv[1] != "gather":
        lo, hi, jobs = float(sys.argv[1]), float(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 3; x, y = city.utm(city.FOCUS[1], city.FOCUS[0]); R = json.load(open(points.INPUTS + "/nyc17-idx.json")); points.tiles(.5)
        d = lambda r: math.hypot(max(r["x0"] - x, x - r["x1"], 0), max(r["y0"] - y, y - r["y1"], 0)); q = sorted((r for r in R if lo <= d(r) < hi), key=d); t = time.time()
        with cf.ProcessPoolExecutor(jobs) as p:
            for i, n in enumerate(p.map(job, [(r, .5 if d(r) < 3600 else 1.0) for r in q])):
                if i % 10 == 0 or n < 0: print(i + 1, len(q), n, round(time.time() - t), flush=True)
    gather()
