"""The judge judged: each real photograph passes as it is, and with one fault put in it fails by that fault's name.   python3 selftest.py <photos dir> <views.json> <refs dir>"""
import json, os, sys
import numpy as np, cv2
from scipy import ndimage as nd
import judge, limits
photos, views, refs = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]; L = json.load(open(os.path.join(judge.HERE, "limits.json")))
blur = lambda im, s: cv2.GaussianBlur(im, (0, 0), s)
def tint(im, m, b, k=1.0):
    q = judge.lab(im); q[..., 2][m] -= b; q[..., 0][m] *= k; return (np.clip(cv2.cvtColor(q, cv2.COLOR_Lab2RGB), 0, 1) * 255).astype(np.uint8)
def flat(im, m): # every patch of it its own mean
    n, l = cv2.connectedComponents(m.astype(np.uint8)); out = im.copy(); w = np.maximum(nd.uniform_filter(m.astype(np.float32), 41), 1e-3)
    for k in range(3): out[..., k][m] = (nd.uniform_filter(np.where(m, im[..., k], 0).astype(np.float32), 41) / w)[m]
    return out
def put(name, im, r, light):
    c, d = r["cls"], r["dist"]; street, roof, wall = c == 1, c == 3, c == 6
    if name == "black streets": return tint(im, street, 0, .15)
    if name == "blue streets": return tint(im, street, 30)
    if name == "blue roofs": return tint(im, roof, 30)
    if name == "bare streets": return flat(im, street | nd.binary_dilation(street, iterations=6))
    if name == "bare roofs": return flat(im, roof | nd.binary_dilation(roof, iterations=6))
    if name == "no fine detail": return blur(im, 2.5)
    if name == "no air": return tint(im, d > 7000, 0, .1)
    if name == "dark towers": return np.minimum(im, (im * 0.02 + np.median(im[wall & (d < 9000)], 0) * .8).astype(np.uint8)) if wall.any() else im
    if name == "blazing streets": q = (im * .2).astype(np.uint8); m = nd.binary_dilation(street, iterations=5) & (np.arange(im.shape[1]) % 260 < 22); q[m] = (255, 225, 170); return q
    if name == "one colour of lamp": return (judge.light(im)[..., None] ** (1 / 2.2) * np.array([255, 214, 160])).clip(0, 255).astype(np.uint8)
    if name == "horizon ablaze": return np.where((d > 9000)[..., None] & (np.random.default_rng(1).random(im.shape[:2]) < .4)[..., None], np.uint8([255, 226, 180]), im)
    if name == "dead blocks": q = im.copy(); q[:, (np.arange(im.shape[1]) // 60) % 3 != 0] //= 9; return q
    if name == "washed out": return (im * .7 + 70).clip(0, 255).astype(np.uint8)
    if name == "flat": return (im.astype(np.float32) * .3 + im.mean() * .7 * .5).clip(0, 255).astype(np.uint8)
    if name == "windows everywhere": h, w = im.shape[:2]; return np.where((wall & (np.arange(w) % 5 < 2) & (np.arange(h)[:, None] % 5 < 3))[..., None], np.uint8([255, 220, 160]), im)
    if name == "dark avenues": return np.where(nd.binary_dilation(street, iterations=2)[..., None], np.minimum(im, 14), im)
    if name == "wrong buildings": return np.roll(im, im.shape[1] // 3, 1)
bad = n = 0
for v in views:
    if v.get("aside"): continue
    r = dict(np.load(os.path.join(refs, v["id"] + ".npz"))); im = limits.upright(limits.load(v, photos), v); lim = judge.limits_for(v, L); m = judge.measure(im, r, v["light"]); q = judge.faults(m, lim); n += 1
    if q: bad += 1; print("a real photograph FAILS", v["id"], q)
    for name in m:
        if name not in lim or v["id"].startswith(("air", "gnd")) and name == "bare streets": continue
        p = judge.measure(put(name, im, r, v["light"]), r, v["light"]); n += 1
        if name not in judge.faults(p, lim): bad += 1; print("not caught:", name, v["id"], f"{m[name]:.2f} -> {p.get(name, float('nan')):.2f} (limit {lim[name]:.2f})")
print(f"{n - bad} of {n} right"); sys.exit(bad > 0)
