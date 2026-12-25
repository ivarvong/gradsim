"""Do the checks tell a good picture from each bad one? A drawing of the panel made here, from the page's own geometry and artwork,
at sixteen samples a pixel: nothing in it is wrong, so every check must pass it. Then one fault at a time is put in, and the check
for that fault, and no other, must fail it. Run on any folder shoot.mjs or picture_check.py wrote:

  python3 -I tools/picture/selftest.py out/picture"""
from concurrent.futures import ProcessPoolExecutor
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import judge as J, verdict as V

def drawing(geo, art, dpr, sub=4):
    """The window's world as soft hills, the panel's plate, each bezel a dark ring, each face its artwork. `sub` samples a pixel each way."""
    W, H = int(round(geo["W"] * dpr)), int(round(geo["H"] * dpr)); out = np.zeros((H, W)); rng = np.random.default_rng(7); o = (np.arange(sub) + 0.5) / sub
    glare = (geo["glare"] + 4) * dpr
    yy, xx = np.mgrid[0:H, 0:W]
    hills = 0.45 - 0.25 * (yy / glare)
    for _ in range(14): k = rng.uniform(0.004, 0.05, 2) * 3 / dpr; hills += 0.02 * np.sin(xx * k[0] + rng.uniform(0, 6)) * np.sin(yy * k[1] + rng.uniform(0, 6))
    base = np.where(yy < glare, hills, 0.10); out[:] = base
    for f in geo["faces"]:
        B = np.asarray(f["bezel"]); inv = np.linalg.inv(B.reshape(3, 3)).ravel(); xs, ys = [np.array([p[k] for p in f["outline"]]) * dpr for k in (0, 1)]
        x0, x1, y0, y1 = max(0, int(xs.min()) - 3), min(W, int(xs.max()) + 4), max(0, int(ys.min()) - 3), min(H, int(ys.max()) + 4)
        if x1 - x0 < 4 or y1 - y0 < 4: continue
        gy, gx = np.mgrid[y0:y1, x0:x1]; acc = np.zeros(gy.shape)
        cell = art.get(f.get("cell")); to = np.linalg.inv(np.asarray(f["toScreen"]).reshape(3, 3)).ravel() if cell is not None else None
        for dy in o:
            for dx in o:
                X, Y = (gx + dx) / dpr, (gy + dy) / dpr; u, v = J.apply(inv, X, Y); r = np.hypot(u, v); s = np.where(r < 1, 0.012, base[y0:y1, x0:x1])
                if cell is not None:
                    a, b = J.apply(to, X, Y); ch, cw = cell.shape; s = np.where(r < 0.88, J.sample(cell, np.clip(a, 1, cw - 1), np.clip(b, 1, ch - 1)), s)
                acc += s
        out[y0:y1, x0:x1] = acc / sub ** 2
    return out                                      # linear light

def shown(lin): v = np.clip(lin, 0, 1); v = np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055); return v if v.ndim == 3 else np.repeat(v[..., None], 3, axis=2)
def blur(a, r):
    n = int(np.ceil(3 * r)); k = np.exp(-0.5 * (np.arange(-n, n + 1) / r) ** 2); k /= k.sum()
    for ax in (0, 1): a = np.apply_along_axis(lambda v: np.convolve(np.pad(v, n, "edge"), k, "valid"), ax, a)
    return a

def one(job): lin, m, g, art, title, bare = job; return V.judge(shown(lin), m, g, art, title, shown(bare[0]) if bare else None)

def main(folder):
    geo = json.load(open(os.path.join(folder, "geometry.json"))); art = J.load_art(folder, geo)
    name = sorted(f for f in os.listdir(folder) if f.endswith(".json") and f[-7:-5] in ("-0", "-1", "-2", "-3"))[0]; meta = {**json.load(open(os.path.join(folder, name))), "overlays": {}, "crowded": [], "errors": [], "moving": False}; dpr = meta["dpr"]
    good = drawing(geo, art, dpr); H, W = good.shape; yy, xx = np.mgrid[0:H, 0:W]; glare = geo["glare"] * dpr
    screen = good.copy(); m = (yy > 0.2 * H) & (yy < glare - 20); screen[m] *= 1 + 0.35 * np.sign(np.sin(xx[m] * 2.4) * np.sin(yy[m] * 2.4))
    # Trees half faded out: dots that run together on a slant, so that one direction has 0.4 of the other's power.
    slant = good.copy(); slant[m] *= 1 + 0.35 * np.sign(np.sin(1.25 * xx[m] + 1.0 * yy[m]) + 0.88 * np.sin(1.0 * xx[m] - 1.3 * yy[m]))
    # Real things that repeat one way only: the stripes of a runway's threshold, seen at a slant.
    stripes = good.copy(); band = (yy > 0.2 * H) & (yy < glare - 20); stripes[band] *= 1 + 0.35 * np.sign(np.sin(xx[band] * 0.7 + yy[band] * 1.2))
    # Bare trees in a row, whole; and the same trees with only bits of their branches left.
    trees, bits = good.copy(), good.copy(); unit = max(2, round(dpr)); top = int(0.6 * glare); foot = int(glare - 24 * dpr)
    for k in range(1, 13):
        x = int(W * (0.24 + k * 0.055)); trees[top:foot, x:x + unit] *= 0.15; trees[foot - 2 * unit:foot, x - 9 * unit:x + 9 * unit] *= 0.15
        for j in (0, 1): y = top + (4 + 14 * j) * unit; bits[y:y + 2 * unit, x:x + 3 * unit] *= 0.15; trees[y:y + 2 * unit, x:x + 3 * unit] *= 0.15
    # Water before a bank, and bare trees along it whose wood hides this share of what is behind them.
    lake = np.repeat(good[..., None], 3, axis=2); bank = int(glare - 24 * dpr); tall = int(geo["F"] * dpr * 0.028); rng = np.random.default_rng(1)
    lake[bank - 3 * tall:bank] = [0.14, 0.20, 0.25]; lake[bank:int(glare)] = [0.20, 0.18, 0.09]
    def wooded(share):
        out = lake.copy(); twigs = rng.random((tall // 2 + 1, W // 2 + 1)).repeat(2, 0).repeat(2, 1)[:tall, :W] < share; out[bank - tall:bank][twigs] = [0.02, 0.017, 0.015]; return out
    # Lines, then squares, one drawn pixel wide beside the compass, as a turn left them there.
    lines, squares = good.copy(), good.copy(); c = [v * dpr for v in geo["compass"]]; by = (xx > c[0] - 30 * dpr) & (xx < c[0]) & (yy > c[1] - 30 * dpr) & (yy < c[3]) & (yy < glare)
    lines[by] *= 1 + 0.2 * np.sin(yy[by] * 2 * np.pi / 3); squares[by] *= 1 + 0.2 * np.sin(xx[by] * 1.4) * np.sin(yy[by] * 1.4)
    asi = next(f for f in geo["faces"] if f["name"] == "asi"); xs = [p[0] for p in asi["outline"]]; ys = [p[1] for p in asi["outline"]]
    lever = {"lever": {"x": max(xs) - 12, "y": min(ys), "w": 40, "h": max(ys) - min(ys)}}
    # A picture half the size put up without smoothing: its stair-steps, and none of its blur.
    coarse = drawing(geo, art, dpr * 0.5, sub=1); steps = coarse[np.minimum(yy // 2, coarse.shape[0] - 1), np.minimum(xx // 2, coarse.shape[1] - 1)]
    cases = [("a good drawing", good, meta, geo, set()), ("a screen of dots over the hills", screen, meta, geo, {"dots"}), ("dots that run together on a slant", slant, meta, geo, {"dots"}), ("stripes painted on the ground", stripes, meta, geo, set()), 
             ("bare trees, whole", trees, {**meta, "moving": True}, geo, set()), ("bits of branch in the air", bits, {**meta, "moving": True}, geo, {"pieces"}),
             ("bare trees before water", wooded(0.7), meta, geo, set(), lake), ("trees like a veil", wooded(0.3), meta, geo, {"crowns"}, lake), ("trees like a hedge", wooded(1.0), meta, geo, {"crowns"}, lake),
             ("lines beside the compass", lines, {**meta, "moving": True}, geo, {"comb"}), ("squares beside the compass", squares, {**meta, "moving": True}, geo, {"comb"}),
             ("no smoothing", steps, meta, geo, {"edges"}),
             ("out of focus", blur(good, 2), meta, geo, {"blurred"}), ("a lever over a dial", good, {**meta, "overlays": lever}, geo, {"covered"}),
             ("a button over the throttle", good, {**meta, "crowded": ["button wxToggle and lever"]}, geo, {"crowded"}),
             ("a black picture", good * 0, meta, geo, {"missing", "empty"}), ("the renderer gave up", good, {**meta, "errors": ["draw failed"]}, geo, {"errors"})]
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as e: found = list(e.map(one, ((lin, m, g, art, title, bare) for title, lin, m, g, _, *bare in cases)))
    failed = 0
    for (title, *_, want), r in zip((c[:5] for c in cases), found):
        got = {k for k, _ in r["bad"]}; ok = want <= got if want else not got; failed += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {title}: wanted {sorted(want) or 'nothing'}, found {sorted(got) or 'nothing'}")
        if not ok:
            for k, t in r["bad"]: print("      ", k + ":", t)
    print(f"{len(cases) - failed} of {len(cases)} as they should be"); return 1 if failed else 0

if __name__ == "__main__": sys.exit(main(sys.argv[1]))
