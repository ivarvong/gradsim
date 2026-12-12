"""Fetch the USDA NAIP orthophoto quarter-quads for the ground pyramid (bake/ground.py).

Source: USDA Farm Production and Conservation Business Center, National Agriculture Imagery Program (NAIP): 4-band
(red, green, blue, near-infrared) 8-bit orthophotos at 0.6 m, one cloud-optimised GeoTIFF per USGS quarter-quadrangle
(3.75' x 3.75' plus a collar of about 300 m), NAD83 / UTM. Public domain ("Imagery has been placed in the public domain
and may be used and reproduced without permission or fee. Please credit 'NAIP imagery provided by USDA Farm Service
Agency'": the TIFF's own ImageDescription). Access: Microsoft Planetary Computer's NAIP collection, a STAC catalogue
(https://planetarycomputer.microsoft.com/api/stac/v1, collection `naip`) over Azure blobs read with a short-lived
anonymous SAS token (https://planetarycomputer.microsoft.com/api/sas/v1/token/naip). The same files are in USDA's own
distribution (Box / the NRCS Geospatial Data Gateway) and the requester-pays `naip-analytic` bucket on AWS.

Which vintage: the most recent leaf-on flight of each state in the catalogue, by default New York 2024 (flown 2 July
and 13 September 2024, 0.6 m) and, only where New York's quads leave the tile uncovered, Connecticut 2025 (4 July and
2 August 2025, 0.6 m). New York 2021 is leaf-off (5-6 November) and is not used.

Usage: python -I bake/ground_fetch.py <world dir> <data dir> [--bbox south,west,north,east]
Writes <data dir>/naip/<item id>.tif (each to a .part first) and <data dir>/naip/items.json: for every file its STAC
id, href, acquisition date, state, year, bytes and SHA-256. Files already there with the recorded size are kept.
"""
import hashlib, json, os, sys, urllib.request

STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
TOKEN = "https://planetarycomputer.microsoft.com/api/sas/v1/token/naip"
# (state, year) in order of preference: the first whose quads cover a place gives its pixels.
VINTAGES = [("ny", "2024"), ("ct", "2025")]

def search(bbox):
    body = {"collections": ["naip"], "bbox": [bbox[1], bbox[0], bbox[3], bbox[2]], "limit": 1000}
    req = urllib.request.Request(STAC, json.dumps(body).encode(), {"content-type": "application/json"})
    feats = json.load(urllib.request.urlopen(req, timeout=120))["features"]
    out = []
    for f in feats:
        p = f["properties"]
        key = (p["naip:state"], str(p["naip:year"]))
        if key in VINTAGES:
            out.append({"id": f["id"], "href": f["assets"]["image"]["href"], "date": p["datetime"][:10], "state": key[0], "year": key[1],
                        "gsd": p["gsd"], "bbox": f["bbox"], "epsg": p.get("proj:code"), "shape": p.get("proj:shape"), "rank": VINTAGES.index(key)})
    return sorted(out, key=lambda e: (e["rank"], e["id"]))

def covered_by_better(item, items, bbox):
    """Is the part of `item` inside bbox covered by quads of a preferred vintage? (Rectangles in degrees: a quad's
    footprint is very nearly one, and the collar makes neighbours overlap.) Sampled on a grid of 40 x 40 points."""
    s, w, n, e = max(item["bbox"][1], bbox[0]), max(item["bbox"][0], bbox[1]), min(item["bbox"][3], bbox[2]), min(item["bbox"][2], bbox[3])
    if s >= n or w >= e: return True
    better = [i for i in items if i["rank"] < item["rank"]]
    m = 0.0005   # stay off a neighbour's very edge
    for a in range(40):
        for b in range(40):
            la, lo = s + (n - s) * (a + 0.5) / 40, w + (e - w) * (b + 0.5) / 40
            if not any(i["bbox"][1] + m <= la <= i["bbox"][3] - m and i["bbox"][0] + m <= lo <= i["bbox"][2] - m for i in better):
                return False
    return True

def fetch(items, cache):
    os.makedirs(cache, exist_ok=True)
    token = None
    for it in items:
        path = os.path.join(cache, it["id"] + ".tif")
        if not os.path.exists(path):
            token = json.load(urllib.request.urlopen(TOKEN, timeout=60))["token"]    # short-lived: a fresh one per file
            print("fetching", it["id"], file=sys.stderr, flush=True)
            with urllib.request.urlopen(it["href"] + "?" + token, timeout=600) as r, open(path + ".part", "wb") as f:
                while True:
                    b = r.read(1 << 22)
                    if not b: break
                    f.write(b)
            os.replace(path + ".part", path)
        if "sha256" not in it or it.get("bytes") != os.path.getsize(path):
            h = hashlib.sha256()
            with open(path, "rb") as f:
                for b in iter(lambda: f.read(1 << 22), b""): h.update(b)
            it["sha256"] = h.hexdigest(); it["bytes"] = os.path.getsize(path)
    return items

def main():
    world_dir, data = sys.argv[1], sys.argv[2]
    t = json.load(open(os.path.join(world_dir, "world.json")))["terrain"]
    bbox = [t["south"], t["west"], t["north"], t["east"]]
    if "--bbox" in sys.argv: bbox = [float(x) for x in sys.argv[sys.argv.index("--bbox") + 1].split(",")]
    found = search(bbox)
    items = [i for i in found if not covered_by_better(i, found, bbox)]
    cache = os.path.join(data, "naip")
    listing = os.path.join(cache, "items.json")
    known = {i["id"]: i for i in json.load(open(listing))["items"]} if os.path.exists(listing) else {}
    for i in items:
        if i["id"] in known: i.update({k: known[i["id"]][k] for k in ("sha256", "bytes") if k in known[i["id"]]})
    items = fetch(items, cache)
    # Keep the record of quads fetched for another bbox (a wider bake later reuses them).
    merged = {**known, **{i["id"]: i for i in items}}
    json.dump({"source": "USDA NAIP via Microsoft Planetary Computer STAC (collection naip)", "stac": STAC, "items": sorted(merged.values(), key=lambda e: e["id"])}, open(listing, "w"), indent=1)
    print(json.dumps({"bbox": bbox, "quads": len(items), "bytes": sum(i["bytes"] for i in items), "dates": sorted({i["date"] for i in items})}))

if __name__ == "__main__":
    main()
