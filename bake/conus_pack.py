"""The continental base's two layouts from one baked tree (bake/pipeline.py conus, last stage).

The tree (bake/inputs/conus-tree/, the tile host's layout; docs/serving.md): every tile its own immutable,
content-addressed file `<layer>/<z>/<x>/<y>.<sha12>.webp`, one index per layer and level `<layer>/<z>/index.<sha12>.json`
({ "tiles": { "x/y": [sha16, min, max] } }), and `tree.json`.

The published copy (web/world/conus/): the levels a static page carries (the `--publish` depths), packed: per layer
(per month for colour) one index `<layer>.index.<sha12>.json` holding every published level ({ "levels": { z: { "x/y":
[sha16, min, max, pack, offset, length] } }, "packs": [...] }) and packs of whole tiles end to end, named .webp (a host
that serves few file types accepts them; their bytes are WebP files one after another), cut at about 1.5 MB. The
manifest `world.json` lists each layer's published depth and index, and the tree's depth and per-level indexes for a
tile host (`?tiles=`), the sources with their terms, the albedo calibration, the night-light conversion, a coarse
EGM2008 geoid grid and the coarse physics tile: `manifest.json`. (`world.json` beside it is the base-only place's region
manifest, web/world/regions.json "conus".)
"""
import hashlib, importlib.util, json, math, os, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod

PACK_BYTES = 1_500_000


def sha_bytes(b):
    return hashlib.sha256(b).hexdigest()


def write_named(out_dir, stem, data, ext):
    sha = sha_bytes(data)
    name = f"{stem}.{sha[:12]}.{ext}"
    os.makedirs(os.path.dirname(os.path.join(out_dir, name)) or out_dir, exist_ok=True)
    open(os.path.join(out_dir, name), "wb").write(data)
    return {"file": name, "sha256": sha, "bytes": len(data)}


def parse_publish(text):
    out = {}
    for part in text.split(","):
        k, v = part.split(":")
        out[k] = int(v)
    return out


def tile_path(layer, z, key, rec):
    x, y = key.split("/")
    return f"{layer}/{z}/{x}/{y}.{rec['sha'][:12]}.webp"


def publish(tree, out_dir, publish_text, physics_step, tree_manifest, extra=None, place_step=600):
    conus = _load("conus")
    depths = parse_publish(publish_text)
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)
    layers = []
    tm = tree_manifest["layers"]
    layers.append(("terrain", "terrain", tm["terrain"]["levels"]))
    for mm, l in tm["color"].items():
        layers.append((f"color/{mm}", f"color{int(mm)}", l["levels"]))
    layers.append(("night", "night", tm["night"]["levels"]))
    man = {"format": "conus-1", "scheme": {"kind": "geographic quadtree", "level0": [2, 1], "level0_degrees": 180,
           "x": "east from 180 W", "y": "south from 90 N", "image": {"size": 256, "gutter": 8}, "aux": conus.AUX, "terrain_posts": 65},
           "extent": conus.EXT, "encodings": {"terrain": {"rgb": "v = R * 65536 + G * 256 + B; h = v / scale + offset (m above WGS-84)", **conus.HEIGHT_CODE},
           "night": {"grey": "night radiance code (nW cm-2 sr-1), lossy", **conus.NIGHT_CODE}, "color": {"rgb": "Blue Marble sRGB (lossy)", "a": "water fraction x 255 (lossless)"}},
           "layers": {"terrain": None, "color": {"months": {}}, "night": None}}
    for layer, pubkey, levels in layers:
        host_depth = max(int(z) for z in levels)
        pub_depth = depths.get(pubkey, depths.get("color*", 0) if pubkey.startswith("color") else 0)
        pub_depth = min(pub_depth, host_depth)
        # The tree's per-level indexes (for a tile host).
        host_levels = {}
        for z, recs in levels.items():
            ix = {"tiles": {k: [r["sha"], r.get("min", 0), r.get("max", 0)] for k, r in recs.items()}}
            data = json.dumps(ix, separators=(",", ":")).encode()
            host_levels[str(z)] = write_named(tree, f"{layer}/{z}/index", data, "json")
        # The published packs and index.
        ix = {"levels": {}, "packs": []}
        blob, pack_no = bytearray(), 0
        def flush():
            nonlocal blob, pack_no
            if not blob: return
            e = write_named(out_dir, f"{layer}/p{pack_no}", bytes(blob), "webp")
            ix["packs"].append(e["file"]); blob = bytearray(); pack_no += 1
        for z in range(pub_depth + 1):
            recs = levels[str(z)] if str(z) in levels else levels[z]
            lv = {}
            for k in sorted(recs, key=lambda k: tuple(int(v) for v in k.split("/"))[::-1]):
                r = recs[k]
                data = open(os.path.join(tree, tile_path(layer, z, k, r)), "rb").read()
                if len(blob) + len(data) > PACK_BYTES: flush()
                lv[k] = [r["sha"], r.get("min", 0), r.get("max", 0), pack_no, len(blob), len(data)]
                blob += data
            ix["levels"][str(z)] = lv
            if z >= 4: flush()          # levels 0-3 share a pack (with level 4 when it fits); deeper levels start their own
        flush()
        index_entry = write_named(out_dir, f"{layer}.index", json.dumps(ix, separators=(",", ":")).encode(), "json")
        entry = {"depth": pub_depth, "index": index_entry, "host_depth": host_depth, "host_levels": host_levels,
                 "tiles": {str(z): len(levels[str(z)] if str(z) in levels else levels[z]) for z in range(host_depth + 1)},
                 "published_bytes": sum(os.path.getsize(os.path.join(out_dir, p)) for p in ix["packs"])}
        if layer.startswith("color/"):
            man["layers"]["color"]["months"][layer[6:]] = entry
        else:
            man["layers"][layer] = entry
    if extra:
        man.update(extra)
    # The physics tile for the published copy.
    phys = conus.bake_physics(out_dir, physics_step)
    man["physics"] = phys
    man["physics_host"] = tree_manifest.get("physics")
    data = json.dumps(man, indent=1).encode()
    open(os.path.join(out_dir, "manifest.json"), "wb").write(data)
    # The base-only place (web/world/regions.json "conus", conus/world.json): a region manifest in the regions' format 3 whose terrain is the
    # coarse physics tile (the eye's ground and geoid anywhere) and whose sky products are the shared ones.
    parent = json.load(open(os.path.join(os.path.dirname(out_dir.rstrip("/")), "world.json")))
    shared = lambda e: {**e, "file": "../" + e["file"]}
    # Its own terrain is a 600" (about 18 km) tile, 0.1 MB: the place loads it before its first frame, and the 1.5 MB
    # first-frame budget would not hold the published physics tile (the flight model fetches that by the manifest's
    # `physics` entry, after the first frame).
    place = conus.bake_physics(out_dir, place_step)
    region = {"format": 3, "base_only": True, "name": "The conterminous United States (the continental base only)",
              "terrain": {k: v for k, v in place.items() if k != "inputs"}, "ephemeris": shared(parent["ephemeris"]), "airports": [],
              "sources": {"terrain": f"the continental base's terrain at {place_step:g} arc-seconds (bake/conus.py bake_physics; the physics tile is manifest.json physics)", "ephemeris": parent["sources"]["ephemeris"]},
              "notes": ["No region products: the continental base (layers/globe.js) draws the ground; this manifest only gives the eye its ground and geoid."]}
    if parent.get("stars"): region["stars"] = shared(parent["stars"])
    json.dump(region, open(os.path.join(out_dir, "world.json"), "w"), indent=1)
    total = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(out_dir) for f in fs)
    files = sum(len(fs) for _, _, fs in os.walk(out_dir))
    print(f"published {out_dir}: {files} files, {total} bytes", flush=True)
    return man
