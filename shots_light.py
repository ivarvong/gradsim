"""Lighting and atmosphere views for judging the picture (not part of the gate: slow on a software renderer).
Run from the repository root: python3 -I shots_light.py <out dir> [web dir] [query string]
Env: ONLY=comma list of view names, VIEWPORTS=desk,phone.
Each view is (place, time). Times are real Sun and Moon positions for 26-27 November 2026 at HPN (JPL DE440):
noon 16:42Z (Sun's transit, 28 degrees up), low Sun 20:29Z (an hour before sunset), civil dusk 21:59Z, nautical
22:35Z, night 03:30Z (91 % waning gibbous Moon 41 degrees up in the east), and 02:39Z (the owner's phone screenshot)."""
import asyncio, base64, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else "shots/light"
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
QUERY = sys.argv[3] if len(sys.argv) > 3 else "?mode=flight"
T = {"noon": "2026-11-26T16:42:00Z", "lowsun": "2026-11-26T20:29:00Z", "sunset": "2026-11-26T21:25:00Z",
     "dusk": "2026-11-26T21:59:00Z", "nautical": "2026-11-26T22:35:00Z", "night": "2026-11-27T03:30:00Z",
     "owner": "2026-11-27T02:39:00Z"}
FT = 0.3048
PLACES = {
    "threshold": ("runway", None),
    "final300": ("final", 1460),
    "owner": ("final", 1790),            # about 357 ft above the ground on the 3-degree path, as in the owner's screenshot
    "final3nm": ("final", 5560),
    "kensico": ("view", {"lat": 41.112, "lon": -73.742, "heading": 205, "agl": 1500 * FT - 60}),
    "kensicoE": ("view", {"lat": 41.085, "lon": -73.775, "heading": 95, "agl": 1200 * FT - 60}),
    "sound5000": ("view", {"lat": 41.16, "lon": -73.74, "heading": 140, "agl": 5000 * FT - 130}),
    "base": ("view", {"lat": 41.09, "lon": -73.70, "heading": 300, "agl": 1700 * FT - 60}),
    "above": ("view", {"lat": 41.02, "lon": -73.76, "heading": 20, "agl": 2900 - 60}),
    "inlayer": ("view", {"lat": 41.02, "lon": -73.76, "heading": 20, "agl": 2000 - 60}),
    "lakeW": ("view", {"lat": 41.075, "lon": -73.69, "heading": 250, "agl": 900 * FT - 60}),
}
VIEWS = [
    ("owner", "owner"), ("final300", "night"), ("final3nm", "night"), ("threshold", "night"), ("kensico", "night"),
    ("sound5000", "night"), ("final300", "dusk"), ("final300", "nautical"), ("final300", "noon"), ("kensicoE", "lowsun"),
    ("kensico", "noon"), ("sound5000", "noon"), ("threshold", "noon"), ("lakeW", "sunset"), ("base", "noon"), ("kensicoE", "night"), ("above", "noon"), ("inlayer", "lowsun"), ("above", "night"),
]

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

async def main():
    os.makedirs(OUT, exist_ok=True)
    only = [s for s in os.environ.get("ONLY", "").split(",") if s]
    server, port = serve()
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for vp, w, h, dpr in [("desk", 1280, 800, 1), ("phone", 393, 852, 3)]:
            if os.environ.get("VIEWPORTS") and vp not in os.environ["VIEWPORTS"]: continue
            page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=dpr > 1, is_mobile=dpr > 1)
            page.set_default_timeout(240000)
            page.on("pageerror", lambda e: print("pageerror", e, flush=True))
            page.on("console", lambda m: print("console", m.text, flush=True) if m.type in ("error", "warning") else None)
            await page.goto(f"http://127.0.0.1:{port}/index.html{QUERY}")
            await page.wait_for_function("window.sim !== undefined", timeout=240000)
            await page.evaluate("sim.scene(false); sim.instruments(false)")
            for place, t in VIEWS:
                name = f"{place}-{t}"
                if only and name not in only and place not in only and t not in only: continue
                kind, arg = PLACES[place]
                t0 = time.time()
                if kind == "view": await page.evaluate(f"sim.view({arg})")
                else: await page.evaluate(f"sim.start('{kind}'{', ' + str(arg) if arg else ''})")
                await page.evaluate("sim.pause(true)")
                await page.evaluate(f"sim.setTime('{T[t]}')")
                await page.evaluate("sim.settle(60000)")
                # Let the page's own loop draw a few more frames (the clouds' temporal history, the water's previous frame).
                if os.environ.get("WAIT"): await page.wait_for_timeout(int(os.environ["WAIT"]))
                url = await page.evaluate("sim.capture()")
                path = os.path.join(OUT, f"{vp}-{name}.png")
                open(path, "wb").write(base64.b64decode(url.split(",")[1]))
                print(path, f"{time.time() - t0:.1f}s", flush=True)
            await page.close()
        await browser.close()
    server.terminate()

asyncio.run(main())
