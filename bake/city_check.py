"""The city's files against the lidar they come from: every part of a SIMSKY2 set drawn from above at 1 m, beside the 2017 surface (city_points.py). Per place: the height error
over roofs (all cells, and those with no drop beside them: an edge a metre off is no roof error), the share of real building cells nothing stands on, and of cells
where something stands that is not there. Foliage and the great bridges (nyc_bridges.json has a mesh of its own) are left out.

Run: python3 bake/city_check.py <dir of the files> [place ...] [--pictures <dir>]; hand-made towers count as invented or wrong where the lidar saw what stood there in 2017."""
import argparse, glob, json, math, os, struct, sys
import numpy as np, numba as nb, cv2, shapely
from shapely.geometry import Polygon
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import city, city_geo as geo, city_points as points  # noqa: E402
PLACES = {"downtown": (582900, 4506100, 1800), "soho": (583500, 4508200, 1800), "midtown": (585200, 4511200, 1800), "heights": (585000, 4505400, 1500),
          "lic": (588000, 4510600, 1500), "uptown": (588400, 4515800, 1600), "bushwick": (590000, 4505000, 1500)}       # UTM 18N corner, side (m)

def read(path):
    """Every part of a file: (cell, kind, flags, building, base, top, ring, ring at the top or None, tops or None), metres from the cell's corner, heights ellipsoidal."""
    b = open(path, "rb").read(); assert b[:8] == b"SIMSKY2\0"; n, = struct.unpack_from("<I", b, 8); h = json.loads(b[12:12 + n]); at = 12 + n + 24 * h["buildings"]
    for c in h["cells"]:
        for _ in range(c["parts"]):
            kind, k, fl, _s, bi, ba, to = struct.unpack_from("<BBBBIHH", b, at); at += 12; r = np.frombuffer(b, "<i2", 2 * k, at).reshape(k, 2) * .05; at += 4 * k; r2 = tops = None
            if kind == 4: r2 = np.frombuffer(b, "<i2", 2 * k, at).reshape(k, 2) * .05; at += 4 * k
            if fl & 16: tops = np.frombuffer(b, "<u2", k, at) * .1 - 100; at += 2 * k
            yield c, kind, fl, bi, ba * .1 - 100, to * .1 - 100, r, r2, tops
    assert at == len(b)

def triangles(r):
    g = Polygon(r)
    if not g.is_valid: return np.zeros((0, 3), int)
    key = {(round(x, 4), round(y, 4)): i for i, (x, y) in enumerate(r)}; o = []
    for t in shapely.constrained_delaunay_triangles(g).geoms:
        q = [key.get((round(x, 4), round(y, 4))) for x, y in list(t.exterior.coords)[:3]]
        if None not in q: o.append(q)
    return np.array(o, int).reshape(-1, 3)

@nb.njit(fastmath=True, cache=True)
def _fill(T, Z, K, kind):
    H, W = Z.shape
    for t in range(len(T)):
        x0, y0, z0, x1, y1, z1, x2, y2, z2 = T[t].ravel(); d = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(d) < 1e-9: continue
        for i in range(max(0, int(math.ceil(min(y0, y1, y2) - .5))), min(H - 1, int(math.floor(max(y0, y1, y2) - .5))) + 1):
            for j in range(max(0, int(math.ceil(min(x0, x1, x2) - .5))), min(W - 1, int(math.floor(max(x0, x1, x2) - .5))) + 1):
                x = j + .5; y = i + .5; b = ((x - x0) * (y2 - y0) - (x2 - x0) * (y - y0)) / d; c = ((x1 - x0) * (y - y0) - (x - x0) * (y1 - y0)) / d
                if b < -1e-6 or c < -1e-6 or b + c > 1 + 1e-6: continue
                z = z0 + b * (z1 - z0) + c * (z2 - z0)
                if z > Z[i, j]: Z[i, j] = z; K[i, j] = kind

def drawn(d, x0, y0, S):
    """Heights (NAVD88, -1e3 where nothing stands) and kinds (255) at 1 m, row 0 south; and how many outlines cross themselves."""
    n = int(S); Z = np.full((n, n), -1e3, np.float32); K = np.full((n, n), 255, np.uint8); lo, la = city.lonlat(x0 + S / 2, y0 + S / 2); g = city.tile().geoid(la, lo); bad = 0
    for f in sorted(glob.glob(d + "/skyline-*.simsky.bin")):
        for c, kind, fl, _bi, ba, to, r, r2, tops in read(f):
            if abs(c["lat"] + .0045 - la) * 111000 > S / 2 + 1500 or abs(c["lon"] + .0059 - lo) * 84000 > S / 2 + 1500: continue
            mla, mlo = city.metres(c["lat"]); put = lambda q: np.stack(city.utm(c["lon"] + q[:, 0] / mlo, c["lat"] + q[:, 1] / mla), 1) - (x0, y0); R = put(r)
            if R[:, 0].max() < 0 or R[:, 0].min() > S or R[:, 1].max() < 0 or R[:, 1].min() > S: continue
            m = len(R); zt = np.full(m, to) if tops is None else tops; T = []
            if r2 is not None: Q = put(r2); k = (np.arange(m) + 1) % m; B, U = np.c_[R, np.full(m, ba)], np.c_[Q, zt]; T += [np.stack([B, B[k], U[k]], 1), np.stack([B, U[k], U], 1)]; R = Q
            t = triangles(R)
            if len(t): T.append(np.c_[R, zt][t])
            elif r2 is None: bad += 1; T += [np.c_[q, np.full(len(q), to)][triangles(q)] for q in (np.asarray(p.exterior.coords)[:-1] for p in shapely.get_parts(geo.fix(Polygon(R))) if p.geom_type == "Polygon")]
            if T: _fill(np.concatenate(T).astype(np.float64), Z, K, kind)
    return Z - g, K, bad

def compare(d, name, x0, y0, S, pictures=None):
    n = int(S); Z, K, bad = drawn(d, x0, y0, S); fine = points.mosaic(.5, x0, y0, x0 + S, y0 + S, ("top",)); c = .5 if fine is not None and np.isfinite(fine["top"]).mean() > .9 else 1.0; M = points.surface(c, x0, y0, x0 + S, y0 + S)
    t = cv2.medianBlur(city.nearest_fill(M["top"]), 3); g = city.fill_ground(M["gr"], c); k = 5 if c < 1 else 3; mu = cv2.blur(M["mult"].astype(np.float32), (k, k)) / np.maximum(cv2.blur(M["n"].astype(np.float32), (k, k)), .2); void = np.isnan(M["top"])
    if c < 1: t = t.reshape(n, 2, n, 2).max((1, 3)); g, mu = (a.reshape(n, 2, n, 2).mean((1, 3)) for a in (g, mu)); void = void.reshape(n, 2, n, 2).all((1, 3))
    void = cv2.dilate(cv2.erode(void.astype(np.uint8), np.ones((5, 5), np.uint8)), np.ones((9, 9), np.uint8)) > 0; t = np.where(void, g, t); sq = lambda a, w, op: cv2.morphologyEx(a.astype(np.uint8), op, np.ones((w, w), np.uint8)) > 0
    leaves = cv2.dilate(sq(mu > .45, 3, cv2.MORPH_OPEN).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0; h = t - g; real = sq((h > 4) & ~leaves, 5, cv2.MORPH_OPEN); built = (K < 2) | (K == 4) | (K == 5); both = real & built; e = np.abs(Z - t)
    flat = both & (cv2.dilate(t, np.ones((3, 3))) - cv2.erode(t, np.ones((3, 3))) < 1.5); zones = [b["zone"].buffer(12) for b in city.tables()[1]]; bridge = city.raster_ids((n, n), x0, y0, 1., zones, [1] * len(zones)) > 0
    miss = sq(real & (K == 255) & ~bridge, 3, cv2.MORPH_OPEN); inv = sq(built & (h < 2) & ~leaves, 3, cv2.MORPH_OPEN); p = lambda a, *q: " ".join(f"{v:.2f}" for v in np.percentile(a, q))
    out = dict(roofs_m2=int(both.sum()), median=float(np.median(e[both])), p90=float(np.percentile(e[both], 90)), flat_median=float(np.median(e[flat])), flat_p90=float(np.percentile(e[flat], 90)), missed=float(miss.sum() / real.sum()), invented=float(inv.sum() / built.sum()), crossed=bad)
    print(f"{name}: {both.sum()} m2 of roof; error median, 90 % {p(e[both], 50, 90)} m; off edges median, 90 %, 98 % {p(e[flat], 50, 90, 98)} m; missed {100 * out['missed']:.1f} %, invented {100 * out['invented']:.1f} %; outlines that cross themselves {bad}", flush=True)
    if pictures:        # grey: built; orange: over 3 m off; red: missed; blue: invented; green: leaves
        im = np.zeros((n, n, 3), np.uint8); im[...] = np.clip(np.where(built, Z - g, 0) * 1.2, 0, 255)[..., None] // 2; im[both & (e > 3)] = (0, 160, 255); im[miss] = (0, 0, 255); im[inv] = (255, 80, 0); im[leaves & ~built] = (30, 60, 30); cv2.imwrite(os.path.join(pictures, f"city-{name}.png"), im[::-1])
    return out

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("dir"); ap.add_argument("places", nargs="*"); ap.add_argument("--pictures"); a = ap.parse_args()
    for k in a.places or PLACES: compare(a.dir, k, *PLACES[k], pictures=a.pictures)
