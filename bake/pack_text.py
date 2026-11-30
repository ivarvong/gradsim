"""Repack a web directory for hosts that only serve text and images: each binary world file becomes
a JSON wrapper holding the same bytes in base64. The loader checks the SHA-256 after decoding, so
the transport cannot change the data. The canonical files stay binary and content-addressed.
Run: python3 -I bake/pack_text.py web out/publish"""
import base64, json, os, shutil, sys

src, dst = sys.argv[1], sys.argv[2]
shutil.rmtree(dst, ignore_errors=True)
shutil.copytree(src, dst, ignore=shutil.ignore_patterns("*.bin"))
# Every region's manifest (web/world/regions.json): Westchester's world.json, and each other region's in its own directory.
regions_path = os.path.join(src, "world", "regions.json")
manifests = ["world.json"]
pipeline_regions = set()      # regions baked by bake/region.py: their photo tiles packed by size, not by 8 x 8 block
if os.path.exists(regions_path):
    for r in json.load(open(regions_path))["regions"]:
        if r["manifest"] not in manifests: manifests.append(r["manifest"])
        if r.get("baked_by") == "bake/region.py": pipeline_regions.add(r["manifest"])
BINARY = ("terrain", "ephemeris", "water", "roads", "landcover", "objects", "streets", "stars", "buildings", "canopy", "horizon", "horizon_cover", "cityheight")
def wrap(region_dir, out_dir, entry):
    if entry["file"].startswith("../"):
        return                                     # shared with the parent directory: wrapped there
    data = open(os.path.join(region_dir, entry["file"]), "rb").read()
    wrapper = {"encoding": "base64", "bytes": len(data), "sha256": entry["sha256"], "data": base64.b64encode(data).decode()}
    json.dump(wrapper, open(os.path.join(out_dir, entry["file"] + ".b64.json"), "w"))
for rel in manifests:
    region_dir = os.path.join(src, "world", os.path.dirname(rel)); out_dir = os.path.join(dst, "world", os.path.dirname(rel))
    world = json.load(open(os.path.join(src, "world", rel)))
    for kind in BINARY:
        if world.get(kind) is not None: wrap(region_dir, out_dir, world[kind])
    for entry in (world.get("skyline") or {}).get("files", []): wrap(region_dir, out_dir, entry)
    # Imagery: one file per tile is right for a host that serves any path, and too many files for one
    # that is published a file at a time. Here the tiles of each 8 x 8 block of a level (levels 0-2
    # together, level 3 alone) go end to end into one pack, named .webp because that is what the bytes are, and a
    # table says where each tile lies. The loader slices a tile out and checks the tile's own hash.
    imagery = world.get("imagery")
    if imagery is not None:
        tiles_dir = os.path.join(out_dir, imagery["dir"])
        index = json.load(open(os.path.join(region_dir, imagery["file"])))
        groups = {}
        if rel in pipeline_regions:
            # A region from the pipeline (bake/region.py): levels 0-3 as above, then the finer levels' tiles, level by
            # level in 8 x 8 block order, cut into packs of about 1.5 MB (the published file count stays bounded:
            # README, "The continental world"); a pack holds neighbouring blocks, so a view's tiles come in few fetches.
            cut, used, n = 1_500_000, 0, 0
            for k, x, y, _hash, size in sorted(index["tiles"], key=lambda t: (t[0], t[1] >> 3, t[2] >> 3, t[1], t[2])):
                if k <= 3:
                    groups.setdefault("p-0.webp" if k < 3 else "p-3.webp", []).append((k, x, y)); continue
                if used + size > cut and used > 0:
                    n += 1; used = 0
                used += size
                groups.setdefault(f"p-f{n}.webp", []).append((k, x, y))
        else:
            for k, x, y, _hash, _size in index["tiles"]:
                name = "p-0.webp" if k < 3 else "p-3.webp" if k == 3 else f"p-{k}-{x >> 3}-{y >> 3}.webp"
                groups.setdefault(name, []).append((k, x, y))
        names, where = sorted(groups), {}
        for p, name in enumerate(names):
            blob = bytearray()
            for k, x, y in sorted(groups[name]):
                tile = os.path.join(tiles_dir, f"{k}-{x}-{y}.webp")
                data = open(tile, "rb").read()
                where[f"{k}-{x}-{y}"] = [p, len(blob), len(data)]
                blob += data
                os.remove(tile)
            open(os.path.join(tiles_dir, name), "wb").write(blob)
        packs_file = imagery["file"].replace(".json", ".packs.json")
        json.dump({"packs": names, "where": where}, open(os.path.join(out_dir, packs_file), "w"), separators=(",", ":"))
        imagery["packs"] = {"file": packs_file, "count": len(names)}
    world["transport"] = "base64-json"
    json.dump(world, open(os.path.join(dst, "world", rel), "w"), indent=1)
# The continental base (bake/conus_pack.py): its tiles are already in packs (.webp) with JSON indexes; only the physics
# tile its manifest lists is binary.
conus_manifest = os.path.join(src, "world", "conus", "manifest.json")
if os.path.exists(conus_manifest):
    base = json.load(open(conus_manifest))
    if base.get("physics"):
        wrap(os.path.join(src, "world", "conus"), os.path.join(dst, "world", "conus"), base["physics"])
        base["transport"] = "base64-json"
        json.dump(base, open(os.path.join(dst, "world", "conus", "manifest.json"), "w"), indent=1)
# Aircraft assets (bake/aircraft.py): each binary entry of web/aircraft/aircraft.json wrapped the same way.
aircraft_manifest = os.path.join(src, "aircraft", "aircraft.json")
if os.path.exists(aircraft_manifest):
    planes = json.load(open(aircraft_manifest))
    for entry in planes.values():
        if isinstance(entry, dict) and entry.get("file", "").endswith(".bin"):
            data = open(os.path.join(src, "aircraft", entry["file"]), "rb").read()
            json.dump({"encoding": "base64", "bytes": len(data), "sha256": entry["sha256"], "data": base64.b64encode(data).decode()},
                      open(os.path.join(dst, "aircraft", entry["file"] + ".b64.json"), "w"))
    planes["transport"] = "base64-json"
    json.dump(planes, open(os.path.join(dst, "aircraft", "aircraft.json"), "w"), indent=1)
for root, _, files in os.walk(dst):
    for f in sorted(files):
        path = os.path.join(root, f)
        print(f"{os.path.getsize(path):>9}  {os.path.relpath(path, dst)}")
