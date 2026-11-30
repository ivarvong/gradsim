"""How well the baked photograph registers with the runway the simulator draws: measured on the photo itself.

At the runway 16 end (FAA NASR position, which is also where the markings layer puts the threshold):
  - Across: luminance profiles across the runway every 10 m from 100 to 300 m past the threshold; the two runway
    edge stripes (white, 3 ft wide, on the pavement edges of a 150 ft runway: AC 150/5340-1M 2.8) are the brightest
    peaks on either side; the photo's centreline is their midpoint. Lateral offset: its mean distance from NASR's.
  - Along: the mean luminance of the threshold-stripe band (3 to 21 m either side of the centreline) along the
    runway; the stripes begin 20 ft (6.1 m) past the threshold and are 150 ft (45.7 m) long (AC 150/5340-1M 2.5.2),
    so the steepest rise 3 to 20 m past NASR's threshold (after any solid bar at the threshold itself) less 6.1 m,
    and the steepest fall 40 to 65 m past it less 51.8 m, each place the photo's threshold; their mean against
    NASR's is the longitudinal offset.
Pixels are read from the finest baked tiles (level 7: 0.90 m north-south, 0.68 m east-west) with bilinear
interpolation in linear light. Run: python3 -I bake/registration.py web/world
"""
import json, math, os, sys
import numpy as np

def sampler(out, world):
    from PIL import Image
    e = world["imagery"]
    idx = json.load(open(os.path.join(out, e["file"])))
    b, have = idx["bounds"], {(k, x, y) for k, x, y, *_ in idx["tiles"]}
    k = 7          # level 7 as measured since slice 7 (level 8 covers the runways only from slice 8)
    n = 2 ** k
    cache = {}
    def tile(x, y):
        if (x, y) not in cache:
            img = np.asarray(Image.open(os.path.join(out, e["dir"], f"{k}-{x}-{y}.webp")).convert("RGB")).astype(np.float64) / 255
            cache[(x, y)] = (np.where(img <= 0.04045, img / 12.92, ((img + 0.055) / 1.055) ** 2.4) @ np.array([0.2126, 0.7152, 0.0722]))
        return cache[(x, y)]
    def lum(lat, lon):
        u = (lon - b["west"]) / (b["east"] - b["west"]) * n; v = (lat - b["south"]) / (b["north"] - b["south"]) * n
        x, y = int(u), int(v)
        if (k, x, y) not in have: return float("nan")
        px = (u - x) * 240 + 8 - 0.5; py = (1 - (v - y)) * 240 + 8 - 0.5
        img = tile(x, y); i0, j0 = int(py), int(px); ti, tj = py - i0, px - j0
        return (img[i0, j0] * (1 - tj) + img[i0, j0 + 1] * tj) * (1 - ti) + (img[i0 + 1, j0] * (1 - tj) + img[i0 + 1, j0 + 1] * tj) * ti
    return lum, k

def measure_edges(out, world, end):
    """A runway whose paint barely shows against its concrete (Beale's 300 ft runway in a bright, hazy NAIP 2022 frame)
    but whose ends are unmistakable: across, the midpoint of the two pavement edges (the steepest fall in luminance
    within 10 m of each edge NASR's width puts there, every 10 m from 100 to 300 m past the threshold); along, the
    threshold itself where the darker asphalt overrun meets the concrete (the steepest rise of the centreline band's
    luminance within 30 m of NASR's threshold)."""
    lum, level = sampler(out, world)
    rw = next(r for r in world["airports"][0]["runways"] if any(e["id"] == end for e in r["ends"]))
    a = next(e for e in rw["ends"] if e["id"] == end); z = next(e for e in rw["ends"] if e["id"] != end)
    mlat, mlon = 110950.0, 111320.0 * math.cos(math.radians(a["lat"]))
    dn, de = (z["lat"] - a["lat"]) * mlat, (z["lon"] - a["lon"]) * mlon
    L = math.hypot(dn, de); u = (dn / L, de / L); w = (-u[1], u[0])
    at = lambda s, c: (a["lat"] + (u[0] * s + w[0] * c) / mlat, a["lon"] + (u[1] * s + w[1] * c) / mlon)
    half = rw["width_ft"] * 0.3048 / 2
    centres = []
    for s in range(100, 301, 10):
        cs = np.arange(-half - 10, half + 10, 0.25)
        g = np.gradient(np.array([lum(*at(s, c)) for c in cs]))
        left = (cs < -half + 10); right = (cs > half - 10)
        cl = cs[left][np.nanargmax(g[left])]; cr = cs[right][np.nanargmin(g[right])]
        if abs((cr - cl) - 2 * half) < 6:
            centres.append((cl + cr) / 2)
    lateral = float(np.median(centres)) if centres else float("nan")
    ss = np.arange(-30, 30, 0.25)
    along = np.array([np.nanmean([lum(*at(s, lateral + c)) for c in np.arange(-half * 0.6, half * 0.6, 1.0)]) for s in ss])
    g = np.gradient(np.convolve(along, np.ones(3) / 3, mode="same"))
    inner = np.abs(ss) < 25                    # away from the smoothing's ends
    s_rise = float(ss[inner][np.nanargmax(g[inner])])
    return {"runway_end": end, "level": level, "lateral_m": round(lateral, 2), "longitudinal_m": round(s_rise, 2),
            "offset_m": round(math.hypot(lateral, s_rise), 2), "edge_profiles_used": len(centres),
            "method": "bake/registration.py measure_edges: pavement edges' midpoint across, the overrun-to-runway edge along"}


def measure(out, world, end="16"):
    if world.get("imagery_options", {}).get("registration_method") == "edges":
        return measure_edges(out, world, end)
    lum, level = sampler(out, world)
    rw = next(r for r in world["airports"][0]["runways"] if any(e["id"] == end for e in r["ends"]))
    a = next(e for e in rw["ends"] if e["id"] == end); z = next(e for e in rw["ends"] if e["id"] != end)
    mlat, mlon = 110950.0, 111320.0 * math.cos(math.radians(a["lat"]))
    dn, de = (z["lat"] - a["lat"]) * mlat, (z["lon"] - a["lon"]) * mlon
    L = math.hypot(dn, de); u = (dn / L, de / L); w = (-u[1], u[0])           # along the runway; across, to its left
    at = lambda s, c: (a["lat"] + (u[0] * s + w[0] * c) / mlat, a["lon"] + (u[1] * s + w[1] * c) / mlon)
    half = rw["width_ft"] * 0.3048 / 2
    centres = []
    for s in range(100, 301, 10):
        cs = np.arange(-half - 12, half + 12, 0.25)
        prof = np.array([lum(*at(s, c)) for c in cs])
        left = cs < 0
        cl = cs[left][np.nanargmax(prof[left])]; cr = cs[~left][np.nanargmax(prof[~left])]
        if abs((cr - cl) - 2 * half) < 6:                       # both edge stripes found, about a runway apart
            centres.append((cl + cr) / 2)
    lateral = float(np.median(centres)) if centres else float("nan")
    ss = np.arange(-10, 70, 0.25)
    band = [c for c in np.arange(3, 21, 0.5)] + [-c for c in np.arange(3, 21, 0.5)]
    along = np.array([np.nanmean([lum(*at(s, lateral + c)) for c in band]) for s in ss])
    grad = np.gradient(np.convolve(along, np.ones(5) / 5, mode="same"))
    # The stripes' start (a rise, after any solid bar at the threshold itself) and end (a fall, 150 ft later).
    rise = (ss > 3) & (ss < 20); fall = (ss > 40) & (ss < 65)
    s_rise = float(ss[rise][np.nanargmax(grad[rise])]); s_fall = float(ss[fall][np.nanargmin(grad[fall])])
    longitudinal = ((s_rise - 6.1) + (s_fall - 6.1 - 45.72)) / 2
    return {"runway_end": end, "level": level, "lateral_m": round(lateral, 2), "longitudinal_m": round(longitudinal, 2),
            "stripes_m": [round(s_rise, 2), round(s_fall, 2)],
            "offset_m": round(math.hypot(lateral, longitudinal), 2), "edge_profiles_used": len(centres),
            "method": "bake/registration.py: edge stripes' midpoint across, threshold stripes' start (6.1 m past the threshold) along"}

if __name__ == "__main__":
    out = sys.argv[1]
    print(json.dumps(measure(out, json.load(open(os.path.join(out, "world.json"))))))
