"""Sheets of crops for a judge who is told nothing: real photographs and our pictures, the same size and angular scale, through the same JPEG,
shuffled. What the judge answers is scored against the key.
  blind.py sheet --photos <set dir> --ours <dir> --regions clouds,trim --n 12 --seed 1 --out sheet.jpg     (writes sheet.key.json, which the judge must not see)
  blind.py score sheet.key.json answers.json     answers: { "1": 0..100 (how sure that it is a photograph), .. }"""
import argparse, json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from measure import F, focal_of, load
HERE = os.path.dirname(os.path.abspath(__file__)); W, H = 480, 360

def cut(a, b, k, rng, region):
    """A W x H window that lies over box `b` as far as it can: a region narrower than the window brings its surroundings along."""
    if region == "whole":          # the whole picture, small: its light and its colours, not its detail
        im = Image.fromarray((a * 255).round().astype(np.uint8)); s = max(W / im.width, H / im.height); im = im.resize((math.ceil(im.width * s), math.ceil(im.height * s)), Image.LANCZOS); x = (im.width - W) // 2; return im.crop((x, 0, x + W, H))
    h, w = a.shape[:2]; x0, y0, x1, y1 = [v * k for v in b]; place = lambda lo, hi, size, end: int(np.clip(rng.uniform(lo, hi - size) if hi - lo > size else (lo + hi - size) / 2, 0, max(0, end - size)))
    x, y = place(x0, x1, W, w), place(y0, y1, H, h); return Image.fromarray((a[y:y + H, x:x + W] * 255).round().astype(np.uint8))
def pool(photos, ours, regions, holdout):
    index = json.load(open(os.path.join(photos, "index.json"))); boxes = json.load(open(os.path.join(HERE, "boxes.json"))); real, made = [], []
    for r in index:
        if bool(r.get("holdout")) != holdout: continue
        for g in regions:
            for b in r["crops"].get(g, [])[:1]: real.append((os.path.join(photos, r["id"] + ".png"), focal_of(r["saved_w"], r["hfov_deg_guess"]), g, b))
    for name, crops in boxes.items():
        p = os.path.join(ours, name + ".png")
        if os.path.exists(p): made += [(p, F, g, b) for g in regions for b in crops.get(g, [])]
    return real, made
def sheet(o):
    rng = np.random.default_rng(o.seed); real, made = pool(o.photos, o.ours, o.regions.split(","), o.holdout); share = o.made if o.made >= 0 else int(rng.integers(o.n // 3, o.n - o.n // 3 + 1))
    pick = lambda L, n: [L[i] for i in rng.permutation(len(L))[:n]]; seen = set(); chosen = []
    for it in pick(made, len(made)):
        if len(chosen) < share: chosen.append((it, False))
    for it in pick(real, len(real)):
        if len(chosen) < o.n and it[0] not in seen: seen.add(it[0]); chosen.append((it, True))
    order = rng.permutation(len(chosen)); cols = 4; rows = -(-len(chosen) // cols); S = Image.new("RGB", (cols * (W + 8), rows * (H + 30)), (128, 128, 128)); d = ImageDraw.Draw(S); key = {}
    for i, j in enumerate(order):
        (p, f, g, b), is_real = chosen[j]; a, k = load(p, f, camera=not is_real); x, y = i % cols * (W + 8) + 4, i // cols * (H + 30) + 26
        S.paste(cut(a, b, k, rng, g), (x, y)); d.text((x + 4, y - 20), str(i + 1), fill=(0, 0, 0), font_size=18); key[str(i + 1)] = {"real": is_real, "region": g, "file": os.path.basename(p)}
    S.save(o.out, quality=93); json.dump(key, open(o.out.rsplit(".", 1)[0] + ".key.json", "w"), indent=1)
def score(o):
    rows = []
    for k, a in zip(o.files[::2], o.files[1::2]):
        K, A = json.load(open(k)), json.load(open(a)); rows += [(v["real"], v["region"], float(A[i]), v["file"]) for i, v in K.items() if i in A]
    def auc(r): p, q = [x[2] for x in r if x[0]], [x[2] for x in r if not x[0]]; return None if not p or not q else round(float(np.mean([(a > b) + 0.5 * (a == b) for a in p for b in q])), 2)
    show = lambda r: {"told apart (0.5: not at all, 1: always)": auc(r), "photographs called real": round(float(np.mean([x[2] >= 50 for x in r if x[0]] or [np.nan])), 2), "ours called real": round(float(np.mean([x[2] >= 50 for x in r if not x[0]] or [np.nan])), 2), "n": [sum(x[0] for x in r), sum(not x[0] for x in r)]}
    print(json.dumps({"all": show(rows), **{g: show([r for r in rows if r[1] == g]) for g in sorted({r[1] for r in rows})}}, indent=1))
if __name__ == "__main__":
    p = argparse.ArgumentParser(); s = p.add_subparsers(dest="do", required=True); a = s.add_parser("sheet"); b = s.add_parser("score"); b.add_argument("files", nargs="+")
    for k, d in (("photos", None), ("ours", None), ("regions", "clouds"), ("out", "sheet.jpg")): a.add_argument("--" + k, default=d)
    a.add_argument("--n", type=int, default=12); a.add_argument("--seed", type=int, default=0); a.add_argument("--made", type=int, default=-1); a.add_argument("--holdout", action="store_true")
    o = p.parse_args(); {"sheet": sheet, "score": score}[o.do](o)
