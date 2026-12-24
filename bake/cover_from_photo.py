"""Land cover for a region baked without NLCD (bake/region.py --skip-surroundings), read off its own photograph.

What the WebGPU renderer asks of land cover there is where the woods are (web/lab/hero/data/region.js canopyFromCover) and
where the lakes are. A terrain node (1 arc-second) is
  42  evergreen forest  where over half of its photograph is conifer: dark, and no redder than it is green;
  11  open water        where over 80 % is dark and bluer than it is green, in one piece of 4 hectares or more;
  71  grassland         otherwise.
Thresholds are on linear NAIP with the haze off (farfield.json photo), checked by eye against the photograph at Jackson Hole:
a cloud's or a cliff's shadow can pass for woods, and broadleaved trees in the river bottom count as conifer.
Run after farfield_region.py: python3 -I bake/cover_from_photo.py web/world/kjac        (needs numpy, pillow, scipy)"""
import hashlib, importlib.util, json, os, sys
import numpy as np
from PIL import Image

LEVEL = 5                               # 32 x 32 tiles of 240 px over 0.34 degrees: 4 to 5 m a pixel


def photograph(region, w):
    e = w["imagery"]; ix = json.load(open(os.path.join(region, e["file"]))); G, C = ix["gutter"], ix["tile"] - 2 * ix["gutter"]
    have = {(k, x, y) for k, x, y, *_ in ix["tiles"]}; n = 2 ** LEVEL; out = np.zeros((n * C, n * C, 3), np.float32)
    for y in range(n):
        for x in range(n):
            k = LEVEL
            while (k, x >> (LEVEL - k), y >> (LEVEL - k)) not in have: k -= 1       # the nearest coarser tile
            s = 2 ** (LEVEL - k); t = np.asarray(Image.open(os.path.join(region, e["dir"], f"{k}-{x // s}-{y // s}.webp")).convert("RGB"))[G:-G, G:-G]
            q = C // s; i, j = (s - 1 - y % s) * q, (x % s) * q
            t = np.repeat(np.repeat(t[i:i + q, j:j + q], s, 0), s, 1) / 255.0
            out[y * C:(y + 1) * C, x * C:(x + 1) * C] = np.where(t <= 0.04045, t / 12.92, ((t + 0.055) / 1.055) ** 2.4)[::-1]      # row 0 south
    return out, ix["bounds"]


def cover(region):
    from scipy import ndimage
    w = json.load(open(os.path.join(region, "world.json"))); t = w["terrain"]; haze = np.array(json.load(open(os.path.join(region, "farfield.json")))["photo"]["haze"], np.float32)
    p, b = photograph(region, w); p = np.maximum(p - haze, 0); r, g, bl = p[..., 0], p[..., 1], p[..., 2]
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl
    wood = ((lum < 0.13) & (g > 0.95 * r) & (g > 1.02 * bl)).astype(np.float32); lake = ((lum < 0.16) & (bl > 1.05 * g) & (bl > 1.2 * r)).astype(np.float32)
    # The share of each over a node's cell: a box filter, sampled at the nodes.
    n = p.shape[0]; per = max(1, round(n * t["step_arcsec"] / 3600 / (b["north"] - b["south"])))
    at = lambda a: ndimage.uniform_filter(a, per, mode="nearest")
    lat = t["south"] + np.arange(t["rows"]) * t["step_arcsec"] / 3600; lon = t["west"] + np.arange(t["cols"]) * t["step_arcsec"] / 3600
    i = np.clip(((lat - b["south"]) / (b["north"] - b["south"]) * n).astype(int), 0, n - 1); j = np.clip(((lon - b["west"]) / (b["east"] - b["west"]) * n).astype(int), 0, n - 1)
    woods, lakes = at(wood)[np.ix_(i, j)] > 0.5, at(lake)[np.ix_(i, j)] > 0.8
    lakes = ndimage.binary_fill_holes(ndimage.binary_closing(lakes, iterations=4))       # (glint and cloud on the water)
    label, count = ndimage.label(lakes); size = ndimage.sum(lakes, label, range(1, count + 1)); node = 31 * 31 * np.cos(np.radians(t["south"]))
    lakes = np.isin(label, 1 + np.flatnonzero(size * node >= 40000))
    return w, np.where(lakes, 11, np.where(woods, 42, 71)).astype(np.uint8)


def bake(region):
    w, grid = cover(region); t = w["terrain"]
    s = importlib.util.spec_from_file_location("surroundings", os.path.join(os.path.dirname(os.path.abspath(__file__)), "surroundings.py")); S = importlib.util.module_from_spec(s); s.loader.exec_module(S)
    data = S.encode_grid(grid, t["south"], t["west"], t["step_arcsec"] / 3600.0); sha = hashlib.sha256(data).hexdigest(); name = f"landcover-{sha[:12]}.simgrid.bin"
    if "landcover" in w and os.path.exists(os.path.join(region, w["landcover"]["file"])): os.remove(os.path.join(region, w["landcover"]["file"]))
    open(os.path.join(region, name), "wb").write(data); ids, count = np.unique(grid, return_counts=True)
    w["landcover"] = {"file": name, "sha256": sha, "bytes": len(data), "bounds": {k: t[k] for k in ("south", "west", "north", "east")}, "rows": t["rows"], "cols": t["cols"],
                      "encoding": "u8 NLCD class per terrain node, row 0 south, zlib", "classes": {"11": "Open Water", "42": "Evergreen Forest", "71": "Grassland/Herbaceous"},
                      "histogram": {str(int(k)): int(c) for k, c in zip(ids, count)}, "derived": "from the region's NAIP photograph by bake/cover_from_photo.py, not NLCD"}
    json.dump(w, open(os.path.join(region, "world.json"), "w"), indent=1); print(region, name, len(data), w["landcover"]["histogram"])
    return grid


if __name__ == "__main__":
    for r in sys.argv[1:]: bake(r.rstrip("/"))
