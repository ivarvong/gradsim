"""Where the judge's limits come from: the real photographs. For each fault the limit is the worst photograph's value with room for one we have not seen: half the
photographs' standard deviation (by their median deviation, so that one odd photograph doesn't loosen a limit) (they are few). Day and dusk are taken together for colour, detail and bareness, dusk and night for the towers' windows.
"wrong buildings": the least alike of the pairs of photographs taken from one place by day or dusk, one turned to the other's direction; where the windows of one are lit, of those pairs.
Each photograph is then judged by limits that never saw it (leave one out).   python3 limits.py <photos dir> <views.json> <refs dir> [out limits.json]"""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image
import judge

def load(v, photos):
    return np.asarray(Image.open(os.path.join(photos, v["id"] + ".png")).convert("RGB").resize((v["width"], v["height"]), 3))
def upright(im, v):   # the sky page has no roll: the photograph's is taken out
    return cv2.warpAffine(im, cv2.getRotationMatrix2D((v["width"] / 2, v["height"] / 2), v["roll"], 1), (v["width"], v["height"]), borderMode=cv2.BORDER_REPLICATE)
def fit(k, values, sense):
    a = np.array(values); r = .5 * 1.4826 * float(np.median(np.abs(a - np.median(a))))     # the spread without its outliers
    if sense == "min": return float(a.min() - r)
    return float(max(a.max() + r, .1 if k.startswith("bare") else 0))     # under a tenth of the streets or roofs being plain is not a fault anyone sees
POOL = {"day": ("day", "dusk"), "dusk": ("day", "dusk"), "night": ("night",)}
def pool(k, l): return (l,) if k == "flat" else ("dusk", "night") if k == "dark towers" and l != "day" else ("day", "dusk", "night") if k.startswith("bare") else POOL[l]
def camera(v):
    A = math.pi / 180; b, p, r = v["bearing"] * A, v["el"] * A, v["roll"] * A; f = np.array([math.sin(b) * math.cos(p), math.cos(b) * math.cos(p), math.sin(p)])
    R = np.array([math.cos(b), -math.sin(b), 0]); D = np.cross(f, R); k = v["height"] / 2 / math.tan(v["fov"] * A / 2)
    return np.array([[k, 0, v["width"] / 2], [0, k, v["height"] / 2], [0, 0, 1]]) @ np.stack([R * math.cos(r) + D * math.sin(r), -R * math.sin(r) + D * math.cos(r), f])
def turned(im, a, b):
    M = camera(b) @ np.linalg.inv(camera(a)); size = (b["width"], b["height"])
    return cv2.warpPerspective(im, M, size, flags=cv2.INTER_AREA), cv2.warpPerspective(np.ones(im.shape[:2], np.uint8), M, size) > 0

if __name__ == "__main__":
    photos, views, refs = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
    use = [v for v in views if not v.get("aside")]; V = {}
    for v in use:
        ref = dict(np.load(os.path.join(refs, v["id"] + ".npz"))); ref.pop("hog", None); V[v["id"]] = {k: x for k, x in judge.measure(upright(load(v, photos), v), ref, v["light"]).items() if k not in judge.LOW or v["h"] > 30}
    group = lambda l: [v for v in use if v["light"] == l]
    def table(skip=None):
        T = {}
        for l in ("day", "dusk", "night"):
            T[l] = {}
            for k, s in judge.SENSE.items():
                got = [V[v["id"]][k] for q in pool(k, l) for v in group(q) if v["id"] != skip and k in V[v["id"]]]
                if len(got) >= 4 and any(k in V[v["id"]] for v in group(l)): T[l][k] = fit(k, got, s)
            if l != "night" and PAIRS: T[l]["wrong buildings"] = min(PAIRS)
        return T
    PAIRS, LIT = [], []
    for a in use:
        for b in use:
            if a is b or math.hypot(a["lat"] - b["lat"], a["lon"] - b["lon"]) > 6e-4: continue
            w, seen = turned(load(a, photos), a, b); c = np.load(os.path.join(refs, b["id"] + ".npz"))["cls"]; m = seen & (c > 0) & (c != judge.WATER)
            if m.mean() < .2: continue
            s = judge.agree(judge.edges(w), judge.edges(load(b, photos)), m); 
            if s is None or "night" in (a["light"], b["light"]) or abs((a["bearing"] - b["bearing"] + 180) % 360 - 180) > 60: continue
            w = judge.lit(a) or judge.lit(b); print("same place", a["id"], b["id"], round(s, 3), "windows lit" if w else ""); (LIT if w else PAIRS).append(s)
    T = table(); caught = 0; n = 0
    for v in use:
        q = judge.faults(V[v["id"]], table(v["id"])[v["light"]]); n += 1; caught += bool(q)
        print(f"{'stands out' if q else 'as the rest'} {v['light']:5} {v['id']:24} " + "; ".join(f"{k} ({V[v['id']][k]:.2f})" for k in q))
    print(f"{n - caught} of {n} photographs pass limits that never saw them; by construction all pass their own")
    if LIT: T["wrong buildings, windows lit"] = min(LIT)
    if len(sys.argv) > 4: json.dump(T, open(sys.argv[4], "w"), indent=1)
    print(json.dumps(T, indent=1))
