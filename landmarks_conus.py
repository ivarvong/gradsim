"""Ten landmarks seen from 85,000 ft over Beale AFB (not in the gate): where the renderer draws ten lakes of the
continental base's water mask against where they are. Run from the repository root (needs the pipeline's tree):
  python3 -I landmarks_conus.py <out dir> [web directory]
For each lake: its centroid from the baked water mask itself (the colour tiles' alpha, level 7 of the tree, the connected
water around a seed point), its height from the terrain tiles; its direction from the eye by WGS-84 geodesy here (no
code shared with the page), with the observer's terrestrial refraction k = 0.13 applied the way the page bends the
ground (gfx/shading.js bend: a rise of k d^2 / 2R); the page's own projection of that direction (sim.project); and the
centroid of the white blob the page draws there with `?globe=water` (the mask alone). The difference is the error of the
continental geometry chain (tiles, nodes, frames, camera-relative transforms), in pixels and in metres across the line
of sight."""
import asyncio, base64, glob, io, json, math, os, socket, subprocess, sys, time
import numpy as np
from PIL import Image
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "shots", "conus", "landmarks")
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, "web")
TREE = os.path.join(ROOT, "bake", "inputs", "conus-tree")
A, F = 6378137.0, 1 / 298.257223563
E2 = F * (2 - F)
EYE = (39.1361, -121.4365, 85000 * 0.3048)        # msl; the page reports the ellipsoidal height it used
K, R = 0.13, 6371000.0
# Seed points inside each lake (approximate; the centroid comes from the mask).
LAKES = [("Lake Tahoe", 39.09, -120.04), ("Pyramid Lake", 40.02, -119.56), ("Clear Lake", 39.03, -122.76),
         ("Folsom Lake", 38.72, -121.13), ("Shasta Lake", 40.72, -122.40),
         ("Lake Berryessa", 38.61, -122.23), ("Mono Lake", 38.01, -119.03), ("Walker Lake", 38.70, -118.72),
         ("Honey Lake", 40.24, -120.30), ("Eagle Lake", 40.63, -120.74), ("Lake Almanor", 40.25, -121.15)]


def ecef(lat, lon, h):
    la, lo = math.radians(lat), math.radians(lon)
    n = A / math.sqrt(1 - E2 * math.sin(la) ** 2)
    return np.array([(n + h) * math.cos(la) * math.cos(lo), (n + h) * math.cos(la) * math.sin(lo), (n * (1 - E2) + h) * math.sin(la)])


def enu(lat, lon):
    la, lo = math.radians(lat), math.radians(lon)
    e = np.array([-math.sin(lo), math.cos(lo), 0.0])
    n = np.array([-math.sin(la) * math.cos(lo), -math.sin(la) * math.sin(lo), math.cos(la)])
    u = np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
    return e, n, u


def tile_file(layer, z, x, y):
    f = glob.glob(os.path.join(TREE, layer, str(z), str(x), f"{y}.*.webp"))
    return f[0] if f else None


def mosaic(layer, z, lat0, lon0, lat1, lon1, band):
    """The tiles' content (gutters cut) over a box, and the box's geographic origin and pixel size."""
    s = 180 / 2 ** z
    x0, x1 = int((lon0 + 180) // s), int((lon1 + 180) // s)
    y0, y1 = int((90 - lat1) // s), int((90 - lat0) // s)
    size, gut = 256, 8
    c = size - 2 * gut
    out = np.zeros(((y1 - y0 + 1) * c, (x1 - x0 + 1) * c), np.float64)
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            f = tile_file(layer, z, x, y)
            if not f: continue
            im = np.asarray(Image.open(f))
            v = im[..., band].astype(np.float64)
            out[(y - y0) * c:(y - y0 + 1) * c, (x - x0) * c:(x - x0 + 1) * c] = v[gut:gut + c, gut:gut + c]
    return out, 90 - y0 * s, -180 + x0 * s, s / c


def height(lat, lon, z=7):
    """Height above the ellipsoid from the terrain tile (65 posts edge to edge, bake/conus.py HEIGHT_CODE), bilinear."""
    s = 180 / 2 ** z
    x, y = int((lon + 180) // s), int((90 - lat) // s)
    im = np.asarray(Image.open(tile_file("terrain", z, x, y))).astype(np.float64)
    hgt = (im[..., 0] * 65536 + im[..., 1] * 256 + im[..., 2]) / 4 - 1000
    fx, fy = (lon + 180 - x * s) / s * 64, (90 - lat - y * s) / s * 64
    x0, y0 = min(int(fx), 63), min(int(fy), 63); tx, ty = fx - x0, fy - y0
    return float((hgt[y0, x0] * (1 - tx) + hgt[y0, x0 + 1] * tx) * (1 - ty) + (hgt[y0 + 1, x0] * (1 - tx) + hgt[y0 + 1, x0 + 1] * tx) * ty)


def lake_centroid(lat, lon):
    m, north, west, px = mosaic("color/11", 7, lat - 1, lon - 1, lat + 1, lon + 1, 3)
    water = m > 127
    r, c = int((north - lat) / px), int((lon - west) / px)
    if not water[r, c]:
        ys, xs = np.nonzero(water[max(0, r - 6):r + 7, max(0, c - 6):c + 7])
        if not len(ys): return None
        k = np.argmin((ys - 6) ** 2 + (xs - 6) ** 2); r, c = max(0, r - 6) + ys[k], max(0, c - 6) + xs[k]
    seen = np.zeros_like(water); stack = [(r, c)]; pts = []
    while stack:
        y, x = stack.pop()
        if y < 0 or x < 0 or y >= water.shape[0] or x >= water.shape[1] or seen[y, x] or not water[y, x]: continue
        seen[y, x] = True; pts.append((y, x))
        stack += [(y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)]
    p = np.array(pts, np.float64)
    clat = north - (p[:, 0].mean() + 0.5) * px; clon = west + (p[:, 1].mean() + 0.5) * px
    h = height(clat, clon)
    cells = np.stack([north - (p[:, 0] + 0.5) * px, west + (p[:, 1] + 0.5) * px], 1)
    return clat, clon, h, len(pts) * (px * 111.32) ** 2 * math.cos(math.radians(clat)), cells


def direction(eye, lat, lon, h):
    d = ecef(lat, lon, h) - ecef(*eye)
    e, n, u = enu(eye[0], eye[1])
    de, dn, du = d @ e, d @ n, d @ u
    dh = math.hypot(de, dn)
    az = math.degrees(math.atan2(de, dn)) % 360
    el_geo = math.degrees(math.atan2(du, dh))
    el_app = math.degrees(math.atan2(du + K * dh * dh / (2 * R), dh))
    return az, el_geo, el_app, float(np.linalg.norm(d))


def sea_horizon(eye, az, geoid=-33.0):
    """The sea horizon's dip along an azimuth: the greatest apparent elevation of the sea surface (the ellipsoid plus the
    geoid, CHOSEN -33 m off northern California: EGM2008 there is -30 to -36 m), searched along the geodesic, with and
    without the page's bending k."""
    best_a, best_g = -90.0, -90.0
    lat0, lon0 = math.radians(eye[0]), math.radians(eye[1])
    for i in range(1, 4000):
        d = 300.0 * i                                                    # m along the ground, to 1200 km
        dl = d / 6371000.0
        b = math.radians(az)
        lat = math.asin(math.sin(lat0) * math.cos(dl) + math.cos(lat0) * math.sin(dl) * math.cos(b))
        lon = lon0 + math.atan2(math.sin(b) * math.sin(dl) * math.cos(lat0), math.cos(dl) - math.sin(lat0) * math.sin(lat))
        _, eg, ea, _ = direction(eye, math.degrees(lat), math.degrees(lon), geoid)
        best_a, best_g = max(best_a, ea), max(best_g, eg)
    h = eye[2] - geoid
    return {"dip_geometric": round(-best_g, 4), "dip_apparent": round(-best_a, 4), "k": K,
            "formula_sphere": round(math.degrees(math.acos(6371000 / (6371000 + h))), 4),
            "formula_sphere_k": round(math.degrees(math.acos(6371000 / (1 - K) / (6371000 / (1 - K) + h))), 4)}


def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("no server")


async def main():
    os.makedirs(OUT, exist_ok=True)
    lakes = []
    for name, la, lo in LAKES:
        c = lake_centroid(la, lo)
        if c: lakes.append((name, *c))
    server, port = serve()
    rows = []
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
            page = await b.new_page(viewport={"width": 1280, "height": 800})
            await page.goto(f"http://127.0.0.1:{port}/index.html?place=conus&globe=water&rate=0&quality=high")
            await page.wait_for_function("window.sim && window.sim.observer", timeout=240000)
            await page.evaluate("sim.layer('clouds', false)")
            await page.evaluate(f"sim.set({{lat: {EYE[0]}, lon: {EYE[1]}, h: {EYE[2]}, ref: 'msl', paused: true, t: '2026-11-28T20:00:00Z'}})")
            eye_info = await page.evaluate("sim.eye()")
            eye = (EYE[0], EYE[1], eye_info["heightEllipsoid"])
            for name, lat, lon, h, area, cells in lakes:
                az, el_geo, el_app, dist = direction(eye, lat, lon, h)
                # The lake's extent seen from the eye: a frame three times its angular size.
                dirs = [direction(eye, la, lo, h) for la, lo in cells[:: max(1, len(cells) // 4000)]]
                span = max(max(abs(((d[0] - az + 180) % 360) - 180) for d in dirs), max(abs(d[2] - el_app) for d in dirs) * 1.6)
                fov = float(min(30.0, max(2.0, 3.2 * span)))
                await page.evaluate(f"sim.set({{bearing: {az}, elevation: {el_app}, fov: {fov}}})")
                await page.evaluate("sim.settle(60000)")
                url = await page.evaluate("sim.capture()")
                img = np.asarray(Image.open(io.BytesIO(base64.b64decode(url.split(",")[1]))).convert("RGB"))
                Image.fromarray(img).save(os.path.join(OUT, name.replace(" ", "-").lower() + ".png"))
                pr = await page.evaluate(f"sim.project({az}, {el_app})")
                # Where the mask's cells should land on screen (a pinhole along the view, as the page's camera; checked
                # against sim.project for the centre): the blob's centroid in the image, perspective included.
                fpx = 400 / math.tan(math.radians(fov / 2))
                def pin(a, e):
                    a0, e0 = math.radians(az), math.radians(el_app)
                    fw = np.array([math.sin(a0) * math.cos(e0), math.cos(a0) * math.cos(e0), math.sin(e0)])
                    rt = np.array([math.cos(a0), -math.sin(a0), 0.0]); up = np.cross(rt, fw)
                    a1, e1 = math.radians(a), math.radians(e)
                    d = np.array([math.sin(a1) * math.cos(e1), math.cos(a1) * math.cos(e1), math.sin(e1)])
                    return 640 + fpx * (d @ rt) / (d @ fw), 400 - fpx * (d @ up) / (d @ fw)
                proj = np.array([pin(d[0], d[2]) for d in dirs])
                inside = (proj[:, 0] >= 0) & (proj[:, 0] < 1280) & (proj[:, 1] >= 0) & (proj[:, 1] < 800)
                pcx, pcy = proj[inside, 0].mean(), proj[inside, 1].mean()
                pin_check = await page.evaluate(f"sim.project({az + span * 0.4}, {el_app - span * 0.2})")
                pin_err = math.hypot(pin_check["x"] - pin(az + span * 0.4, el_app - span * 0.2)[0], pin_check["y"] - pin(az + span * 0.4, el_app - span * 0.2)[1])
                white = (img.min(axis=2) > 200)
                # The blob nearest the predicted pixel.
                ys, xs = np.nonzero(white)
                if not len(ys) or pr is None:
                    rows.append({"lake": name, "found": False}); continue
                k = np.argmin((xs - pcx) ** 2 + (ys - pcy) ** 2)
                seen = np.zeros_like(white); stack = [(ys[k], xs[k])]; pts = []
                while stack:
                    y, x = stack.pop()
                    if y < 0 or x < 0 or y >= white.shape[0] or x >= white.shape[1] or seen[y, x] or not white[y, x]: continue
                    seen[y, x] = True; pts.append((y, x)); stack += [(y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)]
                pts = np.array(pts, np.float64)
                cy, cx = pts[:, 0].mean(), pts[:, 1].mean()
                deg_px = fov / 800
                err_px = math.hypot(cx - pcx, cy - pcy)
                rows.append({"lake": name, "lat": round(lat, 4), "lon": round(lon, 4), "h_ell_m": round(h, 1), "area_km2": round(area),
                             "distance_km": round(dist / 1000, 1), "azimuth": round(az, 3), "elevation_geometric": round(el_geo, 4), "elevation_apparent": round(el_app, 4),
                             "fov": round(fov, 2), "centre_px_page": [round(pr["x"], 1), round(pr["y"], 1)], "pinhole_vs_page_px": round(pin_err, 2),
                             "predicted_blob_px": [round(pcx, 1), round(pcy, 1)], "drawn_blob_px": [round(cx, 1), round(cy, 1)], "blob_px": len(pts),
                             "error_px": round(err_px, 1), "error_across_m": round(math.radians(abs(cx - pcx) * deg_px) * dist),
                             "error_vertical_deg": round((cy - pcy) * deg_px, 4), "error_vertical_m_along": round(math.radians(abs(cy - pcy) * deg_px) * dist / max(math.sin(math.radians(-el_app)), 1e-3))})
                print(json.dumps(rows[-1]), flush=True)
            # The sea horizon to the west (the Pacific beyond 135 km): its dip below level, drawn against the geometry.
            hz_az = 262.0
            pred = sea_horizon(eye, hz_az)
            await page.evaluate(f"sim.set({{bearing: {hz_az}, elevation: {-pred['dip_apparent']}, fov: 2}})")
            await page.evaluate("sim.settle(60000)")
            url = await page.evaluate("sim.capture()")
            img = np.asarray(Image.open(io.BytesIO(base64.b64decode(url.split(",")[1]))).convert("RGB"))
            Image.fromarray(img).save(os.path.join(OUT, "sea-horizon.png"))
            white = img[:, 600:680].min(axis=2) > 200
            rows_w = [int(np.argmax(white[:, j])) for j in range(white.shape[1]) if white[:, j].any()]
            top = float(np.median(rows_w)) if rows_w else None
            async def row_of(e): return (await page.evaluate(f"sim.project({hz_az}, {e})"))["y"]
            lo_e, hi_e = -pred["dip_apparent"] - 1, -pred["dip_apparent"] + 1
            for _ in range(40):
                mid = (lo_e + hi_e) / 2
                if await row_of(mid) > top: lo_e = mid
                else: hi_e = mid
            drawn = -(lo_e + hi_e) / 2 if top is not None else None
            hz = {"azimuth": hz_az, **pred, "drawn_dip": round(drawn, 4) if drawn is not None else None, "row": top,
                  "error_deg": round(drawn - pred["dip_apparent"], 4) if drawn is not None else None}
            print(json.dumps(hz), flush=True)
            rows.append({"sea_horizon": hz})
            await b.close()
    finally:
        server.terminate()
    json.dump(rows, open(os.path.join(OUT, "landmarks.json"), "w"), indent=1)


if __name__ == "__main__":
    asyncio.run(main())
