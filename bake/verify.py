"""Check the baked world against its own manifest: every file present and its SHA-256 as recorded,
and the products around the airport against facts known independently of them.
Run: python3 -I bake/verify.py web/world"""
import hashlib, json, math, os, struct, sys, zlib
import numpy as np

out = sys.argv[1]
world = json.load(open(os.path.join(out, "world.json")))
ok = True
ROWS = os.environ.get("GRADSIM_VALIDATION_ROWS") == "1"
def check(label, good, detail=""):
    global ok
    print(f"{label:<10} {detail}  {'ok' if good else 'FAILED'}")
    if ROWS:
        # One row of the validation table (scripts/validation.mjs); the source is the comment above the call.
        line = sys._getframe(1).f_lineno
        print(f"VALIDATION | World ({label}): {detail} | true | {str(bool(good)).lower()} | equal | {'PASS' if good else 'MISS'} | bake/verify.py | @ bake/verify.py:{line}")
    ok = ok and good

for kind in ("terrain", "ephemeris", "water", "roads", "landcover"):
    entry = world.get(kind)
    if entry is None:
        check(kind, kind in ("water", "roads", "landcover") and world.get("format", 2) < 3, "not in the manifest")
        continue
    path = os.path.join(out, entry["file"])
    good = os.path.exists(path) and hashlib.sha256(open(path, "rb").read()).hexdigest() == entry["sha256"]
    print(f"{kind:<10} {entry['file']}  {'ok' if good else 'MISSING OR CHANGED'}")
    ok = ok and good
print(f"airports   {', '.join(a['id'] for a in world['airports'])}  (NASR cycle {world['sources']['nasr']['cycle']})")

# FAA NASR: the runway 16 threshold, dry developed land.
end = next(e for r in world["airports"][0]["runways"] for e in r["ends"] if e["id"] == "16")

def vectors(entry):
    data = open(os.path.join(out, entry["file"]), "rb").read()
    assert data[:8] == b"SIMVEC1\0", "not a vector product"
    n, points = struct.unpack_from("<II", data, 8)
    header = json.loads(data[16:16 + n])
    xy = struct.unpack_from(f"<{2 * points}H", data, 16 + n)
    b, q = header["bounds"], header["q"]
    lat = lambda k: b["south"] + xy[2 * k + 1] / q * (b["north"] - b["south"])
    lon = lambda k: b["west"] + xy[2 * k] / q * (b["east"] - b["west"])
    return header, lambda start, count: [(lat(k), lon(k)) for k in range(start, start + count)]

def inside(lat, lon, ring):
    hit = False
    for (y0, x0), (y1, x1) in zip([ring[-1]] + ring[:-1], ring):
        if (y0 > lat) != (y1 > lat) and lon < x0 + (lat - y0) * (x1 - x0) / (y1 - y0):
            hit = not hit
    return hit

def metres(lat0, lon0, lat, lon):
    return ((lat - lat0) * 111050.0, (lon - lon0) * 111320.0 * math.cos(math.radians(lat0)))

if "water" in world:
    header, part = vectors(world["water"])
    # Wikipedia, "Kensico Reservoir", infobox: 41 05 10 N, 73 45 50 W; surface elevation 354 ft (108 m).
    lat, lon = 41.08611, -73.76389
    hits = [f for f in header["features"] if inside(lat, lon, part(*f["parts"][0])) and not any(inside(lat, lon, part(*h)) for h in f["parts"][1:])]
    check("water", any(f["name"] == "Kensico Reservoir" for f in hits), f"Kensico Reservoir at {lat}, {lon} is water: {[f['name'] for f in hits]}")
    k = next(f for f in header["features"] if f["name"] == "Kensico Reservoir")
    check("water", abs(k["msl"] - 354 * 0.3048) < 1.0, f"Kensico level {k['msl']} m above sea level, published 354 ft ({354 * 0.3048:.1f} m)")
    wet = [f["name"] for f in header["features"] if inside(end["lat"], end["lon"], part(*f["parts"][0]))]
    check("water", not wet, f"runway 16 threshold is dry: {wet}")
    sound = next((f for f in header["features"] if f["name"] == "Long Island Sound"), None)
    check("water", sound is not None and abs(sound["msl"]) < 0.5, f"Long Island Sound at sea level ({sound and sound['msl']} m)")

if "roads" in world:
    header, part = vectors(world["roads"])
    # FHWA National Bridge Inventory 2024 (NY24.txt, CT24.txt), LAT_016 / LONG_017 of structures carrying the road.
    refs = [(("I- 684",), 41.10779, -73.71286, "NY 1052991, I-684 over the Byram River"),
            (("I- 287", "Cross Westchester Expy"), 41.03033, -73.74219, "NY 1044779, I-287 over the Mamaroneck River"),
            (("Merritt Pkwy", "State Hwy 15"), 41.05879, -73.67534, "CT 00691, Route 15 over the Byram River")]
    for names, lat, lon, what in refs:
        best = float("inf")
        for f in header["features"]:
            if f["name"] in names and f["mtfcc"] == "S1100":
                for start, count in f["parts"]:
                    pts = [metres(lat, lon, *p) for p in part(start, count)]
                    for (ay, ax), (by, bx) in zip(pts, pts[1:]):
                        dx, dy = bx - ax, by - ay
                        L = dx * dx + dy * dy
                        t = 0 if L == 0 else max(0, min(1, -(ax * dx + ay * dy) / L))
                        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
        # NBI positions are to the second of arc (31 m north, 23 m east).
        check("roads", best < 30, f"{names[0]} passes {best:.0f} m from NBI {what}")
    km = world["roads"]["length_km"]
    check("roads", 200 < km.get("S1100", 0) < 800 and 300 < km.get("S1200", 0) < 1500, f"lengths by class {km}")

if "landcover" in world:
    e = world["landcover"]
    data = open(os.path.join(out, e["file"]), "rb").read()
    rows, cols = struct.unpack_from("<II", data, 8)
    south, west, step = struct.unpack_from("<ddd", data, 16)
    values = zlib.decompress(data[44:])
    t = world["terrain"]
    check("landcover", (rows, cols, south, west) == (t["rows"], t["cols"], t["south"], t["west"]) and len(values) == rows * cols, "aligned to the tile")
    at = lambda lat, lon: values[round((lat - south) / step) * cols + round((lon - west) / step)]
    check("landcover", at(41.08611, -73.76389) == 11, f"Kensico is Open Water (11): {at(41.08611, -73.76389)}")
    check("landcover", at(end["lat"], end["lon"]) in (21, 22, 23, 24), f"runway 16 threshold is developed: {at(end['lat'], end['lon'])}")
    h = {int(k): v / (rows * cols) for k, v in e["histogram"].items()}
    dev, forest, wat = sum(h.get(c, 0) for c in (21, 22, 23, 24)), sum(h.get(c, 0) for c in (41, 42, 43, 90)), h.get(11, 0)
    check("landcover", 0.4 < dev < 0.75 and 0.15 < forest < 0.5 and 0.03 < wat < 0.2 and not h.get(12),
          f"developed {dev:.0%}, forest {forest:.0%}, water {wat:.0%}, no ice")
if "imagery" in world:
    e = world["imagery"]
    path = os.path.join(out, e["file"])
    text = open(path, "rb").read() if os.path.exists(path) else b""
    good = hashlib.sha256(text).hexdigest() == e["sha256"]
    check("imagery", good, f"{e['file']} and {e['tiles']} tiles")
    if good:
        idx = json.loads(text)
        bad = [t for t in idx["tiles"] if hashlib.sha256(open(os.path.join(out, e["dir"], "%d-%d-%d.webp" % tuple(t[:3])), "rb").read()).hexdigest()[:16] != t[3]]
        check("imagery", not bad and len(idx["tiles"]) == e["tiles"], f"every tile's hash as indexed ({len(bad)} differ)")
        t = world["terrain"]
        check("imagery", all(abs(idx["bounds"][k] - t[k]) < 1e-9 for k in ("south", "west", "north", "east")), "the pyramid spans the terrain tile's nodes")
        # Levels 0-4 complete, so the whole tile always has a photograph under it.
        have = {tuple(x[:3]) for x in idx["tiles"]}
        check("imagery", all((k, x, y) in have for k in range(5) for x in range(2 ** k) for y in range(2 ** k)), "levels 0-4 complete")
        # Independent of the bake's colours: the runway in the photo is where FAA NASR puts it (AC 150/5340-1M markings).
        import importlib.util
        spec = importlib.util.spec_from_file_location("registration", os.path.join(os.path.dirname(os.path.abspath(__file__)), "registration.py"))
        reg = importlib.util.module_from_spec(spec); spec.loader.exec_module(reg)
        m = reg.measure(out, world)
        check("imagery", m["offset_m"] < 4 and abs(m["offset_m"] - e.get("registration", {}).get("offset_m", -99)) < 0.05,
              f"runway 16 threshold in the photo {m['lateral_m']} m across, {m['longitudinal_m']} m along from NASR's")

if "objects" in world:
    e = world["objects"]
    data = open(os.path.join(out, e["file"]), "rb").read()
    hl = struct.unpack_from("<I", data, 8)[0]
    h = json.loads(data[12:12 + hl])
    check("objects", h["trees"] == e["trees"] and h["buildings"] == e["buildings"] and 12 + hl + h["tree_bytes"] + h["building_bytes"] == len(data),
          f"{e['trees']} trees, {e['buildings']} buildings")
    trees = np.frombuffer(data, dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("h", "u1"), ("r", "u1"), ("rgb", "u1", 3), ("f", "u1")]), count=h["trees"], offset=12 + hl)
    b, Q = h["bounds"], h["q"]
    lat = b["south"] + trees["la"] / Q * (b["north"] - b["south"]); lon = b["west"] + trees["lo"] / Q * (b["east"] - b["west"])
    hm = np.median(trees["h"]) * 0.25
    # Eastern deciduous forest canopies stand 20 to 30 m (USDA Forest Service FIA, e.g. Oswalt et al. 2019, "Forest
    # Resources of the United States, 2017", mean dominant heights of oak-hickory and northern hardwoods).
    check("objects", 12 < hm < 32, f"median measured tree height {hm:.1f} m")
    near = 0
    for r in world["airports"][0]["runways"]:
        (a0, a1), (z0, z1) = [((p["lat"]) * 110950.0, p["lon"] * 111320.0 * math.cos(math.radians(41.07))) for p in r["ends"]]
        L = math.hypot(z0 - a0, z1 - a1); u = ((z0 - a0) / L, (z1 - a1) / L)
        pn, pe = lat * 110950.0 - a0, lon * 111320.0 * math.cos(math.radians(41.07)) - a1
        s, c = pn * u[0] + pe * u[1], np.abs(pn * u[1] - pe * u[0])
        near += int(((s > -50) & (s < L + 50) & (c < r["width_ft"] * 0.3048 / 2 + 50)).sum())
    check("objects", near == 0, f"no tree within 50 m of a runway's pavement (FAA NASR ends and widths): {near}")
    if "landcover" in world:
        lc = world["landcover"]; d2 = open(os.path.join(out, lc["file"]), "rb").read()
        rows, cols = struct.unpack_from("<II", d2, 8); s0, w0, st = struct.unpack_from("<ddd", d2, 16)
        cls = np.frombuffer(zlib.decompress(d2[44:]), np.uint8).reshape(rows, cols)
        node = cls[np.round((lat - s0) / st).astype(int), np.round((lon - w0) / st).astype(int)]
        i0, i1 = int(np.ceil((b["south"] - s0) / st)), int((b["north"] - s0) / st); j0, j1 = int(np.ceil((b["west"] - w0) / st)), int((b["east"] - w0) / st)
        area = cls[i0:i1 + 1, j0:j1 + 1]
        per = lambda codes: np.isin(node, codes).sum() / max(np.isin(area, codes).sum(), 1)
        check("objects", per([41, 42, 43]) > 3 * per([24]), f"lidar trees per node: NLCD forest {per([41, 42, 43]):.1f}, high-intensity developed {per([24]):.1f}")
# Slice 8 (bake/night.py): local streets (where street lights stand) and the Yale Bright Star Catalogue.
for kind in ("streets", "stars"):
    e = world.get(kind)
    if e is None:
        continue
    path = os.path.join(out, e["file"])
    good = os.path.exists(path) and hashlib.sha256(open(path, "rb").read()).hexdigest() == e["sha256"]
    print(f"{kind:<10} {e['file']}  {'ok' if good else 'MISSING OR CHANGED'}")
    ok = ok and good
if "streets" in world:
    header, part = vectors(world["streets"])
    # Westchester's municipalities maintain about 4,000 km of local roads over 1,100 km2 (NYSDOT Highway Mileage
    # Report, local roads); the tile covers 590 km2 of it and of Greenwich and Stamford: a few thousand km.
    km = world["streets"]["length_km"]
    check("streets", 1500 < km < 5000 and len(header["features"]) == world["streets"]["features"], f"{km} km of TIGER S1400 local streets")
    # The runway 16 threshold is airport land, not a street: no local street within 150 m of it.
    near = min(math.hypot(*metres(end["lat"], end["lon"], *p)) for f in header["features"] for start, n in f["parts"] for p in part(start, n))
    check("streets", near > 150, f"nearest local street point {near:.0f} m from the 16 threshold")
if "stars" in world:
    data = open(os.path.join(out, world["stars"]["file"]), "rb").read()
    n, hb = struct.unpack_from("<II", data, 8)
    rec = np.frombuffer(data, dtype=np.dtype([("ra", "<u2"), ("dec", "<i2"), ("v", "u1"), ("bv", "i1")]), count=n, offset=hb)
    ra, dec, v = rec["ra"] / 65536 * 360, rec["dec"] / 32767 * 90, rec["v"] * 0.03 - 1.5
    k = int(np.argmin(v))
    # Sirius: RA 06h45m08.9s, Dec -16d42'58" (J2000), V -1.46 (SIMBAD); about 5,000 stars to V 6 (BSC5 counts).
    check("stars", data[:8] == b"SIMSTAR1" and n == world["stars"]["count"] and 4500 < n < 5600, f"{n} stars to V {world['stars']['limit_v']}")
    check("stars", abs(ra[k] - 101.287) < 0.02 and abs(dec[k] + 16.716) < 0.02 and abs(v[k] + 1.46) < 0.03, f"brightest at RA {ra[k]:.3f} Dec {dec[k]:.3f} V {v[k]:.2f} (Sirius)")
    p = int(np.argmax(dec))
    check("stars", abs(dec[p] - 89.264) < 0.01 and abs(v[p] - 1.97) < 0.05, f"nearest the pole: Dec {dec[p]:.3f} V {v[p]:.2f} (Polaris)")
if "airport_surfaces" in world:
    # bake/airport.py: FAA AIS Airport Mapping outlines and what is derived from them.
    e = world["airport_surfaces"]
    path = os.path.join(out, e["file"])
    text = open(path, "rb").read() if os.path.exists(path) else b""
    good = hashlib.sha256(text).hexdigest() == e["sha256"]
    check("airport", good, f"{e['file']}: {e['pavements']} FAA polygons, {e['centrelines']} taxiway centrelines, {e['holds']} holding positions")
    if good:
        a = json.loads(text); o, q = a["origin"], a["unit_deg"]
        apt = world["airports"][0]
        ll = lambda flat: [(o["lat"] + flat[k + 1] * q, o["lon"] + flat[k] * q) for k in range(0, len(flat), 2)]
        mlat, mlon = 110950.0, 111320.0 * math.cos(math.radians(apt["lat"]))
        # The FAA's own runway polygons against NASR's ends and widths (independent records of the same runways).
        for rw in apt["runways"]:
            poly = next((p for p in a["pavements"] if p["kind"] == "runway" and p["name"] == rw["id"]), None)
            (la0, lo0), (la1, lo1) = [(x["lat"], x["lon"]) for x in rw["ends"]]
            ax, ay = (lo1 - lo0) * mlon, (la1 - la0) * mlat; L = math.hypot(ax, ay); ux, uy = ax / L, ay / L
            pts = [((lo - lo0) * mlon, (la - la0) * mlat) for la, lo in ll(poly["rings"][0])] if poly else []
            s_ = [x * ux + y * uy for x, y in pts]; c_ = [-x * uy + y * ux for x, y in pts]
            okL = poly and abs((max(s_) - min(s_)) - L) < 3 and abs(min(s_)) < 3
            okW = poly and abs((max(c_) - min(c_)) - rw["width_ft"] * 0.3048) < 2.5 and abs((max(c_) + min(c_)) / 2) < 1.5
            check("airport", bool(okL and okW), f"FAA AM runway {rw['id']} spans {max(s_) - min(s_):.1f} m by {max(c_) - min(c_):.1f} m, centred {(max(c_) + min(c_)) / 2:+.2f} m; NASR {L:.1f} m by {rw['width_ft'] * 0.3048:.1f} m")
        # Runway holding positions found in the photo: AC 150/5300-13B Table 3-8 puts them 250 ft (76.2 m) from the
        # centreline for approach categories C and D (some ILS holds stand farther out).
        found = sorted(h["from_centreline_m"] for h in a["holds"] if h["source"] == "photo")
        med = found[len(found) // 2] if found else 0
        check("airport", len(found) >= 10 and abs(med - 76.2) < 5, f"{len(found)} holding positions from the photo, median {med:.1f} m from the runway centreline (AC 150/5300-13B: 76.2 m)")
        t = a["runway_tone"]
        tp = os.path.join(out, t["file"])
        check("airport", os.path.exists(tp) and hashlib.sha256(open(tp, "rb").read()).hexdigest() == t["sha256"] and all(0.02 < r["median_linear"] < 0.8 and r["paint_fraction"] < 0.35 for r in t["runways"]),
              f"runway tone {t['file']}: medians {[r['median_linear'] for r in t['runways']]}, paint taken out {[r['paint_fraction'] for r in t['runways']]}")

if "fine_terrain" in world:
    # bake/terrain_fine.py: the 1 m DEM as a residual to the tile. Independent fact: FAA NASR's runway 16 threshold
    # elevation (439.0 ft NAVD88) against the fine height there.
    e = world["fine_terrain"]
    path = os.path.join(out, e["file"])
    data = open(path, "rb").read() if os.path.exists(path) else b""
    good = hashlib.sha256(data).hexdigest() == e["sha256"]
    check("fineterr", good, f"{e['file']}: {e['cols']} x {e['rows']} samples")
    if good:
        import io
        from PIL import Image
        res = (np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))[..., 1].astype(float) - 128) * 0.1
        t = world["terrain"]; tdata = open(os.path.join(out, t["file"]), "rb").read()
        rows, cols = struct.unpack_from("<II", tdata, 8); s0, w0, st, sc, off = struct.unpack_from("<ddddd", tdata, 16)
        gr, gc = struct.unpack_from("<II", tdata, 56)
        geo = np.frombuffer(tdata, "<f4", gr * gc, 64).reshape(gr, gc).astype(float)
        hh = np.frombuffer(tdata, "<u2", rows * cols, 64 + gr * gc * 4).reshape(rows, cols).astype(float) * sc + off
        def bil(g, fy, fx):
            y0 = min(int(fy), g.shape[0] - 2); x0 = min(int(fx), g.shape[1] - 2); ty, tx = fy - y0, fx - x0
            return (g[y0, x0] * (1 - tx) + g[y0, x0 + 1] * tx) * (1 - ty) + (g[y0 + 1, x0] * (1 - tx) + g[y0 + 1, x0 + 1] * tx) * ty
        end16 = next(x for r in world["airports"][0]["runways"] for x in r["ends"] if x["id"] == "16")
        fi, fj = (end16["lat"] - s0) / st, (end16["lon"] - w0) / st
        r_, c_ = (e["north"] - end16["lat"]) / e["step_deg"], (end16["lon"] - e["west"]) / e["step_deg"]
        navd = bil(hh, fi, fj) + bil(res, r_, c_) - bil(geo, fi / (rows - 1) * (gr - 1), fj / (cols - 1) * (gc - 1))
        check("fineterr", abs(navd - end16["elevation_ft"] * 0.3048) < 0.5, f"runway 16 threshold {navd:.2f} m NAVD88 in the fine terrain, NASR {end16['elevation_ft'] * 0.3048:.2f} m")
        check("fineterr", abs(float(res.mean())) < 0.1 and e["clipped_fraction"] < 0.001, f"residual to the tile: mean {res.mean():+.3f} m, clipped {e['clipped_fraction']}")


# The tile-wide buildings and canopy (bake/wide.py): files as recorded, and against facts independent of them.
def wide_product(entry, magic):
    data = open(os.path.join(out, entry["file"]), "rb").read()
    good = hashlib.sha256(data).hexdigest() == entry["sha256"] and data[:8] == magic
    hl, zl = struct.unpack_from("<II", data, 8)
    h = json.loads(data[16:16 + hl])
    return good and 16 + hl + zl == len(data), h, zlib.decompress(data[16 + hl:])

if "buildings" in world:
    e = world["buildings"]
    good, h, body = wide_product(e, b"SIMBLD1\0")
    check("buildings", good and len(body) == h["rect_bytes"] + h["polygon_bytes"] and h["rects"] == e["rects"], f"{e['file']}: {h['rects']} rectangle parts, {h['polygons']} polygons from {e['footprints']} footprints")
    r = np.frombuffer(body, dtype=np.dtype([("la", "<u2"), ("lo", "<u2"), ("L", "<u2"), ("W", "<u2"), ("a", "<u2"), ("f", "u1"), ("eave", "u1"), ("ridge", "u1"), ("rgb", "u1", 3)]), count=h["rects"])
    b = h["bounds"]
    check("buildings", bool(np.all(r["eave"] <= r["ridge"])) and bool(np.all(r["eave"] >= 12)), "every part: eave at least 2.4 m and not above its ridge")
    lat = b["south"] + r["la"] / h["q"] * (b["north"] - b["south"]); lon = b["west"] + r["lo"] / h["q"] * (b["east"] - b["west"])
    house = ((r["f"] >> 2) & 3) == 0
    measured = (r["f"] & 16) == 0
    ridge = r["ridge"][house & measured] * 0.2
    # US single-family houses are mostly one or two storeys (US Census, Characteristics of New Housing): ridges 5 to 11 m.
    check("buildings", 5 < float(np.median(ridge)) < 11, f"measured houses' median ridge {np.median(ridge):.1f} m ({int((house & measured).sum())} parts)")
    near = 0
    for rw in world["airports"][0]["runways"]:
        (a0, a1), (z0, z1) = [((p["lat"]) * 110950.0, p["lon"] * 111320.0 * math.cos(math.radians(41.07))) for p in rw["ends"]]
        L = math.hypot(z0 - a0, z1 - a1); u = ((z0 - a0) / L, (z1 - a1) / L)
        pn, pe = lat * 110950.0 - a0, lon * 111320.0 * math.cos(math.radians(41.07)) - a1
        s_, c_ = pn * u[0] + pe * u[1], np.abs(pn * u[1] - pe * u[0])
        near += int(((s_ > -30) & (s_ < L + 30) & (c_ < rw["width_ft"] * 0.3048 / 2 + 30)).sum())
    check("buildings", near == 0, f"no building within 30 m of a runway's pavement (FAA NASR ends and widths): {near}")

if "canopy" in world:
    e = world["canopy"]
    good, h, body = wide_product(e, b"SIMCAN1\0")
    n = h["rows"] * h["cols"]
    # Two u8 planes; from format 2 (bake/treemask.py) a third, u16: the sub-cells closed to trees.
    check("canopy", good and len(body) == (4 * n if h["format"] >= 2 else 2 * n), f"{e['file']}: {h['rows']} x {h['cols']} cells of {h['cell_m']} m")
    if "treemask" in world:
        # bake/treemask.py: the products are the ones it wrote, and no tree it counted afterwards stood in water, on pavement,
        # in a footprint or on a road (test/treemask.test.mjs recomputes the counts from the files).
        t = world["treemask"]
        closed = np.frombuffer(body, "<u2", n, 2 * n); has = (np.frombuffer(body, np.uint8, n) > 0) & (((np.frombuffer(body, np.uint8, n, n) >> 2) & 7) > 0)
        after = {**{"measured " + k: t["lidar"]["inside_after"][k] for k in ("water", "pavement", "footprint", "road")}, **{"derived " + k: v for k, v in t["derived"]["inside_after"].items()},
                 **{"sub-cells " + k: v for k, v in t["canopy"]["inside_after"].items()}}
        check("treemask", all(t["output"][k]["sha256"] == world[k]["sha256"] for k in ("objects", "canopy")) and not any(after.values()) and world["objects"]["trees"] == t["lidar"]["trees_after"]
              and not bool(closed[~has].any()) and not bool((closed[has] == 0xFFFF).any()),
              f"{t['lidar']['removed']} of {t['lidar']['trees_before']} measured trees dropped, {t['derived']['trees_before'] - t['derived']['trees_after']} of {t['derived']['trees_before']} derived; none left in water, on pavement, in a footprint or on a road")
    chm = np.frombuffer(body[:n], np.uint8).reshape(h["rows"], h["cols"]) * 1.0
    b = h["bounds"]
    cell = lambda lat, lon: (int((lat - b["south"]) / h["dlat"]), int((lon - b["west"]) / h["dlon"]))
    if "objects" in world:
        wb = world["objects"]["bounds"]
        (i0, j0), (i1, j1) = cell(wb["south"], wb["west"]), cell(wb["north"], wb["east"])
        cover = ((np.frombuffer(body[n:2 * n], np.uint8).reshape(h["rows"], h["cols"]) >> 2) & 7) / 7
        part = cover[i0:i1, j0:j1]
        # The calibrated crown cover (bake/wide.py) against the 1 m analysis's share of ground under canopy over 3 m.
        check("canopy", abs(float(part.mean()) - world["objects"]["canopy_cover"]) < 0.1, f"mean crown cover {part.mean():.2f} over the lidar window; the 1 m canopy height model has {world['objects']['canopy_cover']} of it over 3 m")
    if "landcover" in world:
        lc = world["landcover"]; d2 = open(os.path.join(out, lc["file"]), "rb").read()
        rows, cols = struct.unpack_from("<II", d2, 8); s0, w0, st = struct.unpack_from("<ddd", d2, 16)
        cls = np.frombuffer(zlib.decompress(d2[44:]), np.uint8).reshape(rows, cols)
        ii, jj = np.mgrid[0:h["rows"]:4, 0:h["cols"]:4]
        lat = b["south"] + (ii + 0.5) * h["dlat"]; lon = b["west"] + (jj + 0.5) * h["dlon"]
        node = cls[np.clip(np.round((lat - s0) / st).astype(int), 0, rows - 1), np.clip(np.round((lon - w0) / st).astype(int), 0, cols - 1)]
        c = chm[ii, jj]
        forest = np.isin(node, [41, 42, 43]); water = node == 11
        # Measured independently by MRLC (NLCD 2025 from Landsat): its forest is tall here, its open water is not (bar
        # shore cells: a 30 m water node beside a 15 m cell of overhanging crowns).
        check("canopy", float(np.median(c[forest])) > 12 and float((c[water] > 3).mean()) < 0.05,
              f"NLCD forest median canopy {np.median(c[forest]):.1f} m; NLCD water with canopy {100 * (c[water] > 3).mean():.1f} %")
# ---- Other regions (web/world/regions.json): every product present as hashed, and facts known independently ----
regions_path = os.path.join(out, "regions.json")
if os.path.exists(regions_path):
    regions = json.load(open(regions_path))
    moon = regions.get("sky", {}).get("moon_albedo")
    if moon:
        path = os.path.join(out, moon["file"])
        check("moon", os.path.exists(path) and hashlib.sha256(open(path, "rb").read()).hexdigest() == moon["sha256"], f"{moon['file']} (Clementine 750 nm, {moon['width']} x {moon['height']})")
    for r in regions["regions"]:
        if r["manifest"] == "world.json": continue
        rdir = os.path.join(out, os.path.dirname(r["manifest"])); rw = json.load(open(os.path.join(out, r["manifest"])))
        entries = [(k, rw[k]) for k in ("terrain", "ephemeris", "water", "roads", "landcover", "stars", "streets", "horizon", "horizon_cover", "cityheight") if rw.get(k)]
        entries += [("skyline", e) for e in (rw.get("skyline") or {}).get("files", [])]
        for kind, e in entries:
            path = os.path.normpath(os.path.join(rdir, e["file"]))
            check(f"{r['id']}:{kind}"[:10], os.path.exists(path) and hashlib.sha256(open(path, "rb").read()).hexdigest() == e["sha256"], e["file"])
        def tile_at(entry, lat, lon):
            d = open(os.path.join(rdir, entry["file"]), "rb").read()
            rows, cols = struct.unpack_from("<II", d, 8); s0, w0, st = struct.unpack_from("<ddd", d, 16); sc, off = struct.unpack_from("<dd", d, 40)
            gr, gc = struct.unpack_from("<II", d, 56); at = 64 + gr * gc * 4
            i, j = round((lat - s0) / st), round((lon - w0) / st)
            g = np.frombuffer(d, "<f4", gr * gc, 64).reshape(gr, gc)
            gi = (lat - s0) / (st * (rows - 1)) * (gr - 1); gj = (lon - w0) / (st * (cols - 1)) * (gc - 1)
            geoid = float(g[min(int(round(gi)), gr - 1), min(int(round(gj)), gc - 1)])
            return struct.unpack_from("<H", d, at + 2 * (i * cols + j))[0] * sc + off - geoid
        if r["id"] == "nyc":
            # Tidal water is at mean sea level, within a few decimetres of 0 m NAVD88. The 3DEP tile is not flattened to it
            # everywhere in the harbour (the Upper Bay reads about -1.9 m): the median of three rivers' and bay's nodes.
            hs = [tile_at(rw["terrain"], la, lo) for la, lo in ((40.6800, -74.0400), (40.7600, -74.0050), (40.7350, -73.9680))]
            check("nyc:water", abs(sorted(hs)[1]) < 1.0, "Upper Bay, Hudson, East River: " + ", ".join(f"{h:.2f}" for h in hs) + " m NAVD88 (median within 1 m of sea level)")
            h = tile_at(rw["horizon"], 41.0000, -73.5000)
            check("nyc:sound", abs(h) < 1.5, f"Long Island Sound off Stamford in the far field: {h:.2f} m NAVD88")
            # The city: the tallest drawn part at One World Trade Center (roof 417 m, mast tip 541 m above the street,
            # published by the Port Authority), and the Empire State Building (roof 381 m, tip 443 m).
            def drawn_top(lat, lon):
                best = None                          # the ground under the lowest part there, and the top of the highest: a tier stands on the one below
                for e in rw["skyline"]["files"]:
                    d = open(os.path.join(rdir, e["file"]), "rb").read(); hl = struct.unpack_from("<I", d, 8)[0]
                    hdr = json.loads(d[12:12 + hl]); at = 12 + hl; offs = []
                    # SIMSKY2 (bake/city.py; web/skyline.js reads it the same way): 24 bytes a building, then parts that begin 4 bytes longer,
                    # with a second outline for a loft (kind 4) and a height at every point where flag 16 is set.
                    two = d[:8] == b"SIMSKY2\0"; head = 12 if two else 8; at += 24 * hdr["buildings"] if two else 0
                    for k in range(hdr["parts"]):
                        n = d[at + 1]; more = ((4 if d[at] == 4 else 0) + (2 if d[at + 2] & 16 else 0)) * n if two else 0
                        offs.append(at); at += head + 4 * n + more
                        if d[offs[-1]] != 2 and d[offs[-1]] != 3: measured[bool(d[offs[-1] + 2] & 1)].add((e["file"], struct.unpack_from("<I", d, offs[-1] + 4)[0] if two else k))
                    assert at == len(d), f"{e['file']}: {len(d) - at} bytes over"
                    for c in hdr["cells"]:
                        mlat = 111132.954 - 559.822 * math.cos(2 * math.radians(c["lat"])); mlon = 111412.84 * math.cos(math.radians(c["lat"]))
                        x, y = (lon - c["lon"]) * mlon, (lat - c["lat"]) * mlat
                        if not (-300 < x < 1300 and -300 < y < 1300): continue
                        for k in range(c["first"], c["first"] + c["parts"]):
                            o = offs[k]; n = d[o + 1]
                            pts = [(v[0] * 0.05, v[1] * 0.05) for v in struct.iter_unpack("<hh", d[o + head:o + head + 4 * n])]
                            if inside(y, x, [(q[1], q[0]) for q in pts]):
                                base, top = [v * 0.1 - 100 for v in struct.unpack_from("<HH", d, o + head - 4)]
                                best = (base, top) if best is None else (min(best[0], base), max(best[1], top))
                return best
            measured = {True: set(), False: set()}   # the buildings with a height from lidar, and those with any part without
            for name, lat, lon, lo, hi in (("One WTC", 40.71300, -74.01320, 380, 545), ("Empire State", 40.7484333, -73.9856556, 370, 450)):
                b = drawn_top(lat, lon)
                check("nyc:city", b is not None and lo <= b[1] - b[0] <= hi, f"{name}: drawn {b[1] - b[0]:.0f} m above its base (published roof to tip {lo}-{hi} m)" if b else f"{name}: nothing drawn")
            st = rw["skyline"]["stats"]
            lidar = len(measured[True]); drawn = len(measured[True] | measured[False])
            check("nyc:city", st["buildings"] > 500000 and lidar > 0.5 * drawn, f"{st['buildings']} buildings from outlines, {st['lidar_buildings']} of them from the 2017 lidar; {lidar} of {drawn} facade records with a height from lidar of any year; {st['masts']} masts, {st['lofts']} lofts, {st['decks']} bridge decks, {st['towers']} towers of today")
# The continental base and the regions baked by bake/region.py (bake/verify_conus.py: its own facts and tolerances).
if os.path.exists(os.path.join(out, "conus", "manifest.json")):
    import subprocess
    r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "verify_conus.py"), out])
    ok = ok and r.returncode == 0
sys.exit(0 if ok else 1)
