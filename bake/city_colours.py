"""The colour of each building's walls, measured on photographs: for every wall a reference photograph shows (docs/city-picture.md), how much lighter, redder or yellower it is
there than the walls round it, against the same in our own picture of the same view; the building's colours are moved by the difference. Writes bake/nyc_colours.json, one
row a building: [lat, lon, wall r, g, b, glass r, g, b]. Only that mean colour is kept, nothing of any photograph.
  python3 bake/city_colours.py <our pictures> <photographs> <views.json> <truth maps> [ids,]        run again after city.py encode: each round starts from the last"""
import sys, os, json, math, glob, pickle, numpy as np, cv2, shapely
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import city, city_geo as geo
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "nyc_colours.json"); A = math.pi / 180; SLOPE = 1.6; SHARE = .8          # the film's contrast and the display curve together; how much of the difference is taken a round
lab = lambda im: cv2.cvtColor((im / 255.).astype(np.float32), cv2.COLOR_RGB2Lab)
rgb = lambda L: np.maximum(cv2.cvtColor(np.float32(L)[None, None], cv2.COLOR_Lab2RGB)[0, 0], 1e-3) ** 2.2
WALLS = city.wall_file()
def buildings(points):
    """Every lidar building near the points: outline tree and [(building, its walls' reflectance)]."""
    s, w, _, _ = city.bounds(); shapes, rec = [], []; box = shapely.box(points[:, 0].min(), points[:, 1].min(), points[:, 0].max(), points[:, 1].max())
    for f in glob.glob(os.path.join(city.UNITS, "u-*.pickle")):
        k = [int(q) for q in os.path.basename(f)[2:-7].split("-")]; at = shapely.Point(*city.utm(w + (k[1] + .5) * city.CELL_M / city.M0LON, s + (k[0] + .5) * city.CELL_M / city.M0LAT))
        if at.distance(box) > 900: continue
        for n, b in enumerate(pickle.load(open(f, "rb"))["buildings"]): shapes.append(b["outline"]); rec.append((b, WALLS.get((*k, n), (None, None))))
    return shapely.STRtree(shapes), rec
def third(x, top): k = np.argsort(x[:, 0]); n = max(len(k) // 3, 1); return x[k[-n:] if top else k[:n]].mean(0)
light, dark = (lambda x: third(x, True)), (lambda x: third(x, False))          # the lightest third of a wall's pixels is mostly wall, the darkest mostly glass
def look(v, ours, photos, truth):
    z = np.load(f"{truth}/{v['id']}.npz"); W, H = v["width"], v["height"]; f = H / 2 / math.tan(v["fov"] / 2 * A); e, n = city.utm(v["lon"], v["lat"]); e2, n2 = city.utm(v["lon"], v["lat"] + .001); conv = math.atan2(e2 - e, n2 - n)
    X, Y = np.meshgrid(np.arange(W) + .5 - W / 2, np.arange(H) + .5 - H / 2); r = v.get("roll", 0) * A; X, Y = X * math.cos(r) + Y * math.sin(r), -X * math.sin(r) + Y * math.cos(r)
    p, b = v["el"] * A, v["bearing"] * A + conv; a = f * math.cos(p) + Y * math.sin(p); dx = X * math.cos(b) + a * math.sin(b); dy = -X * math.sin(b) + a * math.cos(b); h = np.hypot(dx, dy); t = z["dist"].astype(float); wall = (z["cls"] == 6) & (t > 60) & (t < 5000)
    wall[:, int(W * v.get("clip", 1)):] = False          # (a window frame beyond)
    wall = cv2.erode(wall.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    q, o = (lab(np.asarray(Image.open(f"{d}/{v['id']}.png").convert("RGB").resize((W, H), 3))) for d in (photos, ours))
    P = np.stack([e + dx[wall] / h[wall] * (t[wall] + 1.2), n + dy[wall] / h[wall] * (t[wall] + 1.2)], 1); return P, q[wall], o[wall], t[wall]
if __name__ == "__main__":
    ours, photos, views, truth = sys.argv[1:5]; ids = sys.argv[5].split(",") if len(sys.argv) > 5 else None; acc = {}
    for v in json.load(open(views)):
        if ids and v["id"] not in ids or not os.path.exists(f"{ours}/{v['id']}.png"): continue
        P, q, o, t = look(v, ours, photos, truth); tree, rec = buildings(P); g = shapely.points(P); i, k = tree.query(g, predicate="intersects"); order = np.argsort(k, kind="stable"); i, k = i[order], k[order]; cuts = np.flatnonzero(np.diff(k)) + 1; m = 0
        logt = np.log(t); base = {}
        for s in np.unique((logt * 2).round()): near = np.abs(logt * 2 - s) < 1; base[s] = np.median(q[near], 0) - np.median(o[near], 0)
        for idx, kk in zip(np.split(i, cuts), np.split(k, cuts)):
            if len(idx) < 40: continue
            off = base[round(np.median(logt[idx]) * 2)]; ends = [(e(q[idx]), e(o[idx])) for e in (light, dark)]; acc.setdefault((round(rec[kk[0]][0]["lat"], 5), round(rec[kk[0]][0]["lon"], 5)), (rec[kk[0]], []))[1].append((len(idx) ** .5, np.concatenate([np.log(rgb(a - off) / rgb(b)) / SLOPE for a, b in ends]))); m += 1
        print(v["id"], len(P), "wall pixels,", m, "buildings")
    old = {(a, b): c for a, b, *c in (json.load(open(OUT)) if os.path.exists(OUT) else [])}; rows = dict(old)
    for key, ((b, ref), L) in acc.items():
        if key in old: c = old[key]
        else: o = city.styled(b, ref); c = [*o["wall"], *o["glass"]]
        w = np.array([x[0] for x in L]); g = np.clip(sum(x[0] * x[1] for x in L) / w.sum() * SHARE, -1.1, 1.1); c = (np.asarray(c, float) / 255) ** 2.2; c = c * np.exp(g); c = (np.clip(c, .002, .86) ** (1 / 2.2) * 255).round().astype(int).tolist(); rows[key] = c
    open(OUT, "w").write("[\n" + ",\n".join(json.dumps([*k, *c], separators=(",", ":")) for k, c in sorted(rows.items())) + "\n]\n"); print(len(rows), "buildings")
