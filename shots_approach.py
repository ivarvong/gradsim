"""Five frames along the runway 16 final, 40 m apart (about half a second at 70 kt each), for popping, shimmer and tile
seams. Between frames only half a second of streaming (no full settle), as a device would see. Not part of the gate.
Run from the repository root: python3 -I shots_approach.py <out dir> [web dir] [viewport desk|phone]"""
import asyncio, base64, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
TIMES = {"noon": "2026-11-26T16:42:00Z"}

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

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else "shots/approach"
VP = sys.argv[3] if len(sys.argv) > 3 else "desk"

async def main():
    os.makedirs(OUT, exist_ok=True)
    server, port = serve()
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        w, h, dpr = (1280, 800, 1) if VP == "desk" else (393, 852, 3)
        page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=dpr > 1, is_mobile=dpr > 1)
        page.set_default_timeout(180000)
        await page.goto(f"http://127.0.0.1:{port}/index.html?mode=flight")
        await page.wait_for_function("window.sim !== undefined", timeout=120000)
        await page.evaluate("sim.scene(false); sim.instruments(false)")
        await page.evaluate("sim.start('final', 1040); sim.pause(true)")
        await page.evaluate(f"sim.setTime('{TIMES['noon']}')")
        await page.evaluate("sim.settle(60000)")
        for k, d in enumerate([1000, 960, 920, 880, 840]):
            await page.evaluate(f"sim.start('final', {d}); sim.pause(true); sim.setTime('{TIMES['noon']}')")
            await page.evaluate("sim.settle(500)")
            url = await page.evaluate("sim.capture()")
            path = os.path.join(OUT, f"{VP}-approach-{k}-{d}m.png")
            open(path, "wb").write(base64.b64decode(url.split(",")[1]))
            print(path, flush=True)
        await browser.close()
    server.terminate()

asyncio.run(main())
