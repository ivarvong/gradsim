"""The city's surface for far shadows (world.json `cityheight`, format: skyline.py encode_heights) from the city as it is drawn: the bare ground and every part of the shipped rings.
Run after city.py encode, on the region the rings stand in:   python3 bake/city_heights.py web/world/nyc"""
import hashlib, json, os, struct, sys
import numpy as np, cv2
from scipy.ndimage import zoom
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import city, skyline  # noqa: E402

def parts(raw):
    """(lat0, lon0, kind, top above the ellipsoid, ring in 0.05 m from the cell's corner) of a SIMSKY2 file."""
    n = struct.unpack_from("<I", raw, 8)[0]; h = json.loads(raw[12:12 + n]); at = 12 + n + 24 * h["buildings"]; H = h["height"]
    for c in h["cells"]:
        for _ in range(c["parts"]):
            kind, k, flags = raw[at], raw[at + 1], raw[at + 2]; top = struct.unpack_from("<H", raw, at + 10)[0] * H["step"] + H["offset"]
            yield c["lat"], c["lon"], kind, top, np.frombuffer(raw, "<i2", 2 * k, at + 12).reshape(k, 2)
            at += 12 + 4 * k + (4 * k if kind == 4 else 0) + (2 * k if flags & 16 else 0)
    assert at == len(raw), (at, len(raw))

def heights(region, world):
    t, T = world["terrain"], city.tile(); step = t["step_arcsec"] / 3600 / 2; s, w = t["south"], t["west"]; rows, cols = (t["rows"] - 1) * 2 + 1, (t["cols"] - 1) * 2 + 1
    ground = zoom(T.heights.astype(np.float32), (rows / T.rows, cols / T.cols), order=1); north, east = s + (rows - 1) * step, w + (cols - 1) * step
    gl = zoom(np.array([[T.geoid(la, lo) for lo in np.linspace(w, east, 6)] for la in np.linspace(s, north, 6)], np.float32), (rows / 6, cols / 6), order=1); ground -= gl
    P = [p for e in world["skyline"]["files"] for p in parts(open(os.path.join(region, e["file"]), "rb").read()) if p[2] != 1]; P.sort(key=lambda p: p[3])
    K = 3; top = np.full((rows * K, cols * K), -1000., np.float32)                    # nine points a cell, the highest counts: a tower is narrower than one
    for la0, lo0, kind, z, ring in P:
        mla, mlo = city.metres(la0); q = ring * .05; y = ((la0 - s + q[:, 1] / mla) / step + .5) * K - .5; x = ((lo0 - w + q[:, 0] / mlo) / step + .5) * K - .5
        cv2.fillPoly(top, [np.round(np.stack([x, y], 1) * 16).astype(np.int32)], float(z), shift=4)
    top = top.reshape(rows, K, cols, K).max((1, 3)); return np.maximum(ground, np.where(top > -900, top - gl, -1000)), s, w, step

if __name__ == "__main__":
    region = sys.argv[1]; path = os.path.join(region, "world.json"); world = json.load(open(path)); top, s, w, step = heights(region, world)
    data = skyline.encode_heights(top, s, w, step); sha = hashlib.sha256(data).hexdigest(); e = world["cityheight"]; old = e["file"]
    e.update(file=f"cityheight-{sha[:12]}.simhgt.bin", sha256=sha, bytes=len(data), contents="the highest of the bare ground and every part of the skyline's rings; for the scene's city shadows", max_m=float(top.max()))
    open(os.path.join(region, e["file"]), "wb").write(data)
    if old != e["file"] and os.path.exists(os.path.join(region, old)): os.remove(os.path.join(region, old))
    json.dump(world, open(path, "w"), indent=1); print(e["file"], len(data), "highest", top.max())
