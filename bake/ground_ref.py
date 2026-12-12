"""The radiometric reference for the ground photograph: a cloud-free Sentinel-2 composite over the terrain tile.

NAIP is a mosaic of flight strips, each with its own exposure and haze, cut into quarter-quads: its seams run through
the quads (one crosses this tile at 41.025 N), so no correction per quad removes them. bake/ground.py matches the
photograph's colour at scales of hundreds of metres to this composite, which is surface reflectance from one sensor
processed one way, and keeps everything finer from the photograph.

Source: ESA WorldCover 10 m 2021 v200 Sentinel-2 RGBNIR annual composite (bands B04, B03, B02, B08: a per-pixel median
of the year's cloud-masked L2A surface reflectance, scaled by 10000), 1 x 1 degree cloud-optimised GeoTIFFs,
s3://esa-worldcover-s2/rgbnir/2021/ (AWS Open Data, eu-central-1, anonymous).
Licence: CC BY 4.0. Credit: "(c) ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021)
processed by ESA WorldCover consortium" (https://registry.opendata.aws/esa-worldcover-vito-composites/).
Only the tile's window is read (HTTP range requests), about 40 MB.

Usage: python -I bake/ground_ref.py web/world <data dir>
Writes <data dir>/s2/ref.npz: `rgbn` uint16 (rows north first, cols, 4: B04 B03 B02 B08, reflectance x 10000), `bounds`
[south, west, north, east] of the array's outer edges (degrees, WGS 84: within a metre of NAD83 here), `tiles` the
files read, and <data dir>/s2/ref.json with each file's name, size and ETag as the bucket gives them.
"""
import json, math, os, sys, urllib.request
import numpy as np

BUCKET = "https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/"
PAD = 0.02          # degrees beyond the tile, for the blur at its edges

def name(lat, lon):
    return f"rgbnir/2021/{'N' if lat >= 0 else 'S'}{abs(lat):02d}/ESA_WorldCover_10m_2021_v200_{'N' if lat >= 0 else 'S'}{abs(lat):02d}{'E' if lon >= 0 else 'W'}{abs(lon):03d}_S2RGBNIR.tif"

def main():
    import rasterio
    from rasterio.windows import from_bounds
    world_dir, data = sys.argv[1], sys.argv[2]
    t = json.load(open(os.path.join(world_dir, "world.json")))["terrain"]
    s, w, n, e = t["south"] - PAD, t["west"] - PAD, t["north"] + PAD, t["east"] + PAD
    res = 1 / 12000.0                                       # the composite's own grid: 0.3 arc-seconds
    rows, cols = round((n - s) / res), round((e - w) / res)
    out = np.zeros((rows, cols, 4), np.uint16); files = []
    for lat in range(math.floor(s), math.floor(n) + 1):
        for lon in range(math.floor(w), math.floor(e) + 1):
            key = name(lat, lon)
            head = urllib.request.urlopen(urllib.request.Request(BUCKET + key, method="HEAD"), timeout=60)
            files.append({"key": key, "bytes": int(head.headers["Content-Length"]), "etag": head.headers["ETag"].strip('"')})
            with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", AWS_NO_SIGN_REQUEST="YES", CPL_VSIL_CURL_CHUNK_SIZE="4194304"):
                with rasterio.open("/vsicurl/" + BUCKET + key) as src:
                    assert src.count == 4 and abs(src.transform.a - res) < 1e-9, (src.count, src.transform)
                    ws, ww, wn, we = max(s, lat), max(w, lon), min(n, lat + 1), min(e, lon + 1)
                    win = from_bounds(ww, ws, we, wn, src.transform).round_offsets().round_lengths()
                    a = src.read(window=win)
                    r0 = round((n - wn) / res); c0 = round((ww - w) / res)
                    out[r0:r0 + a.shape[1], c0:c0 + a.shape[2]] = np.transpose(a, (1, 2, 0))[:rows - r0, :cols - c0]
            print(f"{key}: {a.shape[2]} x {a.shape[1]} read", file=sys.stderr)
    os.makedirs(os.path.join(data, "s2"), exist_ok=True)
    np.savez_compressed(os.path.join(data, "s2", "ref.npz"), rgbn=out, bounds=np.array([s, w, n, e]), tiles=np.array([f["key"] for f in files]))
    rec = {"source": "ESA WorldCover 10 m 2021 v200 Sentinel-2 RGBNIR composite", "licence": "CC BY 4.0",
           "credit": "(c) ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium",
           "bucket": BUCKET, "files": files, "bounds": [s, w, n, e], "shape": [rows, cols], "zero_fraction": float((out.max(axis=2) == 0).mean()),
           "mean_reflectance": [round(float(v) / 10000, 4) for v in out.reshape(-1, 4).mean(axis=0)]}
    json.dump(rec, open(os.path.join(data, "s2", "ref.json"), "w"), indent=1)
    print(json.dumps(rec))

if __name__ == "__main__":
    main()
