"""What a photograph from a light airplane's seat measures like, region by region, and what a picture of ours does (docs/realism.md).

Every picture is brought to one angular scale first (F pixels to a radian on the axis), and ours through a camera's JPEG, so that nothing here
measures a camera's resolution or its file format. numpy, scipy and Pillow only."""
import io, json, math, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

F = 906.0                                            # pixels a radian: the owner's laptop at one drawn pixel to a CSS pixel
LUMA = np.array([0.2126, 0.7152, 0.0722])

def lab(a):
    """sRGB 0..1 to CIE L*a*b* (D65)."""
    v = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4) @ np.array([[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]])
    v = v / np.array([0.9505, 1.0, 1.089]); f = np.where(v > 216 / 24389, np.cbrt(v), (24389 / 27 * v + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)

def load(path, focal, camera=False):
    """A picture at F pixels a radian, 0..1. `focal`: its own. `camera`: pass it through a camera's JPEG (quality 88, half-size colour)."""
    im = Image.open(path).convert("RGB"); k = F / focal
    if k < 0.98: im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    else: k = 1.0
    if camera: b = io.BytesIO(); im.save(b, "JPEG", quality=88, subsampling=2); im = Image.open(b).convert("RGB")
    return np.asarray(im, float) / 255, k
def focal_of(width, hfov): return width / 2 / math.tan(math.radians(hfov) / 2)

# ---- The parts of a texture, for every region ---------------------------------------------------------------------
def bands(L, n=4):
    """Difference-of-Gaussian bands of L*, 1, 2, 4 .. pixels."""
    g = [L] + [ndi.gaussian_filter(L, 0.8 * 2 ** k, mode="reflect") for k in range(n)]
    return [g[k] - g[k + 1] for k in range(n)]
def plain(L, size=12, step=6):
    """How much a small patch varies once a slope of light is taken out: the standard deviations of L* over all patches."""
    y, x = np.mgrid[:size, :size]; B = np.stack([np.ones(size * size), x.ravel() - x.mean(), y.ravel() - y.mean()], 1); Q, _ = np.linalg.qr(B)
    w = np.lib.stride_tricks.sliding_window_view(L, (size, size))[::step, ::step].reshape(-1, size * size)
    r = w - (w @ Q) @ Q.T; return r.std(1)
def texture(a):
    c = lab(a); L = c[..., 0]; p = plain(L); b = bands(L); out = {}
    out["quiet"] = float(np.percentile(p, 25)); out["plain_share"] = float((p < 0.8).mean()); out["busy"] = float(np.percentile(p, 90))
    for k, v in enumerate(b): out[f"c{2 ** k}"] = float(np.log10(v.std() + 1e-3))
    out["fine_to_coarse"] = out["c1"] - out["c8"]
    out["peaky"] = float(np.mean(np.abs(b[0])) / (b[0].std() + 1e-6))           # 0.80 for even grain, less where detail stands in few places
    # Colour that light alone does not explain: what a line through (L*, a*) and (L*, b*) leaves.
    m = np.stack([np.ones(L.size), L.ravel(), L.ravel() ** 2], 1); ab = ndi.uniform_filter(c[..., 1:], (3, 3, 0)).reshape(-1, 2)
    r = ab - m @ np.linalg.lstsq(m, ab, rcond=None)[0]; out["tints"] = float(math.hypot(*r.std(0)))
    gx, gy = ndi.sobel(L, 1), ndi.sobel(L, 0); jx, jy, jxy = (gx * gx).mean(), (gy * gy).mean(), (gx * gy).mean()
    out["one_way"] = float(math.hypot(jx - jy, 2 * jxy) / (jx + jy + 1e-9))
    out["spread"] = float(np.percentile(L, 98) - np.percentile(L, 2)); out["mean"] = float(L.mean()); out["dark"] = float(np.percentile(L, 2)); out["light"] = float(np.percentile(L, 98))
    out["chroma"] = float(np.hypot(c[..., 1], c[..., 2]).mean())
    return out

# ---- Clouds -------------------------------------------------------------------------------------------------------
def cloud_share(a):
    """How much of each pixel is cloud: a cloud is as red as it is blue, the clear sky of its height is not. None without clear sky."""
    s = ndi.gaussian_filter((a[..., 2] - a[..., 0]) / (a[..., 2] + a[..., 0] + 1e-3), 0.6); h = len(s)
    clear = np.array([np.percentile(s[max(0, y - 24):y + 25], 95) for y in range(h)]); clear = ndi.gaussian_filter1d(clear, 20)
    grey = np.percentile(s, 3); room = clear - grey
    if np.median(room) < 0.08: return None
    return np.clip(1 - (s - grey) / np.maximum(room, 0.05)[:, None], 0, 1.2)
def clouds(a):
    c = cloud_share(a)
    if c is None: return {}
    L = lab(a)[..., 0]; m = ndi.binary_opening(c > 0.5, iterations=1); m = ndi.binary_fill_holes(m); out = {"cover": float(m.mean())}
    edge = m ^ ndi.binary_erosion(m); edge[:2] = edge[-2:] = False; edge[:, :2] = edge[:, -2:] = False
    if edge.sum() < 150: return out
    # The outline's roughness: boxes needed to cover it, 2 to 32 pixels (Lovejoy 1982: real clouds' outlines have a dimension of 1.35).
    sizes = [2, 4, 8, 16, 32]; N = []
    for s in sizes: H, W = (m.shape[0] // s) * s, (m.shape[1] // s) * s; N.append(max(1, edge[:H, :W].reshape(H // s, s, W // s, s).any((1, 3)).sum()))
    out["outline"] = float(-np.polyfit(np.log(sizes), np.log(N), 1)[0])
    # How wide the way from clear sky to cloud is, along the outline.
    g = np.hypot(ndi.gaussian_filter(c, 0.7, (0, 1)), ndi.gaussian_filter(c, 0.7, (1, 0))); w = 1 / np.maximum(g[edge], 0.01)
    out["edge_width"] = float(np.median(w)); out["edge_wide"] = float((w > 8).mean()); out["edge_varied"] = float(np.log(np.percentile(w, 85) / np.percentile(w, 15)))
    # How sudden it is in the picture itself: the steepest pixel step of L* across the outline over the whole difference.
    G = np.hypot(ndi.sobel(L, 1), ndi.sobel(L, 0)) / 8; peak = ndi.maximum_filter(G, 5)[edge]; reach = (ndi.maximum_filter(L, 13) - ndi.minimum_filter(L, 13))[edge]; out["edge_hard"] = float(np.percentile(peak[reach > 4] / reach[reach > 4], 75)) if (reach > 4).sum() > 60 else 0.0
    # A bright line just inside the outline: the light 1 to 4 pixels in over that 9 to 15 in.
    cs = ndi.gaussian_filter(c, 2.5); ny, nx = np.gradient(cs); n = np.hypot(nx, ny) + 1e-6; y, x = np.nonzero(edge); ux, uy = nx[y, x] / n[y, x], ny[y, x] / n[y, x]
    at = lambda d: ndi.map_coordinates(L, [y + uy * d, x + ux * d], order=1, mode="nearest"); inside = ndi.map_coordinates(m.astype(float), [y + uy * 12, x + ux * 12], order=0) > 0.5
    if inside.sum() > 60:
        near, deep = np.max([at(d) for d in (1, 2, 3, 4)], 0), np.mean([at(d) for d in (9, 11, 13, 15)], 0); r = (near - deep)[inside]
        out["rim"] = float((r > 5).mean())
    # Whole clouds: wider than tall?
    lab_, k = ndi.label(m); wh = []; area = []
    for i, s in enumerate(ndi.find_objects(lab_)):
        A = (lab_[s] == i + 1).sum(); hh, ww = s[0].stop - s[0].start, s[1].stop - s[1].start
        if A > 250 and s[0].start > 0 and s[1].start > 0 and s[1].stop < m.shape[1] and s[0].stop < m.shape[0]: wh.append(ww / hh); area.append(A)
    if wh: out["towers"] = float(sum(q for q, r in zip(area, wh) if r < 0.95) / m.sum())
    if wh: out["wide"] = float(np.average(np.log(wh), weights=np.sqrt(area)))
    out["white"] = float(np.percentile(L[m], 90)); inner = ndi.binary_erosion(m, iterations=6)
    if inner.sum() > 1500:
        for k_, v in enumerate(bands(L)): out[f"in{2 ** k_}"] = float(np.log10(v[inner].std() + 1e-3))
        out["shade"] = float(np.percentile(L[inner], 95) - np.percentile(L[inner], 5))
    return out

# ---- The whole picture --------------------------------------------------------------------------------------------
def whole(a):
    c = lab(a); L = c[..., 0]; q = np.percentile(L, [1, 5, 25, 50, 75, 95, 99]); n = plain(ndi.zoom(L, 1, order=0), 8, 8)
    return {"p1": float(q[0]), "p5": float(q[1]), "p50": float(q[3]), "p95": float(q[5]), "p99": float(q[6]), "blown": float((a.min(-1) > 0.985).mean()), "black": float((L < 4).mean()), "noise": float(np.percentile(n, 5)), "chroma": float(np.hypot(c[..., 1], c[..., 2]).mean())}

def measure(a, crops, k):
    """{ region: { name: value } }: several boxes of one region are averaged."""
    out = {}
    for region, boxes in crops.items():
        rows = []
        for b in boxes:
            x0, y0, x1, y1 = [int(round(v * k)) for v in b]; p = a[max(0, y0):y1, max(0, x0):x1]
            if min(p.shape[:2]) < 14: continue
            rows.append(whole(p) if region == "whole" else {**texture(p), **(clouds(p) if region == "clouds" else {})})
        if rows: out[region] = {key: float(np.mean([r[key] for r in rows if key in r])) for key in dict.fromkeys(k_ for r in rows for k_ in r)}
    return out
