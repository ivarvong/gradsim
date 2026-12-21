"""Bake public source data into the immutable files the simulator loads.

Inputs (all public):
  - USGS 3DEP 1/3 arc-second DEM (NAVD88 orthometric heights, NAD83), read by HTTP range request.
  - NOAA GEOID18 (converts NAVD88 heights to ellipsoidal heights), from PROJ's CDN.
  - FAA NASR 28-day subscription, airport CSV tables.
  - JPL DE440 planetary ephemeris: a run of raw 32-day blocks, read by HTTP range request.
Outputs, in <out>/:
  - <tile>-<sha12>.simtile   terrain heights above the ellipsoid, plus a geoid lattice
  - de440-<...>.bin          the DE440 blocks, exactly as JPL publishes them
  - world.json               manifest: tile, airports and runways, ephemeris, and the provenance of every input
  - water-, roads-, landcover-<sha12>.*.bin   what a VFR pilot navigates by (bake/surroundings.py: USGS NHD,
                             Census TIGER/Line, MRLC Annual NLCD)

Nothing downstream parses a raw FAA or USGS format.
Run: python3 -I bake.py --out ../web/world
     python3 -I bake.py --out ../web/world --surroundings-only   (rebake water, roads and land cover only)
"""
import argparse, csv, hashlib, json, math, os, struct, sys, urllib.request, zipfile, datetime
import importlib.util
import numpy as np
import rasterio
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin

HERE = os.path.dirname(os.path.abspath(__file__))
# Loaded by path: `python3 -I` keeps this directory (and the downloads under it) off the import path.
_spec = importlib.util.spec_from_file_location("surroundings", os.path.join(HERE, "surroundings.py"))
surroundings = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(surroundings)
INPUTS = os.path.join(HERE, "inputs")
DEM_URL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif"
GEOID_URL = "https://cdn.proj.org/us_noaa_g2018u0.tif"
NASR_URL = "https://nfdc.faa.gov/webContent/28DaySub/extra/{cycle}_APT_CSV.zip"
# Layout constants are those of @ephem/core (packages/core/src/block.ts), which evaluates the blocks.
DE440 = {"url": "https://ssd.jpl.nasa.gov/ftp/eph/planets/Linux/de440/linux_p1550p2650.440",
         "sha256": "29915576d0a6555766b99485ac3056ee415e86df4fce282611c31afb329ad062",
         "jd_start": 2287184.5, "block_days": 32, "rec_bytes": 8144, "blocks": 12556}
MAGIC = b"SIMTILE1"
HEIGHT_SCALE, HEIGHT_OFFSET = 0.1, -500.0   # u16 covers -500 m to 6053.5 m in 0.1 m steps
GEOID_LATTICE = 6

def fnv1a64(data: bytes) -> int:
    h = 0xcbf29ce484222325
    for chunk in (data[i:i + (1 << 20)] for i in range(0, len(data), 1 << 20)):
        for b in chunk:
            h = ((h ^ b) * 0x100000001b3) & 0xFFFFFFFFFFFFFFFF
    return h

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

def fetch(url, name):
    path = os.path.join(INPUTS, name)
    if not os.path.exists(path):
        print("fetching", url)
        urllib.request.urlretrieve(url, path)
    return path

def head(url):
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD")) as r:
        return {"url": url, "bytes": int(r.headers["Content-Length"]), "etag": r.headers.get("ETag", "").strip('"'),
                "last_modified": r.headers.get("Last-Modified", "")}

def dem_tiles(south, west, north, east):
    """USGS names a 1-degree tile by its north-west corner."""
    for lat in range(math.floor(south), math.ceil(north)):
        for lon in range(math.floor(west), math.ceil(east)):
            yield f"n{lat + 1:02d}w{-lon:03d}"

def bake_terrain(south, west, size_deg, step_arcsec):
    step = step_arcsec / 3600.0
    n = round(size_deg / step) + 1                       # nodes on both edges
    north = south + (n - 1) * step
    # Target grid: each node is a pixel centre, row 0 at the north edge (flipped when written).
    target = from_origin(west - step / 2, north + step / 2, step, step)
    orthometric = np.full((n, n), np.nan, dtype=np.float64)
    sources = []
    for name in dem_tiles(south, west, north, west + (n - 1) * step):
        url = DEM_URL.format(t=name)
        sources.append(head(url))
        with rasterio.open("/vsicurl/" + url) as src:
            part = np.full((n, n), np.nan, dtype=np.float64)
            reproject(rasterio.band(src, 1), part, dst_transform=target, dst_crs=src.crs, dst_nodata=np.nan,
                      resampling=Resampling.average)
            orthometric = np.where(np.isnan(orthometric), part, orthometric)
            sources[-1]["crs"] = str(src.crs)
    if np.isnan(orthometric).any():
        raise SystemExit(f"DEM has {int(np.isnan(orthometric).sum())} empty nodes in the tile")

    geoid_path = fetch(GEOID_URL, "us_noaa_g2018u0.tif")
    with rasterio.open(geoid_path) as g:
        lats = np.linspace(south, north, GEOID_LATTICE)
        lons = np.linspace(west, west + (n - 1) * step, GEOID_LATTICE)
        lattice = np.array([[next(g.sample([(lon if g.bounds.left <= lon else lon + 360, lat)]))[0] for lon in lons] for lat in lats], dtype=np.float64)
        # GEOID18 is smooth at this scale: bilinear from the lattice to every node.
        fy = np.linspace(0, GEOID_LATTICE - 1, n)[::-1]   # row 0 is north
        fx = np.linspace(0, GEOID_LATTICE - 1, n)
        y0 = np.clip(np.floor(fy).astype(int), 0, GEOID_LATTICE - 2); x0 = np.clip(np.floor(fx).astype(int), 0, GEOID_LATTICE - 2)
        ty = (fy - y0)[:, None]; tx = (fx - x0)[None, :]
        undulation = (lattice[y0][:, x0] * (1 - ty) * (1 - tx) + lattice[y0][:, x0 + 1] * (1 - ty) * tx
                      + lattice[y0 + 1][:, x0] * ty * (1 - tx) + lattice[y0 + 1][:, x0 + 1] * ty * tx)
    ellipsoidal = orthometric + undulation

    raw = np.round((ellipsoidal[::-1] - HEIGHT_OFFSET) / HEIGHT_SCALE)      # row 0 south
    if raw.min() < 0 or raw.max() > 65535:
        raise SystemExit("heights out of range for the tile encoding")
    body = (MAGIC + struct.pack("<II", n, n) + struct.pack("<ddd", south, west, step)
            + struct.pack("<dd", HEIGHT_SCALE, HEIGHT_OFFSET)
            + struct.pack("<II", GEOID_LATTICE, GEOID_LATTICE) + lattice.astype("<f4").tobytes()
            + raw.astype("<u2").tobytes())
    tile = body + struct.pack("<Q", fnv1a64(body))
    info = {
        "south": south, "west": west, "north": north, "east": west + (n - 1) * step, "step_arcsec": step_arcsec,
        "rows": n, "cols": n, "fingerprint": f"{fnv1a64(body):016x}",
        "height": {"reference": "ellipsoid", "min_m": float(ellipsoidal.min()), "max_m": float(ellipsoidal.max())},
        "orthometric": {"min_m": float(orthometric.min()), "max_m": float(orthometric.max())},
        "geoid": {"model": "GEOID18", "min_m": float(lattice.min()), "max_m": float(lattice.max())},
    }
    geoid_src = {"url": GEOID_URL, "sha256": sha256_file(geoid_path), "bytes": os.path.getsize(geoid_path)}
    return tile, info, sources, geoid_src

# Code tables from the FAA NASR record layout shipped in the same zip ("APT DATA LAYOUT.pdf",
# "Landing Facility Data, CSV Record Layout", information effective 09/03/2026). Meanings are copied
# verbatim. A code that is not listed there is carried through with "meaning": null, never guessed.
LAYOUT_DOC = "APT DATA LAYOUT.pdf"
RWY_LGT_CODE = {"HIGH": "HIGH", "MED": "MEDIUM", "LOW": "LOW", "FLD": "FLOOD", "NSTD": "NON-STANDARD LIGHTING SYSTEM",
                "PERI": "PERIMETER", "STRB": "STROBE", "NONE": "NO EDGE LIGHTING SYSTEM"}
RWY_MARKING_TYPE_CODE = {"PIR": "PRECISION INSTRUMENT", "NPI": "NONPRECISION INSTRUMENT", "BSC": "BASIC", "NRS": "NUMBERS ONLY",
                         "NSTD": "NONSTANDARD (OTHER THAN NUMBERS ONLY)", "BUOY": "BUOYS (SEAPLANE BASE)",
                         "STOL": "SHORT TAKEOFF AND LANDING", "NONE": "NONE"}
# The layout lists G, F and P; the data spells the words out. Both are decoded.
RWY_MARKING_COND = {"G": "GOOD", "F": "FAIR", "P": "POOR", "GOOD": "GOOD", "FAIR": "FAIR", "POOR": "POOR"}
VGSI_CODE = {
    "S2L": "2-BOX SAVASI ON LEFT SIDE OF RUNWAY", "S2R": "2-BOX SAVASI ON RIGHT SIDE OF RUNWAY",
    "V2L": "2-BOX VASI ON LEFT SIDE OF RUNWAY", "V2R": "2-BOX VASI ON RIGHT SIDE OF RUNWAY",
    "V4L": "4-BOX VASI ON LEFT SIDE OF RUNWAY", "V4R": "4-BOX VASI ON RIGHT SIDE OF RUNWAY",
    "V6L": "6-BOX VASI ON LEFT SIDE OF RUNWAY", "V6R": "6-BOX VASI ON RIGHT SIDE OF RUNWAY",
    "V12": "12-BOX VASI ON BOTH SIDES OF RUNWAY", "V16": "16-BOX VASI ON BOTH SIDES OF RUNWAY",
    "P2L": "2-LGT PAPI ON LEFT SIDE OF RUNWAY", "P2R": "2-LGT PAPI ON RIGHT SIDE OF RUNWAY",
    "P4L": "4-LGT PAPI ON LEFT SIDE OF RUNWAY", "P4R": "4-LGT PAPI ON RIGHT SIDE OF RUNWAY",
    "NSTD": "NONSTANDARD VASI SYSTEM",
    "PVT": "PRIVATELY OWNED APPROACH SLOPE INDICATOR LIGHT SYSTEM ON A PUBLIC USE AIRPORT THAT IS INTENDED FOR PRIVATE USE ONLY",
    "VAS": "NON-SPECIFIC VASI SYSTEM", "NONE": "NO APPROACH SLOPE LIGHT SYSTEM", "N": "NO APPROACH SLOPE LIGHT SYSTEM",
    "TRIL": "TRI-COLOR VASI ON LEFT SIDE OF RUNWAY", "TRIR": "TRI-COLOR VASI ON RIGHT SIDE OF RUNWAY",
    "PSIL": "PULSATING/STEADY BURNING VASI ON LEFT SIDE OF RUNWAY", "PSIR": "PULSATING/STEADY BURNING VASI ON RIGHT SIDE OF RUNWAY",
    "PNIL": "SYSTEM OF PANELS ON LEFT SIDE OF RUNWAY THAT MAY OR MAY NOT BE LIGHTED",
    "PNIR": "SYSTEM OF PANELS ON RIGHT SIDE OF RUNWAY THAT MAY OR MAY NOT BE LIGHTED"}
APCH_LGT_SYSTEM_CODE = {
    "AFOVRN": "AIR FORCE OVERRUN 1000-FOOT STANDARD APPROACH LIGHTING SYSTEM",
    "ALSAF": "3,000 FOOT HIGH INTENSITY APPROACH LIGHTING SYSTEM WITH CENTERLINE SEQUENCE FLASHERS.",
    "ALSF1": "STANDARD 2,400 FOOT HIGH INTENSITY APPROACH LIGHTING SYSTEM WITH SEQUENCED FLASHERS, CATEGORY I CONFIG.",
    "ALSF2": "STANDARD 2,400 FOOT HIGH INTENSITY APPROACH LIGHTING SYSTEM WITH SEQUENCED FLASHERS, CATEGORY II OR III CONFIGURATION",
    "MALS": "1,400 FOOT MEDIUM INTENSITY APPROACH LIGHTING SYSTEM",
    "MALSF": "1,400 FOOT MEDIUM INTENSITY APPROACH LIGHTING SYSTEM WITH SEQUENCED FLASHERS",
    "MALSR": "1,400 FOOT MEDIUM INTENSITY APPROACH LIGHTING SYSTEM WITH RUNWAY ALIGNMENT INDICATOR LIGHTS",
    "RAIL": "RUNWAY ALIGNMENT INDICATOR LIGHTS", "SALS": "SHORT APPROACH LIGHTING SYSTEM",
    "SALSF": "SHORT APPROACH LIGHTING SYSTEM WITH SEQUENCE FLASHING LIGHTS", "SSALS": "SIMPLIFIED SHORT APPROACH LIGHTING SYSTEM",
    "SSALF": "SIMPLIFIED SHORT APPROACH LIGHTING SYSTEM WITH SEQUENCED FLASHERS",
    "SSALR": "SIMPLIFIED SHORT APPROACH LIGHTING SYSTEM WITH RUWNAY ALIGNMENT INDICATOR LIGHTS",
    "ODALS": "OMNIDIRECTIONAL APPROACH LIGHTING SYSTEM", "RLLS": "RUNWAY LEAD-IN LIGHT SYSTEM",
    "MIL OVRN": "MILITARY OVERRUN", "NSTD": "ALL OTHERS", "NONE": "NO APPROACH LIGHTING IS AVAILABLE"}
YES_NO = {"Y": "YES", "N": "NO"}
ILS_TYPE = {"ILS": "INSTRUMENT LANDING SYSTEM", "MLS": "MICROWAVE LANDING SYSTEM", "SDF": "SIMPLIFIED DIRECTIONAL FACILITY",
            "LOCALIZER": "LOCALIZER", "LDA": "LOCALIZER-TYPE DIRECTIONAL AID", "ISMLS": "INTERIM STANDARD MICROWAVE LANDING SYSTEM",
            "ILS/DME": "INSTRUMENT LANDING SYSTEM/DISTANCE MEASURING EQUIPMENT",
            "SDF/DME": "SIMPLIFIED DIRECTIONAL FACILITY DISTANCE MEASURING EQUIPMENT", "LOC/DME": "LOCALIZER/DISTANCE MEASURING EQUIPMENT",
            "LOC/GS": "LOCALIZER/GLIDE SLOPE", "LDA/DME": "LOCALIZER-TYPE DIRECTIONAL AID DISTANCE MEASURING EQUIPMENT"}
BCN_LENS_COLOR = {"WG": "WHITE-GREEN (LIGHTED LAND AIRPORT)", "WY": "WHITE-YELLOW (LIGHTED SEAPLANE BASE)",
                  "WGY": "WHITE-GREEN-YELLOW (HELIPORT)", "SWG": "SPLIT-WHITE-GREEN (LIGHTED MILITARY AIRPORT)",
                  "W": "WHITE (UNLIGHTED LAND AIRPORT)", "Y": "YELLOW (UNLIGHTED SEAPLANE BASE)", "G": "GREEN (LIGHTED LAND AIRPORT)",
                  "N": "NONE"}

def coded(table, raw):
    """A NASR code as {code, meaning}; None when the field is blank. Unknown codes keep a null meaning."""
    raw = (raw or "").strip()
    if not raw:
        return None
    return {"code": raw, "meaning": table.get(raw)}

def glide_path_angle(raw):
    """The layout says hundredths of a degree, but every value in the file lies between 2 and 7, which only
    makes sense in degrees (a 3-degree PAPI is coded "3"). Read as degrees; refuse anything outside that range."""
    if not raw:
        return None
    value = float(raw)
    if not 1.0 <= value <= 10.0:
        raise SystemExit(f"visual glide path angle {raw!r} is not a plausible angle in degrees")
    return {"raw": raw, "degrees": value}

def bake_airports(cycle, south, west, north, east):
    zip_path = fetch(NASR_URL.format(cycle=cycle), f"{cycle}_APT_CSV.zip")
    def rows(member):
        with zipfile.ZipFile(zip_path) as z, z.open(member) as f:
            yield from csv.DictReader(line.decode("latin-1") for line in f)
    num = lambda s: float(s) if s not in ("", None) else None
    airports = {}
    for r in rows("APT_BASE.csv"):
        lat, lon = num(r["LAT_DECIMAL"]), num(r["LONG_DECIMAL"])
        if lat is None or not (south <= lat <= north and west <= lon <= east):
            continue
        airports[r["SITE_NO"]] = {"id": r["ARPT_ID"], "name": r["ARPT_NAME"].title(), "city": r["CITY"].title(), "kind": r["SITE_TYPE_CODE"],
                                  "use": r["FACILITY_USE_CODE"], "lat": lat, "lon": lon, "elevation_ft": num(r["ELEV"]),
                                  "magnetic_variation": (r["MAG_VARN"] + r["MAG_HEMIS"]) if r["MAG_VARN"] else None,
                                  # NASR gives the beacon's colour and schedule but not its position.
                                  "beacon": {"lens": coded(BCN_LENS_COLOR, r["BCN_LENS_COLOR"]), "schedule": r["BCN_LGT_SKED"] or None},
                                  "lighting_schedule": r["LGT_SKED"] or None, "remarks": [], "runways": {}}
    for r in rows("APT_RWY.csv"):
        if r["SITE_NO"] in airports:
            airports[r["SITE_NO"]]["runways"][r["RWY_ID"]] = {"id": r["RWY_ID"], "length_ft": num(r["RWY_LEN"]), "width_ft": num(r["RWY_WIDTH"]),
                                                              "surface": r["SURFACE_TYPE_CODE"], "condition": r["COND"] or None,
                                                              "edge_lights": coded(RWY_LGT_CODE, r["RWY_LGT_CODE"]), "ends": []}
    for r in rows("APT_RWY_END.csv"):
        a = airports.get(r["SITE_NO"])
        if a is None or r["RWY_ID"] not in a["runways"] or num(r["LAT_DECIMAL"]) is None:
            continue
        displaced = None
        if num(r["DISPLACED_THR_LEN"]):
            displaced = {"length_ft": num(r["DISPLACED_THR_LEN"]), "lat": num(r["LAT_DISPLACED_THR_DECIMAL"]),
                         "lon": num(r["LONG_DISPLACED_THR_DECIMAL"]), "elevation_ft": num(r["DISPLACED_THR_ELEV"])}
        a["runways"][r["RWY_ID"]]["ends"].append({
            "id": r["RWY_END_ID"], "lat": num(r["LAT_DECIMAL"]), "lon": num(r["LONG_DECIMAL"]), "elevation_ft": num(r["RWY_END_ELEV"]),
            "true_heading": num(r["TRUE_ALIGNMENT"]), "displaced_ft": num(r["DISPLACED_THR_LEN"]) or 0.0,
            "displaced_threshold": displaced, "touchdown_zone_elevation_ft": num(r["TDZ_ELEV"]),
            "ils": coded(ILS_TYPE, r["ILS_TYPE"]),
            "marking": coded(RWY_MARKING_TYPE_CODE, r["RWY_MARKING_TYPE_CODE"]),
            "marking_condition": coded(RWY_MARKING_COND, r["RWY_MARKING_COND"]),
            "vgsi": coded(VGSI_CODE, r["VGSI_CODE"]),
            "glide_path_angle": glide_path_angle(r["VISUAL_GLIDE_PATH_ANGLE"]),
            "threshold_crossing_height_ft": num(r["THR_CROSSING_HGT"]),
            "approach_lights": coded(APCH_LGT_SYSTEM_CODE, r["APCH_LGT_SYSTEM_CODE"]),
            "reil": coded(YES_NO, r["RWY_END_LGTS_FLAG"]),
            "centerline_lights": coded(YES_NO, r["CNTRLN_LGTS_AVBL_FLAG"]),
            "touchdown_zone_lights": coded(YES_NO, r["TDZ_LGT_AVBL_FLAG"]),
            "landing_distance_available_ft": num(r["LNDG_DIST_AVBL"]), "remarks": []})
    # Free-text remarks that qualify an airport, runway or runway end, carried verbatim and not interpreted.
    for r in rows("APT_RMK.csv"):
        a = airports.get(r["SITE_NO"])
        if a is None:
            continue
        note = {"column": r["REF_COL_NAME"], "text": r["REMARK"]}
        ends = [e for rw in a["runways"].values() for e in rw["ends"] if e["id"] == r["ELEMENT"]]
        if r["TAB_NAME"].startswith("RUNWAY_END") and ends:
            ends[0]["remarks"].append(note)
        elif r["TAB_NAME"] == "AIRPORT" and r["REF_COL_NAME"] in ("LGT_SKED", "BCN_LGT_SKED"):
            a["remarks"].append(note)
    out = []
    for a in airports.values():
        a["runways"] = [rw for rw in a["runways"].values() if len(rw["ends"]) == 2 and all(e["true_heading"] is not None for e in rw["ends"])]
        if a["runways"]:
            out.append(a)
    out.sort(key=lambda a: a["id"])
    with zipfile.ZipFile(zip_path) as z:
        layout = {"member": LAYOUT_DOC, "sha256": hashlib.sha256(z.read(LAYOUT_DOC)).hexdigest(),
                  "title": "Landing Facility Data, Comma-Separated Values (CSV) Record Layout (APT files), information effective 09/03/2026"}
    return out, {"url": NASR_URL.format(cycle=cycle), "sha256": sha256_file(zip_path), "bytes": os.path.getsize(zip_path), "cycle": cycle,
                 "code_tables": layout}

def bake_ephemeris(first_day, count):
    """`count` consecutive DE440 blocks starting one block before `first_day` (UTC)."""
    day = datetime.datetime.fromisoformat(first_day).replace(tzinfo=datetime.timezone.utc)
    jd = day.timestamp() / 86400 + 2440587.5
    first = math.floor((jd - DE440["jd_start"]) / DE440["block_days"]) - 1
    if first < 0 or first + count > DE440["blocks"]:
        raise SystemExit("requested dates are outside DE440")
    lo, hi = (2 + first) * DE440["rec_bytes"], (2 + first + count) * DE440["rec_bytes"] - 1
    req = urllib.request.Request(DE440["url"], headers={"Range": f"bytes={lo}-{hi}"})
    with urllib.request.urlopen(req) as r:
        data = r.read()
    if len(data) != count * DE440["rec_bytes"]:
        raise SystemExit(f"JPL returned {len(data)} bytes, expected {count * DE440['rec_bytes']}")
    # Every block begins with the Julian dates it spans: a cheap proof the bytes are the blocks we asked for.
    for k in range(count):
        t0, t1 = struct.unpack_from("<dd", data, k * DE440["rec_bytes"])
        want = DE440["jd_start"] + (first + k) * DE440["block_days"]
        if t0 != want or t1 != want + DE440["block_days"]:
            raise SystemExit(f"block {first + k} spans JD {t0} to {t1}, expected {want}")
    iso = lambda j: datetime.datetime.fromtimestamp((j - 2440587.5) * 86400, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    start_jd = DE440["jd_start"] + first * DE440["block_days"]
    info = {"first_block": first, "blocks": count, "block_bytes": DE440["rec_bytes"],
            "covers": [iso(start_jd), iso(start_jd + count * DE440["block_days"])]}
    source = {"url": DE440["url"], "file_sha256": DE440["sha256"], "byte_range": [lo, hi], "evaluator": "@ephem/core (web/vendor/ephem-core.js)"}
    return data, info, source

def bake_surroundings(args, world, tile):
    entries, sources = surroundings.bake(args.out, INPUTS, world, tile, args.tiger_year, args.nlcd_year)
    world.update(entries)
    world["sources"].update(sources)
    world["format"] = 3
    for kind, e in entries.items():
        print(f"{kind} {e['file']}: {e['bytes']} bytes")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--south", type=float, default=40.95)
    ap.add_argument("--west", type=float, default=-73.85)
    ap.add_argument("--size", type=float, default=0.25, help="tile edge in degrees")
    ap.add_argument("--step", type=float, default=1.0, help="posting in arc-seconds")
    ap.add_argument("--cycle", default="29_Oct_2026", help="NASR cycle effective date")
    ap.add_argument("--ephemeris-from", default="2026-11-25", help="first UTC day the ephemeris must cover")
    ap.add_argument("--ephemeris-blocks", type=int, default=14, help="number of 32-day DE440 blocks")
    ap.add_argument("--tiger-year", type=int, default=2025, help="TIGER/Line release for roads")
    ap.add_argument("--nlcd-year", type=int, default=2025, help="Annual NLCD product year for land cover")
    ap.add_argument("--surroundings-only", action="store_true", help="keep the tile, airports and ephemeris; rebake water, roads, land cover")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True); os.makedirs(INPUTS, exist_ok=True)
    if args.surroundings_only:
        path = os.path.join(args.out, "world.json")
        world = json.load(open(path))
        tile = surroundings.Tile(open(os.path.join(args.out, world["terrain"]["file"]), "rb").read())
        bake_surroundings(args, world, tile)
        json.dump(world, open(path, "w"), indent=1)
        return

    tile, info, dem_sources, geoid_src = bake_terrain(args.south, args.west, args.size, args.step)
    sha = hashlib.sha256(tile).hexdigest()
    name = f"N{args.south:05.2f}W{-args.west:06.2f}-{args.step:g}s-{sha[:12]}.simtile.bin"
    for old in os.listdir(args.out):
        if old.endswith(".simtile.bin"):
            os.remove(os.path.join(args.out, old))
    open(os.path.join(args.out, name), "wb").write(tile)
    airports, nasr_src = bake_airports(args.cycle, info["south"], info["west"], info["north"], info["east"])
    eph, eph_info, eph_src = bake_ephemeris(args.ephemeris_from, args.ephemeris_blocks)
    eph_sha = hashlib.sha256(eph).hexdigest()
    eph_name = f"de440-b{eph_info['first_block']}-n{eph_info['blocks']}-{eph_sha[:12]}.bin"
    for old in os.listdir(args.out):
        if old.startswith("de440-"):
            os.remove(os.path.join(args.out, old))
    open(os.path.join(args.out, eph_name), "wb").write(eph)
    world = {
        "format": 2,
        "terrain": {"file": name, "sha256": sha, "bytes": len(tile), **info},
        "airports": airports,
        "ephemeris": {"file": eph_name, "sha256": eph_sha, "bytes": len(eph), **eph_info},
        "sources": {"dem": {"product": "USGS 3DEP 1/3 arc-second", "vertical_datum": "NAVD88", "files": dem_sources},
                    "geoid": geoid_src, "nasr": nasr_src, "ephemeris": eph_src},
        "notes": ["Horizontal datum NAD83 is treated as WGS84 (about 1 m).",
                  "NASR visual glide path angles are stored in degrees: the record layout says hundredths of a degree, the data does not.",
                  "Heights are NAVD88 + GEOID18, i.e. NAD83 ellipsoidal, treated as WGS84 ellipsoidal (about 1 m)."],
    }
    bake_surroundings(args, world, surroundings.Tile(tile))
    json.dump(world, open(os.path.join(args.out, "world.json"), "w"), indent=1)
    print(f"tile {name}: {info['rows']}x{info['cols']} nodes, {len(tile)} bytes, heights {info['orthometric']['min_m']:.1f} to {info['orthometric']['max_m']:.1f} m NAVD88, "
          f"geoid {info['geoid']['min_m']:.2f} to {info['geoid']['max_m']:.2f} m")
    print(f"ephemeris {eph_name}: DE440 blocks {eph_info['first_block']} to {eph_info['first_block'] + eph_info['blocks'] - 1}, {eph_info['covers'][0][:10]} to {eph_info['covers'][1][:10]}")
    print(f"airports in tile: {', '.join(a['id'] + ' (' + str(len(a['runways'])) + ' rwy)' for a in airports)}")

if __name__ == "__main__":
    main()
