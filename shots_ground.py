"""Views of the ground and the airport for judging the picture (not part of the gate: slow on a software renderer).
The camera is placed directly (sim.pose: latitude, longitude, height above the physics ground, heading, pitch), so the
views do not depend on flying. Run from the repository root:
    python3 -I shots_ground.py <out dir> [web dir]
Environment: VIEWS (comma list of names), TIMES (noon,low,dusk), VIEWPORTS (desk,phone), QUERY (e.g. ?quality=medium),
SEQ=1 for the eight-frame approach sequence (2 miles to touchdown, half a second of streaming between frames).
Times are 26 November 2026 at HPN: the Sun's transit (16:42Z), an hour before sunset (20:29Z, Sun about 9 degrees)
and civil dusk (21:59Z)."""
import asyncio, base64, json, math, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else "shots/ground"
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
TIMES = {"noon": "2026-11-26T16:42:00Z", "low": "2026-11-26T20:29:00Z", "dusk": "2026-11-26T21:59:00Z"}
FT = 0.3048
T16 = (41.07555311, -73.71330558); T34 = (41.06000083, -73.70140236); HDG16 = 150.0

def along(lat, lon, heading, metres):
    """The point `metres` from (lat, lon) on a true heading (a flat-earth step; exact enough within 10 km)."""
    k = math.radians(heading)
    return lat + metres * math.cos(k) / 111050.0, lon + metres * math.sin(k) / (111320.0 * math.cos(math.radians(lat)))

def glide(thr, heading, metres, tch=55 * FT):
    lat, lon = along(*thr, heading + 180, metres)
    return {"lat": lat, "lon": lon, "agl": tch + metres * math.tan(math.radians(3)), "heading": heading, "pitch": -3.5}

VIEWS = {
    # Pilot eye height (1.2 m, a Cessna 172's seated eye) on runway 16 just behind its numbers, looking down the runway.
    "numbers16": {**dict(zip(("lat", "lon"), along(*T16, HDG16, 40))), "agl": 1.2, "heading": HDG16, "pitch": -2.0},
    # 20 ft in the flare over the touchdown zone (300 m past the threshold).
    "flare16": {**dict(zip(("lat", "lon"), along(*T16, HDG16, 300))), "agl": 20 * FT, "heading": HDG16, "pitch": -2.0},
    # 300 ft on short final to 16 and to 34; three miles out on 16.
    "final300-16": glide(T16, HDG16, (300 * FT - 55 * FT) / math.tan(math.radians(3))),
    "final300-34": glide(T34, HDG16 + 180, (300 * FT - 56 * FT) / math.tan(math.radians(3)), 56 * FT),
    "final3mi-16": glide(T16, HDG16, 3 * 1852),
    # Straight down from 1,000 ft over the main ramp, and 2,000 ft over the New York - Connecticut line.
    "ramp-down": {"lat": 41.0675, "lon": -73.7055, "agl": 1000 * FT, "heading": 150, "pitch": -89.5},
    "stateline": {"lat": 41.045, "lon": -73.685, "agl": 2000 * FT, "heading": 60, "pitch": -22},
}

def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return server, port
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("web server did not start")

def taxi_view(web):
    """Taxiing towards a runway holding position: 2 m up (a Cessna's eye over the taxiway), 45 m back along the
    centreline that leads to the strongest photo-measured hold on runway 16/34, looking along it towards the hold."""
    w = json.load(open(os.path.join(web, "world", "world.json")))
    a = json.load(open(os.path.join(web, "world", w["airport_surfaces"]["file"])))
    o, q = a["origin"], a["unit_deg"]
    mlat, mlon = 110950.0, 111320.0 * math.cos(math.radians(o["lat"]))
    xy = lambda lon_i, lat_i: (lon_i * q * mlon, lat_i * q * mlat)
    h = max((h for h in a["holds"] if h["runway"] == "16/34" and h["source"] == "photo"), key=lambda h: h["contrast"])
    hx, hy = xy(*h["at"])
    best = None
    for c in a["centrelines"]:
        pts = [xy(c["points"][k], c["points"][k + 1]) for k in range(0, len(c["points"]), 2)]
        for k, p in enumerate(pts):
            d = math.hypot(p[0] - hx, p[1] - hy)
            if best is None or d < best[0]: best = (d, pts, k)
    _, pts, k = best
    # Walk 45 m along the line away from the runway (against the hold's direction).
    step = -1 if k + 1 < len(pts) and ((pts[k + 1][0] - pts[k][0]) * h["dir"][0] + (pts[k + 1][1] - pts[k][1]) * h["dir"][1]) > 0 else 1
    left, cur, i = 45.0, pts[k], k
    while left > 0 and 0 <= i + step < len(pts):
        nxt = pts[i + step]; d = math.hypot(nxt[0] - cur[0], nxt[1] - cur[1])
        if d >= left: cur = (cur[0] + (nxt[0] - cur[0]) * left / d, cur[1] + (nxt[1] - cur[1]) * left / d); break
        left -= d; cur = nxt; i += step
    heading = math.degrees(math.atan2(hx - cur[0], hy - cur[1])) % 360
    return {"lat": o["lat"] + cur[1] / mlat, "lon": o["lon"] + cur[0] / mlon, "agl": 2.0, "heading": heading, "pitch": -4.0}

async def main():
    os.makedirs(OUT, exist_ok=True)
    VIEWS["taxi-hold"] = taxi_view(WEB)
    only = [v for v in os.environ.get("VIEWS", "").split(",") if v]
    times = [t for t in os.environ.get("TIMES", "noon,low").split(",") if t]
    server, port = serve()
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for vp, w, h, dpr in [("desk", 1280, 800, 1), ("phone", 393, 852, 3)]:
            if vp not in os.environ.get("VIEWPORTS", "desk,phone"): continue
            page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=dpr > 1, is_mobile=dpr > 1)
            page.set_default_timeout(300000)
            page.on("pageerror", lambda e: print("pageerror", e, flush=True))
            page.on("console", lambda m: print("console", m.text, flush=True) if m.type in ("error", "warning") else None)
            await page.goto(f"http://127.0.0.1:{port}/index.html{os.environ.get('QUERY', '?mode=flight')}")
            await page.wait_for_function("window.sim !== undefined", timeout=300000)
            await page.evaluate("sim.scene(false); sim.instruments(false); sim.start('runway'); sim.pause(true)")
            if os.environ.get("SEQ"):
                # Eight frames from 2 miles to touchdown on the glide path to 16, streaming only half a second between.
                await page.evaluate(f"sim.setTime('{TIMES['noon']}')")
                dists = [3704, 2600, 1800, 1200, 800, 450, 200, -150]
                await page.evaluate(f"sim.pose({json.dumps(glide(T16, HDG16, dists[0]))})")
                await page.evaluate("sim.settle(60000)")
                for k, d in enumerate(dists):
                    pose = glide(T16, HDG16, d) if d > 0 else {**dict(zip(("lat", "lon"), along(*T16, HDG16, -d))), "agl": 3.0, "heading": HDG16, "pitch": -2.0}
                    await page.evaluate(f"sim.pose({json.dumps(pose)})")
                    await page.evaluate("sim.settle(500)")
                    url = await page.evaluate("sim.capture()")
                    path = os.path.join(OUT, f"{vp}-seq-{k}-{d}m.png")
                    open(path, "wb").write(base64.b64decode(url.split(",")[1])); print(path, flush=True)
            else:
                for name, pose in VIEWS.items():
                    if only and name not in only: continue
                    await page.evaluate(f"sim.pose({json.dumps(pose)})")
                    for t in times:
                        await page.evaluate(f"sim.setTime('{TIMES[t]}')")
                        await page.evaluate("sim.settle(90000)")
                        url = await page.evaluate("sim.capture()")
                        path = os.path.join(OUT, f"{vp}-{name}-{t}.png")
                        open(path, "wb").write(base64.b64decode(url.split(",")[1])); print(path, flush=True)
            await page.close()
        await browser.close()
    server.terminate()

asyncio.run(main())
