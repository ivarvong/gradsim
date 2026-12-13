#!/usr/bin/env python3
"""world_apron.py: what the 0.6 m photograph says about the airport's pavement, for world/airport-pavement.js.

The FAA airport-mapping polygons (bake/airport.py) say where pavement is and what it is for (runway, taxiway, apron),
not what it is made of, where it was patched, or where the stands are. The NAIP 2024 4-band quarter-quad over the
field shows all three at 0.6 m:
  - SURFACE. Portland-cement concrete is light (NAIP DN ~150-190 here), asphalt dark (~70-120). Per 1 m texel: the
    pavement's luminance after paint, aircraft and their shadows are taken out, as a median over 7 m; the split
    is the histogram's trough between its two strongest modes (DN 201 here: aged asphalt 186, concrete 207; Otsu's
    1979 split cut the asphalt mode at 183, because July asphalt is light), printed in the JSON. The renderer
    decides per SLAB (the class at the slab's centre), so the asphalt / concrete line runs along joints, as it does.
  - TONE. The same cleaned luminance, median over 2.5 m, over its 31 m median: replaced slabs, patched and resealed
    areas, the dark wheel and oil lanes the aircraft wear in. 128 = the neighbourhood's mean, 1/64 per step (a ratio
    of 0.5 .. 1.5 survives). Where something was parked when the photograph was taken there is no evidence: 128.
  - SLAB GRID. Per FAA polygon with >= 1200 m2 of concrete: the joints are a periodic dark pattern. The high-passed,
    edge-apodised luminance's 2D spectrum gives the strongest period in 4.5-9.5 m and its direction (accepted when the
    peak is >= 15x the band's median), refined by a direct transform on the pixels (+-0.6 deg, +-0.2 m), the period
    across from a 1D search at right angles, and each joint's offset from the transform's phase.
  - STANDS. White airframes on non-runway pavement (>= 1.3x the 31 m median, or +28 DN and over 222, low saturation),
    closed over 2.5 m so wings and fuselage are one, not touching a building footprint: a gate when within 90 m of a
    terminal footprint and over 45 m2 (heading: towards the terminal, nose-in), else a parked aircraft.
  - PAINT. Yellow lines on the aprons (lead-in lines to the stands and the apron taxilanes): yellowness (R + G - 2B
    over brightness, bake/airport.py) above the pavement's own, skeletonised at 0.5 m, traced, smoothed and simplified
    (Douglas and Peucker 1973), kept where longer than 12 m and not a taxiway centreline the airport part already
    paints (within 2.5 m of one for most of its length). Their ends are the stands' stop positions.
What is REMOVED as not-pavement evidence (aircraft, vehicles, their shadows): pixels brighter than 1.45x or darker
than 0.6x the 31 m median, or saturated colour, grown by 3 m. CHOSEN thresholds from the terminal apron (the white
regional jets at the gates, their shadows to the north-west at 11:00 local).

Output (web/lab/hero/world/baked/): apron-naip-<sha12>.png, RGB on the pavement map's own 1 m grid (row 0 = the
grid's first z, i.e. its north edge; texel (i, j) centred at x0 + i, z0 + j: the airport.pavements field of the
runtime objects, given here as --grid), r concrete 0..255 (smoothstep across the valley), g tone, b evidence 0..255
(how much of the 2.5 m window was clean pavement); apron-naip.json beside it names the file, the grid, the threshold
and the lines ([[x, z], ...] in W).

Sources: USDA NAIP 2024 (public domain), FAA Airport Mapping (public use). Usage:
  python -I bake/world_apron.py <gradsim-data dir> <web/world dir> <out dir> [--grid x0,z0,w,h] [--debug dir]
"""
import hashlib, json, math, os, sys
import numpy as np

LAT0, LON0 = 41.06695305, -73.70756611
A, FL = 6378137.0, 1 / 298.257223563
E2 = FL * (2 - FL)
_s = math.sin(math.radians(LAT0)); _w = math.sqrt(1 - E2 * _s * _s)
M_NORTH = A * (1 - E2) / _w ** 3 * math.pi / 180
M_EAST = A / _w * math.cos(math.radians(LAT0)) * math.pi / 180
RES = 0.5


def smoothstep(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def valley(v, lo=120, hi=250):
    """The least-populated luminance between the two strongest modes of v's histogram (2 DN bins, smoothed over 6).
    Aged asphalt in a July photograph is light (this field's runway: median DN 189), so the split is not Otsu's
    (which cut the asphalt mode in two at 183): it is the trough above it, under the concrete's mode (~207)."""
    from scipy.ndimage import gaussian_filter1d
    h, e = np.histogram(v, bins=np.arange(lo, hi + 2, 2)); c = (e[:-1] + e[1:]) / 2
    hs = gaussian_filter1d(h.astype(float), 1.5)
    pk = [k for k in range(1, len(hs) - 1) if hs[k] >= hs[k - 1] and hs[k] >= hs[k + 1]]
    pk = sorted(sorted(pk, key=lambda k: -hs[k])[:2])
    if len(pk) < 2: return float(np.percentile(v, 75)), h, c
    k = pk[0] + int(np.argmin(hs[pk[0]:pk[1] + 1]))
    return float(c[k]), h, c


def otsu(v, bins=256):
    h, e = np.histogram(v, bins=bins)
    c = (e[:-1] + e[1:]) / 2
    w0 = np.cumsum(h); w1 = w0[-1] - w0
    m0 = np.cumsum(h * c) / np.maximum(w0, 1); m1 = (np.sum(h * c) - np.cumsum(h * c)) / np.maximum(w1, 1)
    k = int(np.argmax(w0 * w1 * (m0 - m1) ** 2))
    return float(c[k]), h, c


def masked_filter(img, mask, size, q=50):
    """Median of img over `mask` only in a window of `size` cells: off-mask cells take the nearest on-mask value
    first. Windows over 9 cells are taken on a coarser grid (block means of the masked values) and interpolated back."""
    from scipy.ndimage import distance_transform_edt, median_filter, zoom
    k = max(1, size // 7)
    if k > 1:
        H, W = img.shape; h, w = H // k, W // k
        m = mask[:h * k, :w * k].reshape(h, k, w, k)
        s = np.where(mask, img, 0)[:h * k, :w * k].reshape(h, k, w, k).sum((1, 3)); n = m.sum((1, 3))
        small = masked_filter(s / np.maximum(n, 1), n > 0, max(3, round(size / k)) | 1, q)
        big = zoom(small, (H / h, W / w), order=1)
        return big[:H, :W]
    if not mask.any(): return np.zeros_like(img)
    idx = distance_transform_edt(~mask, return_distances=False, return_indices=True)
    return median_filter(img[tuple(idx)], size=size)


def main(data, world, out, grid, debug):
    import rasterio
    from rasterio.warp import reproject, Resampling
    from affine import Affine
    from PIL import Image
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from airport import trace, douglas_peucker, smooth as smooth_line
    manifest = json.load(open(os.path.join(world, "world.json")))
    prod = json.load(open(os.path.join(world, manifest["airport_surfaces"]["file"])))
    o, q = prod["origin"], prod["unit_deg"]
    assert abs(o["lat"] - LAT0) < 1e-9 and abs(o["lon"] - LON0) < 1e-9
    x0, z0, gw, gh = grid
    # The working grid: 0.5 m, covering the 1 m texels' footprints (texel i spans x0 + i - 0.5 .. + 0.5).
    W, H = gw * 2, gh * 2
    ex0, ez0 = x0 - 0.5, z0 - 0.5
    lon_w, lat_n = LON0 + ex0 / M_EAST, LAT0 - ez0 / M_NORTH
    dst_tr = Affine(RES / M_EAST, 0, lon_w, 0, -RES / M_NORTH, lat_n)
    xz = lambda dlon, dlat: ((dlon * q) * M_EAST, -(dlat * q) * M_NORTH)

    # ---- pavement masks ----
    from skimage.draw import polygon as fill
    def raster(polys):
        m = np.zeros((H, W), bool)
        for rings in polys:
            part = np.zeros((H, W), bool)
            for ring in rings:
                P = np.array([xz(ring[k], ring[k + 1]) for k in range(0, len(ring), 2)])
                rr, cc = fill((P[:, 1] - ez0) / RES - 0.5, (P[:, 0] - ex0) / RES - 0.5, (H, W))
                part[rr, cc] ^= True
            m |= part
        return m
    pave = raster([p["rings"] for p in prod["pavements"]])
    apron = raster([p["rings"] for p in prod["pavements"] if p["kind"] == "apron"])
    print("pavement", pave.mean(), "apron", apron.mean(), file=sys.stderr)

    # ---- the photograph on the grid ----
    items = json.load(open(os.path.join(data, "naip", "items.json")))["items"]
    img = np.zeros((4, H, W), np.float32); have = np.zeros((H, W), bool); used = []
    for it in sorted(items, key=lambda i: (i["rank"], i["id"])):
        tif = os.path.join(data, "naip", it["id"] + ".tif")
        if not os.path.exists(tif): continue
        b = it["bbox"]
        if b[2] < lon_w or b[0] > lon_w + W * RES / M_EAST or b[3] < lat_n - H * RES / M_NORTH or b[1] > lat_n: continue
        with rasterio.open(tif) as s:
            dst = np.zeros((4, H, W), np.float32)
            reproject(rasterio.band(s, [1, 2, 3, 4]), dst, dst_transform=dst_tr, dst_crs="EPSG:4269", resampling=Resampling.bilinear, dst_nodata=0)
        ok = (dst.max(0) > 0) & ~have
        img[:, ok] = dst[:, ok]; have |= ok
        used.append({"id": it["id"], "date": it["date"], "sha256": it.get("sha256")})
    print("photo cover over pavement", (have & pave).sum() / max(1, pave.sum()), used, file=sys.stderr)
    R, G, B, N = img
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat_ = (np.max(img[:3], 0) - np.min(img[:3], 0)) / np.maximum(np.max(img[:3], 0), 1)
    yel = (R + G - 2 * B) / (R + G + B + 30)

    # ---- clean pavement evidence ----
    from scipy.ndimage import binary_dilation, median_filter, gaussian_filter
    on = pave & have
    M31 = masked_filter(lum, on, int(31 / RES) | 1)
    Y31 = masked_filter(yel, on, int(31 / RES) | 1)
    bad = on & ((lum > 1.45 * M31) | (lum < 0.6 * M31) | ((sat_ > 0.35) & (yel < Y31 + 0.12)))
    bad = binary_dilation(bad, iterations=int(3 / RES))
    # Paint is pavement, but not the pavement's tone: thin bright/yellow lines out of the tone (kept for the lines).
    paintY = on & (yel > Y31 + 0.06) & (lum > 0.8 * M31)
    paintW = on & (lum > 1.18 * M31) & (sat_ < 0.18) & ~bad
    clean = on & ~bad & ~binary_dilation(paintY | paintW, iterations=1)
    print("clean share", clean.sum() / max(1, on.sum()), file=sys.stderr)

    # Surface: the cleaned luminance's 7 m median, split at the histogram's valley.
    L7 = masked_filter(np.where(clean, lum, 0), clean, int(7 / RES) | 1)
    T, hist, centres = valley(L7[clean])
    conc = smoothstep(L7, T - 10, T + 10)
    # Tone: 2.5 m median over 31 m median (of clean pavement).
    L2 = masked_filter(np.where(clean, lum, 0), clean, int(2.5 / RES) | 1)
    Mc = masked_filter(np.where(clean, lum, 0), clean, int(31 / RES) | 1)
    tone = np.where(clean, L2 / np.maximum(Mc, 1), 1.0)
    from scipy.ndimage import uniform_filter
    evid = uniform_filter(clean.astype(np.float32), int(2.5 / RES))
    tone = 1 + (tone - 1) * smoothstep(evid, 0.3, 0.8)
    for kind in ("runway", "taxiway", "apron"):
        km = raster([p["rings"] for p in prod["pavements"] if p["kind"] == kind]) & clean
        print("kind", kind, "L7 p10/50/90", np.percentile(L7[km], [10, 50, 90]).round(1), file=sys.stderr)
    print("threshold", T, "concrete share of pavement", (conc[on] > 0.5).mean(), "tone p5/p50/p95", np.percentile(tone[on], [5, 50, 95]), file=sys.stderr)

    # ---- the slab grid of each concrete polygon (joints are dark lines in the photograph: their period and phase) ----
    from scipy.ndimage import gaussian_filter
    slabs = []
    concM = (conc > 0.5) & clean
    for pi, p in enumerate(prod["pavements"]):
        if p["kind"] == "runway": continue
        m = raster([p["rings"]]) & concM
        if m.sum() * RES * RES < 1200: continue
        rr, cc = np.nonzero(m); r0, r1, c0, c1 = rr.min(), rr.max() + 1, cc.min(), cc.max() + 1
        Lw = lum[r0:r1, c0:c1]; mw = m[r0:r1, c0:c1].astype(np.float32)
        num = gaussian_filter(Lw * mw, 2 / RES); den = gaussian_filter(mw, 2 / RES)
        # Apodised: the weight falls smoothly to 0 over 3 m inside the mask's edge, so the polygon's own outline (a
        # long straight edge is a streak across the spectrum) does not outshine the joints.
        from scipy.ndimage import binary_erosion
        taper = gaussian_filter(binary_erosion(mw > 0, iterations=int(1.5 / RES)).astype(np.float32), 1.5 / RES) * mw
        hp = np.clip((Lw - num / np.maximum(den, 1e-3)), -25, 25) * taper
        Hh, Ww = hp.shape
        NF = 4096 if max(Hh, Ww) <= 4096 else 8192
        F = np.abs(np.fft.rfft2(hp * np.outer(np.hanning(Hh), np.hanning(Ww)), (NF, NF))) ** 2
        fz = np.fft.fftfreq(NF, RES)[:, None]; fx = np.fft.rfftfreq(NF, RES)[None, :]
        fr = np.hypot(fx, fz); band = (fr > 1 / 9.5) & (fr < 1 / 4.5)
        P = np.where(band, F, 0); k = np.unravel_index(np.argmax(P), P.shape)
        snr = float(P[k] / np.median(F[band]))
        if snr < 15: continue
        th0, p0 = math.atan2(fz[k[0], 0], fx[0, k[1]]), 1 / fr[k]
        # Refine on the pixels themselves (a direct transform about the peak), then the orthogonal period, then phases.
        sel = np.nonzero(taper > 0.05); step = max(1, len(sel[0]) // 60000)
        X = ex0 + (c0 + sel[1][::step] + 0.5) * RES; Z = ez0 + (r0 + sel[0][::step] + 0.5) * RES; V = hp[sel][::step]
        def dft(th, per):
            u = X * math.cos(th) + Z * math.sin(th)
            return np.sum(V * np.exp(-2j * np.pi * u / per))
        best = (0, th0, p0)
        for th in th0 + np.radians(np.arange(-0.6, 0.61, 0.05)):
            for per in p0 + np.arange(-0.2, 0.201, 0.01):
                a = abs(dft(th, per))
                if a > best[0]: best = (a, th, per)
        _, th, pu = best
        thv = th + math.pi / 2
        cand = [(abs(dft(thv, per)), per) for per in np.arange(4.5, 9.5, 0.01)]
        amps = np.array([c[0] for c in cand]); kk = int(np.argmax(amps))
        pv = cand[kk][1] if amps[kk] > 4 * np.median(amps) else pu
        cu, cv = dft(th, pu), dft(thv, pv)
        # A dark joint at u_j: the transform's phase is pi - 2 pi u_j / p.
        phu = (pu * (math.pi - np.angle(cu)) / (2 * math.pi)) % pu
        phv = (pv * (math.pi - np.angle(cv)) / (2 * math.pi)) % pv
        slabs.append({"polygon": pi, "kind": p["kind"], "name": p.get("name", ""), "angle_deg": round(math.degrees(th) % 180, 3), "along_m": round(pu, 3), "across_m": round(pv, 3),
                      "phase_m": [round(phu, 3), round(phv, 3)], "snr": round(snr, 1), "area_m2": round(float(m.sum() * RES * RES))})
    print("slab grids", len(slabs), [(s["polygon"], s["angle_deg"], s["along_m"], s["across_m"], s["snr"]) for s in slabs], file=sys.stderr)

    # ---- where aircraft stood (the photograph's white airframes on the pavement): the stands ----
    from scipy.ndimage import label, binary_opening, find_objects
    white = on & ~raster([p["rings"] for p in prod["pavements"] if p["kind"] == "runway"]) & ((lum > 1.3 * M31) | ((lum > M31 + 28) & (lum > 222))) & (sat_ < 0.22)
    white = binary_opening(white, iterations=1)
    # An airframe reads as several blobs (fuselage, wings, tail): closed over 2.5 m they are one. Not beside a building
    # (white roofs and walls the pavement polygons overlap).
    from scipy.ndimage import binary_closing
    white = binary_closing(white, iterations=int(2.5 / RES))
    bld = binary_dilation(raster([b["rings"] for b in prod["buildings"]]), iterations=int(4 / RES))
    lab, nl = label(white)
    lab[np.isin(lab, np.unique(lab[bld & (lab > 0)]))] = 0
    terminals = [b for b in prod["buildings"] if "TERMINAL" in (b.get("name") or "").upper()]
    tpts = np.concatenate([np.array([xz(r[k], r[k + 1]) for k in range(0, len(r), 2)]) for b in terminals for r in b["rings"]]) if terminals else np.zeros((0, 2))
    tsegs = [] if not terminals else [(np.array(xz(r[k], r[k + 1])), np.array(xz(r[(k + 2) % len(r)], r[(k + 3) % len(r)]))) for b in terminals for r in b["rings"] for k in range(0, len(r), 2)]
    def nearest_terminal(P):
        best = (np.inf, None)
        for a, b in tsegs:
            ab = b - a; t = np.clip((P - a) @ ab / max(ab @ ab, 1e-9), 0, 1); Q = a + t * ab; d = np.hypot(*(P - Q))
            if d < best[0]: best = (d, Q)
        return best
    stands = []
    for k, sl in enumerate(find_objects(lab), 1):
        if sl is None: continue
        mm = lab[sl] == k; area = mm.sum() * RES * RES
        if area < 8 or area > 1200: continue
        r_, c_ = np.nonzero(mm)
        P = np.array([ex0 + (sl[1].start + c_.mean() + 0.5) * RES, ez0 + (sl[0].start + r_.mean() + 0.5) * RES])
        ext = max(sl[0].stop - sl[0].start, sl[1].stop - sl[1].start) * RES
        if ext < 5: continue
        s = {"x": round(float(P[0]), 2), "z": round(float(P[1]), 2), "area_m2": round(float(area), 1), "extent_m": round(float(ext), 1)}
        d, Q = nearest_terminal(P)
        if d < 90 and area > 45:
            h = (Q - P) / max(d, 1e-6)
            s.update({"kind": "gate", "heading": [round(float(h[0]), 4), round(float(h[1]), 4)], "to_terminal_m": round(float(d), 1)})
        else:
            s["kind"] = "parked"
        stands.append(s)
    print("stands", len(stands), sum(1 for s in stands if s["kind"] == "gate"), file=sys.stderr)

    # ---- yellow lines on aprons ----
    from skimage.morphology import skeletonize, remove_small_objects
    yl = apron & paintY & ~bad
    yl = binary_dilation(yl, iterations=1)
    yl = remove_small_objects(yl, 30)
    sk = skeletonize(yl)
    lines = []
    centre = []
    for c in prod["centrelines"]:
        pts = c["points"]; centre.append(np.array([xz(pts[k], pts[k + 1]) for k in range(0, len(pts), 2)]))
    def near_centre(P):
        if not centre: return np.zeros(len(P), bool)
        d = np.full(len(P), np.inf)
        for C in centre:
            for a, b in zip(C[:-1], C[1:]):
                ab = b - a; L2_ = max(ab @ ab, 1e-9)
                t = np.clip(((P - a) @ ab) / L2_, 0, 1)
                d = np.minimum(d, np.hypot(*(P - (a + t[:, None] * ab)).T))
        return d < 2.5
    for path in trace(sk):
        P = np.array([(ex0 + (c + 0.5) * RES, ez0 + (r + 0.5) * RES) for r, c in path])
        if len(P) < 4: continue
        L = np.hypot(*np.diff(P, axis=0).T).sum()
        if L < 12: continue
        if near_centre(P).mean() > 0.5: continue
        S = douglas_peucker(smooth_line(P, 1.0), 0.15)
        lines.append([[round(float(a), 2), round(float(b), 2)] for a, b in S])
    print("lines", len(lines), "total m", sum(np.hypot(*np.diff(np.array(l), axis=0).T).sum() for l in lines), file=sys.stderr)

    # ---- to the 1 m grid ----
    def down(a): return a.reshape(gh, 2, gw, 2).mean((1, 3))
    rgb = np.stack([np.clip(down(conc) * 255, 0, 255), np.clip(128 + (down(tone) - 1) * 128, 0, 255), np.clip(down(evid) * 255, 0, 255)], -1)
    rgb[~down(on.astype(np.float32)).astype(bool)] = [0, 128, 0]
    png = Image.fromarray(np.round(rgb).astype(np.uint8), "RGB")
    import io
    bio = io.BytesIO(); png.save(bio, "PNG", optimize=True); raw = bio.getvalue()
    sha = hashlib.sha256(raw).hexdigest()
    name = f"apron-naip-{sha[:12]}.png"
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.startswith("apron-naip-") and f.endswith(".png") and f != name: os.remove(os.path.join(out, f))
    open(os.path.join(out, name), "wb").write(raw)
    meta = {"file": name, "sha256": sha, "bytes": len(raw), "grid": {"x0": x0, "z0": z0, "texel": 1, "w": gw, "h": gh},
            "encoding": "r concrete 0..255 (NAIP luminance 7 m median across the Otsu valley +-10 DN); g tone 128 + 128 (ratio - 1) of the 2.5 m to the 31 m median of clean pavement; b evidence 0..255; off pavement (0, 128, 0)",
            "threshold_dn": round(T, 1), "concrete_share": round(float((conc[on] > 0.5).mean()), 3),
            "slabs": slabs, "slabs_about": "per FAA pavement polygon (index into the product's pavements) with a concrete slab grid in the photograph: joint direction (degrees from +x toward +z), joint spacing along it and across it (m), and the offset of a joint from the W origin along each (m); snr = the spectral peak over the band's median",
            "stands": stands, "stands_about": "white airframes on the pavement in the photograph (2024-07-02): centre W x, z, white area, extent; kind gate (within 70 m of a terminal footprint: heading = unit (x, z) toward it, nose-in) or parked",
            "lines": lines, "lines_about": "yellow paint on aprons from the photograph (lead-in lines, taxilanes), W [x, z], not the taxiway centrelines",
            "sources": [{"product": "USDA NAIP 2024 0.6 m 4-band", "licence": "public domain", "quads": used},
                        {"product": "FAA Airport Mapping (bake/airport.py)", "licence": "public use", "file": manifest["airport_surfaces"]["file"]}],
            "command": "python -I bake/world_apron.py <gradsim-data> web/world web/lab/hero/world/baked --grid " + ",".join(map(str, grid))}
    json.dump(meta, open(os.path.join(out, "apron-naip.json"), "w"), indent=1)
    print(name, len(raw), file=sys.stderr)
    if debug:
        os.makedirs(debug, exist_ok=True)
        rgbi = np.clip(np.moveaxis(img[:3], 0, -1), 0, 255).astype(np.uint8)
        Image.fromarray(rgbi).save(os.path.join(debug, "photo.jpg"), quality=85)
        Image.fromarray((np.stack([conc * 255, np.clip(128 + (tone - 1) * 255, 0, 255), clean * 255], -1)).astype(np.uint8)).save(os.path.join(debug, "maps.jpg"), quality=85)
        ov = rgbi.copy(); ov[sk] = [255, 0, 255]
        Image.fromarray(ov).save(os.path.join(debug, "yellow.jpg"), quality=85)
        print("hist", list(zip(np.round(centres).tolist(), hist.tolist())), file=sys.stderr)


if __name__ == "__main__":
    a = sys.argv[1:]
    grid = (-907, -1200, 1620, 2128); debug = None
    if "--grid" in a: i = a.index("--grid"); grid = tuple(int(v) for v in a[i + 1].split(",")); del a[i:i + 2]
    if "--debug" in a: i = a.index("--debug"); debug = a[i + 1]; del a[i:i + 2]
    main(a[0], a[1], a[2], grid, debug)
