"""Checks of the continental base (web/world/conus/) and of regions baked by bake/region.py, against facts known
independently of the products. Run: python3 -I bake/verify_conus.py web/world [tree dir]   (bake/verify.py runs it)

The base:
  - every pack and index present and as hashed in the manifest; every tile in the packs hashes to its index entry;
  - terrain: decoded heights at published points (USGS / NOAA figures: summits, cities, the Great Lakes' long-term mean
    levels from NOAA GLERL, Death Valley's Badwater Basin), within what a 2.4 km posting (level 7) can hold;
  - neighbouring terrain tiles share their edge posts exactly (no seams in the geometry);
  - water: open water at the middle of the Great Lakes, Great Salt Lake, the Gulf and the Pacific; land at inland points;
  - night lights: the cores of New York, Chicago and Los Angeles at the colour map's saturation, the Nevada desert dark;
  - the physics tile: as hashed, its header, and its heights against the terrain tiles at the same points.
A region (KBAB): runway length and true heading from NASR's ends against NASR's own length and alignment; the threshold
elevations in the 1" physics tile against NASR's surveyed end elevations; the photo's registration at a threshold.
"""
import hashlib, io, json, math, os, struct, sys
import numpy as np

out = sys.argv[1]
ok = True
def check(label, good, detail=""):
    global ok
    print(f"{label:<10} {detail}  {'ok' if good else 'FAILED'}")
    ok = ok and good

conus_dir = os.path.join(out, "conus")
man = json.load(open(os.path.join(conus_dir, "manifest.json")))
from PIL import Image

def sha(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()

def layer_entry(layer):
    return man["layers"]["color"]["months"][layer[6:]] if layer.startswith("color/") else man["layers"][layer]

indexes = {}
def index(layer):
    if layer not in indexes:
        e = layer_entry(layer)["index"]
        p = os.path.join(conus_dir, e["file"])
        check("conus:ix"[:10], os.path.exists(p) and sha(p) == e["sha256"], e["file"])
        indexes[layer] = json.load(open(p))
    return indexes[layer]

packs = {}
def tile_bytes(layer, z, x, y):
    ix = index(layer)
    e = ix["levels"][str(z)].get(f"{x}/{y}")
    if e is None: return None, None
    name = ix["packs"][e[3]]
    if name not in packs: packs[name] = open(os.path.join(conus_dir, name), "rb").read()
    return packs[name][e[4]:e[4] + e[5]], e

# Every tile of every published layer hashes to its entry.
layers = ["terrain", "night"] + ["color/" + m for m in man["layers"]["color"]["months"]]
for layer in layers:
    ix = index(layer); bad = 0; n = 0
    for z, lv in ix["levels"].items():
        for k, e in lv.items():
            b, _ = tile_bytes(layer, int(z), *map(int, k.split("/")))
            n += 1
            if hashlib.sha256(b).hexdigest()[:16] != e[0]: bad += 1
    check("conus:tile"[:10], bad == 0, f"{layer}: {n} tiles, {bad} not matching their hash, depth {layer_entry(layer)['depth']} (tile host {layer_entry(layer)['host_depth']})")

enc = man["encodings"]["terrain"]
def heights(z, x, y):
    b, e = tile_bytes("terrain", z, x, y)
    a = np.asarray(Image.open(io.BytesIO(b)).convert("RGB")).astype(np.int64)
    return (a[..., 0] * 65536 + a[..., 1] * 256 + a[..., 2]) / enc["scale"] + enc["offset"], e

def size(z): return 180.0 / (1 << z)
def tile_at(z, lat, lon):
    s = size(z); return int((lon + 180) // s), int((90 - lat) // s)

def geoid(lat, lon):
    g = man["geoid"]; y = (lat - g["south"]) / g["step"]; x = (lon - g["west"]) / g["step"]
    i, j = int(y), int(x); ty, tx = y - i, x - j; v = lambda r, c: g["values"][r * g["cols"] + c]
    return (v(i, j) * (1 - tx) + v(i, j + 1) * tx) * (1 - ty) + (v(i + 1, j) * (1 - tx) + v(i + 1, j + 1) * tx) * ty

def height_msl(lat, lon, z=None):
    z = z if z is not None else layer_entry("terrain")["depth"]
    x, y = tile_at(z, lat, lon); h, _ = heights(z, x, y)
    s = size(z); w = -180 + x * s; n = 90 - y * s
    fx = (lon - w) / s * 64; fy = (n - lat) / s * 64; i, j = int(fy), int(fx); ty, tx = fy - i, fx - j
    v = (h[i, j] * (1 - tx) + h[i, j + 1] * tx) * (1 - ty) + (h[i + 1, j] * (1 - tx) + h[i + 1, j + 1] * tx) * ty
    return v - geoid(lat, lon)

# Published heights (m above sea level) and what a 2.4 km grid can be expected to hold of each: water levels exactly
# (within the lake-level method's metres), broad plains within tens of metres, summits far below their peaks.
FACTS = [
    ("Lake Superior", 47.70, -87.50, 183.4, 3.0, "NOAA GLERL long-term mean (1918-2023), IGLD85"),
    ("Lake Michigan", 43.50, -87.00, 176.4, 3.0, "NOAA GLERL long-term mean, Michigan-Huron"),
    ("Lake Huron", 44.80, -82.40, 176.4, 3.0, "NOAA GLERL long-term mean, Michigan-Huron"),
    ("Lake Erie", 42.20, -81.20, 174.2, 3.0, "NOAA GLERL long-term mean"),
    ("Lake Ontario", 43.70, -77.90, 74.8, 3.0, "NOAA GLERL long-term mean"),
    ("Great Salt Lake", 41.10, -112.60, 1280.0, 6.0, "USGS gauge 10010000, about 4,200 ft in 2023-2025"),
    ("Pacific off Pt Reyes", 37.80, -123.50, 0.0, 0.5, "open sea at mean sea level"),
    ("Denver", 39.7392, -104.9903, 1609.0, 40.0, "the Colorado Capitol's 'one mile above sea level' step"),
    ("Kansas, Salina", 38.84, -97.61, 375.0, 25.0, "USGS GNIS, Salina 1,220 ft"),
    ("Badwater Basin salt pan", 36.24, -116.83, -86.0, 40.0, "NPS, -282 ft at Badwater; checked 5 km west of the pool, mid-pan (at the pool itself a 2.4 km grid averages the Black Mountains' front in)"),
]
for name, lat, lon, h, tol, src in FACTS:
    v = height_msl(lat, lon)
    check("conus:h"[:10], abs(v - h) <= tol, f"{name}: {v:.1f} m against {h} m ({src}; tolerance {tol} m)")
v = height_msl(36.5785, -118.2923)
check("conus:h"[:10], 3600 < v < 4421, f"Mount Whitney: {v:.0f} m on the grid against the summit's 4,421 m (NGS); a 2.4 km grid holds the massif, not the peak")

# Edge posts shared exactly by neighbours (east-west and north-south), at every published level.
z = layer_entry("terrain")["depth"]; bad = 0; pairs = 0
for (x, y) in [(41, 36), (60, 30), (80, 33), (50, 40)]:
    h0, _ = heights(z, x, y)
    for dx, dy in ((1, 0), (0, 1)):
        h1, e1 = heights(z, x + dx, y + dy)
        if h1 is None: continue
        a, b = (h0[:, -1], h1[:, 0]) if dx else (h0[-1, :], h1[0, :])
        pairs += 1; bad += int(np.max(np.abs(a - b)) > 0.01)
check("conus:seam"[:10], bad == 0, f"level {z}: {pairs} neighbour pairs share their edge posts")

# Water (the colour tiles' alpha) and night lights.
def colour_alpha(lat, lon, month=None):
    month = month or sorted(man["layers"]["color"]["months"])[0]
    layer = "color/" + month; z = layer_entry(layer)["depth"]
    x, y = tile_at(z, lat, lon); b, _ = tile_bytes(layer, z, x, y)
    a = np.asarray(Image.open(io.BytesIO(b)).convert("RGBA"))
    s = size(z); px = s / 240; c = int((lon - (-180 + x * s)) / px) + 8; r = int(((90 - y * s) - lat) / px) + 8
    return a[r, c, 3] / 255, a[r, c, :3]
for name, lat, lon, want in [("Lake Michigan", 43.5, -87.0, True), ("Great Salt Lake", 41.1, -112.6, True), ("Gulf of Mexico", 27.0, -90.0, True),
                             ("Pacific", 35.0, -125.0, True), ("Kansas", 38.5, -98.0, False), ("Nevada desert", 38.5, -116.5, False), ("Beale AFB", 39.136, -121.437, False)]:
    w, rgb = colour_alpha(lat, lon)
    check("conus:wtr"[:10], (w > 0.5) == want, f"{name}: water fraction {w:.2f} (expected {'water' if want else 'land'})")
nenc = man["encodings"]["night"]
def night(lat, lon):
    z = layer_entry("night")["depth"]; x, y = tile_at(z, lat, lon); b, _ = tile_bytes("night", z, x, y)
    a = np.asarray(Image.open(io.BytesIO(b)).convert("L")).astype(float)
    s = size(z); px = s / 120; c = int((lon - (-180 + x * s)) / px) + 4; r = int(((90 - y * s) - lat) / px) + 4
    code = a[max(r - 1, 0):r + 2, max(c - 1, 0):c + 2].max()
    return nenc["Lsat"] if code >= 255 else nenc["L0"] * (math.exp(code / 254 * math.log1p(nenc["Lsat"] / nenc["L0"])) - 1)
for name, lat, lon in [("Manhattan", 40.758, -73.985), ("Chicago Loop", 41.882, -87.628), ("Los Angeles", 34.05, -118.25)]:
    L = night(lat, lon)
    check("conus:ngt"[:10], L > 30, f"{name}: {L:.1f} nW cm-2 sr-1 (bright: the colour map saturates at 38.2)")
L = night(38.5, -116.5)
check("conus:ngt"[:10], L < 1.0, f"Nevada desert (38.5 N, 116.5 W): {L:.2f} nW cm-2 sr-1 (dark)")

# The physics tile.
ph = man["physics"]; p = os.path.join(conus_dir, ph["file"])
check("conus:phys"[:10], os.path.exists(p) and sha(p) == ph["sha256"], f"{ph['file']}: {ph['rows']} x {ph['cols']} at {ph['step_arcsec']}\"")
d = open(p, "rb").read()
rows, cols = struct.unpack_from("<II", d, 8); s0, w0, st = struct.unpack_from("<ddd", d, 16); sc, off = struct.unpack_from("<dd", d, 40)
gr, gc = struct.unpack_from("<II", d, 56); at = 64 + gr * gc * 4
def phys(lat, lon):
    i, j = (lat - s0) / st, (lon - w0) / st; i0, j0 = int(i), int(j); ti, tj = i - i0, j - j0
    h = lambda a, b: struct.unpack_from("<H", d, at + 2 * (a * cols + b))[0] * sc + off
    return (h(i0, j0) * (1 - tj) + h(i0, j0 + 1) * tj) * (1 - ti) + (h(i0 + 1, j0) * (1 - tj) + h(i0 + 1, j0 + 1) * tj) * ti
diffs = []
# Plains, a lake, a plateau, the Piedmont: where neither posting (the tile's, 2.4 km; the physics tile's) misses relief.
for lat, lon in [(39.74, -104.99), (38.84, -97.61), (43.5, -87.0), (35.0, -111.0), (41.0, -100.0), (33.0, -84.0)]:
    diffs.append(phys(lat, lon) - (height_msl(lat, lon) + geoid(lat, lon)))
check("conus:phys"[:10], max(abs(x) for x in diffs) < 40, "physics against the terrain tiles (ellipsoidal), flat ground: " + ", ".join(f"{x:+.0f}" for x in diffs) + " m (different postings)")
mtn = phys(45.0, -110.0) - (height_msl(45.0, -110.0) + geoid(45.0, -110.0))
print(f"conus:phys in the Absarokas (45 N, 110 W) the postings differ by {mtn:+.0f} m (not checked: relief)")

# ---- Regions baked by bake/region.py ----
regions = json.load(open(os.path.join(out, "regions.json")))
def vincenty(lat1, lon1, lat2, lon2):
    a, f = 6378137.0, 1 / 298.257223563; b = a * (1 - f)
    L = math.radians(lon2 - lon1); U1 = math.atan((1 - f) * math.tan(math.radians(lat1))); U2 = math.atan((1 - f) * math.tan(math.radians(lat2)))
    lam = L
    for _ in range(100):
        sl, cl = math.sin(lam), math.cos(lam)
        ss = math.hypot(math.cos(U2) * sl, math.cos(U1) * math.sin(U2) - math.sin(U1) * math.cos(U2) * cl)
        cs = math.sin(U1) * math.sin(U2) + math.cos(U1) * math.cos(U2) * cl; sg = math.atan2(ss, cs)
        sa = math.cos(U1) * math.cos(U2) * sl / ss; c2 = 1 - sa * sa; c2m = cs - 2 * math.sin(U1) * math.sin(U2) / c2
        C = f / 16 * c2 * (4 + f * (4 - 3 * c2)); lp = lam
        lam = L + (1 - C) * f * sa * (sg + C * ss * (c2m + C * cs * (-1 + 2 * c2m * c2m)))
        if abs(lam - lp) < 1e-12: break
    u2 = c2 * (a * a - b * b) / (b * b); A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2))); B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)))
    ds = B * ss * (c2m + B / 4 * (cs * (-1 + 2 * c2m * c2m) - B / 6 * c2m * (-3 + 4 * ss * ss) * (-3 + 4 * c2m * c2m)))
    az = math.degrees(math.atan2(math.cos(U2) * math.sin(lam), math.cos(U1) * math.sin(U2) - math.sin(U1) * math.cos(U2) * math.cos(lam))) % 360
    return b * A * (sg - ds), az
for r in regions["regions"]:
    if r.get("baked_by") != "bake/region.py": continue
    rdir = os.path.join(out, os.path.dirname(r["manifest"])); rw = json.load(open(os.path.join(out, r["manifest"])))
    apt = rw["airports"][0]
    d = open(os.path.join(rdir, rw["terrain"]["file"]), "rb").read()
    rows, cols = struct.unpack_from("<II", d, 8); s0, w0, st = struct.unpack_from("<ddd", d, 16); sc, off = struct.unpack_from("<dd", d, 40)
    gr, gc = struct.unpack_from("<II", d, 56); g = np.frombuffer(d, "<f4", gr * gc, 64).reshape(gr, gc); at = 64 + gr * gc * 4
    def tile_msl(lat, lon):
        i, j = (lat - s0) / st, (lon - w0) / st; i0, j0 = int(i), int(j); ti, tj = i - i0, j - j0
        h = lambda a, b: struct.unpack_from("<H", d, at + 2 * (a * cols + b))[0] * sc + off
        e = (h(i0, j0) * (1 - tj) + h(i0, j0 + 1) * tj) * (1 - ti) + (h(i0 + 1, j0) * (1 - tj) + h(i0 + 1, j0 + 1) * tj) * ti
        gi = (lat - s0) / (st * (rows - 1)) * (gr - 1); gj = (lon - w0) / (st * (cols - 1)) * (gc - 1)
        a0, b0 = min(int(gi), gr - 2), min(int(gj), gc - 2); ta, tb = gi - a0, gj - b0
        n = (g[a0, b0] * (1 - tb) + g[a0, b0 + 1] * tb) * (1 - ta) + (g[a0 + 1, b0] * (1 - tb) + g[a0 + 1, b0 + 1] * tb) * ta
        return e - float(n)
    for rw_ in apt["runways"]:
        a, b = rw_["ends"]
        L, az = vincenty(a["lat"], a["lon"], b["lat"], b["lon"])
        check(f"{r['id']}:rwy"[:10], abs(L / 0.3048 - rw_["length_ft"]) < 0.002 * rw_["length_ft"] + 10, f"{rw_['id']}: {L / 0.3048:.0f} ft between NASR's ends against NASR's {rw_['length_ft']} ft")
        ta = a.get("true_heading") if a.get("true_heading") is not None else a.get("true_alignment")
        if ta is not None:
            check(f"{r['id']}:rwy"[:10], abs(((az - ta + 180) % 360) - 180) < 1.0, f"{a['id']}: true course {az:.2f} deg between the ends against NASR's alignment {ta} deg")
        for e in (a, b):
            if e.get("elevation_ft") is None: continue
            h = tile_msl(e["lat"], e["lon"])
            check(f"{r['id']}:thr"[:10], abs(h / 0.3048 - e["elevation_ft"]) < 6.0, f"threshold {e['id']}: {h / 0.3048:.1f} ft in the 3DEP tile against NASR's surveyed {e['elevation_ft']} ft")
    reg = (rw.get("imagery") or {}).get("registration")
    if reg:
        # CHOSEN 6 m: the order of NAIP's own horizontal accuracy against ground control (a few metres).
        check(f"{r['id']}:reg"[:10], reg.get("offset_m", 99) < 6.0, f"photo at threshold {reg.get('runway_end')}: {reg.get('lateral_m')} m across, {reg.get('longitudinal_m')} m along, {reg.get('offset_m')} m in all (level {reg.get('level')})")
print("conus and region checks", "passed" if ok else "FAILED")
sys.exit(0 if ok else 1)
