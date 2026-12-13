#!/usr/bin/env python3
"""world_water_naip.py: where the 0.6 m photograph says the NHD water is land.

NHD high-resolution polygons are generalised: a 20 m wooded spit in Rye Lake, the channel bank beside it and the dam
road are inside the lake polygon (world notebook rounds W08, cluster2.jpg), so the renderer drew open water over trees
and stood buildings in it. The NAIP 2024 4-band quarter-quads say otherwise: open water is dark in the near infrared
(DN ~33 here) with NDVI about -0.3; crowns are NDVI 0.33, roofs and concrete NIR > 100.

Output: one 8-bit grey PNG on the water mask's own grid (web/lab/hero/data/world.js waterOf: SIZE x SIZE cells over the
water product's bounds, row 0 SOUTH, cell centres at west + (c + 0.5) dLon, south + (r + 0.5) dLat), holding the
fraction of land evidence in each cell (0..255), and a pointer JSON beside it. The renderer only ever SHRINKS the NHD
mask with it (mask *= 1 - smoothstep(0.5, 0.8, land)), so a shadow on land can never make water.

Land evidence per 2.4 m pixel (the dec4 decimations of the quarter-quads): max(smooth(NDVI, -0.20, -0.05),
smooth(NIR, 70, 110) * smooth(NDVI, -0.30, -0.15)) (the second term: bright, not vegetation, not water: roofs, dams,
sand; sun glint on water keeps NDVI near -0.25 and is mostly cut by it). Thresholds CHOSEN from five probes on tile
ny_m_4107359_nw (lake, channel, spit, forest, a roof); quads without a decimation (Connecticut) leave NHD untouched.

Sources: USDA NAIP (public domain), USGS NHD (public domain). Usage:
  python bake/world_water_naip.py <gradsim-data dir> <web/world dir> <out dir (web/lab/hero/world/baked)>
"""
import hashlib, json, os, sys
import numpy as np

SIZE = 4096


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def main(data, world, out):
    import rasterio
    from rasterio.warp import reproject, Resampling
    from affine import Affine
    from PIL import Image
    manifest = json.load(open(os.path.join(world, "world.json")))
    b = manifest["water"]["bounds"]
    dlon, dlat = (b["east"] - b["west"]) / SIZE, (b["north"] - b["south"]) / SIZE
    dst_tr = Affine(dlon, 0, b["west"], 0, -dlat, b["north"])          # row 0 north here; flipped on output
    land = np.zeros((SIZE, SIZE), np.float32); have = np.zeros((SIZE, SIZE), bool)
    items = json.load(open(os.path.join(data, "naip", "items.json")))["items"]
    used = []
    for it in sorted(items, key=lambda i: (i["rank"], i["id"])):
        tif, dec = os.path.join(data, "naip", it["id"] + ".tif"), os.path.join(data, "naip", "dec4", it["id"] + ".npy")
        if not (os.path.exists(tif) and os.path.exists(dec)): continue
        with rasterio.open(tif) as s: tr, crs = s.transform, s.crs
        a = np.load(dec, mmap_mode="r").astype(np.float32)
        R, N = a[..., 0], a[..., 3]
        ndvi = (N - R) / np.maximum(N + R, 1.0)
        ev = np.maximum(smooth(ndvi, -0.20, -0.05), smooth(N, 70.0, 110.0) * smooth(ndvi, -0.30, -0.15))
        valid = (a.max(-1) > 0).astype(np.float32)
        src = np.stack([ev * valid, valid])
        dst = np.zeros((2, SIZE, SIZE), np.float32)
        reproject(src, dst, src_transform=tr * Affine.scale(4), src_crs=crs, dst_transform=dst_tr, dst_crs="EPSG:4269",
                  resampling=Resampling.average, src_nodata=None, dst_nodata=0)
        ok = (dst[1] > 0.5) & ~have
        land[ok] = dst[0][ok] / dst[1][ok]; have |= ok
        used.append({"id": it["id"], "date": it["date"], "sha256": it.get("sha256")})
        print(it["id"], int(ok.sum()), "cells", flush=True)
    # Five levels are all the renderer's smoothstep(0.5, 0.8) can tell apart; they keep the PNG small enough for git.
    img = (np.round(np.clip(land, 0, 1) * 4) * 63.75).astype(np.uint8)[::-1]      # row 0 south, as the mask
    os.makedirs(out, exist_ok=True)
    tmp = os.path.join(out, "water-naip.tmp.png")
    Image.fromarray(img).save(tmp, optimize=True)
    h = hashlib.sha256(open(tmp, "rb").read()).hexdigest()[:12]
    name = f"water-naip-{h}.png"
    os.replace(tmp, os.path.join(out, name))
    json.dump({"file": name, "size": SIZE, "row0": "south", "bounds": b, "use": "mask *= 1 - smoothstep(0.5, 0.8, land / 255)",
               "evidence": "max(smooth(NDVI,-0.20,-0.05), smooth(NIR,70,110)*smooth(NDVI,-0.30,-0.15)) on NAIP dec4 (2.4 m), area mean per cell",
               "sources": {"naip": "USDA NAIP 2024 4-band 0.6 m (public domain)", "quads": used}, "covered_cells": int(have.sum())},
              open(os.path.join(out, "water-naip.json"), "w"), indent=1)
    print(name, os.path.getsize(os.path.join(out, name)), "bytes; covered", int(have.sum()), "of", SIZE * SIZE)


if __name__ == "__main__":
    main(*sys.argv[1:4])
