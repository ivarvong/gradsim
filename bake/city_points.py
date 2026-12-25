"""The 2017 New York lidar as bake/city.py reads it: rasters of the point tiles, mosaics of them, and (city_walls.py) the points on the walls.

Source: "2017 NYC Topobathy Lidar", New York City Office of Technology and Innovation, distributed by NOAA's Office for Coastal Management (public domain;
flown 2017-05-03 to 2017-07-26 for topography; about 20 points/m2 over the city), cloud-optimised LAZ at BUCKET, horizontal NAD83(2011) UTM 18N,
heights NAVD88 (GEOID18). The tile index (key, size, bounds from the LAS headers) is INPUTS/nyc17-idx.json.

Rasters: INPUTS/pt/<tile>-<cell>.npz, cell 0.5 m within 3.6 km of One World Trade Center, 1 m to 9.5 km, 2 m beyond: per cell the highest and the lowest
return of the land classes, the ground's mean (class 2), the intensity of the highest return, counts of returns, of returns from pulses with several (foliage),
of water and of bridge deck (class 17)."""
import glob, json, math, os
import numpy as np
INPUTS = os.environ.get("CITY_INPUTS", "/home/user/work/data")
BUCKET = "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/"
_META = {}

def tiles(cell):
    """(path, (column, row, width, height)) of every raster of that cell. The windows are kept in INPUTS/pt-index.json: opening 1,400 files takes a while."""
    path = INPUTS + "/pt-index.json"
    if not _META and os.path.exists(path): _META.update(json.load(open(path)))
    out = []; new = False
    for f in sorted(glob.glob(f"{INPUTS}/pt/*-{cell}.npz")):
        if f not in _META:
            try: _META[f] = [int(v) for v in np.load(f)["meta"][:4]]; new = True
            except Exception: continue          # still being written
        out.append((f, _META[f]))
    if new: t = f"{path}.{os.getpid()}"; json.dump(_META, open(t, "w")); os.replace(t, path)
    return out

def mosaic(cell, x0, y0, x1, y1, keys=("top", "low", "gr", "it", "n", "mult", "w", "d")):
    """Arrays over the UTM window, row 0 south: heights NaN where nothing came back, the highest return wins where tiles overlap. None without any data."""
    ix0, iy0, W, H = int(np.floor(x0 / cell)), int(np.floor(y0 / cell)), int(round((x1 - x0) / cell)), int(round((y1 - y0) / cell)); O = None
    for f, (a, b, w, h) in tiles(cell):
        i0, i1, j0, j1 = max(iy0, b), min(iy0 + H, b + h), max(ix0, a), min(ix0 + W, a + w)
        if i1 <= i0 or j1 <= j0: continue
        try: z = np.load(f)
        except Exception: continue
        if O is None: O = {k: np.full((H, W), np.nan, np.float32) if k in ("top", "low", "gr") else np.zeros((H, W), np.uint16 if k == "it" else np.uint8) for k in keys}
        S = (slice(i0 - b, i1 - b), slice(j0 - a, j1 - a)); D = (slice(i0 - iy0, i1 - iy0), slice(j0 - ix0, j1 - ix0))
        t = z["top"][S]; cur = O["top"][D]; m = ~np.isnan(t) & (np.isnan(cur) | (t > cur))
        for k in keys:
            v = z[k][S]; o = O[k][D]
            if k in ("top", "it"): o[m] = v[m]
            elif k == "low": o[:] = np.fmin(o, v)
            elif k == "gr": q = ~np.isnan(v); o[q] = v[q]
            else: np.maximum(o, v, out=o)
    return O

def surface(cell, x0, y0, x1, y1, keys=("top", "low", "gr", "it", "n", "mult", "w", "d")):
    """The mosaic with its gaps closed from the rasters of the other cell sizes (each tile exists at one of them): finer ones pooled, coarser ones repeated.
    The window must lie on whole metres of the coarsest (2 m). None without any data."""
    M = mosaic(cell, x0, y0, x1, y1, keys)
    for c in sorted((c for c in (.5, 1.0, 2.0) if c != cell), key=lambda c: abs(math.log(c / cell))):
        if M is not None and np.isfinite(M["top"]).mean() > .999: break
        N = mosaic(c, x0, y0, x1, y1, keys)
        if N is None: continue
        if c < cell:
            k = int(round(cell / c)); h, w = N["top"].shape[0] // k, N["top"].shape[1] // k; B = {q: v[:h * k, :w * k].reshape(h, k, w, k).transpose(0, 2, 1, 3).reshape(h, w, k * k) for q, v in N.items()}; t = np.where(np.isnan(B["top"]), -1e9, B["top"]); at = t.argmax(2)[..., None]; N = {}
            for q, v in B.items():
                if q in ("top", "it"): N[q] = np.take_along_axis(v, at, 2)[..., 0]
                elif q in ("low", "gr"):
                    ok = ~np.isnan(v); n = ok.sum(2); N[q] = np.where(n > 0, (np.where(ok, v, 1e9).min(2) if q == "low" else np.where(ok, v, 0).sum(2) / np.maximum(n, 1)), np.nan).astype(np.float32)
                elif q in ("n", "mult"): N[q] = np.minimum(v.astype(np.uint32).sum(2), 255).astype(np.uint8)
                else: N[q] = v.max(2)
        else: k = int(round(c / cell)); N = {q: np.repeat(np.repeat(v, k, 0), k, 1) for q, v in N.items()}
        if M is None: M = N; continue
        h, w = (min(a, b) for a, b in zip(M["top"].shape, N["top"].shape)); S = (slice(0, h), slice(0, w)); f = np.isnan(M["top"][S]) & ~np.isnan(N["top"][S])
        for q in keys: M[q][S][f] = N[q][S][f]
    return M
