"""Views that judge the objects (trees, buildings, the aircraft and their shadows); not part of the gate (slow on a
software renderer). Run from the repository root: python3 -I shots_things.py <out dir> [web dir] [query string]
Filters (environment): ONLY=view,view TIMES=noon,low,night VIEWPORTS=desk,phone.
Times are real Sun and Moon positions for 26-27 November 2026 at HPN (as shots.py): noon is the Sun's transit
(16:42Z, 28 degrees up); low is 20:59Z (the Sun about 6 degrees up, long shadows); night 03:30Z with a 91 % waning
gibbous Moon 41 degrees up in the east.
SEQUENCE=1 instead writes eight frames 30 m apart along the runway 16 final from 900 m out (half a second of streaming
between them, as a device would see), for popping at the trees' level-of-detail changes."""
import asyncio, base64, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else "shots/things"
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
QUERY = sys.argv[3] if len(sys.argv) > 3 else "?mode=flight"
TIMES = {"noon": "2026-11-26T16:42:00Z", "low": "2026-11-26T20:59:00Z", "night": "2026-11-27T03:30:00Z"}
FT, DEG = 0.3048, 3.141592653589793 / 180
# name: (start kind, argument, camera)
VIEWS = {
    "threshold": ("runway", None, {"mode": "cockpit"}),
    "treeline": ("runway", None, {"mode": "eye", "yaw": 80 * DEG, "pitch": 2 * DEG}),
    "flare50": ("final", 60, {"mode": "cockpit"}),
    "final300": ("final", 1460, {"mode": "cockpit"}),
    "terminal": ("view", {"lat": 41.0790, "lon": -73.7128, "heading": 152, "agl": 150 * FT}, {"mode": "eye", "yaw": -35 * DEG, "pitch": -8 * DEG}),
    "forestedge": ("view", {"lat": 41.0700, "lon": -73.7900, "heading": 90, "agl": 1500 * FT - 50}, {"mode": "eye", "pitch": -12 * DEG}),
    "chase": ("final", 900, {"mode": "chase", "yaw": 0.35, "distance": 18, "height": 3}),
    "chaseflare": ("final", 60, {"mode": "chase", "yaw": 2.3, "distance": 14, "height": 2}),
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

async def save(page, path):
    url = await page.evaluate("sim.capture()")
    open(path, "wb").write(base64.b64decode(url.split(",")[1]))
    print(path, flush=True)

async def main():
    os.makedirs(OUT, exist_ok=True)
    only = [v for v in os.environ.get("ONLY", "").split(",") if v]
    server, port = serve()
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for vp, w, h, dpr in [("desk", 1280, 800, 1), ("phone", 393, 852, 3)]:
            if os.environ.get("VIEWPORTS") and vp not in os.environ["VIEWPORTS"]: continue
            page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=dpr > 1, is_mobile=dpr > 1)
            page.set_default_timeout(180000)
            page.on("pageerror", lambda e: print("pageerror", e))
            page.on("console", lambda m: print("console", m.text) if m.type in ("error", "warning") else None)
            await page.goto(f"http://127.0.0.1:{port}/index.html{QUERY}")
            await page.wait_for_function("window.sim !== undefined", timeout=180000)
            await page.evaluate("sim.scene(false); sim.instruments(false)")
            if os.environ.get("SEQUENCE"):
                await page.evaluate(f"sim.setTime('{TIMES['noon']}')")
                for k in range(8):
                    await page.evaluate(f"sim.start('final', {900 - 30 * k}); sim.pause(true); sim.camera({{mode: 'eye', yaw: 0, pitch: -0.25}})")
                    if k == 0: await page.evaluate("sim.settle(60000)")
                    else: await page.evaluate("sim.settle(500)")
                    await save(page, os.path.join(OUT, f"{vp}-lod-{k}.png"))
                await page.close(); continue
            for name, (kind, arg, cam) in VIEWS.items():
                if only and name not in only: continue
                if kind == "view": await page.evaluate(f"sim.view({json.dumps(arg)})")
                else: await page.evaluate(f"sim.start('{kind}'{', ' + str(arg) if arg else ''})")
                await page.evaluate(f"sim.pause(true); sim.camera({json.dumps({'yaw': 0, 'pitch': 0, **cam})})")
                for t, iso in TIMES.items():
                    if os.environ.get("TIMES") and t not in os.environ["TIMES"].split(","): continue
                    await page.evaluate(f"sim.setTime('{iso}')")
                    await page.evaluate("sim.settle(60000)")
                    await save(page, os.path.join(OUT, f"{vp}-{name}-{t}.png"))
            await page.close()
        await browser.close()
    server.terminate()

asyncio.run(main())
