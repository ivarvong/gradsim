"""A basic flyable region for any US airport by its FAA identifier (bake/pipeline.py region <ID>).

Stages, each the existing bake for that product run on the region (their headers cite their sources and methods):
  1. airport    FAA NASR (28-day cycle): the airport's reference point, runways and ends (bake/bake.py bake_airports)
  2. terrain    USGS 3DEP 1/3 arc-second DEM + NOAA GEOID18 at 1" over a square tile centred on the reference point
                (bake.py bake_terrain): SIMTILE1, the physics tile the core reads
  3. ephemeris  shared with the other regions (web/world/de440-*.bin, referenced as ../)
  4. surroundings  USGS NHD water, Census TIGER/Line roads (the airport's state from NASR), MRLC Annual NLCD land cover
                (bake/surroundings.py)
  5. surfaces   FAA AIS Airport Mapping runway, taxiway and apron polygons (bake/airport.py), when the FAA publishes them
                for the airport; otherwise the runways are NASR's rectangles (the layers draw what the manifest lists)
  6. imagery    USDA NAIP via USGS The National Map (bake/imagery.py): levels 0-4 over the tile, 5-8 near the runways and
                along every final; the registration of the photo at a threshold (bake/registration.py)
No lidar objects (trees, buildings): optional for a new region, not baked here. Each stage writes content-addressed
files and its manifest entry; bake/verify.py checks the region against NASR (runway length and heading), a published
threshold elevation and the photo's registration.
"""
import importlib.util, json, math, os, sys, csv, io, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod

# FIPS codes of the states (Census), for TIGER/Line's state files.
FIPS = {"AL": "01", "AZ": "04", "AR": "05", "CA": "06", "CO": "08", "CT": "09", "DE": "10", "DC": "11", "FL": "12", "GA": "13", "ID": "16",
        "IL": "17", "IN": "18", "IA": "19", "KS": "20", "KY": "21", "LA": "22", "ME": "23", "MD": "24", "MA": "25", "MI": "26", "MN": "27",
        "MS": "28", "MO": "29", "MT": "30", "NE": "31", "NV": "32", "NH": "33", "NJ": "34", "NM": "35", "NY": "36", "NC": "37", "ND": "38",
        "OH": "39", "OK": "40", "OR": "41", "PA": "42", "RI": "44", "SC": "45", "SD": "46", "TN": "47", "TX": "48", "UT": "49", "VT": "50",
        "VA": "51", "WA": "53", "WV": "54", "WI": "55", "WY": "56"}


def find_airport(cycle, ident):
    """NASR's base record of an airport by FAA identifier (BAB) or ICAO identifier (KBAB)."""
    bake = _load("bake")
    path = bake.fetch(bake.NASR_URL.format(cycle=cycle), f"{cycle}_APT_CSV.zip")
    with zipfile.ZipFile(path) as z:
        for row in csv.DictReader(io.TextIOWrapper(z.open("APT_BASE.csv"), encoding="latin-1")):
            if row["ARPT_ID"] == ident or row.get("ICAO_ID") == ident:
                return row
    raise SystemExit(f"no airport {ident} in NASR cycle {cycle}")


def bake_region(ident, out, args):
    bake = _load("bake"); surroundings = _load("surroundings")
    os.makedirs(out, exist_ok=True)
    base = find_airport(args.cycle, ident)
    lat, lon = float(base["LAT_DECIMAL"]), float(base["LONG_DECIMAL"])
    size, step = args.size, args.step
    south = round(lat - size / 2, 2); west = round(lon - size / 2, 2)
    print(f"{base['ARPT_NAME']} ({base['ARPT_ID']}/{base.get('ICAO_ID')}): ARP {lat:.6f}, {lon:.6f}; tile N{south} W{-west} {size} deg at {step}\"", flush=True)
    # 2. Terrain (the physics tile).
    tile, info, dem_sources, geoid_src = bake.bake_terrain(south, west, size, step)
    import hashlib
    sha = hashlib.sha256(tile).hexdigest()
    name = f"N{south:05.2f}W{-west:06.2f}-{step:g}s-{sha[:12]}.simtile.bin"
    for old in os.listdir(out):
        if old.endswith(".simtile.bin"): os.remove(os.path.join(out, old))
    open(os.path.join(out, name), "wb").write(tile)
    # 1. Airports in the tile (NASR).
    airports, nasr_src = bake.bake_airports(args.cycle, info["south"], info["west"], info["north"], info["east"])
    airports.sort(key=lambda a: a["id"] != base["ARPT_ID"])           # the region's own airport first
    # 3. The shared ephemeris and stars.
    parent = json.load(open(os.path.join(os.path.dirname(out.rstrip("/")), "world.json")))
    shared = lambda e: {**e, "file": "../" + e["file"]}
    world = {"format": 3, "terrain": {"file": name, "sha256": sha, "bytes": len(tile), **info}, "airports": airports,
             "ephemeris": shared(parent["ephemeris"]), "stars": shared(parent["stars"]),
             "states": [FIPS[base["STATE_CODE"]]],
             "sources": {"dem": {"product": "USGS 3DEP 1/3 arc-second", "vertical_datum": "NAVD88", "files": dem_sources},
                         "geoid": geoid_src, "nasr": nasr_src, "ephemeris": parent["sources"]["ephemeris"]},
             "notes": ["Baked by bake/pipeline.py region " + ident + " (bake/region.py).",
                       "Horizontal datum NAD83 is treated as WGS84 (about 1 m).",
                       "Heights are NAVD88 + GEOID18, i.e. NAD83 ellipsoidal, treated as WGS84 ellipsoidal (about 1 m)."]}
    if args.terrain_only:
        world["notes"].append("Terrain and runway data only (--terrain-only).")
        json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
        return world
    # 4. Water, roads, land cover.
    if args.skip_surroundings:
        world["notes"].append("Baked without vector surroundings (--skip-surroundings).")
    else:
        entries, sources = surroundings.bake(out, bake.INPUTS, world, surroundings.Tile(tile), 2025, 2025)
        world.update(entries); world["sources"].update(sources)
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    # 5. The FAA's airport surfaces, where published.
    try:
        airport_mod = _load("airport")
        entry, source = airport_mod.bake(out, bake.INPUTS, world)
        world["airport_surfaces"] = entry; world["sources"]["airport_surfaces"] = source
    except Exception as e:                       # not every airport is in the FAA's Airport Mapping database
        world["notes"].append(f"No FAA Airport Mapping surfaces: {str(e)[:200]}")
        print("airport surfaces: none:", str(e)[:200], flush=True)
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    # 6. NAIP imagery, every final photographed, registration at the first runway's second end.
    rw = world["airports"][0]["runways"]
    ends = [(r["ends"][0]["id"], r["ends"][1]["id"]) for r in rw] + [(r["ends"][1]["id"], r["ends"][0]["id"]) for r in rw]
    world["imagery_options"] = {"colour_match": False, "finals": ends, "registration_end": rw[0]["ends"][1]["id"], "registration_method": "edges"}
    imagery = _load("imagery"); registration = _load("registration")
    entry, source = imagery.bake(out, bake.INPUTS, world)
    # The photo's mean linear luminance in the manifest itself: layers/imagery.js scales the photo to IMAGERY_ALBEDO by
    # `manifest.imagery.mean_linear_luminance` and falls back to 0.13 (Westchester's value) without it; a dry Californian
    # summer is 0.34 and would be drawn 2.6 times too bright.
    entry["mean_linear_luminance"] = json.load(open(os.path.join(out, entry["file"])))["mean_linear_luminance"]
    world["imagery"] = entry; world["sources"]["imagery"] = source
    try:
        entry["registration"] = registration.measure(out, world, world["imagery_options"]["registration_end"])
    except Exception as e:
        entry["registration"] = {"error": str(e)[:200]}
    json.dump(world, open(os.path.join(out, "world.json"), "w"), indent=1)
    print(json.dumps({"terrain": name, "airports": [a["id"] for a in airports], "imagery_tiles": entry["tiles"], "registration": entry.get("registration")}), flush=True)
    return world
