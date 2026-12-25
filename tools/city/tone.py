"""The camera's display transform, off the GPU: shoot.mjs --log writes the light the lens hands it, this puts it through post.js's own curve
with a contrast, a saturation and an exposure of one's choosing, and says how far the tones then lie from the photograph's.
  tone.py show <dir> <id> <out.png> ev contrast saturation        tone.py fit <dir> <photos> <ids,>"""
import sys, numpy as np
from PIL import Image
IN = np.array([0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104]).reshape(3, 3).T
OUT = np.array([1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116]).reshape(3, 3).T
Y = np.array([.2126, .7152, .0722])
M1 = np.array([[.4122214708, .5363325363, .0514459929], [.2119034982, .6806995451, .1073969566], [.0883024619, .2817188376, .6299787005]])
M2 = np.array([[.2104542553, .7936177850, -.0040720468], [1.9779984951, -2.4285922050, .4505937099], [.0259040371, .7827717662, -.8086757660]])
def lab(c): return np.cbrt(np.maximum(c @ M1.T, 0)) @ M2.T
def unlab(L): return (L @ np.linalg.inv(M2).T) ** 3 @ np.linalg.inv(M1).T
def agx(c):
    v = np.clip(np.log2(np.maximum(np.maximum(c, 0) @ IN.T, 1e-10)), -12.47393, 4.026069); x = (v + 12.47393) / 16.5
    x = 15.5 * x**6 - 40.14 * x**5 + 31.96 * x**4 - 6.868 * x**3 + .4298 * x**2 + .1191 * x - .00232
    l = (x @ Y)[..., None]; x = np.maximum(x, 0) ** 1.12; x = l + (x - l) * 1.22
    return np.maximum(x @ OUT.T, 0) ** 2.2
def hue(c):
    pc = agx(c); m = c.max(-1, keepdims=True); li = lab(c / np.maximum(m, 1e-8)); lo = lab(pc); ci = np.linalg.norm(li[..., 1:], axis=-1, keepdims=True); co = np.linalg.norm(lo[..., 1:], axis=-1, keepdims=True)
    w = np.clip(ci / .02, 0, 1); w = w * w * (3 - 2 * w); ab = lo[..., 1:] / np.maximum(co, 1e-6) * (1 - w) + li[..., 1:] / np.maximum(ci, 1e-6) * w; ab = ab / np.maximum(np.linalg.norm(ab, axis=-1, keepdims=True), 1e-6) * co
    return np.clip(unlab(np.concatenate([lo[..., :1], ab], -1)), 0, 1)
def read(path): return 2 ** (np.asarray(Image.open(path).convert("RGB")).astype(np.float32) / 255 * 16 - 12)
def look(c, ev=0, k=1, sat=1, grey=.18):
    c = grey * np.maximum(c * 2 ** ev / grey, 1e-6) ** k; y = (c @ Y)[..., None]
    return hue(np.maximum(y + (c - y) * sat, 0))
enc = lambda c: np.where(c <= .0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - .055)
if __name__ == "__main__":
    if sys.argv[1] == "show":
        d, i, o = sys.argv[2:5]; Image.fromarray((enc(look(read(f"{d}/{i}.log.png"), *map(float, sys.argv[5:]))) * 255 + .5).astype(np.uint8)).save(o)
