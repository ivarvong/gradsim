"""Does a picture of New York look like New York? Faults a person sees, each measured the same way on real photographs and on ours.

Every view (views.json) is the place, direction and field of a real photograph, solved from the towers in it. `refs/<id>.npz` holds what the judge needs of it,
and not the photograph: what each pixel looks at (cast.py: sky, street, water, roof, tree, wall, and how far off, by ray casting the 2017 lidar), and the
photograph's own edges as direction histograms of 8 pixel cells. No limit is a matter of taste: each is the worst any of the real photographs does, and
limits.py finds them. docs/city-picture.md says which photographs, and what each fault means.

  python3 judge.py <folder of <id>.png> [--refs dir ...] [--json out]     exit 1 when a picture has a fault
"""
import argparse, datetime, glob, json, os, sys
import numpy as np, cv2
from scipy import ndimage as nd

HERE = os.path.dirname(os.path.abspath(__file__))
SKY, STREET, WATER, ROOF, TREE, LAND, WALL = range(7)

def lab(im): return cv2.cvtColor((im / 255.).astype(np.float32), cv2.COLOR_RGB2Lab)
def light(im): return np.dot((im / 255.) ** 2.2, [.2126, .7152, .0722]).astype(np.float32)

# ---- the edges of a picture ----
def edges(im, c=8):
    g = np.log(cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_RGB2GRAY).astype(np.float32) + 4, (0, 0), 1))
    gx, gy = cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1)
    m, a = np.minimum(np.hypot(gx, gy), 1.5), (np.arctan2(gy, gx) % np.pi) / np.pi * 8
    H, W = g.shape; out = np.zeros((H // c, W // c, 8), np.float32)
    for b in range(8):
        w = np.maximum(0, 1 - np.minimum(abs(a - b), 8 - abs(a - b))) * m
        out[..., b] = w[:H // c * c, :W // c * c].reshape(H // c, c, W // c, c).sum((1, 3))
    return out
def agree(a, b, mask, c=8, blk=5):
    """How far two pictures show the same buildings: blocks of 40 pixels compared by the directions of their edges, one cell of play, against the same block of
    the other picture at another bearing. 0: no more alike than two parts of one city. 1: the same picture."""
    m = mask[:a.shape[0] * c, :a.shape[1] * c].reshape(a.shape[0], c, a.shape[1], c).mean((1, 3))
    def blocks(h):
        s = np.stack([nd.shift(h, (-i, -j, 0), order=0, mode="nearest") for i in range(blk) for j in range(blk)], -2).reshape(*h.shape[:2], -1)
        s = s / np.maximum(np.linalg.norm(s, axis=-1, keepdims=True), 1e-6); s = s - s.mean(-1, keepdims=True)
        return s / np.maximum(np.linalg.norm(s, axis=-1, keepdims=True), 1e-6)
    p, q = blocks(a), blocks(b)
    ok = nd.uniform_filter(m, blk, origin=-(blk // 2)) > .9; ok[-blk:] = 0; ok[:, -blk:] = 0
    if ok.sum() < 60: return None
    near = lambda di, dj: np.max([(p * np.roll(q, (i + di, j + dj), (0, 1))).sum(-1) for i in (-1, 0, 1) for j in (-1, 0, 1)], 0)
    best, chance = near(0, 0), np.mean([near(0, d) for d in (13, -13, 21, -21)], 0)
    return float(((best - chance) / (1 - chance))[ok].mean())

# ---- what is measured ----
def measure(im, ref, light_):
    """{ name: value } for one picture. `ref`: cls, dist (what each pixel looks at) and hog (the photograph's edges)."""
    c, d = ref["cls"], ref["dist"].astype(np.float32); L, Y = lab(im), light(im); o = {}
    city = ((c == STREET) | (c == ROOF) | (c == TREE) | (c == WALL)); near = city & (d < 2500)
    street, roof, wall = (c == STREET) & (d < 4000), (c == ROOF) & (d < 6000), (c == WALL) & (d < 6000)          # (farther off a street seen from a tower is a gap a pixel or two wide between roofs)
    enough = 1500
    med = lambda m, k: float(np.median(L[..., k][m]))
    g = [nd.gaussian_filter(Y, s) for s in (0, .7, 1.4, 2.8, 5.6)]
    plain = nd.uniform_filter(np.abs(g[1] - g[3]) / np.maximum(g[4], 1e-3), 9) < .03
    band = lambda i, m: float(np.sqrt(np.mean((g[i] - g[i + 1])[m] ** 2)))
    if light_ != "night":
        if street.sum() > enough and wall.sum() > enough:
            o["black streets"] = med(street, 0) / med(wall, 0)
            o["blue streets"] = med(street, 2) - med(wall, 2)
        if roof.sum() > enough and wall.sum() > enough: o["blue roofs"] = med(roof, 2) - med(wall, 2)
    m = (c == STREET) & (d < 2500)
    if m.sum() > enough: o["bare streets"] = float(plain[m].mean())
    m = (c == ROOF) & (d < 1500)
    if m.sum() > enough: o["bare roofs"] = float(plain[m].mean())
    if near.sum() > 10 * enough: o["no fine detail"] = band(0, near) / band(3, near)
    m = city & (d < 6000)
    if m.sum() > 10 * enough: q = np.percentile(L[..., 0][m], [5, 95]); o["washed out"] = float(q[0]); o["flat"] = float(q[1] - q[0])      # how dark its darkest twentieth, how far from there to the lightest
    far = (c > 0) & (c != WATER) & (d > 9000) & (d < 22000); close = city & (d < 4000)
    if light_ != "night" and far.sum() > enough and close.sum() > 10 * enough: o["no air"] = med(far, 0) - med(close, 0)
    if light_ != "day":
        far9 = d < 9000; city9 = city & far9; w = (c == WALL) & far9; s = (c == STREET) & far9
        mid = np.median(Y[city9]) if city9.any() else 0
        if w.sum() > 4 * enough: o["dark towers"] = float((w & (Y > 2.5 * mid + .004)).sum() / w.sum())
        if light_ == "night" and wall.sum() > 4 * enough:
            low = nd.percentile_filter(Y[::2, ::2], 30, 25).repeat(2, 0).repeat(2, 1)[:Y.shape[0], :Y.shape[1]]
            o["windows everywhere"] = float(((Y > .06) & (Y > 4 * low))[wall].mean())
            if street.sum() > enough: o["dark avenues"] = float(Y[street].mean() / Y[wall].mean())                     # the light in the streets over that on and in the walls
        if light_ == "night" and city9.sum() > 10 * enough:
            lamps = city9 & (Y > 4 * mid) & (Y > .03)
            if lamps.sum() > enough: o["one colour of lamp"] = -float(np.percentile(L[..., 1][lamps], 5))     # how green the coolest of them are: sodium has none
            if far.sum() > enough: o["horizon ablaze"] = float(np.percentile(Y[far], 95) / np.percentile(Y[city9], 95))
            hi = np.sort(Y[city9])[::-1]; o["blazing streets"] = float(hi[:len(hi) // 100].sum() / hi.sum())
            B = 32; H, W = Y.shape; q = lambda a: a[:H // B * B, :W // B * B].reshape(H // B, B, W // B, B).mean((1, 3)); k = q(city9.astype(float)) > .8
            if k.sum() > 20: e = q(Y)[k]; o["dead blocks"] = float((e < .25 * e.mean()).mean())
    if "hog" in ref: 
        a = agree(edges(im), ref["hog"].astype(np.float32), (c > 0) & (c != WATER) & ((d > 300) | (c == WALL) | (c == ROOF)))          # (the ground at hand holds planting, railings and old piles, no part of the city)
        if a is not None: o["wrong buildings"] = a
    return o

# A fault when the value is under ("min") or over ("max") its limit; limits.json holds the numbers, by light.
SENSE = {"black streets": "min", "blue streets": "min", "blue roofs": "min", "bare streets": "max", "bare roofs": "max", "no fine detail": "min", "no air": "min", "dark towers": "min",
         "blazing streets": "max", "one colour of lamp": "min", "horizon ablaze": "max", "dead blocks": "max", "washed out": "max", "flat": "min", "windows everywhere": "max", "dark avenues": "min", "wrong buildings": "min"}
def faults(values, limits):
    return [k for k, v in values.items() if k in limits and (v < limits[k] if SENSE[k] == "min" else v > limits[k])]

def references(dirs):
    out = {}
    for r in dirs:
        for f in glob.glob(os.path.join(r, "*.npz")): out[os.path.basename(f)[:-4]] = f
    return out
LOW = ("bare streets", "bare roofs", "dark avenues", "blue streets", "blue roofs", "black streets")          # from the waterside what is street or roof is a pier's edge, not an avenue
def sun(view):
    """The sun's height at a view, degrees (Astronomical Almanac's short formula, a hundredth of a degree)."""
    n = (datetime.datetime.fromisoformat(view["t"].replace("Z", "+00:00")) - datetime.datetime(2000, 1, 1, 12, tzinfo=datetime.timezone.utc)).total_seconds() / 86400; r = np.radians
    g = r(357.528 + .9856003 * n); l = r(280.46 + .9856474 * n + 1.915 * np.sin(g) + .02 * np.sin(2 * g)); e = r(23.439)
    ra = np.arctan2(np.cos(e) * np.sin(l), np.cos(l)); d = np.arcsin(np.sin(e) * np.sin(l)); h = r((18.697374558 + 24.06570982441908 * n) * 15 + view["lon"]) - ra; p = r(view["lat"])
    return float(np.degrees(np.arcsin(np.sin(p) * np.sin(d) + np.cos(p) * np.cos(d) * np.cos(h))))
def lit(view): return view["light"] == "dusk" and sun(view) < -5          # the windows are lit, and which ones is chance: two photographs of one place then agree less
def limits_for(view, L):
    m = {**L[view["light"]], **L.get("views", {}).get(view["id"], {})}
    if lit(view) and "wrong buildings, windows lit" in L: m["wrong buildings"] = L["wrong buildings, windows lit"]
    return {k: v for k, v in m.items() if k not in LOW or view["h"] > 30}

if __name__ == "__main__":
    from PIL import Image
    p = argparse.ArgumentParser(); p.add_argument("pictures"); p.add_argument("--views", nargs="*", default=[os.path.join(HERE, "views.json")]); p.add_argument("--refs", nargs="*", default=[os.path.join(HERE, "refs")])
    p.add_argument("--limits", default=os.path.join(HERE, "limits.json")); p.add_argument("--json"); a = p.parse_args()
    refs, L, out, bad = references(a.refs), json.load(open(a.limits)), {}, 0
    for v in [v for f in a.views for v in json.load(open(f))]:
        f = os.path.join(a.pictures, v["id"] + ".png")
        if v["id"] not in refs or not os.path.exists(f): continue
        ref = dict(np.load(refs[v["id"]])); im = np.asarray(Image.open(f).convert("RGB").resize((v["width"], v["height"]), 3)); m = measure(im, ref, v["light"]); lim = limits_for(v, L); q = faults(m, lim); bad += bool(q)
        out[v["id"]] = {"values": m, "faults": q}
        print(f"{'FAIL' if q else 'pass'} {v['light']:5} {v['id']:24} " + ("; ".join(f"{k} ({m[k]:.2f}, limit {lim[k]:.2f})" for k in q) or "no fault"))
    print(f"{len(out) - bad} of {len(out)} pass")
    if a.json: json.dump(out, open(a.json, "w"), indent=1)
    sys.exit(1 if bad or not out else 0)
