"""The continental world from altitude and on the way down (not in the gate): observer-mode frames anywhere (the base-only
place `conus`, or a region), each waiting for what it shows to stream in. Run from the repository root:
  python3 -I shots_conus.py <out dir> [web directory]
  ONLY=<comma-separated frame names>, VIEWPORTS=phone|desktop, WAIT=<ms to settle>, QUALITY=<tier>
Frames are (name, place, eye {lat, lon, h, ref}, view {bearing, elevation, fov}, UTC time)."""
import asyncio, base64, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "shots", "conus")
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, "web")
ONLY = set(filter(None, os.environ.get("ONLY", "").split(",")))
VIEWPORTS = {"desktop": (1280, 800, 1), "phone": (393, 852, 3)}
if os.environ.get("VIEWPORTS"): VIEWPORTS = {k: v for k, v in VIEWPORTS.items() if k in os.environ["VIEWPORTS"].split(",")}
WAIT = int(os.environ.get("WAIT", "120000"))
FT = 0.3048
H85 = 85000 * FT; H80 = 80000 * FT

# Beale AFB runway 15/33 (FAA NASR): threshold 15 near 39.1477 N, 121.4436 W; the Sierra Nevada east, the Pacific west.
BEALE = (39.1361, -121.4365)
FRAMES = [
    ("beale-noon-sierra", "conus", dict(lat=BEALE[0], lon=BEALE[1], h=H85, ref="msl"), dict(bearing=70, elevation=-8, fov=60), "2026-11-28T20:00:00Z"),
    ("beale-noon-pacific", "conus", dict(lat=BEALE[0], lon=BEALE[1], h=H85, ref="msl"), dict(bearing=250, elevation=-6, fov=60), "2026-11-28T20:00:00Z"),
    ("beale-dawn-terminator", "conus", dict(lat=BEALE[0], lon=BEALE[1], h=H85, ref="msl"), dict(bearing=100, elevation=-4, fov=70), "2026-11-28T14:40:00Z"),
    ("rockies-low-sun", "conus", dict(lat=39.2, lon=-104.0, h=H80, ref="msl"), dict(bearing=280, elevation=-7, fov=60), "2026-11-28T23:30:00Z"),
    ("great-lakes", "conus", dict(lat=42.5, lon=-84.0, h=H85, ref="msl"), dict(bearing=330, elevation=-10, fov=70), "2026-11-28T17:30:00Z"),
    ("northeast-night", "conus", dict(lat=40.2, lon=-74.6, h=H80, ref="msl"), dict(bearing=45, elevation=-9, fov=70), "2026-11-29T03:00:00Z"),
    ("northeast-night-sw", "conus", dict(lat=40.2, lon=-74.6, h=H80, ref="msl"), dict(bearing=225, elevation=-9, fov=70), "2026-11-29T03:00:00Z"),
    ("straight-down-kansas", "conus", dict(lat=38.5, lon=-98.0, h=H85, ref="msl"), dict(bearing=0, elevation=-89, fov=60), "2026-11-28T18:00:00Z"),
    ("tele-horizon-2deg", "conus", dict(lat=BEALE[0], lon=BEALE[1], h=H85, ref="msl"), dict(bearing=60, elevation=-4.9, fov=2), "2026-11-28T20:00:00Z"),
]
DESCENT = [h for h in (80000, 50000, 30000, 18000, 10000, 6000, 3500, 2000, 1000, 400)]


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
    raise RuntimeError("web server did not start")


async def shoot(page, name, eye, view, t, size):
    await page.evaluate(f"sim.set({json.dumps({**eye, **view, 't': t, 'paused': True})})")
    settled = await page.evaluate(f"sim.settle({WAIT})")
    url = await page.evaluate("sim.capture()")
    path = os.path.join(OUT, f"{name}-{size}.png")
    open(path, "wb").write(base64.b64decode(url.split(",")[1]))
    info = await page.evaluate("({globe: sim.inspect('globe'), sky: sim.sky(), eye: sim.eye(), unsettled: sim.unsettled()})")
    g = info["globe"] or {}
    print(f"{path}: settled {settled} {info['unsettled']}; nodes {g.get('drawn')} levels {g.get('levels')} wanted {g.get('wanted')} "
          f"resident {g.get('resident')} sun alt {info['sky']['sun']['altitude']:+.1f}", flush=True)
    return info


async def main():
    os.makedirs(OUT, exist_ok=True)
    server, port = serve()
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
            for size, (w, h, dpr) in VIEWPORTS.items():
                page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr)
                page.on("pageerror", lambda e: print("pageerror", e))
                page.on("console", lambda m: print("console", m.text) if m.type in ("error", "warning") else None)
                q = os.environ.get("QUALITY") or ("medium" if size == "phone" else "high")
                current = None
                for name, place, eye, view, t in FRAMES:
                    if ONLY and name not in ONLY: continue
                    if current != place:
                        await page.goto(f"http://127.0.0.1:{port}/index.html?place={place}&lat={eye['lat']}&lon={eye['lon']}&h={eye['h']}&ref={eye['ref']}&t={t}&rate=0&quality={q}")
                        await page.wait_for_function("window.sim && window.sim.observer", timeout=240000)
                        current = place
                    await shoot(page, name, eye, view, t, size)
                if not ONLY or "descent" in ONLY:
                    await page.goto(f"http://127.0.0.1:{port}/index.html?place=kbab&quality={q}&rate=0&t=2026-11-28T21:00:00Z")
                    await page.wait_for_function("window.sim && window.sim.observer", timeout=240000)
                    for k, ft in enumerate(DESCENT):
                        # Down the extended centreline of runway 33 from the south-east, looking at the field.
                        d = max(ft * FT / 0.0524, 600)                     # a 3-degree path to the threshold
                        lat = 39.1210 - d / 111000 * 0.80; lon = -121.4280 + d / (111000 * 0.776) * 0.60
                        await shoot(page, f"descent-{k:02d}-{ft}ft", dict(lat=lat, lon=lon, h=ft * FT, ref="ground"),
                                    dict(bearing=323, elevation=-max(3.0, min(25, 3.0 + ft / 4000)), fov=60), "2026-11-28T21:00:00Z", size)
                await page.close()
            await browser.close()
    finally:
        server.terminate()


if __name__ == "__main__":
    asyncio.run(main())
