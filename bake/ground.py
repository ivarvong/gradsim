"""The ground's photograph at the source's own resolution: USDA NAIP 0.6 m as a pyramid of GPU-compressed tiles.

Source and licence: bake/ground_fetch.py (NAIP quarter-quads, 4 bands, 0.6 m, public domain). This bake replaces, where
its pyramid is hosted, the 5.5 x 7.2 m imagery of bake/imagery.py (which stays in the repository as the fallback).

GRID. The pyramid is addressed like the old one, in the terrain tile's own latitude-longitude extent: level k has
2^k x 2^k tiles, x east and y north from the south-west corner. A tile's content is 272 x 360 pixels (east x north),
so that at level 7, the finest, a pixel is 0.603 m east-west by 0.602 m north-south at this latitude: the photograph's
own 0.6 m (the old tiles' 240 x 240 gave 0.68 x 0.90 m at level 7). An 8-pixel gutter of the neighbouring ground
surrounds the content (288 x 376 stored), so bilinear and anisotropic filtering and mips 0 to 3 never see another
tile's edge. Levels 0 to 5 (2.4 m) cover the whole tile; levels 6 and 7 cover the ground the full-resolution quads on
disk cover (`--full`: the home region around the airport, or everything).

RESAMPLING. Each quad is NAD83 / UTM; the grid is NAD83 latitude and longitude (the FAA's and the terrain's datum, no
datum shift). Destination pixel centres are projected to the quad (pyproj, on a lattice of 32 pixels, bilinear
between: the projection is linear to 1e-4 pixel over 20 m) and the quad is sampled there with a bicubic kernel
(Keys 1981, a = -0.75, OpenCV's) in LINEAR light. At level 7 that is a resampling of 0.600 m to 0.602 m: no
magnification, no minification.

MOSAIC. Where quads overlap (their collars, about 300 m) they are cross-faded over 120 m by distance to each quad's
edge. Before that each quad's colour bands get a gain and an offset (linear light), solved by least squares so that
every pair of overlapping quads has the same standard deviation and the same mean over the land they share (recorded,
with the largest difference left). The offset is haze: path radiance added to every pixel, which no gain removes
(the tile's southern row is visibly hazier than the rows north of it in the 2 July flight, and 13 September differs
again). That is what removes the steps between quads, flight lines and dates.
A second vintage (Connecticut) is used only where the first leaves a hole, cross-faded at the first's edge.
HAZE. The quads are themselves cut from a mosaic of flight strips, and a strip's seam can cross a quad: one does here,
at 41.016 N, south of which the darkest pixels are 10 to 13 codes brighter (haze towards the Sound). No number per
quad removes that. The bake therefore measures the photograph's dark level against a Sentinel-2 cloud-free composite
(surface reflectance from one sensor: bake/ground_ref.py) on a grid of about 250 m and subtracts the difference from
its own median, per band, in linear light (haze_field). Only that offset comes from Sentinel-2: every colour and all
detail are the photograph's. Without the reference file the step is skipped and said so in the record.
One further gain per band is applied to the whole mosaic so that its mean linear colour equals the old imagery's
(bake/imagery.py's level 4 over the same tile): everything calibrated against the old photograph (the albedo scale,
the shader's lawn and shadow thresholds, the continental seam match) then holds for the new one.

WHAT IS LEFT ALONE. The photograph's own lighting: shadows, haze and the Sun's glint on water are not removed (see
DATA.md for the flight's time of day and what that means under the simulator's Sun). One exception, as before:
parked aircraft, vehicles and the yellow taxiway lines are inpainted off the airport's taxiways and aprons (the
scene paints its own lines and parks its own aircraft): bake/imagery.py clean_pavement, re-gridded here.

DOWNSAMPLING. Level k-1 from level k: a separable Lanczos-3 half-band filter (12 taps, the kernel stretched to the
output's pixel, centred between the two input pixels an output pixel covers) in linear light, clamped; each level
from the one above. Every stored mip of a tile is cut from that same chain (mip m of a level-k tile is level k-m's
pixels over the same ground with a gutter of 8 / 2^m), so a tile's mip 1 and its parent tile are the same pixels and
level-of-detail transitions cannot show a difference in filtering.

ENCODING. Each tile is a KTX 2.0 file of Basis Universal texture data with its 4 mip levels, sRGB transfer
function; the page transcodes it to ASTC 4x4, BC7 or ETC2 in a worker (web/gfx/ktx2-worker.js). `basisu` (Binomial
LLC, Apache-2.0) is the encoder: its path and version are recorded. Two codecs, by measurement on 16 tiles of this
mosaic (NOTES.md: bytes, PSNR of the transcoded tile against the source, transcode time):
  ETC1S (-q 255)            49.9 kB a tile, 29.7 dB, 1.5 ms to ASTC      everywhere else
  UASTC LDR 4x4 (RDO 2.0)   135.3 kB a tile, 35.2 dB, 1.7 ms to ASTC     levels 6 and 7 within SHARP_M of the airport's pavement
Tree canopy at 0.6 m is close to noise, which no block codec stores cheaply; ETC1S softens the finest lines (lane
paint, roof ridges) a little at three times magnification and nothing at 1:1 from the air, at 37 % of the bytes.
The apron, the runway's surroundings and the approach lights' ground are where the eye is closest: those get UASTC.
A tile's file says which it is; the page does not need to know.

VEGETATION. NAIP's fourth band is near-infrared. NDVI = (NIR - red) / (NIR + red) on the mosaic's digital numbers
separates green vegetation from water, pavement and roofs; the bake writes the fraction of each level-5 pixel
(2.4 m) whose 0.6 m pixels have NDVI above NDVI_VEG as <out>/veg.npz for bake/treemask.py (trees where trees are).
Outside the full-resolution region the fraction is NDVI of the 2.4 m overview pixel itself (0 or 255).

OUTPUT (outside the repository: hundreds of megabytes).
  <out>/ground-<sha12>.json            the index the page reads (4 KB): grid, levels, which tiles exist (all to level 5,
                                       a bitmap above), and the SHA-256 of SHA256SUMS; named by its own SHA-256
  <out>/ground-<sha12>/<k>/<x>-<y>.ktx2
  <out>/ground-<sha12>/SHA256SUMS      sha256sum format, every tile (verify: cd ground-<sha12> && shasum -a 256 -c SHA256SUMS)
  <out>/ground-<sha12>/bake.json       the record: source quads with SHA-256, gains, steps between quads, encoder
  <out>/veg.npz                        vegetation fraction (above)
  <out>/preview-<k>.jpg                the mosaic at levels 2 and 4, for looking at seams
and, in the repository, world.json's "ground" entry (index name, SHA-256, sizes, pixel sizes, vintage).

Usage:
  python -I bake/ground_fetch.py web/world <data> [--bbox s,w,n,e]      # the quads at full resolution
  python -I bake/ground.py web/world <data> --basisu <path/to/basisu> [--jobs 14] [--codec etc1s|uastc] [--stage mosaic|encode]
<data>/naip holds the quads; <data>/work the mosaic between stages (deleted by hand); <data>/ground the output.
Deterministic for given quads, world.json and basisu build (single-threaded encoder per tile, no timestamps).
"""
import hashlib, json, math, os, struct, subprocess, sys, tempfile, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np

LEVELS = 8                       # 0..7
CW, CH, GUTTER, MIPS = 272, 360, 8, 4
TW, TH = CW + 2 * GUTTER, CH + 2 * GUTTER
FULL = LEVELS - 1                # the level at the photograph's resolution
WIDE = 5                         # the finest level baked over the whole tile (2.4 m), from the quads' 4x overviews
FEATHER_M = 120.0                # cross-fade between overlapping quads, metres from a quad's edge (CHOSEN: under half the collar)
NDVI_VEG = 0.12                  # NDVI above this is vegetation (CHOSEN from the mosaic's histogram: see NOTES)
CHUNK = 2048                     # destination pixels a side rendered at once
SHARP_M = 600.0                  # UASTC within this distance of the airport's surfaces' bounds (CHOSEN: the field and its fence line)
CODECS = {
    "uastc": ["-uastc", "-uastc_level", "2", "-uastc_rdo_l", "2.0", "-uastc_rdo_d", "8192"],
    "etc1s": ["-etc1s", "-q", "255", "-comp_level", "2"],
}

def srgb_lut():
    c = np.arange(256) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)
LUT = srgb_lut()

def to_srgb8(lin):
    c = np.clip(lin, 0.0, 1.0)
    return np.round(255.0 * np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(c, 1 / 2.4) - 0.055)).astype(np.uint8)

def grid(bounds, k):
    """Degrees per pixel at level k (latitude, longitude)."""
    return (bounds["north"] - bounds["south"]) / (CH * 2 ** k), (bounds["east"] - bounds["west"]) / (CW * 2 ** k)

def pixel_m(bounds, k):
    dlat, dlon = grid(bounds, k)
    return dlat * 110950.0, dlon * 111320.0 * math.cos(math.radians((bounds["south"] + bounds["north"]) / 2))

# ---------------------------------------------------------------------------------------------------------- sources

class Quad:
    """One NAIP quarter-quad, read whole at a decimation: 1 (from the file on disk) or 4 (2.4 m: the 4 x 4 mean of the
    file on disk, else the file's own overview read over HTTP range requests; cached as .npy either way)."""
    def __init__(self, item, cache, token):
        self.item, self.id, self.rank = item, item["id"], item["rank"]
        self.path = os.path.join(cache, self.id + ".tif")
        self.local = os.path.exists(self.path)
        self.cache, self.token = cache, token
        self._arr = {}
        import rasterio
        if self.local:
            with rasterio.open(self.path) as s:
                self.crs, self.tr, self.W, self.H = s.crs, s.transform, s.width, s.height
        else:
            self.H, self.W = item["shape"]
            from rasterio.transform import Affine
            self.crs = item["epsg"]
            self.tr = Affine(*item["transform"][:6]) if "transform" in item else None
        self._proj = None

    def proj(self):
        if self._proj is None:
            from pyproj import Transformer
            self._proj = Transformer.from_crs("EPSG:4269", self.crs, always_xy=True)
        return self._proj

    def array(self, dec):
        """uint8 (h, w, 4) at decimation `dec`; cropped to a multiple of dec."""
        if dec in self._arr: return self._arr[dec]
        import rasterio, cv2
        if dec == 1:
            with rasterio.open(self.path) as s: a = np.ascontiguousarray(np.transpose(s.read(), (1, 2, 0)))
        else:
            npy = os.path.join(self.cache, f"dec{dec}", self.id + ".npy")
            if os.path.exists(npy): a = np.load(npy)
            else:
                os.makedirs(os.path.dirname(npy), exist_ok=True)
                h, w = self.H // dec, self.W // dec
                if self.local:
                    full = self.array(1)[:h * dec, :w * dec]
                    # The 4 x 4 mean in linear light for the colour bands.
                    lin = LUT[full[..., :3]].reshape(h, dec, w, dec, 3).mean(axis=(1, 3))
                    nir = full[..., 3].reshape(h, dec, w, dec).astype(np.float32).mean(axis=(1, 3))
                    valid = (full.max(axis=2) > 0).reshape(h, dec, w, dec).all(axis=(1, 3))
                    a = np.dstack([to_srgb8(lin), np.round(nir).astype(np.uint8)[..., None]])
                    a[~valid] = 0
                    del self._arr[1]
                else:
                    from rasterio.enums import Resampling
                    from rasterio.windows import Window
                    # 16 MB range requests: an overview level is contiguous in a cloud-optimised GeoTIFF (a request per 512-pixel block took minutes).
                    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_MAX_RETRY="5", GDAL_HTTP_RETRY_DELAY="2",
                                      CPL_VSIL_CURL_CHUNK_SIZE="16777216", CPL_VSIL_CURL_CACHE_SIZE="268435456"):
                        with rasterio.open(self.item["href"] + "?" + self.token()) as s:
                            self.crs, self.tr, self.W, self.H = s.crs, s.transform, s.width, s.height
                            h, w = self.H // dec, self.W // dec
                            a = np.ascontiguousarray(np.transpose(s.read(window=Window(0, 0, w * dec, h * dec), out_shape=(4, h, w), resampling=Resampling.average), (1, 2, 0)))
                np.save(npy + ".tmp.npy", a); os.replace(npy + ".tmp.npy", npy)
        self._arr = {dec: a}        # one decimation in memory at a time
        return a

    def ensure_geo(self):
        if self.tr is None:
            import rasterio
            with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif"):
                with rasterio.open(self.item["href"] + "?" + self.token()) as s:
                    self.crs, self.tr, self.W, self.H = s.crs, s.transform, s.width, s.height

    def coords(self, bounds, k, r0, r1, c0, c1):
        """Continuous source coordinates (u east, v south, in source pixels, a pixel i covering [i, i + 1)) of the
        centres of destination pixels rows r0..r1-1, columns c0..c1-1 at level k: float32 (h, w) each."""
        import cv2
        self.ensure_geo()
        dlat, dlon = grid(bounds, k)
        S = 32
        rr = np.arange(r0, r1 + S, S, dtype=np.float64); cc = np.arange(c0, c1 + S, S, dtype=np.float64)
        lat = bounds["north"] - (rr + 0.5) * dlat; lon = bounds["west"] + (cc + 0.5) * dlon
        LO, LA = np.meshgrid(lon, lat)
        X, Y = self.proj().transform(LO, LA)
        u = ((X - self.tr.c) / self.tr.a).astype(np.float32); v = ((Y - self.tr.f) / self.tr.e).astype(np.float32)
        qx = (np.arange(c1 - c0, dtype=np.float32) / S)[None, :].repeat(r1 - r0, 0)
        qy = (np.arange(r1 - r0, dtype=np.float32) / S)[:, None].repeat(c1 - c0, 1)
        return cv2.remap(u, qx, qy, cv2.INTER_LINEAR), cv2.remap(v, qx, qy, cv2.INTER_LINEAR)

HAZE_MAX = 0.04                  # the largest offset taken out, linear light (CHOSEN: twice the largest step seen)
HAZE_CELL = 30                   # Sentinel-2 pixels a cell of the haze field (about 280 x 210 m here)

def haze_field(m5, bounds, ref_path, log):
    """The photograph's path radiance against the Sentinel-2 composite, as an offset per colour band (linear light)
    on a grid of HAZE_CELL composite pixels: (field (gh, gw, 3) float32 relative to its land median, record).
    In each cell, over the 3 x 3 cells about it and land only (composite NIR above 0.12): the 5th percentile of the
    photograph (averaged to the composite's 10 m pixels) less a0 times the 5th percentile of the composite, a0 the
    ratio of the two medians over the tile's land. The darkest tenth of a neighbourhood is shadow and dark canopy in
    both; what the photograph has above the composite there is haze (and the strip's exposure offset)."""
    import cv2
    ref = np.load(ref_path)
    S = ref["rgbn"]; rs, rw, rn, re = [float(v) for v in ref["bounds"]]; res = (rn - rs) / S.shape[0]
    r0 = round((rn - bounds["north"]) / res); r1 = round((rn - bounds["south"]) / res); c0 = round((bounds["west"] - rw) / res); c1 = round((bounds["east"] - rw) / res)
    S = S[r0:r1, c0:c1].astype(np.float32) / 10000.0
    h, w = S.shape[:2]
    N = np.dstack([cv2.resize(LUT[m5[..., c]], (w, h), interpolation=cv2.INTER_AREA) for c in range(3)])
    land = S[..., 3] > 0.12
    a0 = [float(np.median(N[..., c][land]) / np.median(S[..., c][land])) for c in range(3)]
    gh, gw = h // HAZE_CELL, w // HAZE_CELL
    b = np.full((gh, gw, 3), np.nan, np.float32)
    for i in range(gh):
        for j in range(gw):
            sl = (slice(max(0, (i - 1) * HAZE_CELL), (i + 2) * HAZE_CELL), slice(max(0, (j - 1) * HAZE_CELL), (j + 2) * HAZE_CELL))
            m = land[sl]
            if m.sum() < 400: continue
            for c in range(3): b[i, j, c] = np.percentile(N[sl][..., c][m], 5) - a0[c] * np.percentile(S[sl][..., c][m], 5)
    known = ~np.isnan(b[..., 0])
    med = [float(np.median(b[..., c][known])) for c in range(3)]
    from scipy.ndimage import distance_transform_edt
    idx = distance_transform_edt(~known, return_distances=False, return_indices=True)       # open water: the nearest land's
    b = b[idx[0], idx[1]]
    # Held to HAZE_MAX either way: haze and exposure offsets here are 0.02 (the seam at 41.016 N is 0.02 in blue); a cell
    # that asks for more is a place the two pictures differ (a quarry opened since 2021, glint, a beach), not haze.
    raw = [[round(float(np.percentile(b[..., c] - med[c], q)), 4) for q in (1, 50, 99)] for c in range(3)]
    for c in range(3): b[..., c] = np.clip(cv2.medianBlur(np.ascontiguousarray(b[..., c]), 3) - med[c], -HAZE_MAX, HAZE_MAX)
    rec = {"reference": json.load(open(os.path.join(os.path.dirname(ref_path), "ref.json"))) if os.path.exists(os.path.join(os.path.dirname(ref_path), "ref.json")) else None,
           "cell_px": HAZE_CELL, "max_offset": HAZE_MAX, "offset_percentiles_1_50_99_before_clamp": raw, "clamped_fraction": round(float((np.abs(b) >= HAZE_MAX).mean()), 4), "grid": [gh, gw], "gain_to_reflectance": [round(v, 3) for v in a0],
           "offset_linear_min": [round(float(b[..., c].min()), 4) for c in range(3)], "offset_linear_max": [round(float(b[..., c].max()), 4) for c in range(3)]}
    log(f"haze field {gw} x {gh} cells against Sentinel-2: percentiles 1/50/99 per band before the clamp {raw}, clamped {rec['clamped_fraction']}")
    return {"field": b, "cells": (h / HAZE_CELL, w / HAZE_CELL)}, rec

def render(quads, gains, bounds, k, r0, r1, c0, c1, dec, pairs=None, haze=None):
    """Destination rows r0..r1-1, columns c0..c1-1 of level k from the quads: (linear RGB + NIR/255 float32 (h, w, 4),
    coverage 0..1 float32 (h, w)). `pairs`: a dict collecting, per pair of overlapping quads, sums over shared land."""
    import cv2
    h, w = r1 - r0, c1 - c0
    acc = [np.zeros((h, w, 4), np.float32), np.zeros((h, w, 4), np.float32)]
    wsum = [np.zeros((h, w), np.float32), np.zeros((h, w), np.float32)]
    seen = []
    px = 0.6
    for q in quads:
        q.ensure_geo()
        # Cheap reject on the quad's bounding box in degrees.
        dlat, dlon = grid(bounds, k)
        n_, s_ = bounds["north"] - r0 * dlat, bounds["north"] - r1 * dlat
        w_, e_ = bounds["west"] + c0 * dlon, bounds["west"] + c1 * dlon
        b = q.item["bbox"]
        if b[0] > e_ or b[2] < w_ or b[1] > n_ or b[3] < s_: continue
        u, v = q.coords(bounds, k, r0, r1, c0, c1)
        if u.max() < 0 or v.max() < 0 or u.min() > q.W or v.min() > q.H: continue
        a = q.array(dec)
        x0 = max(0, int(math.floor(u.min() / dec)) - 3); x1 = min(a.shape[1], int(math.ceil(u.max() / dec)) + 3)
        y0 = max(0, int(math.floor(v.min() / dec)) - 3); y1 = min(a.shape[0], int(math.ceil(v.max() / dec)) + 3)
        if x1 <= x0 or y1 <= y0: continue
        src = a[y0:y1, x0:x1]
        lin = np.empty(src.shape, np.float32)
        lin[..., :3] = LUT[src[..., :3]]; lin[..., 3] = src[..., 3] * (1 / 255.0)
        g = np.asarray(gains.get(q.id, [1, 1, 1, 1, 0, 0, 0, 0]), np.float32)
        lin *= g[:4]; lin += g[4:]
        mx = u / dec - x0 - 0.5; my = v / dec - y0 - 0.5
        out = cv2.remap(lin, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        valid = cv2.remap((src.max(axis=2) > 0).astype(np.float32), mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        edge = np.minimum(np.minimum(u, q.W - u), np.minimum(v, q.H - v)) * (px / FEATHER_M)
        wt = np.clip(edge, 0, 1) * (valid > 0.999)
        wt = wt * wt * (3 - 2 * wt)
        if not wt.any(): continue
        acc[q.rank] += out * wt[..., None]; wsum[q.rank] += wt
        if pairs is not None: seen.append((q.id, out, wt))
    if pairs is not None:
        for i in range(len(seen)):
            for j in range(i + 1, len(seen)):
                (ia, oa, wa), (ib, ob, wb) = seen[i], seen[j]
                m = (wa > 0.02) & (wb > 0.02) & (oa[..., 3] > 0.15) & (ob[..., 3] > 0.15)      # land both see (water is dark in NIR)
                if m.sum() < 500: continue
                e = pairs.setdefault((ia, ib), [np.zeros(4), np.zeros(4), 0, np.zeros(4), np.zeros(4)])
                A, B = oa[m].astype(np.float64), ob[m].astype(np.float64)
                e[0] += A.sum(axis=0); e[1] += B.sum(axis=0); e[2] += int(m.sum()); e[3] += (A * A).sum(axis=0); e[4] += (B * B).sum(axis=0)
    c0_ = acc[0] / np.maximum(wsum[0], 1e-6)[..., None]
    w0 = np.clip(wsum[0], 0, 1)
    c1_ = acc[1] / np.maximum(wsum[1], 1e-6)[..., None]
    has1 = wsum[1] > 1e-4
    out = np.where(has1[..., None], c0_ * w0[..., None] + c1_ * (1 - w0[..., None]), c0_)
    cover = np.where(has1, 1.0, (wsum[0] > 1e-4).astype(np.float32))
    if haze is not None:
        ny, nx = haze["cells"]; rows, cols = CH * 2 ** k, CW * 2 ** k
        fy = ((np.arange(r0, r1, dtype=np.float32) + 0.5) / rows * ny - 0.5)[:, None].repeat(w, 1)
        fx = ((np.arange(c0, c1, dtype=np.float32) + 0.5) / cols * nx - 0.5)[None, :].repeat(h, 0)
        out[..., :3] -= cv2.remap(haze["field"], fx, fy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return out, cover.astype(np.float32)

def moments(e):
    """A pair's (mean a, mean b, std a, std b) per band over the land both quads see."""
    sa, sb, n, qa, qb = e
    ma, mb = sa / n, sb / n
    return ma, mb, np.sqrt(np.maximum(qa / n - ma * ma, 1e-12)), np.sqrt(np.maximum(qb / n - mb * mb, 1e-12))

def solve_gains(pairs, ids, reference):
    """A gain and an offset per quad and colour band (linear light; [g r, g g, g b, 1, o r, o g, o b, 0]): the gains by
    least squares on the log of the standard deviation over each pair's shared land, the offsets then by least squares
    on the means, both weighted by sqrt(pixels), with the quads in `reference` held to a mean gain of 1 and a mean offset
    of 0. An offset because haze is path radiance, added to every pixel: one gain cannot remove it."""
    idx = {q: i for i, q in enumerate(ids)}
    gains = {q: [1.0] * 4 + [0.0] * 4 for q in ids}
    if not pairs: return gains
    for band in range(3):
        for what in ("gain", "offset"):
            rows, rhs = [], []
            for (a, b), e in pairs.items():
                ma, mb, da, db = moments(e); w = math.sqrt(e[2])
                r = np.zeros(len(ids)); r[idx[a]] = w; r[idx[b]] = -w
                rows.append(r)
                rhs.append(-w * math.log(da[band] / db[band]) if what == "gain" else -w * (gains[a][band] * ma[band] - gains[b][band] * mb[band]))
            r = np.zeros(len(ids))
            for q in reference: r[idx[q]] = 1e4
            rows.append(r); rhs.append(0.0)
            rows.extend(1e-3 * np.eye(len(ids))); rhs.extend([0.0] * len(ids))
            x = np.linalg.lstsq(np.array(rows), np.array(rhs), rcond=None)[0]
            for q in ids:
                if what == "gain": gains[q][band] = float(math.exp(x[idx[q]]))
                else: gains[q][4 + band] = float(x[idx[q]])
    return gains

def pair_steps(pairs, gains, keep=lambda a, b: True):
    """The largest difference left between two quads' means over shared land, as a fraction of the mean (colour bands)."""
    worst = 0.0
    for (a, b), e in pairs.items():
        if not keep(a, b): continue
        ma, mb, _, _ = moments(e)
        ga, gb = gains.get(a, [1] * 4 + [0] * 4), gains.get(b, [1] * 4 + [0] * 4)
        for band in range(3):
            xa, xb = ga[band] * ma[band] + ga[4 + band], gb[band] * mb[band] + gb[4 + band]
            worst = max(worst, abs(xa - xb) / max(1e-6, 0.5 * (xa + xb)))
    return worst

# ---------------------------------------------------------------------------------------------------------- pyramid

def lanczos_half():
    """The 12 taps of a Lanczos-3 kernel stretched to twice the input pixel, sampled at the input pixels either side
    of an output pixel's centre (offsets 0.5, 1.5 .. 5.5 input pixels), normalised."""
    x = (np.arange(12) - 5.5) / 2.0
    k = np.sinc(x) * np.sinc(x / 3.0)
    return (k / k.sum()).astype(np.float32)

def halve(img, linear):
    """uint8 (h, w) or (h, w, c) -> half size, Lanczos-3 half-band; `linear`: the bytes are sRGB, filter in linear light."""
    import cv2
    k = lanczos_half()
    # In strips of 2048 output rows (a level-7 mosaic is over a gigapixel: whole, its float copies were 10 GB a band).
    # A strip reads 5 input rows beyond each end, repeated at the image's own edge, so the result is the whole image's.
    H, W = img.shape[:2]; h = H // 2
    out = np.empty((h, W // 2) + img.shape[2:], np.uint8)
    for r0 in range(0, h, 2048):
        r1 = min(h, r0 + 2048)
        rows = np.clip(np.arange(2 * r0 - 5, 2 * r1 + 6), 0, H - 1)
        strip = img[rows[0]:rows[-1] + 1] if rows[0] == 2 * r0 - 5 and rows[-1] == 2 * r1 + 5 else img[rows]
        for c in range(1 if img.ndim == 2 else img.shape[2]):
            ch = strip if img.ndim == 2 else strip[..., c]
            f = LUT[ch] if linear else ch.astype(np.float32) * (1 / 255.0)
            g = cv2.sepFilter2D(f, cv2.CV_32F, k, k, anchor=(5, 5), borderType=cv2.BORDER_REPLICATE)[5:5 + 2 * (r1 - r0):2, 0:2 * (W // 2):2]
            o = to_srgb8(g) if linear else np.round(np.clip(g, 0, 1) * 255).astype(np.uint8)
            if img.ndim == 2: out[r0:r1] = o
            else: out[r0:r1, :, c] = o
    return out

class Level:
    """A level's pixels over a window of it: `a` (h, w, 3) uint8 sRGB whose pixel (0, 0) is the level's (r0, c0)."""
    def __init__(self, a, r0=0, c0=0): self.a, self.r0, self.c0 = a, r0, c0
    def crop(self, r0, r1, c0, c1):
        rr = np.clip(np.arange(r0, r1) - self.r0, 0, self.a.shape[0] - 1); cc = np.clip(np.arange(c0, c1) - self.c0, 0, self.a.shape[1] - 1)
        return self.a[rr[:, None], cc[None, :]]

def tile_mips(levels, k, x, y):
    """The stored mips of tile (k, x, y): mip m from level k - m (levels: dict of Level, down to -3)."""
    out = []
    for m in range(MIPS):
        ch, cw, g = CH >> m, CW >> m, GUTTER >> m
        n = 2 ** k
        r0 = (n - 1 - y) * ch; c0 = x * cw
        out.append(np.ascontiguousarray(levels[k - m].crop(r0 - g, r0 + ch + g, c0 - g, c0 + cw + g)))
    return out

def dds(mips):
    """An uncompressed BGRA8 .dds with the given mip chain (RGB uint8 arrays): what basisu reads with explicit mips."""
    h, w = mips[0].shape[:2]
    hdr = struct.pack("<4s7I44x", b"DDS ", 124, 0x1 | 0x2 | 0x4 | 0x8 | 0x1000 | 0x20000, h, w, w * 4, 0, len(mips))
    pf = struct.pack("<2I4s5I", 32, 0x41, b"\0\0\0\0", 32, 0x00FF0000, 0x0000FF00, 0x000000FF, 0xFF000000)
    caps = struct.pack("<5I", 0x1000 | 0x8 | 0x400000, 0, 0, 0, 0)
    body = b"".join(np.dstack([m[..., 2], m[..., 1], m[..., 0], np.full(m.shape[:2], 255, np.uint8)]).tobytes() for m in mips)
    out = hdr + pf + caps + body
    assert len(hdr + pf + caps) == 128
    return out

def encode(basisu, codec, mips, tmp, name):
    src = os.path.join(tmp, name + ".dds"); dst = os.path.join(tmp, name + ".ktx2")
    open(src, "wb").write(dds(mips))
    r = subprocess.run([basisu, "-ktx2", *CODECS[codec], "-no_multithreading", "-file", src, "-output_file", dst], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(dst): raise SystemExit(f"basisu failed on {name}: {r.stdout[-600:]} {r.stderr[-300:]}")
    data = open(dst, "rb").read()
    os.remove(src); os.remove(dst)
    return data

# ---------------------------------------------------------------------------------------------------------- airport

def clean_airport(raster, lvl_r0, lvl_c0, bounds, k, product, runways):
    """bake/imagery.py's clean_pavement on this grid: `raster` is the level's window starting at (lvl_r0, lvl_c0)."""
    import cv2
    from skimage.draw import polygon as fill
    dlat, dlon = grid(bounds, k)
    h, w = raster.shape[:2]
    north = bounds["north"] - lvl_r0 * dlat; west = bounds["west"] + lvl_c0 * dlon
    o, q = product["origin"], product["unit_deg"]
    def ring_px(ring):
        lon = o["lon"] + np.array(ring[0::2]) * q; lat = o["lat"] + np.array(ring[1::2]) * q
        return (north - lat) / dlat - 0.5, (lon - west) / dlon - 0.5
    mask = np.zeros((h, w), bool); kind = np.zeros((h, w), np.uint8)
    for p in product["pavements"]:
        if p["kind"] == "runway": continue
        part = np.zeros((h, w), bool)
        for ring in p["rings"]:
            rr, cc = fill(*ring_px(ring), (h, w)); part[rr, cc] ^= True
        mask |= part
        rr, cc = fill(*ring_px(p["rings"][0]), (h, w)); kind[rr, cc] = 1 if p["kind"] == "taxiway" else 2
    for b in product.get("buildings", []):
        rr, cc = fill(*ring_px(b["rings"][0]), (h, w)); mask[rr, cc] = False
    LA = (north - (np.arange(h) + 0.5) * dlat)[:, None]; LO = (west + (np.arange(w) + 0.5) * dlon)[None, :]
    for r in runways:
        (la0, lo0), (la1, lo1) = [(e["lat"], e["lon"]) for e in r["ends"]]
        mlat, mlon = 110950.0, 111320.0 * math.cos(math.radians(la0))
        ax, ay = (lo1 - lo0) * mlon, (la1 - la0) * mlat; L = math.hypot(ax, ay); ux, uy = ax / L, ay / L
        pxm, pym = (LO - lo0) * mlon, (LA - la0) * mlat
        s_, c_ = pxm * ux + pym * uy, np.abs(-pxm * uy + pym * ux)
        mask &= ~((s_ > -3) & (s_ < L + 3) & (c_ < r["width_ft"] * 0.3048 / 2 + 3))
    if not mask.any(): return raster, 0.0
    px = dlat * 110950
    rgb = np.ascontiguousarray(raster[..., :3])
    lum = (rgb.astype(np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)).astype(np.uint8)
    ks = max(3, int(20 / px) | 1)
    bg = cv2.medianBlur(lum, min(ks, 255)).astype(np.float32)
    f = rgb.astype(np.float32)
    yl = (f[..., 0] + f[..., 1] - 2 * f[..., 2]) / (f.sum(axis=-1) + 30)
    yellow = (yl > 0.08) & (yl - cv2.GaussianBlur(yl, (0, 0), max(1.0, 4 / px)) > 0.05)
    cand = ((np.abs(lum.astype(np.float32) - bg) > 24) & mask & ~yellow).astype(np.uint8)
    nlab, lab, stats, _ = cv2.connectedComponentsWithStats(cand, connectivity=8)
    keep = np.zeros(nlab, bool)
    for i in range(1, nlab):
        x, y, w_, h_, area = stats[i]
        a_m2 = area * px * px
        keep[i] = a_m2 >= 4 and (min(w_, h_) * px >= 1.5 or a_m2 >= 40)
    objects = keep[lab] & (cand > 0)
    objects = cv2.dilate(objects.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=max(1, int(round(1.5 / px)))) > 0
    lines = cv2.dilate((yellow & (kind == 1) & mask).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    todo = ((objects | lines) & cv2.dilate(mask.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)).astype(np.uint8)
    if not todo.any(): return raster, 0.0
    out = raster.copy()
    out[..., :3] = cv2.inpaint(rgb, todo, max(3, int(3 / px)), cv2.INPAINT_TELEA)
    return out, float(todo[mask].mean())

# ---------------------------------------------------------------------------------------------------------- stages

def old_mean(world_dir, world):
    """Mean linear RGB of the old imagery's level 4 (bake/imagery.py) over the tile's content pixels."""
    from PIL import Image
    e = world["imagery"]; d = os.path.join(world_dir, e["dir"])
    s, n = np.zeros(3), 0
    for y in range(16):
        for x in range(16):
            a = np.asarray(Image.open(os.path.join(d, f"4-{x}-{y}.webp")).convert("RGB"))[8:-8, 8:-8]
            s += LUT[a].reshape(-1, 3).sum(axis=0, dtype=np.float64); n += a.shape[0] * a.shape[1]
    return s / n

def stage_mosaic(world_dir, data, world, log, save=True):
    import cv2
    t = world["terrain"]
    bounds = {"south": t["south"], "west": t["west"], "north": t["north"], "east": t["east"]}
    cache = os.path.join(data, "naip"); work = os.path.join(data, "work"); os.makedirs(work, exist_ok=True)
    listing = json.load(open(os.path.join(cache, "items.json")))
    tok = {"t": None}
    def token():
        tok["t"] = json.load(urllib.request.urlopen("https://planetarycomputer.microsoft.com/api/sas/v1/token/naip", timeout=60))["token"]
        return tok["t"]
    # Every quad of the wanted vintages over the tile (bake/ground_fetch.py's search), whether on disk or not.
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import ground_fetch
    box = [bounds["south"], bounds["west"], bounds["north"], bounds["east"]]
    found = ground_fetch.search(box)
    items = [i for i in found if not ground_fetch.covered_by_better(i, found, box)]
    known = {i["id"]: i for i in listing["items"]}
    quads = [Quad({**i, **{k: v for k, v in known.get(i["id"], {}).items() if k in ("sha256", "bytes")}}, cache, token) for i in items]
    local = [q for q in quads if q.local]
    log(f"quads over the tile: {len(quads)} ({len(local)} on disk at full resolution)")

    # 1. Gains, from the 2.4 m overviews of every quad (level 5 over the whole tile).
    k = WIDE
    rows, cols = CH * 2 ** k, CW * 2 ** k
    for q in quads: q.array(4); q._arr = {}          # build the caches one at a time
    arrs = {q.id: np.load(os.path.join(cache, "dec4", q.id + ".npy")) for q in quads}
    for q in quads: q.array = (lambda dec, q=q: arrs[q.id])
    pairs = {}
    for r0 in range(0, rows, CHUNK):
        for c0 in range(0, cols, CHUNK):
            render(quads, {}, bounds, k, r0, min(rows, r0 + CHUNK), c0, min(cols, c0 + CHUNK), 4, pairs)
    dates = {}
    for q in quads: dates.setdefault((q.item["state"], q.item["date"]), []).append(q.id)
    ref = max((v for (st, _), v in dates.items() if any(q.id in v and q.local for q in quads)), key=len, default=[quads[0].id])
    # The first vintage among itself; then each quad of a later vintage (used only in the first's holes) to the first
    # as solved, one gain per band from its overlaps with it. (Solved together, the second vintage's disagreements,
    # a year and a season apart and so not one gain, bent the first's gains: 21 % left in a pair.)
    rank = {q.id: q.rank for q in quads}
    first = {kv: v for kv, v in pairs.items() if rank[kv[0]] == 0 and rank[kv[1]] == 0}
    gains = solve_gains(first, [q.id for q in quads if q.rank == 0], ref)
    for q in quads:
        if q.rank == 0: continue
        lg, off, den = np.zeros(3), np.zeros(3), 0.0
        mine = []
        for (a, b), e in pairs.items():
            if q.id not in (a, b) or rank[a] == rank[b]: continue
            ma, mb, da, db = moments(e)
            other, mo, do, mq, dq = (b, mb, db, ma, da) if a == q.id else (a, ma, da, mb, db)
            go = np.array(gains[other]); w = math.sqrt(e[2])
            lg += w * np.log(go[:3] * do[:3] / dq[:3]); den += w; mine.append((w, go[:3] * mo[:3] + go[4:7], mq[:3]))
        g = np.exp(lg / den) if den else np.ones(3)
        for w, target, mq in mine: off += w * (target - g * mq)
        gains[q.id] = [*map(float, g), 1.0, *map(float, off / den if den else off), 0.0]
    same = lambda a, b: rank[a] == 0 and rank[b] == 0
    before, worst, cross = pair_steps(pairs, {}, same), pair_steps(pairs, gains, same), pair_steps(pairs, gains, lambda a, b: rank[a] != rank[b])
    log(f"gains and offsets from {len(first)} overlapping pairs of the first vintage: largest step in a pair's mean before {before:.3f}, after {worst:.3f}; "
        f"against the second vintage after its own {cross:.3f}")

    # 2. Level 5 over the whole tile: once to measure the haze against the Sentinel-2 composite (bake/ground_ref.py's
    # file, if it is there), then with the haze taken out.
    ref_path = os.path.join(data, "s2", "ref.npz")
    haze, haze_rec = None, None
    for final in ([False, True] if os.path.exists(ref_path) else [True]):
        m5 = np.zeros((rows, cols, 4), np.uint8); cov5 = np.zeros((rows, cols), np.float32)
        for r0 in range(0, rows, CHUNK):
            for c0 in range(0, cols, CHUNK):
                r1, c1 = min(rows, r0 + CHUNK), min(cols, c0 + CHUNK)
                lin, cov = render(quads, gains, bounds, k, r0, r1, c0, c1, 4, haze=haze)
                m5[r0:r1, c0:c1, :3] = to_srgb8(lin[..., :3]); m5[r0:r1, c0:c1, 3] = np.round(np.clip(lin[..., 3], 0, 1) * 255)
                cov5[r0:r1, c0:c1] = cov
        if not final: haze, haze_rec = haze_field(m5, bounds, ref_path, log)
    log(f"level {k}: {cols} x {rows}, covered {float((cov5 > 0.5).mean()):.4f}")
    if (cov5 < 0.5).any():
        # A hole in every vintage (none expected): the nearest covered pixel, so no tile is black.
        from scipy.ndimage import distance_transform_edt
        idx = distance_transform_edt(cov5 < 0.5, return_distances=False, return_indices=True)
        m5 = m5[idx[0], idx[1]]
    del arrs
    for q in quads: q.array = Quad.array.__get__(q); q._arr = {}

    # 3. Level 7 over the window the full-resolution quads cover.
    k = FULL
    dlat, dlon = grid(bounds, k)
    if local:
        s_ = max(bounds["south"], min(q.item["bbox"][1] for q in local)); n_ = min(bounds["north"], max(q.item["bbox"][3] for q in local))
        w_ = max(bounds["west"], min(q.item["bbox"][0] for q in local)); e_ = min(bounds["east"], max(q.item["bbox"][2] for q in local))
        # Whole level-4 tiles (so every coarser level's window starts on a pixel), clipped to the level.
        tr, tc = CH * 8, CW * 8
        r0w = int(math.floor((bounds["north"] - n_) / dlat / tr)) * tr; r1w = int(math.ceil((bounds["north"] - s_) / dlat / tr)) * tr
        c0w = int(math.floor((w_ - bounds["west"]) / dlon / tc)) * tc; c1w = int(math.ceil((e_ - bounds["west"]) / dlon / tc)) * tc
        r0w, c0w = max(0, r0w), max(0, c0w); r1w, c1w = min(CH * 2 ** k, r1w), min(CW * 2 ** k, c1w)
        # Between stages the level-7 mosaic is a file (4 bytes a pixel: 4.9 GB for the home region); in one run it stays in memory.
        m7 = np.lib.format.open_memmap(os.path.join(work, "m7.npy"), "w+", np.uint8, (r1w - r0w, c1w - c0w, 4)) if save else np.zeros((r1w - r0w, c1w - c0w, 4), np.uint8)
        v7 = np.zeros((r1w - r0w, c1w - c0w), bool)
        full = {q.id: q.array(1) for q in local}
        for q in local: q.array = (lambda dec, q=q: full[q.id])
        t0 = time.time()
        for r0 in range(r0w, r1w, CHUNK):
            for c0 in range(c0w, c1w, CHUNK):
                r1, c1 = min(r1w, r0 + CHUNK), min(c1w, c0 + CHUNK)
                lin, cov = render(local, gains, bounds, k, r0, r1, c0, c1, 1, haze=haze)
                m7[r0 - r0w:r1 - r0w, c0 - c0w:c1 - c0w, :3] = to_srgb8(lin[..., :3]); m7[r0 - r0w:r1 - r0w, c0 - c0w:c1 - c0w, 3] = np.round(np.clip(lin[..., 3], 0, 1) * 255)
                v7[r0 - r0w:r1 - r0w, c0 - c0w:c1 - c0w] = cov > 0.999
        log(f"level {k} window rows {r0w}..{r1w} cols {c0w}..{c1w}: covered {float(v7.mean()):.4f}, {time.time() - t0:.0f} s")
        del full
        for q in local: q._arr = {}; q.array = Quad.array.__get__(q)
        # The airport's pavement (parked aircraft, vehicles, taxiway lines), on a window around its surfaces.
        cleaned = None
        if world.get("airport_surfaces"):
            product = json.load(open(os.path.join(world_dir, world["airport_surfaces"]["file"])))
            b = world["airport_surfaces"]["bounds"]; pad = 0.002
            ra = max(r0w, int((bounds["north"] - b["north"] - pad) / dlat)); rb = min(r1w, int((bounds["north"] - b["south"] + pad) / dlat))
            ca = max(c0w, int((b["west"] - pad - bounds["west"]) / dlon)); cb = min(c1w, int((b["east"] + pad - bounds["west"]) / dlon))
            if rb > ra and cb > ca:
                win, frac = clean_airport(np.array(m7[ra - r0w:rb - r0w, ca - c0w:cb - c0w]), ra, ca, bounds, k, product, world["airports"][0]["runways"])
                m7[ra - r0w:rb - r0w, ca - c0w:cb - c0w] = win; cleaned = round(frac, 4)
                log(f"airport pavement cleaned: {cleaned} of its pixels inpainted")
        if save: m7.flush()
    else:
        r0w = r1w = c0w = c1w = 0; v7 = np.zeros((0, 0), bool); cleaned = None; m7 = None
    if save: np.save(os.path.join(work, "m5.npy"), m5); np.save(os.path.join(work, "v7.npy"), v7)
    meta = {"bounds": bounds, "window7": [r0w, r1w, c0w, c1w], "gains": gains, "gain_reference": ref, "pair_step_before": before, "pair_step_after": worst, "second_vintage_step_after": cross,
            "pairs": len(pairs), "pavement_cleaned": cleaned, "haze": haze_rec,
            "quads": [{"id": q.id, "state": q.item["state"], "year": q.item["year"], "date": q.item["date"], "gsd": q.item["gsd"], "href": q.item["href"], "rank": q.rank,
                       "full_resolution": q.local, "sha256": q.item.get("sha256"), "bytes": q.item.get("bytes")} for q in quads]}
    json.dump(meta, open(os.path.join(work, "mosaic.json"), "w"), indent=1)
    for q in quads: q._arr = {}
    return [m5, m7, v7]

def stage_encode(world_dir, data, world, basisu, codec, jobs, log, limit=None, mem=None):
    import cv2
    work = os.path.join(data, "work"); out = os.path.join(data, "ground"); os.makedirs(out, exist_ok=True)
    meta = json.load(open(os.path.join(work, "mosaic.json")))
    bounds = meta["bounds"]
    if mem: m5, m7, v7 = mem
    else: m5 = np.load(os.path.join(work, "m5.npy")); v7 = np.load(os.path.join(work, "v7.npy"))
    r0w, r1w, c0w, c1w = meta["window7"]
    have7 = v7.size > 0
    levels, valid = {}, {}
    veg5 = (ndvi(m5) > NDVI_VEG).astype(np.float32)
    if have7:
        if not mem: m7 = np.load(os.path.join(work, "m7.npy"), mmap_mode="r")
        p7 = np.ascontiguousarray(m7[..., :3]); n7 = np.ascontiguousarray(m7[..., 3])
        del m7
        if mem: mem.clear()
        veg7 = np.zeros(v7.shape, bool)
        for r in range(0, v7.shape[0], 4096): veg7[r:r + 4096] = (ndvi_parts(p7[r:r + 4096, :, 0], n7[r:r + 4096]) > NDVI_VEG) & v7[r:r + 4096]
        area = lambda m: m.reshape(m.shape[0] // 4, 4, m.shape[1] // 4, 4).mean(axis=(1, 3), dtype=np.float32)      # the fraction of each 4 x 4
        vf = area(veg7); v5w = area(v7) > 0.999
        sl = (slice(r0w // 4, r1w // 4), slice(c0w // 4, c1w // 4))
        veg5[sl] = np.where(v5w, vf, veg5[sl])
        del n7, veg7
        # Validity at 7 and 6: a pixel counts when it and what the filters and the gutter read around it are covered.
        e7 = cv2.erode(v7.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1).astype(bool)
        p6 = halve(p7, True)
        v6 = cv2.erode(e7.astype(np.uint8), np.ones((13, 13), np.uint8))[0::2, 0::2].astype(bool) & e7[1::2, 0::2] & e7[0::2, 1::2] & e7[1::2, 1::2]
        p5w = halve(p6, True)
        v5 = cv2.erode(v6.astype(np.uint8), np.ones((13, 13), np.uint8))[0::2, 0::2].astype(bool)
        m5[sl[0], sl[1], :3] = np.where(v5[..., None], p5w, m5[sl[0], sl[1], :3])
        levels[7] = Level(p7, r0w, c0w); levels[6] = Level(p6, r0w // 2, c0w // 2)
        valid[7] = (e7, r0w, c0w); valid[6] = (v6, r0w // 2, c0w // 2)
    np.savez_compressed(os.path.join(out, "veg.npz"), veg=np.round(veg5 * 255).astype(np.uint8), bounds=np.array([bounds["south"], bounds["west"], bounds["north"], bounds["east"]]),
                        ndvi_threshold=NDVI_VEG)
    # The whole mosaic to the old imagery's mean colour (the header).
    p5 = m5[..., :3]
    new_mean = LUT[p5[::4, ::4]].reshape(-1, 3).mean(axis=0, dtype=np.float64)
    match = (old_mean(world_dir, world) / new_mean) if world.get("imagery") else np.ones(3)
    log(f"match to the old imagery's mean: gain {np.round(match, 4).tolist()}")
    tables = [to_srgb8(LUT * np.float32(match[c])) for c in range(3)]          # the gain in linear light, as a table of the 256 codes
    def matched(a):
        for c in range(3): a[..., c] = tables[c][a[..., c]]
        return a
    levels[5] = Level(matched(np.ascontiguousarray(p5)))
    for k in (6, 7):
        if k in levels: levels[k].a = matched(levels[k].a)
    for k in range(4, -4, -1): levels[k] = Level(halve(levels[k + 1].a, True))
    for k in (2, 4): cv2.imwrite(os.path.join(out, f"preview-{k}.jpg"), levels[k].a[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 88])
    lum = float((LUT[levels[4].a].reshape(-1, 3) @ np.array([0.2126, 0.7152, 0.0722])).mean())

    # Registration against the runway the scene draws (bake/registration.py's measurement, on this mosaic's level 7).
    registration = None
    if 7 in levels and world.get("airports"):
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import registration as reg
        L7 = levels[7]; dlat7, dlon7 = grid(bounds, 7); wl = np.array([0.2126, 0.7152, 0.0722], np.float32)
        def lum_at(lat, lon):
            py = (bounds["north"] - lat) / dlat7 - 0.5 - L7.r0; px = (lon - bounds["west"]) / dlon7 - 0.5 - L7.c0
            i0, j0 = int(math.floor(py)), int(math.floor(px))
            if i0 < 0 or j0 < 0 or i0 + 1 >= L7.a.shape[0] or j0 + 1 >= L7.a.shape[1]: return float("nan")
            q = LUT[L7.a[i0:i0 + 2, j0:j0 + 2]] @ wl; ti, tj = py - i0, px - j0
            return float((q[0, 0] * (1 - tj) + q[0, 1] * tj) * (1 - ti) + (q[1, 0] * (1 - tj) + q[1, 1] * tj) * ti)
        keep = reg.sampler; reg.sampler = lambda out_, world_: (lum_at, 7)
        try: registration = reg.measure(world_dir, world)
        except Exception as err: registration = {"error": str(err)[:200]}
        finally: reg.sampler = keep
        log(f"registration at the runway: {json.dumps(registration)}")

    def covered(k, x, y):
        if k <= WIDE: return True
        if k not in valid: return False
        v, vr, vc = valid[k]
        n = 2 ** k
        r0 = (n - 1 - y) * CH - GUTTER - vr; c0 = x * CW - GUTTER - vc
        if r0 < 0 or c0 < 0 or r0 + TH > v.shape[0] or c0 + TW > v.shape[1]:
            # A tile on the level's own edge has no neighbour there: the gutter is the edge repeated.
            nrows, ncols = CH * n, CW * n
            ra, rb = max(r0, -vr), min(r0 + TH, nrows - vr); ca, cb = max(c0, -vc), min(c0 + TW, ncols - vc)
            if ra < 0 or ca < 0 or rb > v.shape[0] or cb > v.shape[1]: return False
            return bool(v[ra:rb, ca:cb].all())
        return bool(v[r0:r0 + TH, c0:c0 + TW].all())
    want = [(k, x, y) for k in range(0, WIDE + 1) for y in range(2 ** k) for x in range(2 ** k)]
    six = {(x, y) for y in range(64) for x in range(64) if covered(6, x, y)} if have7 else set()
    want += [(6, x, y) for (x, y) in sorted(six)]
    want += [(7, 2 * x + i, 2 * y + j) for (x, y) in sorted(six) for i in (0, 1) for j in (0, 1) if covered(7, 2 * x + i, 2 * y + j)]
    if limit: want = want[:: max(1, len(want) // limit)]
    log(f"tiles to encode: {len(want)} ({sum(1 for t in want if t[0] == 6)} at level 6, {sum(1 for t in want if t[0] == 7)} at level 7)")
    tmp = tempfile.mkdtemp(prefix="ground-", dir=work)
    sharp = set()
    if world.get("airport_surfaces") and codec != "uastc":
        b = world["airport_surfaces"]["bounds"]; dla = SHARP_M / 110950.0; dlo = SHARP_M / (111320.0 * math.cos(math.radians(b["north"])))
        for k in (6, 7):
            n = 2 ** k; th, tw = (bounds["north"] - bounds["south"]) / n, (bounds["east"] - bounds["west"]) / n
            for (kk, x, y) in want:
                if kk == k and bounds["west"] + x * tw < b["east"] + dlo and bounds["west"] + (x + 1) * tw > b["west"] - dlo and bounds["south"] + y * th < b["north"] + dla and bounds["south"] + (y + 1) * th > b["south"] - dla: sharp.add((kk, x, y))
    which = lambda t: "uastc" if t in sharp else codec
    staged = lambda t: os.path.join(work, "tiles-" + which(t), f"{t[0]}-{t[1]}-{t[2]}.ktx2")
    for c in {codec, "uastc"}: os.makedirs(os.path.join(work, "tiles-" + c), exist_ok=True)
    log(f"codec {codec}; UASTC for {len(sharp)} tiles about the airport")
    t0 = time.time()
    def one(t):
        k, x, y = t
        p = staged(t)
        if not os.path.exists(p):
            data_ = encode(basisu, which(t), tile_mips(levels, k, x, y), tmp, f"{k}-{x}-{y}")
            open(p + ".part", "wb").write(data_); os.replace(p + ".part", p)
        b = open(p, "rb").read()
        return [k, x, y, hashlib.sha256(b).hexdigest()[:16], len(b)]
    with ThreadPoolExecutor(jobs) as ex: index = list(ex.map(one, want))
    os.rmdir(tmp)
    log(f"encoded in {time.time() - t0:.0f} s")
    ver = (subprocess.run([basisu], capture_output=True, text=True).stdout.strip().splitlines() or ["basisu"])[0]
    index = sorted(index)
    # Every tile's SHA-256 (sha256sum format, paths inside the pyramid's directory); the index binds it by its hash.
    full = {(k, x, y): hashlib.sha256(open(staged((k, x, y)), "rb").read()).hexdigest() for k, x, y, _, _ in index}
    sums = "".join(f"{full[(k, x, y)]}  {k}/{x}-{y}.ktx2\n" for k, x, y, _, _ in index).encode()
    # Which tiles exist above the level baked everywhere: one bit per tile, row y from the south, bit x (base64).
    import base64
    coverage = {}
    for k in range(WIDE + 1, LEVELS):
        n = 2 ** k; bits = np.zeros(n * n, np.uint8)
        for kk, x, y, _, _ in index:
            if kk == k: bits[y * n + x] = 1
        if bits.any(): coverage[str(k)] = base64.b64encode(np.packbits(bits, bitorder="little").tobytes()).decode()
    body = {"format": 2, "tile": [TW, TH], "content": [CW, CH], "gutter": GUTTER, "mips": MIPS, "levels": LEVELS, "bounds": bounds, "full": WIDE, "coverage": coverage,
            "encoding": {"type": "ktx2", "codec": codec, "basisu": ver, "args": CODECS[codec], "transfer": "sRGB",
                         "sharp": {"codec": "uastc", "args": CODECS["uastc"], "tiles": len(sharp), "within_m_of_airport_surfaces": SHARP_M} if sharp else None},
            "addressing": "level k: 2^k x 2^k tiles over bounds, x east and y north from the south-west corner; <dir>/<k>/<x>-<y>.ktx2; 272 x 360 px cover a tile, 8 px gutter",
            "mean_linear_luminance": round(lum, 5), "tiles": len(index), "tile_bytes": sum(t[4] for t in index), "sums_sha256": hashlib.sha256(sums).hexdigest()}
    text = json.dumps(body, separators=(",", ":"), sort_keys=True).encode()
    sha = hashlib.sha256(text).hexdigest(); name = f"ground-{sha[:12]}"
    d = os.path.join(out, name)
    for k in range(LEVELS): os.makedirs(os.path.join(d, str(k)), exist_ok=True)
    for k, x, y, h, n in index:
        src = staged((k, x, y)); dst = os.path.join(d, str(k), f"{x}-{y}.ktx2")
        if os.path.exists(dst): os.remove(dst)
        try: os.link(src, dst)                    # the staged file itself (hundreds of megabytes are not copied)
        except OSError: open(dst, "wb").write(open(src, "rb").read())
    open(os.path.join(out, name + ".json"), "wb").write(text)
    open(os.path.join(d, "SHA256SUMS"), "wb").write(sums)
    # The bake's record beside the tiles: what it was made from and how (not read by the page).
    record = {"index": name + ".json", "index_sha256": sha, "match_to_old_imagery": [round(float(g), 5) for g in match],
              "mosaic": {"feather_m": FEATHER_M, "gains": {q: [round(g, 5) for g in v] for q, v in meta["gains"].items()}, "gain_reference": meta["gain_reference"],
                         "pair_step_before": round(meta["pair_step_before"], 4), "pair_step_after": round(meta["pair_step_after"], 4), "pairs": meta["pairs"], "pavement_cleaned": meta["pavement_cleaned"], "haze": meta.get("haze")},
              "ndvi_vegetation_threshold": NDVI_VEG, "quads": meta["quads"]}
    open(os.path.join(d, "bake.json"), "w").write(json.dumps(record, indent=1))
    per = {}
    for k, x, y, h, n in index:
        e = per.setdefault(str(k), {"tiles": 0, "bytes": 0}); e["tiles"] += 1; e["bytes"] += n
    quads = meta["quads"]
    vint = {}
    for q in quads:
        e = vint.setdefault(f"{q['state'].upper()} {q['year']}", {"state": q["state"].upper(), "year": int(q["year"]), "resolution_m": q["gsd"], "images": 0, "dates": set(), "full_resolution": 0})
        e["images"] += 1; e["dates"].add(q["date"]); e["full_resolution"] += 1 if q["full_resolution"] else 0
    entry = {"file": name + ".json", "dir": name, "sha256": sha, "bytes": len(text), "tiles": len(index), "tile_bytes": sum(t[4] for t in index), "levels": per, "bounds": bounds,
             "base": world.get("ground", {}).get("base"), "sums_sha256": body["sums_sha256"], "format": 2, "tile": [TW, TH], "content": [CW, CH], "gutter": GUTTER, "level_count": LEVELS, "mean_linear_luminance": round(lum, 5),
             "pixel_m": {str(k): [round(v, 3) for v in pixel_m(bounds, k)] for k in range(LEVELS)},
             "registration": registration,
             "source": {"product": "USDA NAIP orthoimagery, 4 bands, 0.6 m", "access": "Microsoft Planetary Computer STAC, collection naip", "licence": "Public domain (USDA FPAC-BC); credit: NAIP imagery provided by USDA Farm Service Agency",
                        "vintage": [{**e, "dates": sorted(e["dates"])} for _, e in sorted(vint.items())]}}
    return entry

def ndvi_parts(red, nir):
    r = red.astype(np.float32); n = nir.astype(np.float32)
    return (n - r) / np.maximum(n + r, 1.0)

def ndvi(m): return ndvi_parts(m[..., 0], m[..., 3])

def main():
    world_dir, data = sys.argv[1], sys.argv[2]
    arg = lambda name, default=None: sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default
    world = json.load(open(os.path.join(world_dir, "world.json")))
    import cv2
    cv2.setNumThreads(int(arg("--threads", "4")))          # OpenCV's own pool, beside --jobs encoders
    t0 = time.time()
    log = lambda s: print(f"[{time.time() - t0:6.0f} s] {s}", file=sys.stderr, flush=True)
    stage = arg("--stage", "all")
    mem = None
    if stage in ("all", "mosaic"): mem = stage_mosaic(world_dir, data, world, log, save=stage == "mosaic")
    if stage in ("all", "encode"):
        entry = stage_encode(world_dir, data, world, arg("--basisu", "basisu"), arg("--codec", "etc1s"), int(arg("--jobs", "8")), log, int(arg("--limit", "0")) or None, mem)
        if "--limit" not in sys.argv:
            world["ground"] = entry
            json.dump(world, open(os.path.join(world_dir, "world.json"), "w"), indent=1)
        print(json.dumps({k: v for k, v in entry.items() if k not in ("levels", "source")}), json.dumps(entry["levels"]))

if __name__ == "__main__":
    main()
