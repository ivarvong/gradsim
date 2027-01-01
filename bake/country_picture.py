"""Names what is drawn of the country's ground for the page (web/files.js COUNTRY.picture; data/near.js and data/made.js read it).

  python3 -I bake/country_picture.py <out dir> --pictures <dir of country_colour.py> --cover <dir of country_cover.py> --roads <dir of country_roads.py> [--from picture-<sum>.json]

Copies <row>_<column>.webp, .cover.gz and .roads.gz to <out dir> under their own fingerprints and writes picture-<sum>.json, which lists
them by cell; --from keeps what an older list in <out dir> already has.
"""
import argparse, glob, hashlib, json, os, re

WHY = ("Sentinel-2 reflectance to the renderer's albedo: its photograph of HPN is 1.9, 2.2 and 2.4 times what Sentinel-2 saw there (bake's own level), its drawn woods less; "
       "between the two, chosen by eye at the photograph's edge")

if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--pictures"); p.add_argument("--cover"); p.add_argument("--roads"); p.add_argument("--from", dest="old"); a = p.parse_args()
    d = json.load(open(os.path.join(a.out, a.old))) if a.old else {"format": 1, "gain": [1.35, 1.55, 1.6], "why": WHY, "source": "", "cells": {}, "cover": {}}
    d["source"] = "Contains modified Copernicus Sentinel data 2021 to 2024 (level 2A). (c) ESA WorldCover project / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium, CC BY 4.0. Roads: U.S. Geological Survey, National Transportation Dataset"
    for kind, folder, end in (("cells", a.pictures, ".webp"), ("cover", a.cover, ".cover.gz"), ("roads", a.roads, ".roads.gz")):
        for f in sorted(glob.glob(os.path.join(folder, "*" + end))) if folder else []:
            row, column = re.match(r"(-?\d+)_(-?\d+)", os.path.basename(f)).groups(); key = f"{row},{column}"
            if key in d.setdefault(kind, {}): continue
            b = open(f, "rb").read(); name = f"{row}_{column}-{hashlib.sha256(b).hexdigest()[:12]}{end}"
            open(os.path.join(a.out, name), "wb").write(b); d[kind][key] = name
    text = json.dumps(d, separators=(",", ":")).encode(); name = f"picture-{hashlib.sha256(text).hexdigest()[:12]}.json"
    open(os.path.join(a.out, name), "wb").write(text); print(name, len(d["cells"]), "pictures,", len(d["cover"]), "covers,", len(d.get("roads", {})), "with roads")
