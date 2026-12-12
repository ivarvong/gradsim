#!/usr/bin/env python3
"""flip.py ref.png test.png [out_map.jpg] [--ppd 67] [--crop x0,y0,x1,y1]: LDR-FLIP difference between a reference and
a test image (both sRGB), implemented here from the paper (no code taken from NVIDIA's release):

  Andersson, Nilsson, Akenine-Moller, Oskarsson, Astrom, Fairchild 2020, "FLIP: A Difference Evaluator for Alternating
  Images", Proc. ACM Comput. Graph. Interact. Tech. 3(2) (HPG 2020).

Pipeline (section numbers of the paper):
  4.1 colour: sRGB -> linear -> YCxCz (opponent space, D65), each channel convolved with its contrast sensitivity
      function (sums of Gaussians, Table 1 parameters, spread by pixels per degree), back to linear RGB, clamped, to
      CIELAB, Hunt-adjusted (a, b scaled by 0.01 L), HyAB distance, normalised by the largest HyAB distance in the
      space (Hunt-adjusted green vs blue), compressed: values below pc * cmax linear to pt, the rest to 1 (eq. 4).
  4.2 features: edges (first derivative of a Gaussian) and points (second derivative) of the normalised achromatic
      channel, sigma = 0.5 * w * ppd, w = 0.082 degrees; feature difference = (max(|edge diff|, |point diff|) / sqrt 2)^qf.
  4.3 final: E = Ec^(1 - Ef).
Prints the mean, median, weighted median and 99th percentile; writes a magma-like error map if asked.
Default ppd 67 (the paper's: 0.7 m from a 0.7 m wide 4K monitor).
"""
import sys, json
import numpy as np
from PIL import Image

QC, PC, PT, QF, W_DEG = 0.7, 0.4, 0.95, 0.5, 0.082

def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)

M_RGB_XYZ = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
M_XYZ_RGB = np.linalg.inv(M_RGB_XYZ)
WHITE = M_RGB_XYZ @ np.ones(3)   # D65 reference white of linear sRGB

def xyz_to_ycxcz(xyz):
    x, y, z = [xyz[..., i] / WHITE[i] for i in range(3)]
    return np.stack([116 * y - 16, 500 * (x - y), 200 * (y - z)], -1)

def ycxcz_to_xyz(c):
    yy = (c[..., 0] + 16) / 116
    return np.stack([(yy + c[..., 1] / 500) * WHITE[0], yy * WHITE[1], (yy - c[..., 2] / 200) * WHITE[2]], -1)

def xyz_to_lab(xyz):
    t = xyz / WHITE
    d = 6 / 29
    f = np.where(t > d ** 3, np.cbrt(np.maximum(t, 0)), t / (3 * d * d) + 4 / 29)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)

def hunt(lab):
    return np.stack([lab[..., 0], 0.01 * lab[..., 0] * lab[..., 1], 0.01 * lab[..., 0] * lab[..., 2]], -1)

def hyab(a, b):
    d = a - b
    return np.abs(d[..., 0]) + np.sqrt(d[..., 1] ** 2 + d[..., 2] ** 2)

def conv2(img, k):
    """Separable-free 2D convolution by FFT, edge-padded."""
    r = k.shape[0] // 2
    p = np.pad(img, r, mode="edge")
    H, Wd = p.shape
    F = np.fft.rfft2(p) * np.fft.rfft2(k, s=p.shape)
    out = np.fft.irfft2(F, s=p.shape)
    return out[2 * r:2 * r + img.shape[0], 2 * r:2 * r + img.shape[1]]

def csf_kernel(a1, b1, a2, b2, ppd):
    # Table 1: S(x) = a1 sqrt(pi/b1) exp(-pi^2 x^2 / b1) + a2 sqrt(pi/b2) exp(-pi^2 x^2 / b2), x in degrees.
    bmax = max(b1, b2)
    r = int(np.ceil(3 * np.sqrt(bmax / (2 * np.pi ** 2)) * ppd))
    x = np.arange(-r, r + 1) / ppd
    X, Y = np.meshgrid(x, x)
    d2 = X * X + Y * Y
    g = a1 * np.sqrt(np.pi / b1) * np.exp(-np.pi ** 2 * d2 / b1)
    if a2 > 0: g = g + a2 * np.sqrt(np.pi / b2) * np.exp(-np.pi ** 2 * d2 / b2)
    return g / g.sum()

def colour_pipeline(lin, ppd):
    ycc = xyz_to_ycxcz(lin @ M_RGB_XYZ.T)
    P = [(1, 0.0047, 0, 1e-5), (1, 0.0053, 0, 1e-5), (34.1, 0.04, 13.5, 0.025)]
    f = np.stack([conv2(ycc[..., i], csf_kernel(*P[i], ppd)) for i in range(3)], -1)
    rgb = np.clip(ycxcz_to_xyz(f) @ M_XYZ_RGB.T, 0, 1)
    return hunt(xyz_to_lab(rgb @ M_RGB_XYZ.T))

def features(y, ppd):
    s = 0.5 * W_DEG * ppd
    r = int(np.ceil(3 * s))
    x = np.arange(-r, r + 1)
    X, Yg = np.meshgrid(x, x)
    g = np.exp(-(X * X + Yg * Yg) / (2 * s * s))
    e = -X * g; e = e / (np.abs(e[e > 0]).sum() if (e > 0).any() else 1)
    p = (X * X / (s * s) - 1) * g
    pp = p[p > 0].sum(); pn = -p[p < 0].sum()
    p = np.where(p > 0, p / pp, p / pn)
    ex, ey = conv2(y, e), conv2(y, e.T)
    px, py = conv2(y, p), conv2(y, p.T)
    return np.hypot(ex, ey), np.hypot(px, py)

def flip(ref, test, ppd=67.0):
    lr, lt = srgb_to_lin(ref), srgb_to_lin(test)
    hr, ht = colour_pipeline(lr, ppd), colour_pipeline(lt, ppd)
    dc = hyab(hr, ht) ** QC
    g = hunt(xyz_to_lab(np.array([0.0, 1.0, 0.0]) @ M_RGB_XYZ.T)); b = hunt(xyz_to_lab(np.array([0.0, 0.0, 1.0]) @ M_RGB_XYZ.T))
    cmax = hyab(g, b) ** QC
    ec = np.where(dc < PC * cmax, PT / (PC * cmax) * dc, PT + (dc - PC * cmax) / (cmax - PC * cmax) * (1 - PT))
    yr = (xyz_to_ycxcz(lr @ M_RGB_XYZ.T)[..., 0] + 16) / 116
    yt = (xyz_to_ycxcz(lt @ M_RGB_XYZ.T)[..., 0] + 16) / 116
    er, pr = features(yr, ppd); et, ptt = features(yt, ppd)
    ef = (np.maximum(np.abs(er - et), np.abs(pr - ptt)) / np.sqrt(2)) ** QF
    return np.clip(ec, 0, 1) ** (1 - np.clip(ef, 0, 1))

def magma(e):
    stops = np.array([[0, 0, 4], [59, 15, 112], [140, 41, 129], [222, 73, 104], [254, 159, 109], [252, 253, 191]]) / 255
    t = np.clip(e, 0, 1) * (len(stops) - 1); i = np.minimum(t.astype(int), len(stops) - 2); f = (t - i)[..., None]
    return stops[i] * (1 - f) + stops[i + 1] * f

def load(p, crop):
    a = np.asarray(Image.open(p).convert("RGB"), dtype=np.float64) / 255
    if crop: x0, y0, x1, y1 = crop; a = a[y0:y1, x0:x1]
    return a

if __name__ == "__main__":
    args = sys.argv[1:]; ppd = 67.0; crop = None
    if "--ppd" in args: i = args.index("--ppd"); ppd = float(args[i + 1]); del args[i:i + 2]
    if "--crop" in args: i = args.index("--crop"); crop = [int(v) for v in args[i + 1].split(",")]; del args[i:i + 2]
    ref, test = load(args[0], crop), load(args[1], crop)
    e = flip(ref, test, ppd)
    h, edges = np.histogram(e, bins=100, range=(0, 1)); c = (edges[:-1] + edges[1:]) / 2
    wh = h * c; wmed = c[np.searchsorted(np.cumsum(wh), wh.sum() / 2)] if wh.sum() > 0 else 0.0
    out = {"mean": round(float(e.mean()), 4), "median": round(float(np.median(e)), 4), "weighted_median": round(float(wmed), 4),
           "p99": round(float(np.percentile(e, 99)), 4), "ppd": ppd, "size": list(e.shape[::-1])}
    print(json.dumps(out))
    if len(args) > 2: Image.fromarray((magma(e) * 255).astype(np.uint8)).save(args[2], quality=90)
