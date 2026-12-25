"""Judge a picture of the Cessna's cockpit by the picture alone. check.py takes the pictures; this says what is wrong with them.

What it measures, each a fault seen on a real phone or in our own pictures since 24 December 2026 (docs/phone-picture.md has the pictures and the sources):

  dots      A repeating pattern of single pixels over trees, hills or water (a dithered fade that nothing averages). Fisher's test
            for a hidden period (Proc. R. Soc. A 125, 1929): in a patch without one, the powers of its frequencies are spread
            exponentially, so the largest of n stands over g = 1 - (p / n)^(1 / (n - 1)) of their sum with probability p.
  edges     Stair-steps on an instrument's round rim, whose true shape is known. The rim is found to a fraction of a pixel along
            many radii and compared with a smooth curve. A pixel-quantised edge is out by q / sqrt(12) for steps of q.
  sparkle   Broken bright pixels along a rim: light along a turned ring changes slowly, so what changes from pixel to pixel is an error.
  words     Each printed word against the artwork, averaged over the same pixels: how much of the letters' contrast survives, and
            whether it is large enough to be read at all.
  pieces    Bits of branch that hang in the air, in the view drawn while the airplane moves.
  comb      Lines or squares as fine as the drawn pixels, where a turn brings new ground into view (round the compass, at the edges).
  crowns    How much of the water behind them bare trees hide, against the same picture without its trees: a veil, a hedge, or trees.
  covered   How much of each flight instrument a control lies over.

numpy and Pillow only. Every limit is in LIMITS with its reason."""
import json, math, os, sys
import numpy as np
from PIL import Image, ImageFilter

LIMITS = {
    # One false alarm in 1,000 pictures of 100 patches, and strong enough to see: the pattern's swing against its patch.
    # 1 % is the contrast a sharp eye sees at its best frequency (Campbell and Robson 1968); 3 % is a plain sight.
    "dots_p": 1e-5, "dots_contrast": 0.03,
    # A screen of dots repeats in two directions: equally strongly (1.0) on the planted one, down to 0.23 a patch where half-faded trees'
    # dots ran together on a slant (the iPhone's fourth picture, 24 December 2026: 47 patches, 18 of them over 0.35, none over 0.45). A
    # runway's threshold stripes and a row of trunks, both real, repeat in one: at most 0.3 in that day's Chrome, and never 3 patches over
    # 0.35 in our good pictures at seven sizes down to a sixth. CHOSEN between them; at 0.5 the fourth picture passed.
    "dots_two_ways": 0.35,
    "specks_step": 0.05,
    # Bare trees whose twigs fell between the pixels leave pieces of branch in the air: dark by this much of the screen's range against
    # what is smooth round them, joined to nothing, and with the water or the sky clear round them, less than this share as dark
    # (in a whole crown the fine twigs between are half dark). The treeline flown past, 25 December 2026: 11 on a phone and 18 or
    # more on a laptop, and 0 and at most 4 once the twigs were drawn by their share of the pixel. CHOSEN between, on those few pictures.
    # Bare trees before water hide part of its blue light: 0.49 of it in a photograph from the air of a row one or two deep (Central Park's
    # reservoir, 24 January 2014). In this view, with wood at 0.9 times the ground under the crowns, 0.69. Real broadleaved trees were measured
    # at 0.50 to 1.8 (Deak Sjoman 2015, web/lab/hero/veg/atlas.js), which by Beer's law is 0.48 to 0.90 here: less is a veil, more is a hedge.
    # The live site's trees hid 0.27, the first round's 0.43.
    "crowns_least": 0.48, "crowns_most": 0.90,
    # Lines or squares as fine as the drawn pixels, where a turn brings something new into view. The treeline flown past, 25 December
    # 2026: 23 windows beside the compass and at the screen's edge while the fault was in, none in twelve pictures drawn at rest.
    "comb_contrast": 0.03, "comb_alone": 3.0, "comb": 3,
    "pieces_step": 0.13, "pieces_round": 0.12, "pieces": 6,
    # A window with a world in it: the haziest view here varies by several times this, a blank one by nothing.
    "world_spread": 0.02,
    # Vernier acuity is 5 arc seconds (Westheimer 1979); a phone's pixel at 32 cm is 35 arc seconds, a laptop's at 60 cm about 40.
    # A step of 1 pixel leaves 0.29 of a pixel. Four samples a pixel leave 0.07. The limit is between: about 5 arc seconds.
    # Only where the rim stands out from the plate by a tenth of the screen's range: along a fainter one the plate's own grain moves
    # the edge by more than a stair-step does (0.18 px on a picture lit at every pixel), and nobody sees either.
    "edges_px": 0.15, "edges_step": 0.09,
    # As a share of the rim's surroundings; 5 % is a plainly visible step (the threshold for a thin line is 1 to 2 %).
    "sparkle": 0.05,
    # ISO 12233 calls a picture's resolution the frequency at which half of the contrast is left.
    "words_contrast": 0.5,
    # How like the artwork the printed names are (correlation, the middle one of them). CHOSEN between a drawing at sixteen samples a pixel
    # (0.84, and 0.83 with a blur of 1 pixel) and the same with a blur of 2 (0.54): selftest.py.
    "words_match": 0.68,
    # 20/20 is a letter of 5 arc minutes (Snellen; ISO 8596).
    "words_arcmin": 5.0,
    # 14 CFR 23.1321 as the 172P was certified: each flight instrument plainly visible to the pilot.
    "covered": 0.0, "covered_other": 0.1,
}
LUMA = np.array([0.2126, 0.7152, 0.0722])

def load(path, crop=None):
    im = Image.open(path).convert("RGB")
    return np.asarray(im.crop(crop) if crop else im, dtype=np.float64) / 255
def linear(v): return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)
def grey(a): return a @ LUMA                      # as displayed: about even steps to the eye
def sample(g, x, y):
    """Bilinear at pixel coordinates (centres at .5)."""
    x, y = np.asarray(x) - 0.5, np.asarray(y) - 0.5
    h, w = g.shape; i = np.clip(np.floor(x).astype(int), 0, w - 2); j = np.clip(np.floor(y).astype(int), 0, h - 2)
    f, k = np.clip(x - i, 0, 1), np.clip(y - j, 0, 1)
    return (g[j, i] * (1 - f) + g[j, i + 1] * f) * (1 - k) + (g[j + 1, i] * (1 - f) + g[j + 1, i + 1] * f) * k
def apply(H, x, y):
    H = np.asarray(H).reshape(3, 3); w = H[2, 0] * x + H[2, 1] * y + H[2, 2]
    return (H[0, 0] * x + H[0, 1] * y + H[0, 2]) / w, (H[1, 0] * x + H[1, 1] * y + H[1, 2]) / w

# ---- Dots ---------------------------------------------------------------------------------------------------------
def second_way(P, band, k, fx, fy):
    """The strongest period more than 30 degrees away from the strongest one (`k`), as a share of its power."""
    cos = np.abs(fx * fx[k] + fy * fy[k]) / np.maximum(np.hypot(fx, fy) * np.hypot(fx[k], fy[k]), 1e-9)
    return float(np.where(band & (cos < math.cos(math.radians(30))), P, 0).max() / P[k])

def dots(a, region, avoid=(), size=40, step=10):
    """Patches of `region` (x0, y0, x1, y1, pixels) with a hidden period: [{x, y, contrast, period, p}], the strongest first."""
    g = grey(a); x0, y0, x1, y1 = [int(v) for v in region]
    win = np.outer(np.hanning(size), np.hanning(size)); fy, fx = np.meshgrid(np.fft.fftfreq(size), np.fft.fftfreq(size), indexing="ij")
    r = np.hypot(fx, fy); half = (fy > 0) | ((fy == 0) & (fx > 0))
    # Periods from 5 pixels down to 1.8: what is coarser is the trees' own size, what is finer is the last pixel's noise.
    # Level lines and upright ones (a runway's edges, a hangar's doors) lie on the axes: a screen of dots does not.
    band = (r >= 0.2) & (r <= 0.55) & half & (np.abs(fx) > 1.5 / size) & (np.abs(fy) > 1.5 / size); out = []; patches = 0
    # The nearest frequencies share the peak's power under the window: its 3 x 3 is one frequency, and the window makes every
    # frequency worth 4 of the grid's.
    near = {k: (np.abs((fy.ravel() - fy.ravel()[k])) < 1.5 / size) & (np.abs((fx.ravel() - fx.ravel()[k])) < 1.5 / size) for k in np.flatnonzero(band)}
    for y in range(y0, y1 - size + 1, step):
        for x in range(x0, x1 - size + 1, step):
            if any(x < b[2] and b[0] < x + size and y < b[3] and b[1] < y + size for b in avoid): continue
            p = g[y:y + size, x:x + size]; patches += 1
            if np.ptp(p) < 0.02: continue
            P = (np.abs(np.fft.fft2((p - p.mean()) * win)) ** 2).ravel(); k = int(np.argmax(np.where(band.ravel(), P, 0)))
            # A straight edge is a line through the middle of the spectrum, strong at every multiple of its frequency; a period
            # stands alone. Its own ring, and the same direction half as far out, are what it is compared with.
            f = r.ravel()[k]; ring = band.ravel() & (np.abs(r.ravel() - f) < 0.05) & ~near[k]; v = P[ring]; n = max(8, v.size // 4)
            half_way = np.abs(fy.ravel() - fy.ravel()[k] * 0.6) + np.abs(fx.ravel() - fx.ravel()[k] * 0.6) < 1.1 / size
            if P[k] < 2 * P[half_way].max(): continue
            share = P[k] / (P[k] + v.mean() * n); prob = min(1.0, n * (1 - share) ** (n - 1))
            contrast = 2 * math.sqrt(P[k]) / win.sum() * 2 / max(2 * p.mean(), 0.1)
            if prob < LIMITS["dots_p"] and contrast > LIMITS["dots_contrast"]: out.append({"x": x, "y": y, "contrast": round(float(contrast), 3), "period": round(float(1 / f), 2), "p": float(prob), "two_ways": round(second_way(P, band.ravel(), k, fx.ravel(), fy.ravel()), 2)})
    return sorted(out, key=lambda d: -d["contrast"]), patches

def comb(a, region, avoid=(), size=24, step=6):
    """Fine lines or a checkerboard, one drawn pixel to the next: windows of `region` where one frequency (periods of 2 to 4.2 pixels) stands
    alone, above the others as fine as it and above its own direction's coarser ones: [(x, y, times above them, contrast, period)]."""
    g = grey(a); x0, y0, x1, y1 = [int(v) for v in region]; h = np.hanning(size + 2)[1:-1]; win = np.outer(h, h)
    fy, fx = [v.ravel() for v in np.meshgrid(np.fft.fftfreq(size), np.fft.fftfreq(size), indexing="ij")]; r = np.hypot(fx, fy)
    at = [(x, y) for y in range(y0, y1 - size + 1, step) for x in sorted({*range(x0, x1 - size + 1, step), x1 - size}) if not any(x < b[2] and b[0] < x + size and y < b[3] and b[1] < y + size for b in avoid)]
    if not at: return []
    p = np.array([g[y:y + size, x:x + size] for x, y in at]); m = p.mean((1, 2))
    A = np.abs(np.fft.fft2((p - m[:, None, None]) * win)).reshape(len(p), -1) * 2 / win.sum() / np.maximum(m, 0.1)[:, None]
    best = np.zeros(len(p)); share = np.zeros(len(p)); period = np.zeros(len(p))
    for k in np.flatnonzero((r >= 0.24) & (r <= 0.5) & ((fy > 0) | ((fy == 0) & (fx > 0)))):
        along = (fx * fx[k] + fy * fy[k]) / r[k]; across = np.abs(fy * fx[k] - fx * fy[k]) / r[k]
        # (A checkerboard is two frequencies, mirrored: neither counts against the other.)
        others = np.abs(r - r[k]) < 0.05
        for s, t in ((1, 1), (1, -1), (-1, 1), (-1, -1)): others &= np.hypot(fx - s * fx[k], fy - t * fy[k]) > 2.1 / size
        coarser = (across < 1.1 / size) & (along > 0.45 * r[k]) & (along < r[k] - 1.9 / size); level = np.sqrt((A[:, others] ** 2).mean(1))
        if coarser.any(): level = np.maximum(level, np.sqrt((A[:, coarser] ** 2).mean(1)))
        score = np.where(A[:, k] > LIMITS["comb_contrast"], A[:, k] / np.maximum(level, 1e-9), 0); more = score > best
        best[more] = score[more]; share[more] = A[more, k]; period[more] = 1 / r[k]
    return sorted(((*at[i], round(float(best[i]), 1), round(float(share[i]), 3), round(float(period[i]), 1)) for i in np.flatnonzero(best > LIMITS["comb_alone"])), key=lambda c: -c[2])

def specks(a, region, avoid=()):
    """Single pixels that stand out from everything round them, lighter or darker: [(x, y, step)]."""
    g = grey(a); h, w = g.shape; x0, y0, x1, y1 = [int(v) for v in region]
    y, x = np.mgrid[max(y0, 6):min(y1, h - 6), max(x0, 6):min(x1, w - 6)]
    ring = np.stack([sample(g, x + 3.5 * math.cos(k * math.pi / 4), y + 3.5 * math.sin(k * math.pi / 4)) for k in range(8)]); c = sample(g, x, y)
    step = np.maximum(c - ring.max(0), ring.min(0) - c); step[covered_mask((x, y), avoid, 4)] = 0
    hit = step > LIMITS["specks_step"]
    for dy in range(-3, 4):          # the strongest of its neighbourhood only
        for dx in range(-3, 4): hit[3:-3, 3:-3] &= (step[3:-3, 3:-3] >= step[3 + dy:step.shape[0] - 3 + dy, 3 + dx:step.shape[1] - 3 + dx])
    hit[:3] = hit[-3:] = False; hit[:, :3] = hit[:, -3:] = False
    return [(int(X), int(Y), round(float(s), 3)) for X, Y, s in zip(x[hit], y[hit], step[hit])]

def pieces(a, region, avoid=()):
    """Small dark pieces with nothing round them but clear water or sky: [(x, y, pixels)]."""
    x0, y0, x1, y1 = [int(v) for v in region]; g = grey(a)[y0:y1, x0:x1]; h, w = g.shape
    back = np.asarray(Image.fromarray((g * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(31)), float) / 255
    dark = back - g > LIMITS["pieces_step"]; ys, xs = np.nonzero(dark); at = {(y, x): i for i, (y, x) in enumerate(zip(ys.tolist(), xs.tolist()))}; seen = set(); out = []
    grown = lambda m: m | np.roll(m, 1, 0) | np.roll(m, -1, 0) | np.roll(m, 1, 1) | np.roll(m, -1, 1)
    for start in at:
        if start in seen: continue
        seen.add(start); group = [start]
        for y, x in group:
            for q in ((y + j, x + i) for j in (-1, 0, 1) for i in (-1, 0, 1)):
                if q in at and q not in seen: seen.add(q); group.append(q)
        Y, X = np.array(group).T; t, b, l, r = Y.min(), Y.max(), X.min(), X.max()
        if not 4 <= len(group) <= 400 or l < 4 or t < 4 or r >= w - 4 or b >= h - 4: continue
        if any(x0 + l < c[2] and c[0] < x0 + r and y0 + t < c[3] and c[1] < y0 + b for c in avoid): continue
        m = np.zeros((b - t + 9, r - l + 9), bool); m[Y - t + 4, X - l + 4] = True; near = grown(m)
        if g[t - 4:b + 5, l - 4:r + 5][grown(grown(near)) & ~near].std() >= 0.035: continue
        box = np.s_[max(0, t - 9):t + 15, max(0, l - 9):l + 15]; red, _, blue = np.median(a[y0:y1, x0:x1][box].reshape(-1, 3), 0)
        if blue < red: continue                      # against the ground a dark bit may be a shadow, or a wheel chock
        d = (back - g)[box]; on = d > LIMITS["pieces_step"]
        if np.clip(d[~on], 0, 1).mean() < LIMITS["pieces_round"] * d[on].mean(): out.append((int(x0 + l), int(y0 + t), len(group)))
    return out

def crowns(a, b, region, geo, dpr, avoid=()):
    """What the bare trees on a near bank make of the water behind them: `a` the picture, `b` the same moment without its trees. Over the height
    of a crown above the bank: {"hidden": the share of the water's blue light that is gone, the middle of the columns, "columns": how many}."""
    x0, y0, x1, y1 = [int(v) for v in region]; tall = geo["F"] * dpr * 0.028          # a 15 m tree about 500 m off, trunk and all, in pixels
    A, B = linear(a[y0:y1, x0:x1]), linear(b[y0:y1, x0:x1]); n = max(2, int(tall / 12)); out = []
    for x in range(0, x1 - x0 - n, n):
        if any(x0 + x < c[2] and c[0] < x0 + x + n and c[1] < y1 and y1 - 3 * tall < c[3] for c in avoid): continue
        p, q = A[:, x:x + n].mean(1), B[:, x:x + n].mean(1); wet = q[:, 2] > q[:, 0]; run = 0; bank = None
        for y in range(len(wet) - 1, -1, -1):
            run = run + 1 if wet[y] else 0
            if run >= tall: bank = y + run; break
        if bank is None or bank > len(wet) - 3 or q[bank:bank + int(tall / 8)].mean(0) @ (1, 0, -1.3) < 0: continue     # its bank is out of sight, or no earth
        s = slice(int(bank - 0.85 * tall), int(bank - 0.1 * tall)); water, tree = q[s].mean(0), p[s].mean(0)
        if q[s][:, 2].std() > 0.15 * water[2] or tree[1] / tree[0] > 1.08 * water[1] / water[0]: continue                # not one water; a conifer
        out.append(1 - tree[2] / water[2])
    return {"hidden": round(float(np.median(out)), 2) if out else None, "columns": len(out)}

# ---- Rims ---------------------------------------------------------------------------------------------------------
def covered_mask(pts, boxes, pad=2):
    x, y = pts; m = np.zeros(x.shape, bool)
    for b in boxes: m |= (x > b[0] - pad) & (x < b[2] + pad) & (y > b[1] - pad) & (y < b[3] + pad)
    return m
def rims(a, geo, dpr, boxes=(), names=("asi", "tc", "vsi", "dg", "alt", "attitude")):
    """Each instrument's outer rim: { name: { edge (px, rms; none where too little of it stands out), sparkle (share), n, seen } }."""
    g = grey(a); h, w = g.shape; out = {}
    for f in geo["faces"]:
        if f["name"] not in names: continue
        B = np.asarray(f["bezel"]); r = 1.0
        big = max(abs(apply(B, 1.0, 0.0)[0] - apply(B, 0.0, 0.0)[0]) * dpr, 1)
        n = int(2 * math.pi * big / 0.75); t = np.arange(n) * 2 * math.pi / n
        # Across the rim: 0.86 to 1.06 of the bezel's radius, four samples a pixel.
        rad = np.arange(0.86, 1.06, 0.25 / big); T, R = np.meshgrid(t, rad, indexing="ij")
        X, Y = apply(B, R * np.sin(T), R * np.cos(T)); X, Y = X * dpr, Y * dpr
        ok = (X > 2) & (Y > 2) & (X < w - 2) & (Y < h - 2) & ~covered_mask((X, Y), boxes)
        V = sample(g, np.clip(X, 1, w - 2), np.clip(Y, 1, h - 2))
        # The rim against the panel's plate: the strongest rise going out, near the drawn radius, found to a fraction of a pixel
        # as the middle of the gradient round its peak.
        D = np.diff(V, axis=1); zone = (rad[:-1] > 0.95) & (rad[:-1] < 1.05); idx = np.where(zone)[0]
        Dz = np.maximum(D[:, idx], 0); peak = np.argmax(Dz, axis=1); half = int(round(1.5 / 0.25))
        pos = np.full(n, np.nan); seen = 0
        for k in range(n):
            lo, hi = max(0, peak[k] - half), min(len(idx), peak[k] + half + 1); s = Dz[k, lo:hi].sum()
            seen += ok[k].all() and s > 0.03
            if ok[k].all() and s > LIMITS["edges_step"]: pos[k] = (np.arange(lo, hi) * Dz[k, lo:hi]).sum() / s * 0.25
        # The smooth curve: the drawn ellipse with slow departures from it (up to 6 waves round), fitted without the outliers a
        # knob or a shadow makes.
        good = np.isfinite(pos); base = np.stack([np.ones(n)] + [fn(k * t) for k in range(1, 7) for fn in (np.sin, np.cos)], axis=1); res = None
        for _ in range(6):
            if good.sum() < n * 0.25: break
            c = np.linalg.lstsq(base[good], pos[good], rcond=None)[0]; res = pos - base @ c
            lim = max(3 * 1.4826 * np.nanmedian(np.abs(res[good] - np.nanmedian(res[good]))), 0.75); good = np.isfinite(pos) & (np.abs(res) < lim)
        edge = None
        if res is not None and good.sum() > n * 0.25:
            # By twelfths of the rim, without the worst quarter of them: a yoke or its shadow across the rim spoils the twelfth it crosses,
            # stair-steps are all the way round.
            part = np.arange(n) * 12 // n; ms = sorted(float(np.mean(res[good & (part == k)] ** 2)) for k in range(12) if (good & (part == k)).sum() > n / 48)
            if len(ms) >= 3: edge = math.sqrt(float(np.mean(ms[:max(3, int(len(ms) * 0.75))])))
        # Sparkle: along the ring at each radius of the bezel, what is left after an average over 9 pixels of arc.
        kern = int(round(9 / 0.75)) | 1; ring = (rad > 0.87) & (rad < 0.985); worst = []
        for j in np.where(ring)[0][::2]:
            v = np.where(ok[:, j], V[:, j], np.nan)
            pad = np.concatenate([v[-kern:], v, v[:kern]]); c = np.nan_to_num(pad); m = np.isfinite(pad).astype(float); box = np.ones(kern)
            smooth = np.convolve(c, box, "same") / np.maximum(np.convolve(m, box, "same"), 1)
            d = np.sort((pad - smooth)[kern:-kern] ** 2); d = d[np.isfinite(d)]
            # The heading dial has eight painted marks on its ring, the others an index: the strongest tenth is left out. Broken
            # light is not in a few places but all along the rim.
            if d.size > n * 0.25: worst.append(np.sqrt(d[:int(d.size * 0.9)].mean()))
        out[f["name"]] = {"edge": None if edge is None else round(edge, 3), "sparkle": round(float(max(worst, default=0)), 4), "n": int(good.sum()), "seen": seen > n * 0.25}
    return out

# ---- Words --------------------------------------------------------------------------------------------------------
def words(a, geo, art, dpr, arcmin_px, boxes=(), sub=4):
    """Every printed word on the round instruments: its contrast against the artwork seen through the same pixels, and its size."""
    lin = linear(a) @ LUMA; H_, W_ = lin.shape; out = []
    for f in geo["faces"]:
        if "cell" not in f: continue
        cell = art[f["cell"]]; M = np.asarray(f["toScreen"]).reshape(3, 3); inv = np.linalg.inv(M).ravel()
        ch, cw = cell.shape
        cx, cy = apply(f["toScreen"], np.array([0., cw, cw, 0.]), np.array([0., 0., ch, ch])); cx, cy = cx * dpr, cy * dpr
        x0, x1, y0, y1 = [int(v) for v in (max(0, cx.min()), min(W_, cx.max() + 1), max(0, cy.min()), min(H_, cy.max() + 1))]
        if x1 - x0 < 20 or y1 - y0 < 20: continue
        # The artwork averaged over each device pixel.
        o = (np.arange(sub) + 0.5) / sub; T = np.zeros((y1 - y0, x1 - x0)); yy, xx = np.mgrid[y0:y1, x0:x1]
        for dy in o:
            for dx in o:
                u, v = apply(inv, (xx + dx) / dpr, (yy + dy) / dpr); T += sample(cell, np.clip(u, 1, cw - 1), np.clip(v, 1, ch - 1))
        T /= sub * sub; I = lin[y0:y1, x0:x1]
        def box_of(quad, grow):
            qx, qy = apply(f["toScreen"], np.array([q[0] for q in quad]), np.array([q[1] for q in quad])); qx, qy = qx * dpr, qy * dpr
            return [qx.min() - grow, qy.min() - grow, qx.max() + grow, qy.max() + grow]
        def slope(b, dx=0, dy=0):
            X0, Y0, X1, Y1 = [int(round(v)) for v in b]
            if X0 - 11 < x0 or Y0 - 11 < y0 or X1 + 11 > x1 or Y1 + 11 > y1: return None
            t = T[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0]; i = I[Y0 + dy - y0:Y1 + dy - y0, X0 + dx - x0:X1 + dx - x0]
            t, i = t - t.mean(), i - i.mean(); e = (t * t).sum()
            return ((t * i).sum() / e, (t * i).sum() / math.sqrt(e * (i * i).sum() + 1e-12)) if e > 1e-6 else None
        items = []
        for wd in f["words"]:
            b = box_of(wd["quad"], 1); q = [apply(f["toScreen"], np.array([p[0]]), np.array([p[1]])) for p in wd["quad"]]
            cap = math.hypot(q[3][0][0] - q[0][0][0], q[3][1][0] - q[0][1][0]) * dpr
            c = (np.array([b[0], (b[0] + b[2]) / 2, b[2]]), np.array([b[1], (b[1] + b[3]) / 2, b[3]]))
            items.append((wd["text"], b, cap, bool(covered_mask(np.meshgrid(*c), boxes, 0).any())))
        # The scale: the dial's own large figures (their middle value: a pointer crosses one or two).
        shifts = [(dx, dy) for dx in range(-10, 11) for dy in range(-10, 11)]
        big = sorted([i for i in items if not i[3]], key=lambda i: -i[2])[:8]
        if len(big) < 3: continue
        def med(s): v = [slope(b, *s) for _, b, _, _ in big]; v = [q[0] for q in v if q]; return float(np.median(v)) if v else 0
        coarse = max(shifts[::3], key=med); shift = max((s for s in shifts if abs(s[0] - coarse[0]) < 4 and abs(s[1] - coarse[1]) < 4), key=med); ref = med(shift)
        if ref <= 0: continue
        for text, b, cap, hid in items:
            if hid: continue
            got = max((q for q in (slope(b, shift[0] + dx, shift[1] + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)) if q), key=lambda q: q[1], default=None)
            if got: out.append({"face": f["name"], "text": text, "contrast": round(got[0] / ref, 2), "match": round(got[1], 2), "cap_px": round(cap, 1), "arcmin": round(cap * arcmin_px, 1)})
    return out

# ---- Covered ------------------------------------------------------------------------------------------------------
def covered(geo, overlays):
    """The share of each instrument's face, inside the window, under each control: { face: { share, by: { control: share } } }."""
    out = {}
    for f in geo["faces"]:
        u, v = np.meshgrid(np.linspace(-0.9, 0.9, 61), np.linspace(-0.9, 0.9, 61)); m = u * u + v * v <= 0.81
        x, y = apply(f["bezel"], u[m], v[m]); inside = (x >= 0) & (x < geo["W"]) & (y >= 0) & (y < geo["H"])
        any_ = np.zeros(x.shape, bool); by = {}
        for name, b in overlays.items():
            hit = (x > b["x"]) & (x < b["x"] + b["w"]) & (y > b["y"]) & (y < b["y"] + b["h"])
            if hit.any(): by[name] = round(float(hit.mean()), 3); any_ |= hit
        # Of what the window shows of the instrument, not of what lies past the screen's edge.
        seen = max(inside.mean(), 1e-9)
        out[f["name"]] = {"share": round(float((any_ & inside).mean() / seen), 3), "off": round(float((~inside).mean()), 3), "by": by, "primary": f["primary"]}
    if "compass" in geo:
        c = geo["compass"]; x, y = np.meshgrid(np.linspace(c[0], min(c[2], geo["W"]), 41), np.linspace(c[1], c[3], 41)); hit = np.zeros(x.shape, bool)
        for b in overlays.values(): hit |= (x > b["x"]) & (x < b["x"] + b["w"]) & (y > b["y"]) & (y < b["y"] + b["h"])
        out["compass"] = {"share": round(float(hit.mean()), 3), "off": 0.0, "by": {}, "primary": True}
    return out

def load_art(folder, geo):
    return {k: linear(np.asarray(Image.open(os.path.join(folder, k + ".png")).convert("RGB"), dtype=np.float64) / 255) @ LUMA for k in geo["cells"]}
