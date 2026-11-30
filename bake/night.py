"""Bake the night sky's and the night ground's data products (slice 8, lighting):

  streets-<sha12>.simvec.bin  US Census Bureau TIGER/Line 2025 All Roads (county files), MTFCC S1400 "Local Neighborhood
                              Road, Rural Road, City Street", clipped to the terrain tile and simplified to 4 m: where the
                              street lights stand (placement along them is illustrative: web/gfx/streetlights.js).
  stars-<sha12>.simstar.bin   The Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991; NASA HEASARC
                              table heasarc_bsc5p, from CDS V/50): every star to V = 6.0 with its J2000 position, V magnitude
                              and B-V colour.

Both public domain (U.S. Government work; the BSC is distributed by NASA HEASARC without restriction).
Run from the repository root: python3 -I bake/night.py web/world   (downloads are cached under bake/inputs/night/)"""
import gzip, hashlib, importlib.util, json, math, os, struct, sys, urllib.request, zipfile
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("surroundings", os.path.join(HERE, "surroundings.py"))
S = importlib.util.module_from_spec(spec); spec.loader.exec_module(S)

TIGER_ROADS = "https://www2.census.gov/geo/tiger/TIGER{year}/ROADS/tl_{year}_{county}_roads.zip"
# Counties (and Connecticut's planning regions, its county equivalents since 2022) that the tile touches:
# Westchester County, NY (36119) and the Western Connecticut planning region (09190: Greenwich, Stamford).
COUNTIES = ["36119", "09190"]
# The New York City region (web/world/nyc): the five boroughs (New York 36061, Kings 36047, Queens 36081, Bronx 36005,
# Richmond 36085), Nassau (36059) and Westchester (36119) in New York; Hudson (34017), Bergen (34003), Essex (34013),
# Union (34039) and Passaic (34031) in New Jersey: every county the tile N40.60-40.95, W74.10-73.75 touches.
REGION_COUNTIES = {"nyc": ["36061", "36047", "36081", "36005", "36085", "36059", "36119", "34017", "34003", "34013", "34039", "34031"]}
STREET_MTFCC = {"S1400": "Local Neighborhood Road, Rural Road, City Street"}
STREET_TOLERANCE_M = 4.0   # CHOSEN: a street light's position along a street need not be closer than its pole spacing
BSC = "https://heasarc.gsfc.nasa.gov/FTP/heasarc/dbase/tdat_files/heasarc_bsc5p.tdat.gz"
STAR_LIMIT = 6.0           # CHOSEN: the usual naked-eye limit; suburban sky glow here hides most stars fainter than about 5
STAR_MAGIC = b"SIMSTAR1"

def fetch(url, name):
    d = os.path.join(HERE, "inputs", "night"); os.makedirs(d, exist_ok=True)
    path = os.path.join(d, name)
    if not os.path.exists(path):
        print("fetching", url)
        with urllib.request.urlopen(url, timeout=300) as r:
            body = r.read()
        open(path + ".part", "wb").write(body); os.replace(path + ".part", path)
    return path

def bake_streets(bounds, year=2025):
    to_xy, to_ll = S.metric(bounds)
    s, w, n, e = bounds
    (xmin, ymin), (xmax, ymax) = to_xy(s, w), to_xy(n, e)
    files, out, length = [], [], 0.0
    for county in COUNTIES:
        url = TIGER_ROADS.format(year=year, county=county)
        path = fetch(url, os.path.basename(url))
        files.append({"url": url, "sha256": S.sha256(path), "bytes": os.path.getsize(path)})
        with zipfile.ZipFile(path) as z:
            stem = os.path.basename(url)[:-4]
            rows = S.read_dbf(z.read(stem + ".dbf")); shapes = S.read_polylines(z.read(stem + ".shp"))
        for row, parts in zip(rows, shapes):
            if row is None or row["MTFCC"] not in STREET_MTFCC:
                continue
            for part in parts:
                lo = [min(p[0] for p in part), min(p[1] for p in part), max(p[0] for p in part), max(p[1] for p in part)]
                if lo[2] < w or lo[0] > e or lo[3] < s or lo[1] > n:
                    continue
                xy = [to_xy(lat, lon) for lon, lat in part]
                for piece in S.clip_polyline(xy, xmin, ymin, xmax, ymax):
                    piece = S.simplify(piece, STREET_TOLERANCE_M)
                    L = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(piece, piece[1:]))
                    if L < 20:
                        continue
                    length += L
                    out.append({"parts": [[to_ll(x, y) for x, y in piece]]})
    # No names or per-line attributes: only where the streets run. Sorted for a deterministic file.
    out.sort(key=lambda f: (round(f["parts"][0][0][0], 6), round(f["parts"][0][0][1], 6), len(f["parts"][0])))
    return out, files, length

def bake_stars():
    path = fetch(BSC, "bsc5p.tdat.gz")
    text = gzip.open(path, "rt", encoding="latin-1").read()
    fields = None
    for line in text.splitlines():
        if line.startswith("line[1] = "):
            fields = line[len("line[1] = "):].split()
    rows = text.split("<DATA>")[1].split("<END>")[0].strip().splitlines()
    ix = {k: fields.index(k) for k in ("ra", "dec", "vmag", "bv_color", "pmra", "pmdec", "hr", "name")}
    stars = []
    for r in rows:
        c = r.split("|")
        try:
            ra, dec, v = float(c[ix["ra"]]), float(c[ix["dec"]]), float(c[ix["vmag"]])
        except ValueError:
            continue                 # a few entries (novae, non-stellar objects) have no position or magnitude
        if v > STAR_LIMIT:
            continue
        bv = float(c[ix["bv_color"]]) if c[ix["bv_color"]].strip() else 0.6
        pmra = float(c[ix["pmra"]]) if c[ix["pmra"]].strip() else 0.0
        pmdec = float(c[ix["pmdec"]]) if c[ix["pmdec"]].strip() else 0.0
        stars.append((int(c[ix["hr"]]), ra, dec, v, bv, pmra, pmdec, c[ix["name"]].strip()))
    stars.sort()
    # Per star, 6 bytes: RA as u16 (360 / 65536 degrees, 20"), Dec as i16 (90 / 32767 degrees, 10"), V as u8 in units of
    # 0.03 from -1.5, B-V as i8 in units of 0.02. Proper motion is left out: over the 27 years from J2000 to the sim's date the
    # largest in this catalogue (61 Cyg A, 5.3"/yr) moves a star 2.4', under a scene pixel.
    body = bytearray()
    for hr, ra, dec, v, bv, pmra, pmdec, _ in stars:
        body += struct.pack("<HhBb", int(round(ra / 360 * 65536)) % 65536, int(round(dec / 90 * 32767)),
                            min(255, max(0, int(round((v + 1.5) / 0.03)))), min(127, max(-128, int(round(bv / 0.02)))))
    data = STAR_MAGIC + struct.pack("<II", len(stars), 16) + bytes(body)
    return data, stars, {"url": BSC, "sha256": S.sha256(path), "bytes": os.path.getsize(path)}

def main(out):
    world_path = os.path.join(out, "world.json")
    world = json.load(open(world_path))
    info = world["terrain"]
    bounds = (info["south"], info["west"], info["north"], info["east"])

    def write(kind, ext, data, meta):
        sha = hashlib.sha256(data).hexdigest()
        name = f"{kind}-{sha[:12]}.{ext}.bin"
        for old in os.listdir(out):
            if old.startswith(kind + "-") and old.endswith(f".{ext}.bin"):
                os.remove(os.path.join(out, old))
        open(os.path.join(out, name), "wb").write(data)
        world[kind] = {"file": name, "sha256": sha, "bytes": len(data), **meta}
        print(kind, name, len(data), "bytes")

    region = world.get("region")
    global COUNTIES
    if region: COUNTIES = REGION_COUNTIES[region["id"]]
    streets, files, length = bake_streets(bounds)
    write("streets", "simvec", S.encode_vectors("streets", bounds, streets), {
        "bounds": dict(zip(("south", "west", "north", "east"), bounds)), "features": len(streets),
        "points": sum(len(p) for f in streets for p in f["parts"]), "tolerance_m": STREET_TOLERANCE_M,
        "length_km": round(length / 1000, 1), "mtfcc": STREET_MTFCC})
    world["sources"]["streets"] = {"product": "US Census Bureau TIGER/Line Shapefiles 2025, All Roads (county files), MTFCC S1400",
                                   "vintage": "TIGER/Line 2025", "licence": "Public domain (U.S. Government work)", "files": files,
                                   "use": "where street lights stand at night; their placement along each street is illustrative"}

    if region:                     # the star catalogue is shared with Westchester's (one copy, in web/world)
        json.dump(world, open(world_path, "w"), indent=1); return
    data, stars, source = bake_stars()
    write("stars", "simstar", data, {
        "count": len(stars), "limit_v": STAR_LIMIT, "epoch": "J2000.0", "brightest": min(stars, key=lambda s: s[3])[7],
        "encoding": "SIMSTAR1, u32 count, u32 header bytes (16); per star <HhBb: RA / 360 * 65536, Dec / 90 * 32767, (V + 1.5) / 0.03, (B-V) / 0.02; sorted by HR number"})
    world["sources"]["stars"] = {"product": "Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991), NASA HEASARC table heasarc_bsc5p (from CDS V/50)",
                                 "vintage": "1991 (HEASARC table modified 2022-02-03)", "licence": "Public domain; distributed by NASA HEASARC without restriction",
                                 "files": [source]}
    json.dump(world, open(world_path, "w"), indent=1)

if __name__ == "__main__":
    main(sys.argv[1])
