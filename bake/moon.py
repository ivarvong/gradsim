"""The Moon's albedo map for the sky layer: a small equirectangular image of the whole Moon.

Source: USGS Astrogeology Science Center, "Clementine UVVIS 750 nm Global Mosaic 118 m v2.1" (Clementine UV/VIS camera,
750 nm band, data set Clem_UVVIS_Mosaic_Global_256ppd_v02), photometrically normalised by the producer; 92160 x 46080
pixels, planetocentric latitude, longitude positive east, -180 to 180, centred on 0 (the label's Mapping group).
Served from the USGS ASC PDS services bucket (asc-pds-services.s3.us-west-2.amazonaws.com, linked from
planetarymaps.usgs.gov). A U.S. Government work (USGS; Clementine was a joint BMDO/NASA mission): public domain.
NASA SVS's CGI Moon Kit (the colour map preferred by the brief) refused downloads from here (HTTP 403).

Product: moon-<sha12>.webp, 1024 x 512 grey (block means of 90 x 90 source pixels, the source's zero no-data left
out), lossy WebP quality 92, method 6. Longitude -180 at the left edge, north up: u = (lon + 180) / 360,
v = (90 - lat) / 180. The values are the mosaic's own (a normalised 750 nm reflectance scaled to bytes); the scene
rescales them to the Moon's mean albedo, so only their contrast is used.

Run: python3 -I bake/moon.py web/world   (writes the image and its entry in regions.json, "sky")   (reads about 4.2 GB by range request; the result is cached in bake/inputs/moon)
"""
import hashlib, io, json, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
URL = "https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Lunar_Clementine_UVVIS_750nm_Global_Mosaic_118m_v2.1.tif"
W, H, B = 1024, 512, 90

def main(out):
    import rasterio
    from rasterio.windows import Window
    cache = os.path.join(HERE, "inputs", "moon", f"clementine750-{W}x{H}.npy")
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    if os.path.exists(cache):
        img = np.load(cache)
    else:
        img = np.zeros((H, W), np.float32)
        with rasterio.open("/vsicurl/" + URL) as src:
            assert (src.width, src.height) == (W * B, H * B), (src.width, src.height)
            for r in range(H):
                a = src.read(1, window=Window(0, r * B, src.width, B)).astype(np.float32)
                blk = a.reshape(B, W, B).transpose(1, 0, 2).reshape(W, B * B)
                valid = blk > 0
                n = valid.sum(1)
                img[r] = np.where(n > 0, (blk * valid).sum(1) / np.maximum(n, 1), 0)
                if r % 32 == 0: print("row", r, flush=True)
        np.save(cache, img)
    # Fill no-data (polar gaps) from the row's mean.
    for r in range(H):
        row = img[r]; m = row > 0
        if m.any() and not m.all(): row[~m] = row[m].mean()
        elif not m.any(): row[:] = img[img > 0].mean()
    from PIL import Image, features
    q = np.clip(np.round(img * 255.0 / np.percentile(img, 99.9)), 0, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(q, "L").save(buf, "WEBP", quality=92, method=6)
    data = buf.getvalue(); sha = hashlib.sha256(data).hexdigest()
    name = f"moon-{sha[:12]}.webp"
    for old in os.listdir(out):
        if old.startswith("moon-") and old.endswith(".webp"): os.remove(os.path.join(out, old))
    open(os.path.join(out, name), "wb").write(data)
    entry = {"file": name, "sha256": sha, "bytes": len(data), "width": W, "height": H,
             "projection": "equirectangular, longitude -180 at the left edge, positive east, planetocentric latitude, north up",
             "scale_to_bytes": round(float(255.0 / np.percentile(img, 99.9)), 5),
             "source": {"product": "Clementine UVVIS 750 nm Global Mosaic 118 m v2.1 (USGS Astrogeology, data set Clem_UVVIS_Mosaic_Global_256ppd_v02)",
                        "url": URL, "licence": "Public domain (U.S. Government work: USGS Astrogeology; Clementine, BMDO/NASA)",
                        "vintage": "Clementine mission 1994; mosaic v2.1 posted 2022-11-08 (bucket LastModified)",
                        "resampling": f"block mean of {B} x {B} source pixels, no-data (0) excluded; WebP q92 m6 (libwebp {features.version('webp')})"}}
    # The near side's mean (projected-area weighted, zero libration): the sky shader divides by it (albedo relative to the mean).
    H_, W_ = q.shape
    a = q.astype(np.float64) / 255.0
    lat = np.radians(90 - (np.arange(H_) + 0.5) / H_ * 180)[:, None]; lon = np.radians((np.arange(W_) + 0.5) / W_ * 360 - 180)[None, :]
    mu = np.cos(lat) * np.cos(lon); wgt = np.where(mu > 0, mu * np.cos(lat), 0)
    entry["near_side_mean"] = round(float((a * wgt).sum() / wgt.sum()), 5)
    entry["near_side_mean_note"] = "mean of the map values (0-1) over the disc seen from the Earth at zero libration, weighted by projected area"
    # Shared by every region: listed in regions.json under "sky".
    rpath = os.path.join(out, "regions.json"); regions = json.load(open(rpath))
    regions["sky"] = {"moon_albedo": entry}
    json.dump(regions, open(rpath, "w"), indent=1)
    print(name, len(data), "bytes")

if __name__ == "__main__":
    main(sys.argv[1])
