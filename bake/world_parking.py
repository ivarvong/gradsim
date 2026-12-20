"""Parking lots and their painted stalls, from the material map, the vector products and the photograph.

WHY PROCEDURAL. No stall-level data with a usable licence covers Westchester NY / Greenwich CT. Westchester County's
planimetric basemap has parking-lot polygons (2023 imagery), but its item pages carry no licence (an empty licence
field, a credit line only): like New York State's orthoimagery, a disclaimer is not a licence, so it is not used.
OpenStreetMap (ODbL) is banned. No federal product maps stalls (the USGS parking-lot estimates are coarse rasters).
So the lots come from the products already baked, and the stall layout is inferred per lot.

WHAT. For every lot: a frame (origin, row direction), the stall pitch, and a small grid of stall cells saying which
stalls are painted and how (standard, accessible, the access aisle beside it), how worn the paint is and how much oil
the stall has collected. The terrain shader (web/lab/hero/terrain.js `parking`) draws the paint from it.

SOURCES (all already in the project, public domain; DATA.md):
  the ground material map (bake/world_materials.py: NAIP + NLCD + lidar + USA Structures + FAA + TIGER), level 5
  (2.4 m everywhere) and level 7 (0.6 m) where baked; TIGER roads and streets; USA Structures footprints; FAA airport
  pavement polygons; the NAIP 0.6 m quarter-quads (for each lot's stall direction, pitch and phase).

METHOD (thresholds CHOSEN by looking at the debug sheets this script writes; the measurements are said as such).
  1. Paved share per 2.4 m pixel: aged asphalt from the map's class and share; fresh asphalt only where the relight
     gain is low and no tree is mapped (the map's 'fresh' class is mostly shadow). Minus TIGER road corridors (the
     material bake's half widths + 2.5 m: the roads part draws kerbs and sidewalks there), FAA airport pavement + 8 m,
     USA Structures footprints + 1 m, the map's building bit, and roofs the footprints miss: 3DEP lidar single returns
     more than 2.8 m above the ground (USGS EPT on AWS, NY_FEMAR2_Central_B1_2018 depth 10, CT_Statewide_B1_2016
     depth 8). A closing (3 px) fills parked cars the classifier called something else; an opening (radius 5 m)
     removes strips too narrow to hold a stall row and its aisle (driveways, shoulders). Worked in 500 px tiles with
     a 100 px margin; a lot belongs to the tile holding its centroid.
  2. Lots: connected parts of 600 m2 and more. A lot whose nearest buildings are all houses (footprint < 260 m2) and
     that is under 1,500 m2 is a driveway or a motor court: dropped.
  3. Direction: projection-profile banding. The photograph's 'car-ness' |L - blur(L, 2 px)| (blurred 1 px) inside
     the lot is rotated over 0-90 degrees (1.5 degree steps, then +-1.25 at 0.25) and summed along each axis; parked
     rows and aisles make the profile across the rows banded (variance of the profile / mean). The angle with the
     strongest banding sets the frame; the axis with the higher banding is across the rows.
  4. Pitch: a parked row repeats every stall (8.5-9 ft), but NAIP's 0.6 m pixels barely resolve that period: the
     spectral peak between 2.4 and 3.0 m of car-ness along the rows (64-sample windows, parabola-refined) is MEASURED
     only where it stands 3 x clear of the median over 2-5 m and lands inside 2.5-2.9 m: 16 of 3,106 lots in the
     2026-12-13 bake (2.62-2.87 m, median 2.77). On most lots it stands 1.0-1.7 x, so they get 2.74 m (9 ft). The peak is kept in the JSON for the record.
  5. Phase: across the rows, the module (5.5 m stall, 7.0 m aisle, 5.5 m stall: double-loaded rows, US practice for
     90-degree parking, e.g. ITE / ULI parking design guides) is placed by correlating the car-ness profile with the
     module's stall bands; along the rows, the phase that fits the most valid stalls.
  6. A stall is painted if its 2.6 x 5.5 m rectangle lies in the lot (97 % of its 0.6 m pixels) and the 7 m aisle in
     front of it is paved (85 %); runs shorter than 3 stalls are dropped.
  7. Accessible stalls (ADA 2010 Standards 208, 502): one per 25 stalls up to 100 (then the table), at least one, in
     the painted row nearest the lot's largest building, nearest that building; each with a hatched access aisle
     beside it. Paint wear from the lot's age (the map's fresh vs aged asphalt share) plus noise per stall; oil per
     stall, more near the building.

OUTPUT (in git, small): web/lab/hero/world/baked/parking-<sha12>.png (the stall atlas, RGBA8: R type 0 none, 1
standard, 2 accessible, 3 access aisle; G paint wear; B oil; A spare) and parking-<sha12>.json (the lots), pointer
parking.json. Debug sheets with --debug <dir>.

Usage: nice python -I bake/world_parking.py web/world <gradsim-data> [--debug <dir>] [--at lat,lon --km 1.0]
Needs numpy, rasterio, shapely 2, opencv, pillow (the gradsim-data venv).
"""
import argparse, hashlib, io, json, math, os, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from world_materials import World, Mosaic, CW, CH, GUTTER, log   # noqa: E402

OUT = os.path.join(HERE, "..", "web", "lab", "hero", "world", "baked")
PAVED = (7, 8)
DEPTH, AISLE, WIDTH_DEFAULT = 5.5, 7.0, 2.74
MODULE = 2 * DEPTH + AISLE
K5 = 5

def read_map(mdir, k):
    """The material map at level k as full-region arrays (row 0 north): class a, b, share of b, building bit, tree bit."""
    from PIL import Image
    n = 1 << k
    H, W = CH * n, CW * n
    a = np.zeros((H, W), np.uint8); b = np.zeros((H, W), np.uint8); wb = np.zeros((H, W), np.float32); bld = np.zeros((H, W), bool)
    have = np.zeros((H, W), bool); shade = np.zeros((H, W), bool)
    for ty in range(n):
        for tx in range(n):
            p = os.path.join(mdir, str(k), f"{tx}-{ty}.png")
            if not os.path.exists(p): continue
            t = np.asarray(Image.open(p).convert("RGBA"))[GUTTER:GUTTER + CH, GUTTER:GUTTER + CW]
            r0 = (n - 1 - ty) * CH; c0 = tx * CW
            R, G = t[..., 0], t[..., 1]
            a[r0:r0 + CH, c0:c0 + CW] = R & 31; b[r0:r0 + CH, c0:c0 + CW] = G & 31
            wb[r0:r0 + CH, c0:c0 + CW] = (R >> 5) / 14.0; bld[r0:r0 + CH, c0:c0 + CW] = (G & 64) > 0
            have[r0:r0 + CH, c0:c0 + CW] = True
            # In the photograph's shadow (relight gain over 1.4) or under a crown: 'asphalt fresh' there is mostly shade.
            shade[r0:r0 + CH, c0:c0 + CW] = (6.0 ** (t[..., 2] / 255.0) > 1.4) | ((G & 32) > 0)
    return a, b, wb, bld, have, shade

def paved_share(a, b, wb, shade):
    """Asphalt share of each pixel. The map's 'asphalt fresh' is dark and blue: in the photograph's shadows and under
    crowns it is mostly shade, so there only 'asphalt aged' counts (a lot in shade is still found from its sunlit part)."""
    ok = lambda c: (c == 8) | ((c == 7) & ~shade)
    return ok(a) * (1 - wb) + ok(b) * wb

def dominant_axis(angles, weights):
    """Mode of a 90-degree-periodic direction: angle of sum w exp(4 i theta) / 4, and its concentration 0..1."""
    z = np.sum(weights * np.exp(4j * angles)); s = np.sum(weights)
    return float(np.angle(z) / 4), float(abs(z) / max(s, 1e-9))

def spectrum_peak(sig, mask, px, lo=2.4, hi=3.0):
    """Mean power spectrum over the rows of sig (rows run along the axis), masked runs only; (peak period, peak/median, power at periods)."""
    H, W = sig.shape
    n = 64
    if W < n: return None
    acc = None; cnt = 0
    for r in range(0, H, 2):
        row, m = sig[r], mask[r]
        for c0 in range(0, W - n + 1, n // 2):
            if m[c0:c0 + n].mean() < 0.9: continue
            seg = row[c0:c0 + n] - row[c0:c0 + n].mean()
            p = np.abs(np.fft.rfft(seg * np.hanning(n))) ** 2
            acc = p if acc is None else acc + p; cnt += 1
    if cnt < 6: return None
    acc /= cnt
    f = np.fft.rfftfreq(n, px); per = np.where(f > 0, 1 / np.maximum(f, 1e-9), 1e9)
    band = (per >= lo) & (per <= hi); ref = (per >= 2.0) & (per <= 5.0)
    if not band.any(): return None
    i = np.where(band)[0][np.argmax(acc[band])]
    # Parabola through the peak bin and its neighbours, in frequency.
    if 0 < i < len(acc) - 1:
        y0, y1, y2 = np.log(acc[i - 1] + 1e-12), np.log(acc[i] + 1e-12), np.log(acc[i + 1] + 1e-12)
        d = 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2) if (y0 - 2 * y1 + y2) != 0 else 0.0
        fi = f[i] + np.clip(d, -0.5, 0.5) * (f[1] - f[0])
    else: fi = f[i]
    return 1 / fi, float(acc[i] / np.median(acc[ref])), cnt

class Lidar:
    """Structures from the USGS 3DEP point clouds (AWS Open Data, public domain): cells of the material map's grid where
    the returns stand more than STRUCT_H above the ground and are single returns (a roof stops the pulse; a crown, a car
    or a lamp post mostly does not). The footprints product misses or misplaces many large roofs that the material
    map then calls asphalt (debug sheets, round pk01)."""
    STRUCT_H = 2.8
    SETS = [("NY_FEMAR2_Central_B1_2018", 10), ("CT_Statewide_B1_2016", 8)]
    def __init__(self, work, lib):
        from collections import OrderedDict
        for d in lib or []: sys.path.append(d)
        self.work = work; self.cache = OrderedDict(); self.fetched = 0; self.bytes = 0
    def stats(self): return {"nodes": self.fetched, "MB": round(self.bytes / 1e6)}
    def fetch(self, name, key):
        import laspy
        from world_buildings import get, EPT
        data = get(f"{EPT}{name}/ept-data/{key}.laz"); self.fetched += 1; self.bytes += len(data)
        las = laspy.read(io.BytesIO(data))
        x, y = np.asarray(las.x), np.asarray(las.y)
        lon = np.degrees(x / 6378137.0); lat = np.degrees(2 * np.arctan(np.exp(y / 6378137.0)) - np.pi / 2)
        return (lat, lon, np.asarray(las.z, np.float32), np.asarray(las.classification, np.uint8), np.asarray(las.return_number, np.uint8), np.asarray(las.number_of_returns, np.uint8))
    def put(self, k, v):
        self.cache[k] = v
        if len(self.cache) > 400: self.cache.popitem(last=False)
    def node(self, name, key):
        k = (name, key)
        if k in self.cache: self.cache.move_to_end(k); return self.cache[k]
        v = self.fetch(name, key); self.put(k, v)
        return v
    def solid(self, world, k, r0, r1, c0, c1):
        from world_buildings import nodes
        from scipy import ndimage as nd
        import cv2
        b = world.bounds; dlat, dlon = world.level(k)
        north, west = b["north"] - r0 * dlat, b["west"] + c0 * dlon; south, east = b["north"] - r1 * dlat, b["west"] + c1 * dlon
        shape = (r1 - r0, c1 - c0)
        gs = np.zeros(shape); gc = np.zeros(shape); above = np.zeros(shape); single = np.zeros(shape)
        pts = []
        want = [(name, key) for name, depth in self.SETS for key, _ in nodes(name, depth, (south, west, north, east), os.path.join(self.work, "ept-" + name))]
        # Fetch the missing nodes eight at a time (the bake waits on the network, not the CPU).
        import concurrent.futures as cf
        miss = [w for w in want if w not in self.cache]
        if miss:
            with cf.ThreadPoolExecutor(8) as pool: got = list(pool.map(lambda w: self.fetch(*w), miss))
            for w, v in zip(miss, got): self.put(w, v)
        for name, key in want:
                lat, lon, z, cls, rn, nr = self.node(name, key)
                m = (lat > south) & (lat < north) & (lon > west) & (lon < east) & (cls != 7) & (cls != 18)
                if m.any(): pts.append((lat[m], lon[m], z[m], cls[m], rn[m], nr[m]))
        if not pts: return None
        lat, lon, z, cls, rn, nr = (np.concatenate([p[i] for p in pts]) for i in range(6))
        r = np.clip(((north - lat) / dlat).astype(int), 0, shape[0] - 1); c = np.clip(((lon - west) / dlon).astype(int), 0, shape[1] - 1)
        g = cls == 2
        np.add.at(gs, (r[g], c[g]), z[g]); np.add.at(gc, (r[g], c[g]), 1)
        if not g.any(): return None
        valid = gc > 0
        idx = nd.distance_transform_edt(~valid, return_distances=False, return_indices=True)
        ground = np.where(valid, gs / np.maximum(gc, 1), 0.0)[tuple(idx)]
        h = z - ground[r, c]
        up = (h > self.STRUCT_H) & ~g
        np.add.at(above, (r[up], c[up]), 1); one = up & (nr == 1)
        np.add.at(single, (r[one], c[one]), 1)
        sol = (single >= 2) & (single >= 0.6 * above)
        sol = cv2.morphologyEx(sol.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        return cv2.dilate(sol, np.ones((3, 3), np.uint8)).astype(bool)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("world"); ap.add_argument("data")
    ap.add_argument("--debug", default=None); ap.add_argument("--at", default=None); ap.add_argument("--km", type=float, default=1.0)
    ap.add_argument("--dry", action="store_true", help="debug sheets only, no output")
    ap.add_argument("--lib", action="append", help="a directory with laspy (and lazrs) to import from")
    a = ap.parse_args()
    import cv2, shapely
    from rasterio import features
    t0 = time.time()
    world = World(a.world)
    mosaic = Mosaic(a.data, world)
    mp = json.load(open(os.path.join(a.data, "world", "materials.json")))
    mindex = json.load(open(os.path.join(a.data, "world", mp["index"])))
    mdir = os.path.join(a.data, "world", mp["dir"])
    b = world.bounds
    A, B, WB, BLD, HAVE, SHADE = read_map(mdir, K5)
    H, W = A.shape
    dlat, dlon = world.level(K5); px5 = dlat * world.mlat; py5 = dlon * world.mlon
    log(f"map level {K5}: {W} x {H}, {px5:.3f} x {py5:.3f} m, {time.time() - t0:.0f} s")
    # The window (for trials): rows/cols of level 5.
    r0, r1, c0, c1 = 0, H, 0, W
    if a.at:
        lat, lon = map(float, a.at.split(","))
        rc = int((b["north"] - lat) / dlat); cc = int((lon - b["west"]) / dlon); h = int(a.km * 500 / px5)
        r0, r1, c0, c1 = max(0, rc - h), min(H, rc + h), max(0, cc - h), min(W, cc + h)
    def process_window(r0, r1, c0, c1, solid=None, only_candidates=False, core=None):
        """Lots in level-5 rows r0:r1, cols c0:c1 (solid: the lidar's structures there, or None)."""
        shape = (r1 - r0, c1 - c0)
        paved = paved_share(A[r0:r1, c0:c1], B[r0:r1, c0:c1], WB[r0:r1, c0:c1], SHADE[r0:r1, c0:c1]).astype(np.float32)
        # Exclusions, rasterised at level 5 over the window.
        Aff = world.affine_m(K5, r0, c0)
        def rast(geoms, buf):
            gs = [g.buffer(buf, quad_segs=3) if buf else g for g in geoms]
            return features.rasterize(((g, 1) for g in gs if g is not None and not g.is_empty), out_shape=shape, transform=Aff, dtype="uint8", all_touched=True).astype(bool) if len(gs) else np.zeros(shape, bool)
        x0m, y1m = Aff * (0, 0); x1m, y0m = Aff * (shape[1], shape[0]); win = shapely.box(x0m - 50, y0m - 50, x1m + 50, y1m + 50)
        roads = [world.roads[i] for i in world.road_tree.query(win)] if world.road_tree is not None else []
        foot_idx = world.foot_tree.query(win) if world.foot_tree is not None else []
        foot = [world.foot[i] for i in foot_idx]
        road_m = rast(roads, 2.5)
        apt_m = rast([g for g, _ in world.pavement if g.intersects(win)], 8.0)
        bld_m = rast(foot, 1.0) | BLD[r0:r1, c0:c1]
        if solid is not None: bld_m |= solid
        lotm = (paved > 0.5) & ~road_m & ~apt_m & ~bld_m
        lotm = cv2.morphologyEx(lotm.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) & ~(road_m | apt_m | bld_m)
        rad = int(round(5.0 / px5))
        ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rad + 1, 2 * rad + 1))
        opened = cv2.morphologyEx(lotm.astype(np.uint8), cv2.MORPH_OPEN, ker)
        n, lab, stats, cent = cv2.connectedComponentsWithStats(opened, connectivity=8)
        if only_candidates or a.at: log(f"window {shape}: {n - 1} parts before the area test, {time.time() - t0:.0f} s")
        foot_area = np.array([g.area for g in foot]) if foot else np.zeros(0)
        foot_c = np.array([[g.centroid.x, g.centroid.y] for g in foot]) if foot else np.zeros((0, 2))
        foot_yaw = []
        for g in foot:
            r = g.minimum_rotated_rectangle; c = np.asarray(r.exterior.coords)[:4]
            e = c[1] - c[0] if np.hypot(*(c[1] - c[0])) >= np.hypot(*(c[2] - c[1])) else c[2] - c[1]
            foot_yaw.append(math.atan2(e[1], e[0]))
        foot_yaw = np.array(foot_yaw)

        lots, atlas_cells, dbg, cands = [], [], [], []
        for li in range(1, n):
            area = stats[li, cv2.CC_STAT_AREA] * px5 * py5
            if area < 600: continue
            # A lot belongs to the tile whose core holds its centre (tiles overlap by a margin).
            if core is not None and not (core[0] <= r0 + cent[li][1] < core[1] and core[2] <= c0 + cent[li][0] < core[3]): continue
            bx, by, bw, bh = stats[li, :4]
            # The lot at level 5 (the part, grown back into the unopened paved mask by the opening's radius).
            pad = rad + 4
            ry0, ry1, rx0, rx1 = max(0, by - pad), min(shape[0], by + bh + pad), max(0, bx - pad), min(shape[1], bx + bw + pad)
            part = (lab[ry0:ry1, rx0:rx1] == li).astype(np.uint8)
            grown = cv2.dilate(part, ker) & lotm[ry0:ry1, rx0:rx1]
            # Centre and the buildings about it (world metres: x east, y north from the south-west corner).
            cx_m, cy_m = Aff * (cent[li][0] + 0.5, cent[li][1] + 0.5)
            near = np.where(np.hypot(foot_c[:, 0] - cx_m, foot_c[:, 1] - cy_m) < max(60.0, math.sqrt(area)))[0] if len(foot_c) else np.zeros(0, int)
            big = near[foot_area[near] >= 260] if len(near) else near
            if area < 1500 and len(big) == 0: continue
            if only_candidates: cands.append((r0 + by, r0 + by + bh, c0 + bx, c0 + bx + bw)); continue
            # ---- the photograph and the lot at 0.6 m (level 7 = 4 x level 5)
            R0, C0 = (r0 + ry0) * 4, (c0 + rx0) * 4
            R1, C1 = (r0 + ry1) * 4, (c0 + rx1) * 4
            m6 = cv2.resize(grown.astype(np.float32), (C1 - C0, R1 - R0), interpolation=cv2.INTER_LINEAR) > 0.5
            excl = np.zeros_like(m6)
            Aff7 = world.affine_m(7, R0, C0)
            win7 = shapely.box(*(Aff7 * (0, (R1 - R0))), *(Aff7 * ((C1 - C0), 0)))
            def rast7(geoms, buf):
                gs = [g.buffer(buf, quad_segs=3) if buf else g for g in geoms if g.intersects(win7.buffer(buf + 5))]
                return features.rasterize(((g, 1) for g in gs), out_shape=m6.shape, transform=Aff7, dtype="uint8").astype(bool) if gs else np.zeros(m6.shape, bool)
            excl = rast7(roads, 2.5) | rast7(foot, 1.0)
            m6 &= ~excl
            img, have = mosaic.render(7, R0, R1, C0, C1)
            px = dlat / 4 * world.mlat
            L = img[..., :3].mean(-1) if have.mean() > 0.5 else None
            ys, xs = np.nonzero(m6)
            if len(xs) < 50: continue
            cy0, cx0 = ys.mean(), xs.mean()
            sz = (m6.shape[1], m6.shape[0]); diag = int(math.hypot(*sz)) + 4
            def rot(ang, src, interp):
                # (cv2's angle turns the picture counter-clockwise as seen, i.e. toward north: -ang brings direction ang to +x.)
                M = cv2.getRotationMatrix2D((cx0, cy0), -math.degrees(ang), 1.0)
                M[0, 2] += (diag - sz[0]) / 2; M[1, 2] += (diag - sz[1]) / 2
                return M, cv2.warpAffine(src, M, (diag, diag), flags=interp)
            # Car-ness: the photograph's local texture (parked cars, their shadows, paint) over smooth binder.
            tex = None
            if L is not None:
                tex = cv2.GaussianBlur(np.abs(L - cv2.GaussianBlur(L, (0, 0), 2.0)), (0, 0), 1.0).astype(np.float32)
            inner = cv2.erode(m6.astype(np.uint8), np.ones((3, 3), np.uint8))
            def banding(ang):
                """Projection profiles of car-ness across and along direction ang: (s_v rows along ang, s_u rows across)."""
                _, mr_ = rot(ang, inner, cv2.INTER_NEAREST); _, tr_ = rot(ang, tex, cv2.INTER_LINEAR)
                mr_ = mr_.astype(np.float32)
                out = []
                for ax in (1, 0):
                    cnt = mr_.sum(ax); ok = cnt > 10
                    if ok.sum() < 8: out.append(0.0); continue
                    prof = (tr_ * mr_).sum(ax)[ok] / cnt[ok]
                    out.append(float(prof.std() / max(prof.mean(), 1e-6)))
                return out
            if tex is not None:
                grid = [(banding(math.radians(d)), d) for d in np.arange(0.0, 90.0, 1.5)]
                (sv, su), d0 = max(grid, key=lambda t: max(t[0]))
                fine = [(banding(math.radians(d)), d) for d in np.arange(d0 - 1.25, d0 + 1.3, 0.25)]
                (sv, su), d0 = max(fine, key=lambda t: max(t[0]))
                th0 = math.radians(d0) if sv >= su else math.radians(d0 + 90)
                conc = max(sv, su); axis_ratio = max(sv, su) / max(min(sv, su), 1e-6)
            else:
                # No photograph: the lot boundary's own edges.
                bnd = cv2.morphologyEx(m6.astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).astype(bool)
                mf = cv2.GaussianBlur(m6.astype(np.float32), (0, 0), 1.5)
                bgx = cv2.Sobel(mf, cv2.CV_32F, 1, 0); bgy = -cv2.Sobel(mf, cv2.CV_32F, 0, 1)
                th0, conc = dominant_axis(np.arctan2(bgy, bgx)[bnd], np.hypot(bgx, bgy)[bnd]); axis_ratio = 1.0
                # Rows along the longer side.
                _, mr_ = rot(th0, m6.astype(np.uint8), cv2.INTER_NEAREST)
                eu_, ev_ = np.nonzero(mr_.any(0))[0], np.nonzero(mr_.any(1))[0]
                if len(eu_) and len(ev_) and (ev_[-1] - ev_[0]) > (eu_[-1] - eu_[0]): th0 += math.pi / 2
            M, mr = rot(th0, m6.astype(np.uint8), cv2.INTER_NEAREST); mr = mr > 0
            cr = rot(th0, tex, cv2.INTER_LINEAR)[1] if tex is not None else None
            sp = spectrum_peak(cr, mr, px) if cr is not None else None
            s0 = sp[1] if sp else 0.0; s1 = 0.0
            # A peak that stands 3x clear and lands inside 2.5-2.9 m (not on the band's edge bins: a clamp is not a
            # measurement). The first full bake took peak > 2 and clamped: half its 76 'measured' lots sat at 2.9.
            measured = bool(sp) and s0 > 3.0 and 2.5 <= sp[0] <= 2.9
            pitch = float(sp[0]) if measured else WIDTH_DEFAULT
            # Integral image of the lot mask in the lot frame (0.6 m pixels; u = image x, v = image y DOWN = toward -north-ish).
            I = cv2.integral(mr.astype(np.uint8)).astype(np.float64)
            def frac(u0, u1, v0, v1):
                a0, a1 = int(round(u0 / px)), int(round(u1 / px)); b0, b1 = int(round(v0 / px)), int(round(v1 / px))
                if a0 < 0 or b0 < 0 or a1 > diag or b1 > diag or a1 <= a0 or b1 <= b0: return 0.0
                return (I[b1, a1] - I[b0, a1] - I[b1, a0] + I[b0, a0]) / ((a1 - a0) * (b1 - b0))
            us, vs = np.nonzero(mr.T)
            umin, umax, vmin, vmax = us.min() * px, (us.max() + 1) * px, vs.min() * px, (vs.max() + 1) * px
            # Along phase: car centres from the coherent phase at 1/pitch.
            if measured and cr is not None:
                uu = (np.arange(diag) + 0.5) * px
                w = (cr * mr).sum(0)
                z = np.sum(w * np.exp(-2j * math.pi * uu / pitch))
                ph_u = (float(np.angle(z)) / (2 * math.pi) * pitch + pitch / 2) % pitch   # line positions: car centre + pitch / 2
            else: ph_u = None
            def layout(pu, pv):
                nA = int(math.ceil((umax - pu) / pitch)) + 1; ua = pu + math.floor((umin - pu) / pitch) * pitch
                vb = pv + math.floor((vmin - pv) / MODULE) * MODULE; nM = int(math.ceil((vmax - vb) / MODULE)) + 1
                nA = int(math.ceil((umax - ua) / pitch)); nR = 2 * nM
                cells = np.zeros((nR, nA), np.uint8)
                for r in range(nR):
                    m_ = r // 2; v0 = vb + m_ * MODULE + (0 if r % 2 == 0 else DEPTH + AISLE)
                    av0 = v0 + DEPTH if r % 2 == 0 else v0 - AISLE
                    for i in range(nA):
                        u0 = ua + i * pitch
                        if frac(u0 + 0.05, u0 + pitch - 0.05, v0 + 0.1, v0 + DEPTH - 0.1) >= 0.97 and frac(u0, u0 + pitch, av0, av0 + AISLE) >= 0.85: cells[r, i] = 1
                # Runs shorter than three stalls go.
                for r in range(nR):
                    i = 0
                    while i < nA:
                        if cells[r, i]:
                            j = i
                            while j < nA and cells[r, j]: j += 1
                            if j - i < 3: cells[r, i:j] = 0
                            i = j
                        else: i += 1
                return cells, ua, vb
            # Across phase: car-ness correlation with the module's stall bands, and the stall count.
            phs = []
            pus = [ph_u] if ph_u is not None else [((umin + 0.3) % pitch) + k * pitch / 4 for k in range(4)]
            prof = None
            if cr is not None:
                prof = (cr * mr).sum(1) / np.maximum(mr.sum(1), 1)
            for pv_i in range(0, int(MODULE / 0.6)):
                pv = pv_i * 0.6
                score_c = 0.0
                if prof is not None:
                    vv = ((np.arange(diag) + 0.5) * px - pv) % MODULE
                    band = ((vv < DEPTH) | (vv >= DEPTH + AISLE)).astype(np.float32)
                    ok = mr.sum(1) > 4
                    if ok.sum() > 10: score_c = float(np.corrcoef(prof[ok], band[ok])[0, 1]) if band[ok].std() > 0 else 0.0
                phs.append((score_c, pv))
            phs.sort(reverse=True)
            tried = []
            for pu in pus:
                for score_c, pv in (phs[:3] + [(c, p) for c, p in phs if (int(p / 0.6) % 3) == 0])[:12]:
                    cells, ua, vb = layout(pu, pv)
                    tried.append((int(cells.sum()) * (1.0 + 0.6 * max(score_c, 0.0)), int(cells.sum()), score_c, pu, pv, cells, ua, vb))
            tried.sort(key=lambda t: -t[0])
            _, count, score_c, pu, pv, cells, ua, vb = tried[0]
            if count < 6: continue
            # Trim empty rows/columns.
            rows = np.nonzero(cells.any(1))[0]; cols = np.nonzero(cells.any(0))[0]
            rlo = rows[0] - rows[0] % 2; rhi = rows[-1] + 1; clo, chi = cols[0], cols[-1] + 1
            cells = cells[rlo:rhi, clo:chi]
            ua += clo * pitch; vb += (rlo // 2) * MODULE
            # The frame's origin (u = ua, v = vb) back to world metres: lot image (rotated) -> 0.6 m window -> metres.
            Mi = cv2.invertAffineTransform(M)
            pix = Mi @ np.array([ua / px, vb / px, 1.0])                       # window pixel (col, row) at 0.6 m
            ox, oy = Aff7 * (pix[0], pix[1])
            # Directions: image u (+x in the rotated image) and v (+y, down) in world metres.
            du_img = Mi[:, :2] @ np.array([1.0, 0.0]); dv_img = Mi[:, :2] @ np.array([0.0, 1.0])
            eu = np.array([du_img[0], -du_img[1]]); ev = np.array([dv_img[0], -dv_img[1]])      # (east, north)
            eu /= np.linalg.norm(eu); ev /= np.linalg.norm(ev)
            lat = b["south"] + oy / world.mlat; lon = b["west"] + ox / world.mlon
            # Accessible stalls: the painted row nearest the largest building, the stalls nearest it.
            total = int(cells.sum())
            nada = 1 if total <= 25 else 2 if total <= 50 else 3 if total <= 75 else 4 if total <= 100 else 5 if total <= 150 else 6 if total <= 200 else 7 if total <= 300 else 8 if total <= 400 else 9 if total <= 500 else max(10, total // 50)
            stall = np.zeros(cells.shape + (4,), np.uint8)
            stall[..., 0] = cells
            rng = np.random.default_rng(li * 7919 + int(lat * 1e5))
            target = None
            if len(big):
                j = big[np.argmax(foot_area[big])]; target = foot_c[j]
            rr, ii = np.nonzero(cells)
            sx = ox + (ii + 0.5) * pitch * eu[0] + ((rr // 2) * MODULE + np.where(rr % 2 == 0, DEPTH / 2, DEPTH + AISLE + DEPTH / 2)) * ev[0]
            sy = oy + (ii + 0.5) * pitch * eu[1] + ((rr // 2) * MODULE + np.where(rr % 2 == 0, DEPTH / 2, DEPTH + AISLE + DEPTH / 2)) * ev[1]
            dist = np.hypot(sx - target[0], sy - target[1]) if target is not None else np.full(len(rr), 200.0)
            if target is not None and dist.min() < 80:
                order = np.argsort(dist); placed = 0
                for o in order:
                    r_, i_ = rr[o], ii[o]
                    if placed >= nada: break
                    if stall[r_, i_, 0] != 1: continue
                    # Stall i_ accessible, i_+1 its access aisle (or i_-1), both in this row.
                    for side in (1, -1):
                        j_ = i_ + side
                        if 0 <= j_ < cells.shape[1] and stall[r_, j_, 0] == 1:
                            stall[r_, i_, 0] = 2; stall[r_, j_, 0] = 3; placed += 1; break
            # Wear and oil.
            fresh = float(np.mean(A[r0 + ry0:r0 + ry1, c0 + rx0:c0 + rx1][grown.astype(bool)] == 7))
            age = float(np.clip(1.0 - fresh + 0.25 * (rng.random() - 0.5), 0.0, 1.0))
            wear = np.clip(age * 0.7 + 0.35 * rng.random(cells.shape) - 0.1, 0, 1)
            oil = np.zeros(cells.shape, np.float32)
            oil[rr, ii] = np.clip(0.25 + 0.5 * rng.random(len(rr)) + 0.4 * np.exp(-dist / 50.0) - 0.3 * (1 - age), 0, 1)
            stall[..., 1] = (wear * 255).astype(np.uint8); stall[..., 2] = (oil * 255).astype(np.uint8)
            stall[..., 3] = (rng.random(cells.shape) * 255).astype(np.uint8)
            yellow = 1 if rng.random() < 0.22 else 0
            hairpin = 1 if rng.random() < 0.15 else 0
            log(f"lot {li} at {lat:.6f},{lon:.6f} n{int(cells.sum())}: th0 {math.degrees(th0):.1f} banding {conc:.2f} axis ratio {axis_ratio:.2f} eu {math.degrees(math.atan2(eu[1], eu[0])):.1f} pitch peak {s0:.2f} -> {pitch:.2f}")
            lots.append({"lat": round(lat, 7), "lon": round(lon, 7), "eu": [round(float(eu[0]), 5), round(float(eu[1]), 5)], "ev": [round(float(ev[0]), 5), round(float(ev[1]), 5)],
                         "pitch": round(pitch, 3), "measured": bool(measured), "peak": round(max(s0, s1), 2), "peaks": [round(s0, 2), round(s1, 2)], "banding": round(conc, 3), "axis_ratio": round(axis_ratio, 2), "corr": round(score_c, 3),
                         "nA": int(cells.shape[1]), "nR": int(cells.shape[0]), "stalls": total, "ada": int((stall[..., 0] == 2).sum()),
                         "area": round(area), "age": round(age, 2), "yellow": yellow, "hairpin": hairpin, "photo": L is not None})
            atlas_cells.append(stall)
            if a.debug: dbg.append((li, img if L is not None else None, m6, Aff7, lots[-1], stall, (ox, oy), eu, ev, pitch, R0, C0, [g for g in foot if g.intersects(win7)]))
        return cands if only_candidates else (lots, atlas_cells, dbg)
    lidar = Lidar(os.path.join(a.data, "work"), a.lib)
    if a.at: windows = [(r0, r1, c0, c1, None)]
    else:
        cands = process_window(r0, r1, c0, c1, only_candidates=True)
        log(f"{len(cands)} candidate lots, {time.time() - t0:.0f} s")
        # Tiles of TILE level-5 pixels (about 1.2 km) with a MARGIN about each (a lot reaching past its tile's core is
        # still whole), only where a candidate's centre lies; the lidar is read per tile.
        TILE, MARGIN = 500, 100
        keep = sorted({((y0 + y1) // 2 // TILE, (x0 + x1) // 2 // TILE) for y0, y1, x0, x1 in cands})
        windows = [(max(0, ty * TILE - MARGIN), min(H, (ty + 1) * TILE + MARGIN), max(0, tx * TILE - MARGIN), min(W, (tx + 1) * TILE + MARGIN), (ty * TILE, (ty + 1) * TILE, tx * TILE, (tx + 1) * TILE)) for ty, tx in keep]
        log(f"{len(windows)} tiles")
    lots, atlas_cells, dbg = [], [], []
    for wi, (y0, y1, x0, x1, core) in enumerate(windows):
        solid = lidar.solid(world, K5, y0, y1, x0, x1)
        l_, c_, d_ = process_window(y0, y1, x0, x1, solid, core=core)
        lots += l_; atlas_cells += c_; dbg += d_
        if wi % 25 == 0: log(f"  window {wi}/{len(windows)}: {len(lots)} lots, {time.time() - t0:.0f} s, lidar {lidar.stats()}")
    log(f"{len(lots)} lots, {sum(l['stalls'] for l in lots)} stalls, measured pitch on {sum(l['measured'] for l in lots)}, {time.time() - t0:.0f} s")
    if a.debug: debug_sheets(a.debug, dbg, world, px5)
    if a.dry: return
    # Atlas: shelf packing into 1024 wide.
    AW = 1024; x = y = shelf = 0; places = []
    for c in atlas_cells:
        h, w = c.shape[:2]
        if w > AW: raise SystemExit("lot wider than the atlas")
        if x + w > AW: x = 0; y += shelf; shelf = 0
        places.append((x, y)); x += w; shelf = max(shelf, h)
    AH = y + shelf
    atlas = np.zeros((max(AH, 1), AW, 4), np.uint8)
    for (x, y), c, l in zip(places, atlas_cells, lots):
        atlas[y:y + c.shape[0], x:x + c.shape[1]] = c; l["at"] = [x, y]
    from PIL import Image
    buf = io.BytesIO(); Image.fromarray(atlas, "RGBA").save(buf, "PNG", optimize=True); png = buf.getvalue()
    meta = {"format": 1, "kind": "parking", "generated": time.strftime("%Y-%m-%d"), "bounds": b,
            "about": "Parking lots and painted stalls (bake/world_parking.py). Each lot: origin lat/lon of stall cell (0,0)'s back corner; eu the row direction, ev across (unit, east/north); pitch m; depth "
                     f"{DEPTH} m, aisle {AISLE} m: row r lies in module r // 2, row 2m at v in [m M, m M + depth), row 2m+1 at [m M + depth + aisle, (m + 1) M), M = {MODULE} m; at = atlas texel of cell (0, 0); atlas RGBA8: R type 0 none 1 standard 2 accessible 3 access aisle, G wear, B oil, A random.",
            "depth": DEPTH, "aisle": AISLE, "module": MODULE, "atlas_size": [AW, max(AH, 1)],
            "sources": "the ground material map " + mp["index"] + " (NAIP, NLCD, 3DEP, USA Structures, FAA, TIGER: public domain), TIGER roads/streets, USA Structures, FAA airport pavement, NAIP 0.6 m quarter-quads",
            "command": "python -I bake/world_parking.py " + " ".join(sys.argv[1:]), "lots": lots}
    sha = hashlib.sha256(png + json.dumps(lots, sort_keys=True).encode()).hexdigest()[:12]
    meta["atlas"] = f"parking-{sha}.png"
    open(os.path.join(OUT, f"parking-{sha}.png"), "wb").write(png)
    json.dump(meta, open(os.path.join(OUT, f"parking-{sha}.json"), "w"), separators=(",", ":"))
    json.dump({"file": f"parking-{sha}.json", "lots": len(lots), "stalls": sum(l["stalls"] for l in lots), "bytes": len(png)}, open(os.path.join(OUT, "parking.json"), "w"), indent=1)
    log(f"wrote parking-{sha}: atlas {AW} x {AH} ({len(png)} bytes)")

def debug_sheets(d, dbg, world, px5):
    """Each lot: the photograph (or mask) with the stall grid drawn over it."""
    import cv2
    os.makedirs(d, exist_ok=True)
    tiles = []
    for (li, img, m6, Aff7, lot, stall, (ox, oy), eu, ev, pitch, R0, C0, fps) in dbg:
        if img is not None:
            v = np.clip(np.power(np.clip(img[..., :3] / max(np.percentile(img[..., :3], 99), 1e-3), 0, 1), 1 / 2.2) * 255, 0, 255).astype(np.uint8)[..., ::-1].copy()
        else: v = np.repeat((m6 * 120).astype(np.uint8)[..., None], 3, -1)
        cnt, _ = cv2.findContours(m6.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(v, cnt, -1, (255, 200, 0), 1)
        inv = ~Aff7
        def to_px(x, y): c, r = inv * (x, y); return (int(round(c)), int(round(r)))
        for g in fps:
            for poly in getattr(g, "geoms", [g]):
                if hasattr(poly, "exterior"): cv2.polylines(v, [np.array([to_px(x, y) for x, y in poly.exterior.coords], np.int32)], True, (255, 0, 255), 1)
        for r in range(stall.shape[0]):
            m_ = r // 2; v0 = m_ * MODULE + (0 if r % 2 == 0 else DEPTH + AISLE)
            for i in range(stall.shape[1]):
                t = stall[r, i, 0]
                if not t: continue
                corners = [(i * pitch, v0), ((i + 1) * pitch, v0), ((i + 1) * pitch, v0 + DEPTH), (i * pitch, v0 + DEPTH)]
                pts = np.array([to_px(ox + cu * eu[0] + cv * ev[0], oy + cu * eu[1] + cv * ev[1]) for cu, cv in corners], np.int32)
                col = (255, 255, 255) if t == 1 else (255, 80, 0) if t == 2 else (0, 200, 255)
                cv2.polylines(v, [pts], True, col, 1)
        s = 2
        v = cv2.resize(v, (v.shape[1] * s, v.shape[0] * s), interpolation=cv2.INTER_NEAREST)
        txt = f"{li} p{lot['pitch']} pk{lot['peaks']} c{lot['corr']} n{lot['stalls']}"
        cv2.putText(v, txt, (4, 14), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 1)
        cv2.imwrite(os.path.join(d, f"lot-{li:05d}.jpg"), v, [cv2.IMWRITE_JPEG_QUALITY, 85])

if __name__ == "__main__":
    main()
