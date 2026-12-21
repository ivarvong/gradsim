"""The bake as one pipeline. Two commands, each reproducible from a clean cache given network access:

  python3 -I bake/pipeline.py conus  [--out web/world/conus] [--tree DIR] [--terrain-depth 7] [--color-depth *:7]
                                     [--aux-depth 7] [--physics-step 30] [--publish terrain:7,night:7,color11:7,...]
      The continental base (bake/conus.py): a tile pyramid of terrain, satellite colour by month, night lights and
      water, the coarse CONUS physics tile; the full tree of per-tile files under --tree (for a tile host: docs/serving.md)
      and the published copy under --out: the levels the published page carries, in packs.
  python3 -I bake/pipeline.py region KBAB [--out web/world/kbab] [--size 0.25] [--step 1]
      A basic flyable region for any US airport by its FAA identifier (bake/region.py): the 1" physics tile (SIMTILE1),
      FAA NASR runways and their aids, FAA Airport Mapping surfaces where the FAA publishes them, NAIP imagery, NHD water,
      TIGER roads, NLCD land cover. No lidar objects.

Every stage is a pure function of cached inputs (bake/cache.py): a stage's output is named by the hash of its code
version, parameters and the fingerprints of its inputs, so a rerun reuses what has not changed. Outputs are
content-addressed (file names carry their SHA-256) and listed in a manifest with their sources; bake/verify.py checks
each product against facts independent of it.
"""
import argparse, hashlib, importlib.util, json, os, shutil, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod


def parse_depths(text):
    """'11:6,12:6,*:3' -> {11: 6, 12: 6, '*': 3}"""
    out = {}
    for part in text.split(","):
        k, v = part.split(":")
        out["*" if k == "*" else int(k)] = int(v)
    return out


def conus(args):
    conus_m = _load("conus"); pack = _load("conus_pack")
    tree = args.tree
    os.makedirs(tree, exist_ok=True)
    if args.publish_only:
        # The last stage alone, from the tree a previous run left (its tree.json): a new published selection.
        pack.publish(tree, args.out, args.publish, args.physics_publish, json.load(open(os.path.join(tree, "tree.json"))), extras(conus_m))
        return
    t0 = time.time()
    manifest = {"format": "conus-1", "layers": {}, "created_by": "bake/pipeline.py conus"}
    levels, keys = conus_m.bake_terrain(tree, args.terrain_depth)
    manifest["layers"]["terrain"] = {"levels": levels, "inputs": keys}
    depths = parse_depths(args.color_depth)
    months = [m for m in range(1, 13) if depths.get(m, depths.get("*", -1)) >= 0]
    manifest["layers"]["color"] = {}
    for mm in months:
        lv, keys = conus_m.bake_color(tree, mm, depths.get(mm, depths["*"]), args.color_quality)
        manifest["layers"]["color"][f"{mm:02d}"] = {"levels": lv, "inputs": keys}
    lv, keys = conus_m.bake_night(tree, args.aux_depth)
    manifest["layers"]["night"] = {"levels": lv, "inputs": keys}
    manifest["physics"] = conus_m.bake_physics(tree, args.physics_step)
    json.dump(manifest, open(os.path.join(tree, "tree.json"), "w"), indent=0)
    print(f"tree baked in {time.time() - t0:.0f} s", flush=True)
    pack.publish(tree, args.out, args.publish, args.physics_publish, manifest, extras(conus_m))


def extras(conus_m):
    """What the page needs besides the tiles: the geoid grid, the albedo basis, the sources (terms verbatim, dates), and
    the colour match at the edge of every region with a photo pyramid (web/world/regions.json)."""
    world = os.path.join(ROOT, "web", "world")
    regions, seams = [], {}
    for r in json.load(open(os.path.join(world, "regions.json")))["regions"]:
        d = os.path.dirname(os.path.join(world, r["manifest"]))
        try:
            w = json.load(open(os.path.join(d, "world.json")))
        except OSError:
            continue
        if w.get("base_only") or not w.get("imagery"):
            continue
        t = w["terrain"]
        regions.append({"id": r["id"], "south": t["south"], "west": t["west"], "north": t["north"], "east": t["east"]})
        seams[r["id"]] = conus_m.seam_correction(d)
    sources = conus_m.SOURCES
    sources["black_marble"]["dates"] = conus_m.fetch.NIGHT_DATES
    return {"geoid": conus_m.geoid_grid(1.0),
            "albedo": {"gain": 1.0, "basis": "Blue Marble's sRGB decoded to linear taken as visible reflectance (MODIS-derived: "
                       "Stockli et al. 2005), mapped 2c/(1+c) (bake/conus.py bmng_albedo); regions matched at their edges (seams)",
                       "regions_august_ratio": conus_m.albedo_calibration(regions)["regions"]},
            "sources": sources, "seams": seams}


def region(args):
    reg = _load("region")
    reg.bake_region(args.airport, args.out or os.path.join(ROOT, "web", "world", args.airport.lower()), args)


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("conus")
    c.add_argument("--out", default=os.path.join(ROOT, "web", "world", "conus"))
    c.add_argument("--tree", default=os.path.join(HERE, "inputs", "conus-tree"))
    c.add_argument("--terrain-depth", type=int, default=7)
    c.add_argument("--color-depth", default="*:7", help="month:depth list, '*' for the other months")
    c.add_argument("--color-quality", type=int, default=72)
    c.add_argument("--aux-depth", type=int, default=7, help="depth of the night-light tiles")
    c.add_argument("--physics-step", type=float, default=30)
    c.add_argument("--publish", default="terrain:7,night:7,color11:7,color12:6,color*:4",
                   help="what the published copy carries, layer:depth (the rest is for a tile host)")
    c.add_argument("--publish-only", action="store_true", help="only the last stage: publish from the existing tree")
    c.add_argument("--physics-publish", type=float, default=180, help="posting (arc-seconds) of the physics tile in the published copy")
    r = sub.add_parser("region")
    r.add_argument("airport")
    r.add_argument("--out", default=None)
    r.add_argument("--size", type=float, default=0.25)
    r.add_argument("--step", type=float, default=1.0)
    r.add_argument("--terrain-only", action="store_true", help="build the physics tile, airport record and shared sky only")
    r.add_argument("--skip-surroundings", action="store_true", help="omit vector roads, water and land cover when the upstream services are unavailable")
    r.add_argument("--cycle", default="29_Oct_2026")
    args = ap.parse_args()
    if args.cmd == "conus":
        conus(args)
    else:
        region(args)


if __name__ == "__main__":
    main()
