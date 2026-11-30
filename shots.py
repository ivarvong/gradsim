"""Render a fixed set of views for judging the picture (not part of the gate: slow on a software renderer).
Four places x four times of day, at 1280x800 and at a phone in portrait (393x852, DPR 3), with the instruments off.
Run from the repository root: python3 -I shots.py <out dir> [web dir] [query string]
Times are real Sun and Moon positions for 26-27 November 2026 at HPN (JPL DE440, checked against the ephem API):
noon is the Sun's transit (16:42Z), an hour before sunset (21:29Z), civil dusk (21:59Z), and 03:30Z the next
night with a 91 % waning gibbous Moon 41 degrees up in the east."""
import asyncio, base64, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else "shots"
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
QUERY = sys.argv[3] if len(sys.argv) > 3 else "?mode=flight"
TIMES = {"noon": "2026-11-26T16:42:00Z", "presunset": "2026-11-26T20:29:00Z", "dusk": "2026-11-26T21:59:00Z", "night": "2026-11-27T03:30:00Z"}
FT = 0.3048
# Places: the runway 16 threshold on the ground; short final at 300 ft above the ground; Kensico Reservoir at
# 1,500 ft looking down its length; 5,000 ft north of the airport looking south-east to Long Island Sound.
VIEWS = {
    "threshold": ("runway", None),
    "final300": ("final", 1460),
    "kensico": ("view", {"lat": 41.112, "lon": -73.742, "heading": 205, "agl": 1500 * FT - 60}),
    "sound5000": ("view", {"lat": 41.16, "lon": -73.74, "heading": 140, "agl": 5000 * FT - 130}),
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

async def main():
    os.makedirs(OUT, exist_ok=True)
    only = os.environ.get("ONLY", "")
    server, port = serve()
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for vp, w, h, dpr in [("desk", 1280, 800, 1), ("phone", 393, 852, 3)]:
            if os.environ.get("VIEWPORTS") and vp not in os.environ["VIEWPORTS"]: continue
            page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=dpr > 1, is_mobile=dpr > 1)
            page.set_default_timeout(120000)
            page.on("pageerror", lambda e: print("pageerror", e))
            page.on("console", lambda m: print("console", m.text) if m.type == "error" else None)
            await page.goto(f"http://127.0.0.1:{port}/index.html{QUERY}")
            await page.wait_for_function("window.sim !== undefined", timeout=120000)
            await page.evaluate("sim.scene(false); sim.instruments(false)")
            for name, (kind, arg) in VIEWS.items():
                if only and name not in only: continue
                if kind == "view": await page.evaluate(f"sim.view({arg})")
                else: await page.evaluate(f"sim.start('{kind}'{', ' + str(arg) if arg else ''})")
                await page.evaluate("sim.pause(true)")
                for t, iso in TIMES.items():
                    if os.environ.get("TIMES") and t not in os.environ["TIMES"]: continue
                    await page.evaluate(f"sim.setTime('{iso}')")
                    await page.evaluate("sim.settle(60000)")
                    url = await page.evaluate("sim.capture()")
                    path = os.path.join(OUT, f"{vp}-{name}-{t}.png")
                    open(path, "wb").write(base64.b64decode(url.split(",")[1]))
                    print(path, flush=True)
            await page.close()
        await browser.close()
    server.terminate()

asyncio.run(main())
